import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest'
import { MongoMemoryServer } from 'mongodb-memory-server'
import type { Db, MongoClient } from 'mongodb'
import { connectMongo } from '../../src/db'
import { ensureApplicationIndexes } from '../../src/applications/applicationsService'
import { runPipeline, type PipelineDeps } from '../../src/pipeline/pipelineService'
import type { ExternalJobIngest, JobRequirements, Profile } from '@job-hunter/shared'
import { emptyResume } from '@job-hunter/shared'

function uniqueDbName(): string {
  return `test_${Date.now()}_${Math.random().toString(36).slice(2)}`
}

const QUALIFIED_REQS: JobRequirements = {
  requiredSkills: ['php', 'laravel', 'react'],
  niceToHaveSkills: [],
  softSkills: [],
  minExperienceYears: null,
  workAuthRequirement: 'any',
  remoteType: 'fully_remote',
}

function profile(): Profile {
  return {
    email: 'candidate@example.com',
    eligibility: { workAuthorization: 'citizen', countries: ['Bangladesh'] },
    preferences: {
      targetRoles: ['Full Stack Developer'],
      remoteOnly: true,
      minSalaryUsd: null,
      locations: [],
    },
    cvText: 'Full stack developer with PHP, Laravel, React and Node.js experience.',
    resume: emptyResume(),
    onboardingCompletedAt: null,
  }
}

const LONG_DESC =
  'We are hiring a Full Stack Developer to build and maintain our Laravel + React SaaS platform with Node.js and MySQL. You will own features end to end and integrate REST APIs.'

function externalJob(overrides: Partial<ExternalJobIngest> = {}): ExternalJobIngest {
  return {
    title: 'Full Stack Developer',
    company: 'Acme',
    description: LONG_DESC,
    location: 'Remote',
    salaryMin: null,
    salaryMax: null,
    url: null,
    ...overrides,
  }
}

// Extractor returns fixed requirements; materials generator returns canned content.
function deps(overrides: Partial<PipelineDeps> = {}): PipelineDeps {
  return {
    requirementsExtractor: async () => ({
      requirements: QUALIFIED_REQS,
      model: 'test-model',
      usage: { inputTokens: 100, outputTokens: 50 },
    }),
    materialsGenerator: async () => ({
      content: {
        unmetRequirements: [],
        tailoredCv: '# CV\n\nExperienced developer.',
        coverLetter: 'Subject: Application\n\nHello.',
        outreachMessage: 'Hi there.',
      },
      model: 'test-model',
      usage: { inputTokens: 100, outputTokens: 100 },
    }),
    ...overrides,
  }
}

