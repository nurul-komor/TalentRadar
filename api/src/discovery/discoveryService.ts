import type { Db } from 'mongodb'
import type { Job } from '@job-hunter/shared'
import { normalizeUrl } from './normalizeUrl.js'
import { repairMojibake } from './textEncoding.js'
import { notifyNewJobs } from '../notifications/newJobsEmail.js'
import type { JobSource, RawJobPosting } from './types.js'

const DEDUPE_WINDOW_DAYS = 60

export interface DiscoveryResult {
  discovered: number
  duplicates: number
  errors: Array<{ sourceId: string; message: string }>
}

export async function ensureJobIndexes(db: Db): Promise<void> {
  const jobs = db.collection<Job>('jobs')
  await jobs.createIndex({ sourceId: 1, sourceJobId: 1 }, { unique: true })
  await jobs.createIndex({ normalizedUrl: 1 }, { unique: true })
  // The public /jobs feed sorts newest-first by `discoveredAt` on every load. Without
  // this index Mongo does a full-collection in-memory sort (the dominant cost of the
  // feed request); the descending index lets the sort+limit read straight off the index.
  await jobs.createIndex({ discoveredAt: -1 })
  // Common feed facets filter by status / sourceId before that same sort. These
  // compound indexes keep the filtered-and-sorted path index-backed too.
  await jobs.createIndex({ status: 1, discoveredAt: -1 })
  await jobs.createIndex({ sourceId: 1, discoveredAt: -1 })
}

async function isDuplicate(
  db: Db,
  posting: RawJobPosting,
  normalizedUrl: string
): Promise<boolean> {
  const jobs = db.collection('jobs')

  const bySourceId = await jobs.findOne({
    sourceId: posting.sourceId,
    sourceJobId: posting.sourceJobId,
  })
  if (bySourceId) return true

  const byUrl = await jobs.findOne({ normalizedUrl })
  if (byUrl) return true

  const cutoff = new Date(Date.now() - DEDUPE_WINDOW_DAYS * 24 * 60 * 60 * 1000).toISOString()
  const byCompanyTitle = await jobs.findOne({
    company: posting.company,
    title: posting.title,
    discoveredAt: { $gte: cutoff },
  })
  return byCompanyTitle !== null
}

interface SourceRunTotals {
  discovered: number
  duplicates: number
  errors: DiscoveryResult['errors']
}

// Some upstream feeds serve UTF-8 text that was mangled to Latin-1 before it
// reached us; repair the user-facing text fields so every source lands clean
// text in the DB. Done before dedupe so the company/title heuristic compares
// repaired text against repaired rows.
function repairPostingText(posting: RawJobPosting): RawJobPosting {
  return {
    ...posting,
    title: repairMojibake(posting.title),
    company: repairMojibake(posting.company),
    rawDescription: repairMojibake(posting.rawDescription),
    location: posting.location === null ? null : repairMojibake(posting.location),
  }
}

async function persistPosting(db: Db, rawPosting: RawJobPosting): Promise<'discovered' | 'duplicate'> {
  const posting = repairPostingText(rawPosting)
  const normalizedPostingUrl = normalizeUrl(posting.url)
  const duplicate = await isDuplicate(db, posting, normalizedPostingUrl)
  if (duplicate) return 'duplicate'

  const now = new Date().toISOString()
  await db.collection<Job>('jobs').insertOne({
    sourceId: posting.sourceId,
    sourceJobId: posting.sourceJobId,
    normalizedUrl: normalizedPostingUrl,
    title: posting.title,
    company: posting.company,
    rawDescription: posting.rawDescription,
    location: posting.location,
    salaryMin: posting.salaryMin,
    salaryMax: posting.salaryMax,
    postedAt: posting.postedAt,
    status: 'verified',
    discoveredAt: now,
    updatedAt: now,
    verifiedAt: now,
    verificationEvidence: 'auto-verified on discovery',
    contentHash: null,
    extractedRequirements: null,
    extractedAt: null,
    score: null,
    scoreBreakdown: null,
    scoredAt: null,
    govtDetails: posting.govtDetails ?? null,
  })
  return 'discovered'
}

async function runSource(db: Db, source: JobSource): Promise<SourceRunTotals> {
  const totals: SourceRunTotals = { discovered: 0, duplicates: 0, errors: [] }

  let postings: RawJobPosting[]
  try {
    postings = await source.fetchJobs()
  } catch (reason) {
    const message = reason instanceof Error ? reason.message : String(reason)
    totals.errors.push({ sourceId: source.id, message })
    return totals
  }

  for (const posting of postings) {
    try {
      const outcome = await persistPosting(db, posting)
      if (outcome === 'duplicate') totals.duplicates += 1
      else totals.discovered += 1
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason)
      totals.errors.push({ sourceId: posting.sourceId, message })
    }
  }

  return totals
}

export async function runDiscovery(db: Db, sources: JobSource[]): Promise<DiscoveryResult> {
  // Each source persists its own postings as soon as it resolves, rather than
  // waiting on every source via Promise.allSettled before writing anything —
  // one slow source (e.g. a rate-limited upstream API) would otherwise hold
  // up jobs from every other, fast source for the length of the whole run.
  const sourceTotals = await Promise.all(sources.map((source) => runSource(db, source)))

  const result = sourceTotals.reduce<DiscoveryResult>(
    (acc, totals) => ({
      discovered: acc.discovered + totals.discovered,
      duplicates: acc.duplicates + totals.duplicates,
      errors: [...acc.errors, ...totals.errors],
    }),
    { discovered: 0, duplicates: 0, errors: [] }
  )

  // Best-effort "new jobs just added" email to all users — throttled to once per calendar day and
  // fully self-contained (reads config from env, never throws), so it covers both the manual
  // /discovery/run and the cron /cron/discovery paths without touching either handler or blocking
  // the sync. No-ops when no new jobs landed or Resend isn't configured.
  await notifyNewJobs(db, result.discovered)

  return result
}
