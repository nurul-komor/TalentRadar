import { Hono } from 'hono'
import type { Db } from 'mongodb'
import { CreateApiTokenRequestSchema } from '@job-hunter/shared'
import { createRequireAuth, type AuthVariables } from '../middleware/auth.js'
import { createRequireAdmin } from '../middleware/admin.js'
import {
  createApiToken,
  listApiTokens,
  revokeApiToken,
  revealApiToken,
} from '../devTokens/devTokensService.js'

// Developer API token management. Admin-only (JWT + admin email) — the Developer page is
// an admin surface. Tokens still can't be used to mint/revoke tokens or change the account
// (that's enforced by the pipeline routes accepting them only for /pipeline).
export function createDevTokenRoutes(db: Db, jwtSecret: string) {
  const routes = new Hono<{ Variables: AuthVariables }>()
  routes.use('*', createRequireAuth(jwtSecret))
  routes.use('*', createRequireAdmin(db))

  routes.get('/', async (c) => {
    const tokens = await listApiTokens(db, c.get('profileId'))
    return c.json({ tokens })
  })

  // Mint a token. The full secret is returned ONCE here and never again.
  routes.post('/', async (c) => {
    const body = await c.req.json().catch(() => null)
    const parsed = CreateApiTokenRequestSchema.safeParse(body)
    if (!parsed.success) {
      return c.json({ error: 'invalid request', details: parsed.error.flatten() }, 400)
    }
    const created = await createApiToken(db, c.get('profileId'), parsed.data.name)
    return c.json(created, 201)
  })

  // Reveal the full secret of a token the caller owns. Only works for tokens created with
  // at-rest encryption configured (newer tokens); older ones return 404.
  routes.get('/:id/reveal', async (c) => {
    const token = await revealApiToken(db, c.get('profileId'), c.req.param('id'))
    if (!token) return c.json({ error: 'token not available for reveal' }, 404)
    return c.json({ token })
  })

  routes.delete('/:id', async (c) => {
    const ok = await revokeApiToken(db, c.get('profileId'), c.req.param('id'))
    if (!ok) return c.json({ error: 'token not found' }, 404)
    return c.json({ revoked: true })
  })

  return routes
}
