import { createMiddleware } from 'hono/factory'
import { ObjectId, type Db } from 'mongodb'
import { verifyAuthToken } from '../lib/jwt.js'

// Record each account's last-active time. Mounted globally so any authenticated request
// refreshes it. Everything here is best-effort: the write is fire-and-forget (never awaited,
// errors swallowed) so it can't add latency or fail a request, and it's throttled per process
// to at most one write per profile per THROTTLE_MS so busy sessions don't hammer the DB.
const THROTTLE_MS = 60_000
const lastWritten = new Map<string, number>()

export function createActivityTracker(db: Db, jwtSecret: string) {
  return createMiddleware(async (c, next) => {
    await next()

    const header = c.req.header('Authorization')
    if (!header?.startsWith('Bearer ')) return
    try {
      const payload = await verifyAuthToken(header.slice('Bearer '.length), jwtSecret)
      // Skip impersonation sessions (token carries an `act` claim) so an admin debugging an
      // account doesn't masquerade as that user being active.
      if (payload.act) return
      const id = payload.sub
      if (!id || !ObjectId.isValid(id)) return

      const now = Date.now()
      if (now - (lastWritten.get(id) ?? 0) < THROTTLE_MS) return
      lastWritten.set(id, now)

      void db
        .collection('profiles')
        .updateOne({ _id: new ObjectId(id) }, { $set: { lastActiveAt: new Date().toISOString() } })
        .catch(() => {})
    } catch {
      /* unauthenticated or invalid token — nothing to record */
    }
  })
}
