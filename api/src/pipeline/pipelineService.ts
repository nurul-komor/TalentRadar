import { ObjectId, type Db } from 'mongodb'
import type { ExternalJobIngest, JobRequirements, Profile, UserJob } from '@job-hunter/shared'
import { isWithinBudget, recordUsage } from '../scoring/aiUsageService.js'
import { computeScore } from '../scoring/scoreCalculator.js'
import { createApplication } from '../applications/applicationsService.js'
import { generateMaterials } from '../materials/materialsService.js'
import { USER_JOB_SOURCE_ID } from '../jobs/resolveJobForApply.js'
import { ConflictError } from '../lib/errors.js'
import { notifyPipelineSync } from '../notifications/pipelineSyncEmail.js'
import type { JobRequirementsExtractor } from '../scoring/types.js'
import type { MaterialsGenerator } from '../materials/types.js'

// The default daily shortlist cap (§13). A ceiling on how many jobs the pipeline
// prepares per run — NEVER a reason to lower the qualified bar.
export const DEFAULT_DAILY_TARGET = 10

export interface PipelineDeps {
  requirementsExtractor: JobRequirementsExtractor | null
  materialsGenerator: MaterialsGenerator | null
}

export interface PipelineOptions {
  // External jobs to ingest first (from the ChatGPT scheduler). Omit to only
  // score/prepare jobs already in the user's private store.
  ingest?: ExternalJobIngest[]
  dailyTarget?: number
  // Auto-generate a tailored CV for each shortlisted job. Default FALSE: the automated
  // pipeline creates the application (ready for review) but does NOT generate documents —
  // the user generates the CV manually from the dashboard when they approve.
  generateMaterials?: boolean
}

export type PrepareStatus = 'generated' | 'deferred' | 'exists' | 'error'

export interface PreparedJob {
  jobId: string
  userJobId: string
  title: string
  company: string
  score: number | null
  classification: string | null
  status: PrepareStatus
  reason: string | null
}

export interface PipelineResult {
  startedAt: string
  finishedAt: string
  ingested: number
  duplicatesSkipped: number
  scored: number
  scoreDeferred: number
  qualifiedFound: number
  filteredOut: number
  prepared: PreparedJob[]
  preparedCount: number
  deferredCount: number
  errors: Array<{ stage: string; jobId?: string; message: string }>
}

