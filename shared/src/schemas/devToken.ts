import { z } from 'zod'

// Long-lived developer API tokens that authenticate automated callers (e.g. the
// ChatGPT scheduled task) to the private pipeline endpoints without the 7-day login
// JWT. The secret is shown ONCE at creation and only its hash is stored. Tokens are
// scoped to the pipeline endpoints and cannot manage other tokens or account settings.

// Stored shape (server-side). `tokenHash` is a sha256 hex of the secret (used for auth
// lookups). `secret` is the full plaintext token, kept so the owner can re-view it from
// the Developer page (eye icon) — a deliberate convenience/security trade-off: the secret
// is recoverable from the DB, unlike a hash-only store. Tokens created before this feature
// have no `secret` and cannot be revealed.
export const ApiTokenSchema = z.object({
  _id: z.string().optional(),
  profileId: z.string(),
  name: z.string(),
  // Display-only prefix of the secret (e.g. "trk_ab12cd34") so the owner can tell
  // tokens apart in the list without exposing the full value.
  prefix: z.string(),
  tokenHash: z.string(),
  // Full plaintext token, so it can be revealed later; null/absent for older tokens.
  secret: z.string().nullable().optional(),
  createdAt: z.string(),
  lastUsedAt: z.string().nullable(),
  revokedAt: z.string().nullable(),
})

// Request to mint a token.
export const CreateApiTokenRequestSchema = z.object({
  name: z.string().trim().min(1, 'Name is required.').max(60, 'Name is too long.'),
})

// Safe list item returned to the dashboard — never includes the secret or its hash.
export const ApiTokenViewSchema = z.object({
  id: z.string(),
  name: z.string(),
  prefix: z.string(),
  createdAt: z.string(),
  lastUsedAt: z.string().nullable(),
  revokedAt: z.string().nullable(),
})

// Response to a create — the ONLY time the full secret is returned.
export const CreateApiTokenResponseSchema = z.object({
  token: z.string(),
  record: ApiTokenViewSchema,
})

// Response to a reveal — the decrypted full secret for a token the caller owns.
export const RevealApiTokenResponseSchema = z.object({
  token: z.string(),
})

export type ApiToken = z.infer<typeof ApiTokenSchema>
export type CreateApiTokenRequest = z.infer<typeof CreateApiTokenRequestSchema>
export type ApiTokenView = z.infer<typeof ApiTokenViewSchema>
export type CreateApiTokenResponse = z.infer<typeof CreateApiTokenResponseSchema>
export type RevealApiTokenResponse = z.infer<typeof RevealApiTokenResponseSchema>
