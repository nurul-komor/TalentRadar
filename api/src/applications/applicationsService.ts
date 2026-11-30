import type { Db } from 'mongodb'
import type { Application } from '@job-hunter/shared'
import { writeAuditLog } from './auditLog.js'
import { resolveJobForApply } from '../jobs/resolveJobForApply.js'
import { ConflictError, NotFoundError } from '../lib/errors.js'

const DUPLICATE_WINDOW_DAYS = 60

export async function ensureApplicationIndexes(db: Db): Promise<void> {
  // Discovered jobs are shared across every user, so an application is owned
  // per-user: uniqueness is (jobId, profileId), NOT jobId alone. A legacy
  // unique index on jobId by itself would let the first user to apply to a
  // shared job lock out everyone else (they'd 403 on read and collide on
  // insert), so drop it before creating the compound one.
  const applications = db.collection('applications')
  // Listing indexes on a never-created collection throws NamespaceNotFound (code 26) on
  // some MongoDB builds; a fresh collection simply has no legacy index to drop.
  let existing: Array<{ name?: string }> = []
  try {
    existing = await applications.indexes()
  } catch (reason) {
    if (!(reason instanceof Error && /ns does not exist|NamespaceNotFound/i.test(reason.message))) {
      throw reason
    }
  }
  if (existing.some((index) => index.name === 'jobId_1')) {
    await applications.dropIndex('jobId_1')
  }
  await applications.createIndex({ jobId: 1, profileId: 1 }, { unique: true })
}

export async function createApplication(
  db: Db,
  jobKey: { sourceId: string; sourceJobId: string },
  actorProfileId: string
): Promise<Application> {
  const jobId = `${jobKey.sourceId}:${jobKey.sourceJobId}`
  const applications = db.collection<Application>('applications')

  const existingForJob = await applications.findOne({ jobId, profileId: actorProfileId })
  if (existingForJob) {
    throw new ConflictError(`an application already exists for job ${jobId}`, jobId)
  }

  const job = await resolveJobForApply(db, jobKey.sourceId, jobKey.sourceJobId, actorProfileId)
  if (!job) {
    throw new NotFoundError(`job not found: ${jobId}`)
  }

  const cutoff = new Date(Date.now() - DUPLICATE_WINDOW_DAYS * 24 * 60 * 60 * 1000).toISOString()
  const existingForCompanyTitle = await applications.findOne({
    profileId: actorProfileId,
    company: job.company,
    title: job.title,
    createdAt: { $gte: cutoff },
  })
  if (existingForCompanyTitle) {
    throw new ConflictError(
      `an application for ${job.company} / ${job.title} already exists within the last ${DUPLICATE_WINDOW_DAYS} days`,
      existingForCompanyTitle.jobId
    )
  }

  const now = new Date().toISOString()
  const application: Application = {
    jobId,
    profileId: actorProfileId,
    company: job.company,
    title: job.title,
    status: 'draft',
    materialsVersion: null,
    requiredAnswers: [],
    createdAt: now,
    updatedAt: now,
  }
  await applications.insertOne(application)
  await writeAuditLog(db, {
    action: 'application_created',
    jobId,
    runNumber: null,
    actorProfileId,
    details: { company: job.company, title: job.title },
  })

  return application
}
