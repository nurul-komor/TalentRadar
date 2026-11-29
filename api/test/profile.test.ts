import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest'
import { Hono } from 'hono'
import { MongoMemoryServer } from 'mongodb-memory-server'
import type { Db, MongoClient } from 'mongodb'
import { emptyResume, type Resume } from '@job-hunter/shared'
import { connectMongo } from '../src/db'
import { createAuthRoutes } from '../src/routes/auth'
import { createProfileRoutes } from '../src/routes/profile'
import type { CvParser } from '../src/profile/cvParser'
import type { ResumeExtractor } from '../src/profile/types'
import type { CvUploader } from '../src/profile/cloudinaryStorage'

const JWT_SECRET = 'test-secret'
const fakeCvParser: CvParser = async () => 'Parsed CV text from the fake extractor.'

const extractedResume: Resume = {
  ...emptyResume(),
  fullName: 'Nurul Komor',
  headline: 'Full-Stack Developer',
}

const fakeResumeExtractor: ResumeExtractor = async () => ({
  resume: extractedResume,
  model: 'claude-haiku-4-5',
  usage: { inputTokens: 10, outputTokens: 5 },
})

interface AuthResponseBody {
  token: string
}

function uniqueDbName(): string {
  return `test_${Date.now()}_${Math.random().toString(36).slice(2)}`
}

async function registerAndGetToken(app: Hono): Promise<string> {
  const res = await app.request('/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'profile-owner@example.com', password: 'password123' }),
  })
  const body = (await res.json()) as AuthResponseBody
  return body.token
}

