import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest'
import { MongoMemoryServer } from 'mongodb-memory-server'
import { ObjectId, type Db, type MongoClient } from 'mongodb'
import { connectMongo } from '../../src/db'
import {
  ensureApiTokenIndexes,
  createApiToken,
  listApiTokens,
  revokeApiToken,
  verifyApiToken,
  revealApiToken,
} from '../../src/devTokens/devTokensService'

function uniqueDbName(): string {
  return `test_${Date.now()}_${Math.random().toString(36).slice(2)}`
}

describe('devTokensService', () => {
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
    await ensureApiTokenIndexes(db)
  })
  afterEach(async () => {
    await client.close()
  })

  it('mints a trk_ token, returns the secret once, and stores only its hash', async () => {
    const { token, record } = await createApiToken(db, 'profile-1', 'ChatGPT')
    expect(token.startsWith('trk_')).toBe(true)
    expect(record.name).toBe('ChatGPT')
    expect(record.prefix).toBe(token.slice(0, 12))

    const stored = await db.collection('apiTokens').findOne({ _id: new ObjectId(record.id) })
    expect(stored?.tokenHash).toBeTruthy()
    expect(stored?.tokenHash).not.toContain(token) // never stores the plaintext
  })

  it('verifies a valid token to its owner profile', async () => {
    const { token } = await createApiToken(db, 'profile-1', 'ChatGPT')
    expect(await verifyApiToken(db, token)).toBe('profile-1')
  })

  it('rejects an unknown or malformed token', async () => {
    expect(await verifyApiToken(db, 'trk_bogus')).toBeNull()
    expect(await verifyApiToken(db, 'not-a-token')).toBeNull()
  })

  it('rejects a revoked token but keeps it listed as revoked', async () => {
    const { token, record } = await createApiToken(db, 'profile-1', 'ChatGPT')
    expect(await revokeApiToken(db, 'profile-1', record.id)).toBe(true)
    expect(await verifyApiToken(db, token)).toBeNull()

    const list = await listApiTokens(db, 'profile-1')
    expect(list).toHaveLength(1)
    expect(list[0].revokedAt).not.toBeNull()
  })

  it('does not let a profile revoke another profile\'s token', async () => {
    const { record } = await createApiToken(db, 'profile-1', 'ChatGPT')
    expect(await revokeApiToken(db, 'profile-2', record.id)).toBe(false)
  })

  it('lists only the caller\'s tokens without secrets', async () => {
    await createApiToken(db, 'profile-1', 'A')
    await createApiToken(db, 'profile-2', 'B')
    const list = await listApiTokens(db, 'profile-1')
    expect(list).toHaveLength(1)
    expect(list[0]).not.toHaveProperty('tokenHash')
    expect(list[0]).not.toHaveProperty('secret')
  })

  it('reveals the full secret to the owner', async () => {
    const { token, record } = await createApiToken(db, 'profile-1', 'ChatGPT')
    expect(await revealApiToken(db, 'profile-1', record.id)).toBe(token)
  })

  it('does not reveal a token to another profile', async () => {
    const { record } = await createApiToken(db, 'profile-1', 'ChatGPT')
    expect(await revealApiToken(db, 'profile-2', record.id)).toBeNull()
  })

  it('returns null revealing an invalid or unknown id', async () => {
    expect(await revealApiToken(db, 'profile-1', 'not-an-objectid')).toBeNull()
    expect(await revealApiToken(db, 'profile-1', new ObjectId().toString())).toBeNull()
  })

  it('returns null revealing an older token with no stored secret', async () => {
    const { record } = await createApiToken(db, 'profile-1', 'ChatGPT')
    // Simulate a token minted before the reveal feature (no `secret` stored).
    await db
      .collection('apiTokens')
      .updateOne({ _id: new ObjectId(record.id) }, { $unset: { secret: '' } })
    expect(await revealApiToken(db, 'profile-1', record.id)).toBeNull()
  })
})
