import { createMiddleware } from 'hono/factory'
import type { Db } from 'mongodb'
import { verifyAuthToken } from '../lib/jwt.js'
import { verifyApiToken } from '../devTokens/devTokensService.js'

export interface AuthVariables {
  profileId: string
  /** Admin profile id when this is an impersonation session (token `act` claim), else null. */
  impersonatedBy: string | null
}

export function createRequireAuth(jwtSecret: string) {
  return createMiddleware<{ Variables: AuthVariables }>(async (c, next) => {
    const header = c.req.header('Authorization')
    if (!header?.startsWith('Bearer ')) {
      return c.json({ error: 'missing bearer token' }, 401)
    }
    const token = header.slice('Bearer '.length)
    try {
      const payload = await verifyAuthToken(token, jwtSecret)
      c.set('profileId', payload.sub)
      c.set('impersonatedBy', typeof payload.act === 'string' ? payload.act : null)
      await next()
    } catch {
      return c.json({ error: 'invalid or expired token' }, 401)
    }
  })
}

// Accepts EITHER a login JWT or a long-lived developer API token (`trk_…`). Used by the
// private pipeline endpoints so the ChatGPT scheduler can authenticate with a stable
// token. An API-token session never carries impersonation. Dev-token *management* stays
// JWT-only (least privilege — a leaked pipeline token can't mint more tokens).
export function createRequireAuthOrApiToken(db: Db, jwtSecret: string) {
  return createMiddleware<{ Variables: AuthVariables }>(async (c, next) => {
    const header = c.req.header('Authorization')
    if (!header?.startsWith('Bearer ')) {
      return c.json({ error: 'missing bearer token' }, 401)
    }
    const token = header.slice('Bearer '.length)

    // Developer API tokens have a distinct prefix — check those first and skip JWT verify.
    if (token.startsWith('trk_')) {
      const profileId = await verifyApiToken(db, token)
      if (!profileId) return c.json({ error: 'invalid or revoked token' }, 401)
      c.set('profileId', profileId)
      c.set('impersonatedBy', null)
      await next()
      return
    }

    try {
      const payload = await verifyAuthToken(token, jwtSecret)
      c.set('profileId', payload.sub)
      c.set('impersonatedBy', typeof payload.act === 'string' ? payload.act : null)
      await next()
    } catch {
      return c.json({ error: 'invalid or expired token' }, 401)
    }
  })
}
