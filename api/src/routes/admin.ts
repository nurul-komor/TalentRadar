import { Hono } from 'hono'
import { ObjectId, type Db } from 'mongodb'
import type { Job } from '@job-hunter/shared'
import { AiSettingsUpdateSchema, UNSCORED_JOB_SOURCE_IDS } from '@job-hunter/shared'
import { createRequireAuth, type AuthVariables } from '../middleware/auth.js'
import { createRequireAdmin } from '../middleware/admin.js'
import { createAuthToken } from '../lib/jwt.js'
import type { AiRuntime } from '../ai/aiRuntime.js'
import { updateAiSettings } from '../settings/settingsService.js'
import { embedJobs } from '../suggestions/embeddingService.js'
import { SUGGESTIBLE_JOB_STATUSES, isVectorSearchUnavailable } from '../suggestions/vectorSearch.js'
import { createCloudinaryFileManager } from '../profile/cloudinaryStorage.js'
import { isAdmin } from '../lib/admins.js'
import { notifyNewJobs, getEmailStatus } from '../notifications/newJobsEmail.js'

// Hard-delete a profile and cascade-remove everything it owns. Caller is responsible for the
// guards (self / admin / existence); this just does the teardown. CV files in Cloudinary are
// removed best-effort so storage can never block the account deletion.
async function deleteProfileCascade(db: Db, targetId: string, cvFilePublicId?: string | null) {
  // Collect the user's job ids first so we can clean up the owner-less run/approval records
  // (keyed by jobId, not profileId) that belong to this account.
  const apps = await db
    .collection('applications')
    .find({ profileId: targetId }, { projection: { jobId: 1 } })
    .toArray()
  const jobIds = [...new Set(apps.map((a) => a.jobId).filter(Boolean))]

  await db.collection('profiles').deleteOne({ _id: new ObjectId(targetId) })

  await Promise.all([
    db.collection('applications').deleteMany({ profileId: targetId }),
    db.collection('materials').deleteMany({ profileId: targetId }),
    db.collection('savedMaterials').deleteMany({ profileId: targetId }),
    db.collection('userJobs').deleteMany({ profileId: targetId }),
    jobIds.length
      ? db.collection('automationRuns').deleteMany({ jobId: { $in: jobIds } })
      : Promise.resolve(),
    jobIds.length
      ? db.collection('approvals').deleteMany({ jobId: { $in: jobIds } })
      : Promise.resolve(),
  ])

  if (cvFilePublicId) {
    try {
      const manager = createCloudinaryFileManager(process.env)
      if (manager) await manager.remove(cvFilePublicId)
    } catch (reason) {
      console.error('failed to remove CV file for deleted user', reason)
    }
  }
}