describe('profile routes', () => {
  let mongod: MongoMemoryServer
  let client: MongoClient
  let db: Db
  let app: Hono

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
    app = new Hono()
    app.route('/auth', createAuthRoutes(db, JWT_SECRET))
    app.route('/profile', createProfileRoutes(db, JWT_SECRET, fakeCvParser))
  })

  afterEach(async () => {
    await client.close()
  })

  it('rejects a request with no token', async () => {
    const res = await app.request('/profile')
    expect(res.status).toBe(401)
  })

  it('returns the caller profile without the password hash', async () => {
    const token = await registerAndGetToken(app)
    const res = await app.request('/profile', {
      headers: { Authorization: `Bearer ${token}` },
    })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { email: string; passwordHash?: string }
    expect(body.email).toBe('profile-owner@example.com')
    expect(body.passwordHash).toBeUndefined()
  })

  it('updates preferences and returns the updated profile', async () => {
    const token = await registerAndGetToken(app)
    const res = await app.request('/profile', {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        preferences: {
          targetRoles: ['Software Engineer'],
          remoteOnly: true,
          minSalaryUsd: 80000,
          locations: ['Remote'],
        },
      }),
    })
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      preferences: { targetRoles: string[]; minSalaryUsd: number | null }
    }
    expect(body.preferences.targetRoles).toEqual(['Software Engineer'])
    expect(body.preferences.minSalaryUsd).toBe(80000)
  })

  it('rejects an invalid update payload', async () => {
    const token = await registerAndGetToken(app)
    const res = await app.request('/profile', {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ preferences: { minSalaryUsd: -5 } }),
    })
    expect(res.status).toBe(400)
  })

  it('sets and normalizes a username to the lowercase slug', async () => {
    const token = await registerAndGetToken(app)
    const res = await app.request('/profile', {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'Jane-DOE' }),
    })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { username: string }
    expect(body.username).toBe('jane-doe')
  })

  it('rejects an invalid username', async () => {
    const token = await registerAndGetToken(app)
    const res = await app.request('/profile', {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'ab' }),
    })
    expect(res.status).toBe(400)
  })

  it('rejects a reserved username with 409', async () => {
    const token = await registerAndGetToken(app)
    const res = await app.request('/profile', {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin' }),
    })
    expect(res.status).toBe(409)
  })

  it('rejects a username already taken by another profile with 409', async () => {
    const owner = await registerAndGetToken(app)
    await app.request('/profile', {
      method: 'PUT',
      headers: { Authorization: `Bearer ${owner}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'taken-handle' }),
    })

    // A second account registers and tries to claim the same handle.
    const otherRes = await app.request('/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'second-owner@example.com', password: 'password123' }),
    })
    const { token: other } = (await otherRes.json()) as AuthResponseBody
    const res = await app.request('/profile', {
      method: 'PUT',
      headers: { Authorization: `Bearer ${other}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'TAKEN-HANDLE' }),
    })
    expect(res.status).toBe(409)
  })

  it('lets a profile keep its own username on a subsequent save', async () => {
    const token = await registerAndGetToken(app)
    const first = await app.request('/profile', {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'keeper' }),
    })
    expect(first.status).toBe(200)
    const again = await app.request('/profile', {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'keeper' }),
    })
    expect(again.status).toBe(200)
  })

  it('rejects a CV upload with no token', async () => {
    const res = await app.request('/profile/cv', { method: 'POST' })
    expect(res.status).toBe(401)
  })

  it('parses an uploaded CV and stores the extracted text on the profile', async () => {
    const token = await registerAndGetToken(app)
    const file = new File([Buffer.from('fake pdf bytes')], 'resume.pdf', {
      type: 'application/pdf',
    })
    const formData = new FormData()
    formData.append('file', file)

    const res = await app.request('/profile/cv', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: formData,
    })

    expect(res.status).toBe(200)
    const body = (await res.json()) as { cvText: string }
    expect(body.cvText).toBe('Parsed CV text from the fake extractor.')
  })

  it('rejects an unsupported file type', async () => {
    const token = await registerAndGetToken(app)
    const file = new File([Buffer.from('not a cv')], 'resume.png', { type: 'image/png' })
    const formData = new FormData()
    formData.append('file', file)

    const res = await app.request('/profile/cv', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: formData,
    })

    expect(res.status).toBe(400)
  })

  it('rejects a file over the 10 MB size limit', async () => {
    const token = await registerAndGetToken(app)
    const oversizedBytes = new Uint8Array(10 * 1024 * 1024 + 1)
    const file = new File([oversizedBytes], 'resume.pdf', { type: 'application/pdf' })
    const formData = new FormData()
    formData.append('file', file)

    const res = await app.request('/profile/cv', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: formData,
    })

    expect(res.status).toBe(400)
  })

  it('rejects a CV export request with no token', async () => {
    const res = await app.request('/profile/cv/export')
    expect(res.status).toBe(401)
  })

  it('exports the caller profile as a PDF', async () => {
    const token = await registerAndGetToken(app)
    const res = await app.request('/profile/cv/export', {
      headers: { Authorization: `Bearer ${token}` },
    })

    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('application/pdf')
    const buffer = Buffer.from(await res.arrayBuffer())
    expect(buffer.subarray(0, 4).toString()).toBe('%PDF')
  })
})

describe('profile routes with resume extraction', () => {
  let mongod: MongoMemoryServer
  let client: MongoClient
  let db: Db
  let app: Hono
  let originalDailyBudget: string | undefined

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
    app = new Hono()
    app.route('/auth', createAuthRoutes(db, JWT_SECRET))
    app.route('/profile', createProfileRoutes(db, JWT_SECRET, fakeCvParser, () => fakeResumeExtractor))
    originalDailyBudget = process.env.ANTHROPIC_DAILY_BUDGET_USD
  })

  afterEach(async () => {
    await client.close()
    // Assigning `undefined` to process.env.X stringifies it to "undefined" rather than
    // unsetting it — delete when there was no original value, or the next test reads
    // Number.parseFloat("undefined") === NaN and every budget check wrongly fails.
    if (originalDailyBudget === undefined) {
      delete process.env.ANTHROPIC_DAILY_BUDGET_USD
    } else {
      process.env.ANTHROPIC_DAILY_BUDGET_USD = originalDailyBudget
    }
  })

  async function uploadCv(token: string) {
    const file = new File([Buffer.from('fake pdf bytes')], 'resume.pdf', { type: 'application/pdf' })
    const formData = new FormData()
    formData.append('file', file)
    return app.request('/profile/cv', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: formData,
    })
  }

  it('auto-fills an empty structured resume from the extracted CV', async () => {
    const token = await registerAndGetToken(app)
    const res = await uploadCv(token)

    expect(res.status).toBe(200)
    const body = (await res.json()) as { resume: Resume; suggestedResume: Resume | null }
    expect(body.resume.fullName).toBe('Nurul Komor')
    expect(body.suggestedResume).toBeNull()
  })

  it('suggests the extracted resume instead of overwriting an existing one', async () => {
    const token = await registerAndGetToken(app)
    await app.request('/profile', {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ resume: { ...emptyResume(), fullName: 'Existing Name' } }),
    })

    const res = await uploadCv(token)

    expect(res.status).toBe(200)
    const body = (await res.json()) as { resume: Resume; suggestedResume: Resume | null }
    expect(body.resume.fullName).toBe('Existing Name')
    expect(body.suggestedResume?.fullName).toBe('Nurul Komor')
  })

  it('skips extraction silently when the AI budget is exceeded', async () => {
    process.env.ANTHROPIC_DAILY_BUDGET_USD = '0'
    const token = await registerAndGetToken(app)
    const res = await uploadCv(token)

    expect(res.status).toBe(200)
    const body = (await res.json()) as { cvText: string; resume: Resume; suggestedResume: Resume | null }
    expect(body.cvText).toBe('Parsed CV text from the fake extractor.')
    expect(body.resume).toEqual(emptyResume())
    expect(body.suggestedResume).toBeNull()
  })
})