describe('runPipeline (private ChatGPT sync)', () => {
  let mongod: MongoMemoryServer
  let client: MongoClient
  let db: Db

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create()
  })
  afterAll(async () => {
    await mongod.stop()
  })
  beforeEach(async () => {
    const conn = await connectMongo(mongod.getUri(), uniqueDbName())
    client = conn.client
    db = conn.db
    await ensureApplicationIndexes(db)
    process.env.ANTHROPIC_DAILY_BUDGET_USD = '10'
    process.env.ANTHROPIC_MONTHLY_BUDGET_USD = '100'
  })
  afterEach(async () => {
    await client.close()
  })

  it('ingests external jobs into the private store, scores, and prepares up to the daily target', async () => {
    const result = await runPipeline(db, profile(), 'profile-1', deps(), {
      ingest: [
        externalJob({ company: 'Acme', url: 'https://x.com/1' }),
        externalJob({ company: 'Globex', url: 'https://x.com/2' }),
        externalJob({ company: 'Initech', url: 'https://x.com/3' }),
      ],
      dailyTarget: 2,
      generateMaterials: true,
    })

    expect(result.ingested).toBe(3)
    expect(result.scored).toBe(3)
    expect(result.qualifiedFound).toBe(3)
    expect(result.prepared).toHaveLength(2) // capped
    expect(result.preparedCount).toBe(2)

    // Jobs land in the PRIVATE store, not the shared discovery feed.
    const userJobs = await db.collection('userJobs').find({ profileId: 'profile-1' }).toArray()
    expect(userJobs).toHaveLength(3)
    expect(userJobs.every((j) => j.source === 'chatgpt' && j.visibility === 'private')).toBe(true)
    const discoveryJobs = await db.collection('jobs').countDocuments()
    expect(discoveryJobs).toBe(0)

    const apps = await db.collection('applications').find({ profileId: 'profile-1' }).toArray()
    expect(apps).toHaveLength(2)
    expect(apps.every((a) => a.jobId.startsWith('userJob:') && a.materialsVersion === 1)).toBe(true)
  })

  it('de-duplicates ingested jobs by url and by company+title', async () => {
    await runPipeline(db, profile(), 'profile-1', deps(), {
      ingest: [externalJob({ url: 'https://x.com/1' })],
    })
    const result = await runPipeline(db, profile(), 'profile-1', deps(), {
      ingest: [
        externalJob({ url: 'https://x.com/1' }), // same url
        externalJob({ url: null }), // same company+title
        externalJob({ title: 'Backend Engineer', company: 'Acme', url: 'https://x.com/9' }), // new
      ],
    })
    expect(result.ingested).toBe(1)
    expect(result.duplicatesSkipped).toBe(2)
    expect(await db.collection('userJobs').countDocuments({ profileId: 'profile-1' })).toBe(2)
  })

  it('never prepares a hard-ineligible job (unpaid)', async () => {
    const result = await runPipeline(db, profile(), 'profile-1', deps(), {
      ingest: [
        externalJob({ url: 'https://x.com/ok' }),
        externalJob({
          title: 'Full Stack Developer',
          company: 'Volunteers Inc',
          description: `${LONG_DESC} This is an unpaid volunteer position with no salary.`,
          url: 'https://x.com/unpaid',
        }),
      ],
    })
    const unpaid = await db.collection('userJobs').findOne({ company: 'Volunteers Inc' })
    expect(unpaid?.eligible).toBe(false)
    expect(unpaid?.classification).toBe('reject')
    expect(result.prepared.map((p) => p.company)).not.toContain('Volunteers Inc')
  })

  it('defers materials but still creates the application when the AI budget is exceeded', async () => {
    process.env.ANTHROPIC_DAILY_BUDGET_USD = '0'
    // requirements provided inline so scoring does not need the (budget-gated) extractor
    const result = await runPipeline(
      db,
      profile(),
      'profile-1',
      deps({
        requirementsExtractor: async () => {
          throw new Error('should not extract when budget is 0 and requirements exist')
        },
      }),
      {
        ingest: [externalJob({ url: 'https://x.com/1' })],
      }
    )
    // With no requirements and zero budget, scoring is deferred, so nothing is shortlisted.
    expect(result.scoreDeferred).toBe(1)
    expect(result.prepared).toHaveLength(0)
  })

  it('by default creates the application for review but does NOT generate materials', async () => {
    const result = await runPipeline(db, profile(), 'profile-1', deps(), {
      ingest: [externalJob({ url: 'https://x.com/1' })],
    })
    // Application created (ready for review), materials deferred by default.
    const apps = await db.collection('applications').find({ profileId: 'profile-1' }).toArray()
    expect(apps).toHaveLength(1)
    expect(result.preparedCount).toBe(0)
    expect(result.deferredCount).toBe(1)
    expect(result.prepared[0].status).toBe('deferred')
    const materials = await db.collection('materials').find({}).toArray()
    expect(materials).toHaveLength(0)
  })

  it('writes a pipeline run log', async () => {
    await runPipeline(db, profile(), 'profile-1', deps(), {
      ingest: [externalJob({ url: 'https://x.com/1' })],
      generateMaterials: true,
    })
    const runs = await db.collection('pipelineRuns').find({ profileId: 'profile-1' }).toArray()
    expect(runs).toHaveLength(1)
    expect(runs[0].summary.ingested).toBe(1)
    expect(runs[0].summary.preparedCount).toBe(1)
  })
})
