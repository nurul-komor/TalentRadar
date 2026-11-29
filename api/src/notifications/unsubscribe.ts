import { createHmac, timingSafeEqual } from 'node:crypto'

// One-click unsubscribe tokens. A token is an HMAC of the profile id keyed by JWT_SECRET, so no
// state is stored and the link can't be forged or guessed. The link carries both the id and the
// token (`?u=<id>&t=<token>`); verification recomputes the HMAC and compares in constant time.
// Deliberately no expiry — unsubscribe links must keep working indefinitely.

function sign(profileId: string, secret: string): string {
  return createHmac('sha256', secret).update(`unsub:${profileId}`).digest('base64url')
}

export function makeUnsubscribeToken(profileId: string, secret: string): string {
  return sign(profileId, secret)
}

export function verifyUnsubscribeToken(profileId: string, token: string, secret: string): boolean {
  if (!profileId || !token) return false
  const expected = Buffer.from(sign(profileId, secret))
  const actual = Buffer.from(token)
  return expected.length === actual.length && timingSafeEqual(expected, actual)
}

// Full unsubscribe URL embedded in the email. Points at the public API route below.
export function unsubscribeUrl(apiBaseUrl: string, profileId: string, secret: string): string {
  const base = apiBaseUrl.replace(/\/$/, '')
  const token = makeUnsubscribeToken(profileId, secret)
  return `${base}/public/unsubscribe?u=${encodeURIComponent(profileId)}&t=${encodeURIComponent(token)}`
}