function normalizeUrl(url: string | null | undefined): string | null {
  if (!url) return null
  return url.trim().replace(/[?#].*$/, '').replace(/\/+$/, '').toLowerCase()
}

function dedupeKey(company: string, title: string): string {
  return `${company.trim().toLowerCase()}::${title.trim().toLowerCase()}`
}

function toScoreableJob(job: UserJob, requirements: JobRequirements) {
  return {
    sourceId: USER_JOB_SOURCE_ID,
    title: job.title,
    company: job.company,
    rawDescription: job.description,
    location: job.location,
    salaryMin: job.salaryMin,
    salaryMax: job.salaryMax,
    extractedRequirements: requirements,
    govtDetails: null,
  }
}

// Ingest externally-discovered jobs into the caller's PRIVATE store, de-duplicating
// against what they already have (by normalized URL, else company+title). Returns the
// count ingested and the count skipped as duplicates.
async function ingestJobs(
  db: Db,
  profileId: string,
  jobs: ExternalJobIngest[]
): Promise<{ ingested: number; duplicatesSkipped: number; insertedIds: string[] }> {
  const collection = db.collection<UserJob>('userJobs')
  const existing = await collection.find({ profileId }).toArray()
  const seenUrls = new Set(existing.map((j) => normalizeUrl(j.url)).filter(Boolean) as string[])
  const seenKeys = new Set(existing.map((j) => dedupeKey(j.company, j.title)))

  let ingested = 0
  let duplicatesSkipped = 0
  const insertedIds: string[] = []
  const now = new Date().toISOString()

  for (const job of jobs) {
    const url = normalizeUrl(job.url)
    const key = dedupeKey(job.company, job.title)
    if ((url && seenUrls.has(url)) || seenKeys.has(key)) {
      duplicatesSkipped += 1
      continue
    }
    const doc: UserJob = {
      profileId,
      title: job.title,
      company: job.company,
      description: job.description ?? '',
      location: job.location ?? null,
      salaryMin: job.salaryMin ?? null,
      salaryMax: job.salaryMax ?? null,
      url: job.url ?? null,
      visibility: 'private',
      source: job.source ?? 'chatgpt',
      discoveredAt: job.postedAt ?? now,
      createdAt: now,
      updatedAt: now,
    }
    const res = await collection.insertOne(doc)
    insertedIds.push(String(res.insertedId))
    if (url) seenUrls.add(url)
    seenKeys.add(key)
    ingested += 1
  }

  return { ingested, duplicatesSkipped, insertedIds }
}

// Score every private job that lacks a current §5 score (or whose description changed),
// writing score/classification/eligibility/explanation onto the userJob. Extraction is
// budget-gated like the global scorer.
async function scorePrivateJobs(
  db: Db,
  profile: Profile,
  profileId: string,
  extractor: JobRequirementsExtractor | null,
  errors: PipelineResult['errors']
): Promise<{ scored: number; scoreDeferred: number }> {
  const collection = db.collection<UserJob>('userJobs')
  // Untyped handle for updates filtered by ObjectId `_id` (the shared schema types `_id`
  // as a string), matching the pattern used elsewhere in userJobsService.
  const rawCollection = db.collection('userJobs')
  const jobs = await collection.find({ profileId }).toArray()
  let scored = 0
  let scoreDeferred = 0

  for (const job of jobs) {
    const id = String(job._id)
    // Always recompute the §5 score (cheap, deterministic); re-extract requirements
    // via the LLM only when they're missing (budget-gated).
    try {
      let requirements = job.extractedRequirements ?? null
      if (!requirements) {
        if (!extractor) {
          scoreDeferred += 1
          continue
        }
        if (!(await isWithinBudget(db))) {
          scoreDeferred += 1
          continue
        }
        const extraction = await extractor({
          title: job.title,
          company: job.company,
          rawDescription: job.description,
        })
        requirements = extraction.requirements
        await recordUsage(db, extraction.usage, extraction.model)
        await rawCollection.updateOne(
          { _id: new ObjectId(id), profileId },
          { $set: { extractedRequirements: requirements, extractedAt: new Date().toISOString() } }
        )
      }

      const result = computeScore(requirements, toScoreableJob(job, requirements), profile)
      await rawCollection.updateOne(
        { _id: new ObjectId(id), profileId },
        {
          $set: {
            score: result.score,
            scoreBreakdown: result.breakdown,
            classification: result.classification,
            eligible: result.eligible,
            disqualifiers: result.disqualifiers,
            scoreExplanation: result.explanation,
            scoredAt: new Date().toISOString(),
          },
        }
      )
      scored += 1
    } catch (reason) {
      errors.push({ stage: 'scoring', jobId: `${USER_JOB_SOURCE_ID}:${id}`, message: reason instanceof Error ? reason.message : String(reason) })
    }
  }

  return { scored, scoreDeferred }
}

// The private, ChatGPT-driven pipeline for ONE candidate. Ingests externally-found
// jobs into the caller's private store, filters + scores them (§5), and prepares
// (application + tailored CV/cover letter) the qualified ones up to the daily target.
// It NEVER submits and NEVER touches the shared discovery feed — prepared jobs land in
// the approval dashboard / tracker for an explicit human decision.
export async function runPipeline(
  db: Db,
  profile: Profile,
  profileId: string,
  deps: PipelineDeps,
  options: PipelineOptions = {}
): Promise<PipelineResult> {
  const startedAt = new Date().toISOString()
  const dailyTarget = options.dailyTarget ?? DEFAULT_DAILY_TARGET
  // Default OFF — the automated flow prepares the application for review but doesn't
  // auto-generate the CV; the user generates it by hand on approval.
  const wantMaterials = options.generateMaterials ?? false
  const errors: PipelineResult['errors'] = []

  // --- Ingest (find, done externally by ChatGPT) ---
  let ingested = 0
  let duplicatesSkipped = 0
  let insertedIds: string[] = []
  if (options.ingest && options.ingest.length > 0) {
    const r = await ingestJobs(db, profileId, options.ingest)
    ingested = r.ingested
    duplicatesSkipped = r.duplicatesSkipped
    insertedIds = r.insertedIds
  }

  // --- Filter + Score ---
  const { scored, scoreDeferred } = await scorePrivateJobs(
    db,
    profile,
    profileId,
    deps.requirementsExtractor,
    errors
  )

  // --- Shortlist --- classification High/Good already folds in the §5 tier and the
  // hard-eligibility/relevance/quality filter. Exclude jobs already prepared.
  const collection = db.collection<UserJob>('userJobs')
  const scoredJobs = await collection
    .find({ profileId, score: { $ne: null } })
    .sort({ score: -1 })
    .toArray()
  const qualified = scoredJobs.filter(
    (j) => j.classification === 'high' || j.classification === 'good'
  )
  const filteredOut = scoredJobs.length - qualified.length

  const existingApps = await db
    .collection('applications')
    .find({ profileId }, { projection: { jobId: 1 } })
    .toArray()
  const alreadyPrepared = new Set(existingApps.map((a) => String(a.jobId)))

  const shortlist = qualified
    .filter((j) => !alreadyPrepared.has(`${USER_JOB_SOURCE_ID}:${String(j._id)}`))
    .slice(0, dailyTarget)

  // --- Prepare --- application + materials.
  const prepared: PreparedJob[] = []
  let budgetExhausted = false

  for (const job of shortlist) {
    const userJobId = String(job._id)
    const key = { sourceId: USER_JOB_SOURCE_ID, sourceJobId: userJobId }
    const id = `${USER_JOB_SOURCE_ID}:${userJobId}`
    const base: Omit<PreparedJob, 'status' | 'reason'> = {
      jobId: id,
      userJobId,
      title: job.title,
      company: job.company,
      score: job.score ?? null,
      classification: job.classification ?? null,
    }

    try {
      await createApplication(db, key, profileId)
    } catch (reason) {
      if (reason instanceof ConflictError) {
        prepared.push({ ...base, status: 'exists', reason: 'application already exists' })
        continue
      }
      prepared.push({ ...base, status: 'error', reason: reason instanceof Error ? reason.message : String(reason) })
      errors.push({ stage: 'prepare', jobId: id, message: reason instanceof Error ? reason.message : String(reason) })
      continue
    }

    if (!wantMaterials || !deps.materialsGenerator) {
      prepared.push({ ...base, status: 'deferred', reason: wantMaterials ? 'AI not configured' : 'materials deferred by request' })
      continue
    }
    if (budgetExhausted) {
      prepared.push({ ...base, status: 'deferred', reason: 'AI budget exceeded' })
      continue
    }

    try {
      const result = await generateMaterials(
        db,
        key,
        profile,
        profileId,
        deps.materialsGenerator,
        deps.requirementsExtractor,
        // Automated pipeline = CV only (no cover letter), per the ChatGPT-sync flow.
        true
      )
      if (result.status === 'deferred') {
        budgetExhausted = true
        prepared.push({ ...base, status: 'deferred', reason: result.reason })
        continue
      }
      if (result.materials) {
        await db
          .collection('applications')
          .updateOne(
            { jobId: id, profileId },
            { $set: { materialsVersion: result.materials.version, updatedAt: new Date().toISOString() } }
          )
      }
      prepared.push({ ...base, status: 'generated', reason: null })
    } catch (reason) {
      prepared.push({ ...base, status: 'error', reason: reason instanceof Error ? reason.message : String(reason) })
      errors.push({ stage: 'materials', jobId: id, message: reason instanceof Error ? reason.message : String(reason) })
    }
  }

  const finishedAt = new Date().toISOString()
  const result: PipelineResult = {
    startedAt,
    finishedAt,
    ingested,
    duplicatesSkipped,
    scored,
    scoreDeferred,
    qualifiedFound: qualified.length,
    filteredOut,
    prepared,
    preparedCount: prepared.filter((p) => p.status === 'generated').length,
    deferredCount: prepared.filter((p) => p.status === 'deferred').length,
    errors,
  }

  // Record a run log for observability (§15). Best-effort — logging never fails the run.
  try {
    await db.collection('pipelineRuns').insertOne({
      profileId,
      startedAt,
      finishedAt,
      dailyTarget,
      generateMaterials: wantMaterials,
      summary: {
        ingested,
        duplicatesSkipped,
        scored,
        scoreDeferred,
        qualifiedFound: result.qualifiedFound,
        filteredOut: result.filteredOut,
        shortlisted: shortlist.length,
        preparedCount: result.preparedCount,
        deferredCount: result.deferredCount,
        errors: result.errors.length,
      },
      prepared: result.prepared,
      createdAt: finishedAt,
    })
  } catch {
    // ignore
  }

  // Best-effort "new jobs synced" email to the candidate when the ChatGPT sync brought in
  // new jobs — a short digest (title, skills, location, salary, Tech Hunter link) of the
  // jobs just ingested. Never fails the pipeline; honors Resend config + MAIL_DRY_RUN.
  if (ingested > 0 && profile.email && insertedIds.length > 0) {
    try {
      const ingestedDocs = (await db
        .collection('userJobs')
        .find({ profileId, _id: { $in: insertedIds.map((id) => new ObjectId(id)) } })
        .toArray()) as unknown as Array<UserJob & { _id: ObjectId }>
      const digest = ingestedDocs
        .sort((a, b) => (b.score ?? 0) - (a.score ?? 0))
        .map((j) => ({
          id: String(j._id),
          title: j.title,
          company: j.company,
          skills: (j.extractedRequirements?.requiredSkills ?? []).slice(0, 10),
          location: j.location,
          salary: formatSalary(j.salaryMin, j.salaryMax),
          score: j.score ?? null,
          classification: j.classification ?? null,
        }))
      await notifyPipelineSync(profile.email, {
        ingested,
        qualifiedFound: result.qualifiedFound,
        preparedCount: result.preparedCount,
        jobs: digest,
      })
    } catch {
      // ignore — notification must never break the sync
    }
  }

  return result
}

// USD salary range → short display string, or null when undisclosed.
function formatSalary(min: number | null, max: number | null): string | null {
  if (min != null && max != null) return `$${min.toLocaleString()} – $${max.toLocaleString()}`
  if (min != null) return `From $${min.toLocaleString()}`
  if (max != null) return `Up to $${max.toLocaleString()}`
  return null
}