export function createAdminRoutes(db: Db, jwtSecret: string, aiRuntime: AiRuntime) {
  const adminRoutes = new Hono<{ Variables: AuthVariables }>()
  adminRoutes.use('*', createRequireAuth(jwtSecret))
  adminRoutes.use('*', createRequireAdmin(db))

  adminRoutes.get('/users', async (c) => {
    const users = await db
      .collection('profiles')
      .find({}, { projection: { passwordHash: 0 } })
      .sort({ createdAt: -1 })
      .toArray()
    return c.json({ users })
  })

  // Mint a session token for another user ("login as user"). The token carries an `act` claim
  // recording the acting admin so the session is reversible (see POST /auth/stop-impersonate).
  adminRoutes.post('/users/:id/impersonate', async (c) => {
    const targetId = c.req.param('id')
    if (!ObjectId.isValid(targetId)) return c.json({ error: 'invalid id' }, 400)
    const adminId = c.get('profileId')
    if (targetId === adminId) return c.json({ error: 'cannot impersonate yourself' }, 400)
    const target = await db
      .collection('profiles')
      .findOne({ _id: new ObjectId(targetId) }, { projection: { email: 1 } })
    if (!target) return c.json({ error: 'user not found' }, 404)
    const token = await createAuthToken(targetId, jwtSecret, { impersonatedBy: adminId })
    return c.json({ token, email: target.email })
  })

  // Permanently delete a user account and cascade-remove everything they own. Guards:
  // an admin can't delete themselves, and admins can't be deleted through this flow (the
  // allowlist is the single source of truth for who holds admin — edit lib/admins.ts to
  // revoke). CV files in Cloudinary are removed best-effort (storage never blocks the delete).
  adminRoutes.delete('/users/:id', async (c) => {
    const targetId = c.req.param('id')
    if (!ObjectId.isValid(targetId)) return c.json({ error: 'invalid id' }, 400)
    if (targetId === c.get('profileId')) return c.json({ error: 'cannot delete yourself' }, 400)

    const target = await db
      .collection('profiles')
      .findOne(
        { _id: new ObjectId(targetId) },
        { projection: { email: 1, cvFilePublicId: 1 } }
      )
    if (!target) return c.json({ error: 'user not found' }, 404)
    if (isAdmin(target.email)) return c.json({ error: 'cannot delete an admin account' }, 403)

    await deleteProfileCascade(db, targetId, target.cvFilePublicId)
    return c.body(null, 204)
  })

  // Bulk variant of the delete above. Takes { ids: string[] } and deletes each with the same
  // guards, skipping (rather than failing the whole request) any id that is invalid, missing,
  // the caller themselves, or an admin. Returns what was deleted and what was skipped + why.
  adminRoutes.post('/users/bulk-delete', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { ids?: unknown } | null
    const ids = Array.isArray(body?.ids) ? body!.ids.filter((v): v is string => typeof v === 'string') : null
    if (!ids || ids.length === 0) return c.json({ error: 'ids required' }, 400)

    const adminId = c.get('profileId')
    const deleted: string[] = []
    const skipped: Array<{ id: string; reason: string }> = []

    for (const id of [...new Set(ids)]) {
      if (!ObjectId.isValid(id)) {
        skipped.push({ id, reason: 'invalid id' })
        continue
      }
      if (id === adminId) {
        skipped.push({ id, reason: 'cannot delete yourself' })
        continue
      }
      const target = await db
        .collection('profiles')
        .findOne({ _id: new ObjectId(id) }, { projection: { email: 1, cvFilePublicId: 1 } })
      if (!target) {
        skipped.push({ id, reason: 'user not found' })
        continue
      }
      if (isAdmin(target.email)) {
        skipped.push({ id, reason: 'cannot delete an admin account' })
        continue
      }
      await deleteProfileCascade(db, id, target.cvFilePublicId)
      deleted.push(id)
    }

    return c.json({ deleted, skipped })
  })

  adminRoutes.get('/discovery/status', async (c) => {
    const jobs = db.collection('jobs')
    const [totalJobs, mostRecent] = await Promise.all([
      jobs.countDocuments({}),
      jobs.find({}, { projection: { discoveredAt: 1 } }).sort({ discoveredAt: -1 }).limit(1).next(),
    ])
    return c.json({ totalJobs, mostRecentDiscoveredAt: mostRecent?.discoveredAt ?? null })
  })

  // --- Email notifications --------------------------------------------------------------

  // Config + recipient snapshot for the admin email page.
  adminRoutes.get('/notifications/email-status', async (c) => c.json(await getEmailStatus(db)))

  // Manually trigger the "new jobs just added" email. mode "test" sends one dry-run preview to
  // MAIL_TEST_RECIPIENT; mode "all" force-sends to every subscribed user now (bypassing the
  // once-per-day throttle, since this is an explicit admin action). Respects opt-outs either way.
  adminRoutes.post('/notifications/send-new-jobs', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { mode?: unknown } | null
    const mode = body?.mode === 'all' ? 'all' : 'test'
    const result = await notifyNewJobs(db, 0, { force: true, dryRun: mode === 'test' })
    return c.json({ mode, ...result })
  })

  // --- AI credentials -------------------------------------------------------------------

  // Masked view of the current AI settings (never returns raw secrets).
  adminRoutes.get('/settings/ai', (c) => c.json(aiRuntime.view()))

  // Update AI settings, persist to DB, and hot-reload the runtime so the change takes
  // effect immediately (no redeploy). Returns the new masked view.
  adminRoutes.put('/settings/ai', async (c) => {
    const body = await c.req.json().catch(() => null)
    const parsed = AiSettingsUpdateSchema.safeParse(body)
    if (!parsed.success) {
      return c.json({ error: 'invalid settings', issues: parsed.error.issues }, 400)
    }
    const profile = await db
      .collection('profiles')
      .findOne({ _id: new ObjectId(c.get('profileId')) }, { projection: { email: 1 } })
    await updateAiSettings(db, process.env, parsed.data, profile?.email ?? null, new Date().toISOString())
    await aiRuntime.reload()
    return c.json(aiRuntime.view())
  })

  // Live connection test: validates the embedder end-to-end (a real embed call — this both
  // verifies an OpenAI key and warms/loads a local HF model) and reports LLM readiness.
  adminRoutes.post('/settings/ai/test', async (c) => {
    const llm = aiRuntime.llm
    const llmResult = llm
      ? { ok: true as const, provider: llm.providerName }
      : { ok: false as const, error: 'No API key configured for the selected provider.' }

    let embedderResult: { ok: boolean; dimensions?: number; model?: string; error?: string }
    const embedder = aiRuntime.embedder
    if (!embedder) {
      embedderResult = { ok: false, error: 'No embedder configured.' }
    } else {
      try {
        const { vectors } = await embedder.embed(['connection test'])
        embedderResult = { ok: true, dimensions: vectors[0]?.length ?? embedder.dimensions, model: embedder.model }
      } catch (reason) {
        embedderResult = { ok: false, error: reason instanceof Error ? reason.message : String(reason) }
      }
    }
    return c.json({ llm: llmResult, embedder: embedderResult })
  })

  // --- Vector manager -------------------------------------------------------------------

  // Index health + embedding coverage. "mode" reflects how vectors are generated (ai vs the
  // local HF model); "vectorSearch" reports whether Atlas $vectorSearch is in use or the
  // process has fallen back to in-memory cosine similarity.
  adminRoutes.get('/vectors/status', async (c) => {
    const jobs = db.collection<Job>('jobs')
    const suggestible = { status: { $in: SUGGESTIBLE_JOB_STATUSES } }
    // "unembedded" is the actionable number — suggestible jobs that CAN be embedded but aren't.
    // Jobs from unscored sources (e.g. teletalk-govt) are intentionally never embedded, so they
    // are reported separately as "excluded" rather than inflating the unembedded count.
    const embeddable = { ...suggestible, sourceId: { $nin: UNSCORED_JOB_SOURCE_IDS } }
    const [total, embedded, pending, excluded, unembedded] = await Promise.all([
      jobs.countDocuments(suggestible),
      jobs.countDocuments({ ...suggestible, embedding: { $type: 'array' } }),
      // pending must exclude unscored sources too — those jobs have no embedding hash and are
      // never embedded by design, so counting them would show a permanent phantom backlog.
      jobs.countDocuments({ ...embeddable, embeddingHash: null }),
      jobs.countDocuments({ ...suggestible, sourceId: { $in: UNSCORED_JOB_SOURCE_IDS } }),
      jobs.countDocuments({ ...embeddable, embedding: { $not: { $type: 'array' } } }),
    ])
    return c.json({
      mode: aiRuntime.settings.embeddingMode,
      embeddingModel: aiRuntime.embedder?.model ?? aiRuntime.settings.embeddingModel,
      dimensions: aiRuntime.embedder?.dimensions ?? aiRuntime.settings.embeddingDimensions,
      embedderReady: aiRuntime.embedder !== null,
      vectorSearch: isVectorSearchUnavailable() ? 'in-memory-fallback' : 'atlas-or-untried',
      counts: { total, embedded, pending, unembedded, excluded },
    })
  })

  // Re-embed suggestible jobs, ONE bounded batch per call. The dashboard calls this repeatedly
  // until `remaining` reaches 0. Embedding is deliberately chunked so a single request never
  // runs the in-process ONNX model over the whole feed at once (which exhausted memory and
  // crashed the server). `includeFailed` means a batch also retries previously-tombstoned jobs.
  //   ?reset=true  -> clear every eligible job's vector first (used by "Full reindex"), then the
  //                   normal batched loop re-embeds them all exactly once.
  //   ?limit=N     -> jobs to embed this batch (default 50, capped at 200).
  adminRoutes.post('/vectors/reindex', async (c) => {
    const embedder = aiRuntime.embedder
    if (!embedder) return c.json({ error: 'embedder not configured' }, 503)
    const jobs = db.collection<Job>('jobs')
    const embeddable = {
      status: { $in: SUGGESTIBLE_JOB_STATUSES },
      sourceId: { $nin: UNSCORED_JOB_SOURCE_IDS },
    }

    if (c.req.query('reset') === 'true') {
      const res = await jobs.updateMany(embeddable, {
        $set: { embedding: null, embeddingModel: null, embeddingHash: null, embeddedAt: null },
      })
      return c.json({ reset: res.modifiedCount })
    }

    const limitParam = Number.parseInt(c.req.query('limit') ?? '', 10)
    const limit = Number.isFinite(limitParam) && limitParam > 0 ? Math.min(limitParam, 200) : 50
    const result = await embedJobs(db, embedder, { limit, includeFailed: true })
    const remaining = await jobs.countDocuments({
      ...embeddable,
      embedding: { $not: { $type: 'array' } },
    })
    return c.json({ ...result, remaining })
  })

  // Paginated list of suggestible jobs with their embedding status, for manual inspection.
  adminRoutes.get('/vectors/jobs', async (c) => {
    const jobs = db.collection<Job>('jobs')
    const limit = Math.min(Math.max(Number.parseInt(c.req.query('limit') ?? '25', 10) || 25, 1), 100)
    const skip = Math.max(Number.parseInt(c.req.query('skip') ?? '0', 10) || 0, 0)
    const filter = c.req.query('filter') // 'embedded' | 'unembedded' | undefined
    const query: Record<string, unknown> = { status: { $in: SUGGESTIBLE_JOB_STATUSES } }
    if (filter === 'embedded') query.embedding = { $type: 'array' }
    if (filter === 'unembedded') query.$or = [{ embedding: null }, { embedding: { $exists: false } }]

    const [total, docs] = await Promise.all([
      jobs.countDocuments(query),
      // Aggregation so we can compute the `embedded` boolean with $isArray and project the
      // 1536-float vector out — a find() projection can't evaluate expressions.
      jobs
        .aggregate([
          { $match: query },
          { $sort: { discoveredAt: -1 } },
          { $skip: skip },
          { $limit: limit },
          {
            $project: {
              title: 1,
              company: 1,
              status: 1,
              embeddingModel: 1,
              embeddedAt: 1,
              embedded: { $isArray: '$embedding' },
            },
          },
        ])
        .toArray(),
    ])

    const items = docs.map((d) => ({
      _id: String(d._id),
      title: d.title,
      company: d.company,
      status: d.status,
      embedded: Boolean(d.embedded),
      embeddingModel: d.embeddingModel ?? null,
      embeddedAt: d.embeddedAt ?? null,
    }))
    return c.json({ items, total, limit, skip })
  })

  // Re-embed a single job on demand.
  adminRoutes.post('/vectors/jobs/:id/reembed', async (c) => {
    const embedder = aiRuntime.embedder
    if (!embedder) return c.json({ error: 'embedder not configured' }, 503)
    let _id: ObjectId
    try {
      _id = new ObjectId(c.req.param('id'))
    } catch {
      return c.json({ error: 'invalid id' }, 400)
    }
    const job = await db.collection<Job>('jobs').findOne({ _id: _id as never })
    if (!job) return c.json({ error: 'job not found' }, 404)
    // Clear the hash so the targeted (non-force) embed pass treats it as pending, then run a
    // bounded embed. embedJobs re-scans but limit=... keeps it cheap for a single-job intent.
    await db.collection('jobs').updateOne({ _id: _id as never }, { $set: { embeddingHash: null } })
    const result = await embedJobs(db, embedder, { limit: 1 })
    return c.json(result)
  })

  // Clear a single job's embedding (tombstone it so the lazy pass won't re-embed until the
  // text changes or a force reindex runs).
  adminRoutes.delete('/vectors/jobs/:id/embedding', async (c) => {
    let _id: ObjectId
    try {
      _id = new ObjectId(c.req.param('id'))
    } catch {
      return c.json({ error: 'invalid id' }, 400)
    }
    const result = await db
      .collection('jobs')
      .updateOne(
        { _id: _id as never },
        { $set: { embedding: null, embeddingModel: null, embeddingHash: null, embeddedAt: null } }
      )
    if (result.matchedCount === 0) return c.json({ error: 'job not found' }, 404)
    return c.json({ ok: true })
  })

  // --- File manager ---------------------------------------------------------------------

  adminRoutes.get('/files', async (c) => {
    const manager = createCloudinaryFileManager(process.env)
    if (!manager) return c.json({ configured: false, files: [] })
    try {
      const files = await manager.list()
      return c.json({ configured: true, files })
    } catch (reason) {
      return c.json({ error: reason instanceof Error ? reason.message : 'failed to list files' }, 502)
    }
  })

  adminRoutes.delete('/files', async (c) => {
    const manager = createCloudinaryFileManager(process.env)
    if (!manager) return c.json({ error: 'storage not configured' }, 503)
    const publicId = c.req.query('publicId')
    if (!publicId) return c.json({ error: 'publicId required' }, 400)
    try {
      const removed = await manager.remove(publicId)
      if (!removed) return c.json({ error: 'delete failed' }, 502)
      // Clear any profile reference to the now-deleted file so stale links disappear.
      await db
        .collection('profiles')
        .updateMany(
          { cvFilePublicId: publicId },
          { $set: { cvFileUrl: null, cvFilePublicId: null } }
        )
      return c.json({ ok: true })
    } catch (reason) {
      return c.json({ error: reason instanceof Error ? reason.message : 'delete failed' }, 502)
    }
  })

  adminRoutes.post('/files', async (c) => {
    const manager = createCloudinaryFileManager(process.env)
    if (!manager) return c.json({ error: 'storage not configured' }, 503)
    const form = await c.req.formData().catch(() => null)
    const file = form?.get('file')
    if (!(file instanceof File)) return c.json({ error: 'file required' }, 400)
    try {
      const buffer = Buffer.from(await file.arrayBuffer())
      const uploaded = await manager.upload(buffer, file.name || 'upload')
      return c.json(uploaded, 201)
    } catch (reason) {
      return c.json({ error: reason instanceof Error ? reason.message : 'upload failed' }, 502)
    }
  })

  return adminRoutes
}
