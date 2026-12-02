import { randomBytes, createHash } from 'crypto'
import { ObjectId, type Db } from 'mongodb'
import type { ApiToken, ApiTokenView } from '@job-hunter/shared'

const COLLECTION = 'apiTokens'
const TOKEN_PREFIX = 'trk_'

export async function ensureApiTokenIndexes(db: Db): Promise<void> {
  // Secrets are looked up by their hash on every authenticated pipeline call, and the
  // dashboard lists a profile's tokens.
  await db.collection(COLLECTION).createIndex({ tokenHash: 1 }, { unique: true })
  await db.collection(COLLECTION).createIndex({ profileId: 1, createdAt: -1 })
}

// Opaque, high-entropy secret: `trk_` + 32 random bytes (base64url). Because it's random
// (not a low-entropy password), a single sha256 is the correct at-rest hash — no KDF.
function generateSecret(): { secret: string; hash: string; prefix: string } {
  const secret = TOKEN_PREFIX + randomBytes(32).toString('base64url')
  const hash = createHash('sha256').update(secret).digest('hex')
  // First 12 chars (prefix + 8) is enough to tell tokens apart without exposing them.
  const prefix = secret.slice(0, 12)
  return { secret, hash, prefix }
}

type StoredApiToken = Omit<ApiToken, '_id'> & { _id: ObjectId }

function toView(doc: StoredApiToken): ApiTokenView {
  return {
    id: doc._id.toString(),
    name: doc.name,
    prefix: doc.prefix,
    createdAt: doc.createdAt,
    lastUsedAt: doc.lastUsedAt,
    revokedAt: doc.revokedAt,
  }
}

export async function createApiToken(
  db: Db,
  profileId: string,
  name: string
): Promise<{ token: string; record: ApiTokenView }> {
  const { secret, hash, prefix } = generateSecret()
  const now = new Date().toISOString()
  const doc: Omit<ApiToken, '_id'> = {
    profileId,
    name,
    prefix,
    tokenHash: hash,
    // Stored so the owner can re-view the full token later (eye icon on the Developer page).
    secret,
    createdAt: now,
    lastUsedAt: null,
    revokedAt: null,
  }
  const result = await db.collection(COLLECTION).insertOne(doc as Record<string, unknown>)
  return { token: secret, record: toView({ ...doc, _id: result.insertedId }) }
}

export async function listApiTokens(db: Db, profileId: string): Promise<ApiTokenView[]> {
  const docs = (await db
    .collection(COLLECTION)
    .find({ profileId })
    .sort({ createdAt: -1 })
    .toArray()) as unknown as StoredApiToken[]
  return docs.map(toView)
}

// Revoke (soft-delete) a token the caller owns. Returns false for a missing/invalid id
// or one owned by someone else, so a caller can't probe or revoke another user's tokens.
export async function revokeApiToken(db: Db, profileId: string, id: string): Promise<boolean> {
  if (!ObjectId.isValid(id)) return false
  const result = await db.collection(COLLECTION).updateOne(
    { _id: new ObjectId(id), profileId, revokedAt: null },
    { $set: { revokedAt: new Date().toISOString() } }
  )
  return result.modifiedCount > 0
}

// Return the full secret for a token the caller owns, or null when the id is invalid,
// owned by someone else, or has no stored secret (an older token created before this
// feature). Scoped by profileId so a caller can't reveal another user's token.
export async function revealApiToken(
  db: Db,
  profileId: string,
  id: string
): Promise<string | null> {
  if (!ObjectId.isValid(id)) return null
  const doc = (await db
    .collection(COLLECTION)
    .findOne({ _id: new ObjectId(id), profileId })) as StoredApiToken | null
  return doc?.secret ?? null
}

// Resolve a presented secret to its owning profileId, or null when it's unknown or
// revoked. Best-effort updates lastUsedAt. Constant-ish time via hash lookup.
export async function verifyApiToken(db: Db, secret: string): Promise<string | null> {
  if (!secret.startsWith(TOKEN_PREFIX)) return null
  const hash = createHash('sha256').update(secret).digest('hex')
  const doc = (await db.collection(COLLECTION).findOne({ tokenHash: hash })) as
    | StoredApiToken
    | null
  if (!doc || doc.revokedAt) return null
  // Fire-and-forget last-used stamp; never block/raise on it.
  void db
    .collection(COLLECTION)
    .updateOne({ _id: doc._id }, { $set: { lastUsedAt: new Date().toISOString() } })
    .catch(() => {})
  return doc.profileId
}
