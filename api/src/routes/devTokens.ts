import { Hono } from 'hono'
import type { Db } from 'mongodb'
import { CreateApiTokenRequestSchema } from '@job-hunter/shared'
import { createRequireAuth, type AuthVariables } from '../middleware/auth.js'
import { createApiToken, listApiTokens, revokeApiToken } from '../devTokens/devTokensService.js'

// Developer API token management. JWT-only on purpose: a developer token is scoped to the
// pipeline endpoints and must not be able to mint or revoke tokens (least privilege).
export function createDevTokenRoutes(db: Db, jwtSecret: string) {
  const routes = new Hono<{ Variables: AuthVariables }>()
  routes.use('*', createRequireAuth(jwtSecret))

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

  routes.delete('/:id', async (c) => {
    const ok = await revokeApiToken(db, c.get('profileId'), c.req.param('id'))
    if (!ok) return c.json({ error: 'token not found' }, 404)
    return c.json({ revoked: true })
  })

  return routes
}
