import { Hono } from 'hono'
import { ObjectId, type Db } from 'mongodb'
import type { Job, JobSourceId, PublicJobsSummary, PublicProfile, Resume } from '@job-hunter/shared'
import { JobSourceIdSchema, emptyResume } from '@job-hunter/shared'
import { verifyUnsubscribeToken } from '../notifications/unsubscribe.js'
import { fetchLinkPreview } from '../lib/linkPreview.js'

const FEATURED_JOBS_LIMIT = 8

// Minimal, self-contained confirmation page returned by the unsubscribe link (no frontend needed).
function unsubscribePage(title: string, message: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title></head>
<body style="margin:0;background:#f4f4f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
  <div style="max-width:480px;margin:72px auto;padding:36px 32px;background:#fff;border:1px solid #e4e4e7;border-radius:14px;text-align:center;">
    <h1 style="margin:0 0 12px;font-size:20px;color:#18181b;">${title}</h1>
    <p style="margin:0;font-size:15px;line-height:1.6;color:#52525b;">${message}</p>
  </div>
</body></html>`
}

export function createPublicRoutes(db: Db) {
  const publicRoutes = new Hono()

  // One-click unsubscribe from the "new jobs just added" email. Verifies the HMAC token against
  // the profile id (see notifications/unsubscribe.ts), then flags the profile. Idempotent and
  // safe to open repeatedly. Always returns an HTML page since it's opened in a browser.
  publicRoutes.get('/unsubscribe', async (c) => {
    const profileId = c.req.query('u') ?? ''
    const token = c.req.query('t') ?? ''
    const secret = process.env.JWT_SECRET ?? ''
    if (!ObjectId.isValid(profileId) || !verifyUnsubscribeToken(profileId, token, secret)) {
      return c.html(
        unsubscribePage('Invalid link', 'This unsubscribe link is invalid or has expired.'),
        400
      )
    }
    await db
      .collection('profiles')
      .updateOne({ _id: new ObjectId(profileId) }, { $set: { emailOptOut: true } })
    // Offer a one-click undo using the same verified token — no login needed.
    const resubUrl = `./resubscribe?u=${encodeURIComponent(profileId)}&t=${encodeURIComponent(token)}`
    return c.html(
      unsubscribePage(
        'Unsubscribed',
        `You won't receive new-job emails anymore. Changed your mind? <a href="${resubUrl}" style="color:#18181b;font-weight:600;">Re-subscribe</a>.`
      )
    )
  })

  // One-click undo of the above (same HMAC token).
  publicRoutes.get('/resubscribe', async (c) => {
    const profileId = c.req.query('u') ?? ''
    const token = c.req.query('t') ?? ''
    const secret = process.env.JWT_SECRET ?? ''
    if (!ObjectId.isValid(profileId) || !verifyUnsubscribeToken(profileId, token, secret)) {
      return c.html(unsubscribePage('Invalid link', 'This link is invalid or has expired.'), 400)
    }
    await db
      .collection('profiles')
      .updateOne({ _id: new ObjectId(profileId) }, { $set: { emailOptOut: false } })
    return c.html(unsubscribePage('Re-subscribed', "You're back on the list — you'll get new-job emails again."))
  })

  // Link preview (OpenGraph image/title) for a project's site, used by the public
  // portfolio page to show a real thumbnail instead of embedding the site. SSRF is
  // guarded in fetchLinkPreview (http(s) only; private/loopback targets rejected).
  publicRoutes.get('/link-preview', async (c) => {
    const url = c.req.query('url')
    if (!url) return c.json({ error: 'url is required' }, 400)
    const preview = await fetchLinkPreview(url)
    if (!preview) return c.json({ error: 'preview unavailable' }, 404)
    c.header('Cache-Control', 'public, max-age=3600')
    return c.json(preview)
  })

  // Unauthenticated, read-only view of a profile for the shareable /u/:username page.
  // Looked up by the normalized (lowercase) handle; only the fields the public page
  // renders are projected out — sensitive internals (passwordHash, cvText, embeddings,
  // preferences, eligibility) are never selected.
  publicRoutes.get('/profile/:username', async (c) => {
    const username = c.req.param('username').trim().toLowerCase()
    if (!username) {
      return c.json({ error: 'not found' }, 404)
    }

    const profile = (await db.collection('profiles').findOne(
      { username },
      { projection: { username: 1, email: 1, resume: 1, cvFileUrl: 1 } }
    )) as { username?: string; email?: string; resume?: Resume; cvFileUrl?: string | null } | null

    if (!profile || !profile.username || !profile.email) {
      return c.json({ error: 'not found' }, 404)
    }

    const payload: PublicProfile = {
      username: profile.username,
      email: profile.email,
      // Profiles created before the resume field existed won't have it stored.
      resume: profile.resume ?? emptyResume(),
      cvFileUrl: profile.cvFileUrl ?? null,
    }
    return c.json(payload)
  })

  publicRoutes.get('/jobs-summary', async (c) => {
    const jobs = db.collection<Job>('jobs')

    const [totalJobs, sourceCounts, featured] = await Promise.all([
      jobs.countDocuments({}),
      jobs
        .aggregate<{ _id: JobSourceId; count: number }>([
          { $match: { status: 'verified' } },
          { $group: { _id: '$sourceId', count: { $sum: 1 } } },
        ])
        .toArray(),
      jobs
        .find({ status: 'verified' })
        .sort({ discoveredAt: -1 })
        .limit(FEATURED_JOBS_LIMIT)
        .toArray(),
    ])

    const countBySource = new Map(sourceCounts.map((entry) => [entry._id, entry.count]))
    const bySource = JobSourceIdSchema.options.map((sourceId) => ({
      sourceId,
      count: countBySource.get(sourceId) ?? 0,
    }))

    const summary: PublicJobsSummary = {
      totalJobs,
      bySource,
      featuredJobs: featured.map((job) => ({
        _id: String(job._id),
        title: job.title,
        company: job.company,
        location: job.location,
        sourceId: job.sourceId,
        postedAt: job.postedAt,
        discoveredAt: job.discoveredAt,
      })),
    }

    return c.json(summary)
  })

  return publicRoutes
}
