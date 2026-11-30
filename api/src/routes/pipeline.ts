import { Hono } from 'hono'
import { ObjectId, type Db } from 'mongodb'
import type { Profile } from '@job-hunter/shared'
import { PipelineIngestRequestSchema, PipelineRunRequestSchema } from '@job-hunter/shared'
import { createRequireAuthOrApiToken, type AuthVariables } from '../middleware/auth.js'
import { runPipeline, type PipelineDeps } from '../pipeline/pipelineService.js'
import type { JobRequirementsExtractor } from '../scoring/types.js'
import type { MaterialsGenerator } from '../materials/types.js'

// Getters (not captured values) so credentials saved at runtime via the admin settings
// page take effect without a redeploy — mirrors the other AI-backed routes.
export interface PipelineRouteDeps {
  getExtractor: () => JobRequirementsExtractor | null
  getMaterialsGenerator: () => MaterialsGenerator | null
}

function resolveDeps(deps: PipelineRouteDeps): PipelineDeps {
  return {
    requirementsExtractor: deps.getExtractor(),
    materialsGenerator: deps.getMaterialsGenerator(),
  }
}

// The PRIVATE, ChatGPT-driven sync pipeline — entirely separate from the shared
// discovery feed. The external scheduler authenticates as the user (JWT) and POSTs the
// jobs it found; the server ingests them into the user's private store, filters, scores
// (§5), and prepares the qualified ones. Nothing is ever submitted here.
export function createPipelineRoutes(db: Db, jwtSecret: string, deps: PipelineRouteDeps) {
  const pipelineRoutes = new Hono<{ Variables: AuthVariables }>()
  // Accept a login JWT or a long-lived developer token (the ChatGPT scheduler uses the latter).
  pipelineRoutes.use('*', createRequireAuthOrApiToken(db, jwtSecret))

  async function loadProfile(profileId: string): Promise<Profile | null> {
    return (await db.collection('profiles').findOne({ _id: new ObjectId(profileId) })) as Profile | null
  }

  // Ingest externally-discovered jobs (from ChatGPT), then filter → score → prepare.
  pipelineRoutes.post('/ingest', async (c) => {
    const profile = await loadProfile(c.get('profileId'))
    if (!profile) return c.json({ error: 'profile not found' }, 404)

    const body = await c.req.json().catch(() => null)
    const parsed = PipelineIngestRequestSchema.safeParse(body)
    if (!parsed.success) {
      return c.json({ error: 'invalid request', details: parsed.error.flatten() }, 400)
    }

    const result = await runPipeline(db, profile, c.get('profileId'), resolveDeps(deps), {
      ingest: parsed.data.jobs,
      dailyTarget: parsed.data.dailyTarget,
      generateMaterials: parsed.data.generateMaterials,
    })
    return c.json(result)
  })

  // Re-run filter → score → prepare over the jobs already in the private store
  // (no new ingest) — handy for re-scoring after a profile change.
  pipelineRoutes.post('/run', async (c) => {
    const profile = await loadProfile(c.get('profileId'))
    if (!profile) return c.json({ error: 'profile not found' }, 404)

    const body = await c.req.json().catch(() => ({}))
    const parsed = PipelineRunRequestSchema.safeParse(body ?? {})
    const opts = parsed.success ? parsed.data : {}

    const result = await runPipeline(db, profile, c.get('profileId'), resolveDeps(deps), {
      dailyTarget: opts.dailyTarget,
      generateMaterials: opts.generateMaterials,
    })
    return c.json(result)
  })

  return pipelineRoutes
}
