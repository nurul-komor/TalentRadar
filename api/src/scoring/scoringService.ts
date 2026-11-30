import { createHash } from 'crypto'
import type { Db } from 'mongodb'
import type { Job, Profile } from '@job-hunter/shared'
import { UNSCORED_JOB_SOURCE_IDS } from '@job-hunter/shared'
import { isWithinBudget, recordUsage } from './aiUsageService.js'
import { computeScore } from './scoreCalculator.js'
import type { JobRequirementsExtractor } from './types'

export interface ScoringResult {
  checked: number
  scored: number
  deferred: number
  errors: Array<{ jobId: string; message: string }>
}

function hashContent(rawDescription: string): string {
  return createHash('sha256').update(rawDescription).digest('hex')
}

export async function runScoring(
  db: Db,
  profile: Profile,
  extractor: JobRequirementsExtractor
): Promise<ScoringResult> {
  const jobs = db.collection<Job>('jobs')
  const verifiedJobs = await jobs
    .find({ status: 'verified', sourceId: { $nin: UNSCORED_JOB_SOURCE_IDS } })
    .toArray()

  let scored = 0
  let deferred = 0
  const errors: ScoringResult['errors'] = []

  for (const job of verifiedJobs) {
    const jobKey = { sourceId: job.sourceId, sourceJobId: job.sourceJobId }

    try {
      const currentHash = hashContent(job.rawDescription)
      const now = new Date().toISOString()

      let requirements = job.extractedRequirements

      if (job.contentHash !== currentHash || !requirements) {
        if (!(await isWithinBudget(db))) {
          if (!requirements) {
            deferred += 1
            continue
          }
          // Budget exceeded but a prior extraction exists — score against the stale extraction.
        } else {
          const extraction = await extractor({
            title: job.title,
            company: job.company,
            rawDescription: job.rawDescription,
          })
          requirements = extraction.requirements
          await recordUsage(db, extraction.usage, extraction.model)
          await jobs.updateOne(jobKey, {
            $set: { contentHash: currentHash, extractedRequirements: requirements, extractedAt: now },
          })
        }
      }

      if (!requirements) {
        deferred += 1
        continue
      }

      const result = computeScore(requirements, { ...job, extractedRequirements: requirements }, profile)
      await jobs.updateOne(jobKey, {
        $set: {
          score: result.score,
          scoreBreakdown: result.breakdown,
          classification: result.classification,
          eligible: result.eligible,
          disqualifiers: result.disqualifiers,
          scoreExplanation: result.explanation,
          scoredAt: now,
        },
      })
      scored += 1
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason)
      errors.push({ jobId: `${job.sourceId}:${job.sourceJobId}`, message })
    }
  }

  return { checked: verifiedJobs.length, scored, deferred, errors }
}