describe('profile CV upload with file storage', () => {
  let mongod: MongoMemoryServer
  let client: MongoClient
  let db: Db
  let app: Hono

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create()
  })

  afterAll(async () => {
    await mongod.stop()
  })

  async function setup(uploader: CvUploader | null) {
    const conn = await connectMongo(mongod.getUri(), uniqueDbName())
    client = conn.client
    db = conn.db
    app = new Hono()
    app.route('/auth', createAuthRoutes(db, JWT_SECRET))
    app.route('/profile', createProfileRoutes(db, JWT_SECRET, fakeCvParser, () => null, () => uploader))
  }

  afterEach(async () => {
    await client.close()
  })

  async function uploadCv(token: string) {
    const file = new File([Buffer.from('fake pdf bytes')], 'resume.pdf', { type: 'application/pdf' })
    const formData = new FormData()
    formData.append('file', file)
    return app.request('/profile/cv', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: formData,
    })
  }

  it('stores the uploaded file URL on the profile when an uploader is configured', async () => {
    const uploads: Array<{ name: string; mimeType: string }> = []
    const fakeUploader: CvUploader = async (_buffer, mimeType, filename) => {
      uploads.push({ name: filename, mimeType })
      return { url: 'https://res.cloudinary.com/demo/raw/upload/cv.pdf', publicId: 'job-hunter/cv/cv_abc' }
    }
    await setup(fakeUploader)
    const token = await registerAndGetToken(app)

    const res = await uploadCv(token)

    expect(res.status).toBe(200)
    const body = (await res.json()) as { cvFileUrl: string; cvFilePublicId: string }
    expect(body.cvFileUrl).toBe('https://res.cloudinary.com/demo/raw/upload/cv.pdf')
    expect(body.cvFilePublicId).toBe('job-hunter/cv/cv_abc')
    expect(uploads).toEqual([{ name: 'resume.pdf', mimeType: 'application/pdf' }])
  })

  it('still succeeds and stores cvText when no uploader is configured', async () => {
    await setup(null)
    const token = await registerAndGetToken(app)

    const res = await uploadCv(token)

    expect(res.status).toBe(200)
    const body = (await res.json()) as { cvText: string; cvFileUrl?: string | null }
    expect(body.cvText).toBe('Parsed CV text from the fake extractor.')
    expect(body.cvFileUrl ?? null).toBeNull()
  })

  it('does not fail the upload when the uploader throws', async () => {
    const throwingUploader: CvUploader = async () => {
      throw new Error('cloudinary is down')
    }
    await setup(throwingUploader)
    const token = await registerAndGetToken(app)

    const res = await uploadCv(token)

    expect(res.status).toBe(200)
    const body = (await res.json()) as { cvText: string; cvFileUrl?: string | null }
    expect(body.cvText).toBe('Parsed CV text from the fake extractor.')
    expect(body.cvFileUrl ?? null).toBeNull()
  })
})
