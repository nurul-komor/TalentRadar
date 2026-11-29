import type { Db } from 'mongodb'

// Usernames that must never be claimable as a public handle — they would be
// confusing next to the app's own routes/brand even though the public page lives
// under the /u/ prefix. Kept lowercase to match the normalized stored value.
export const RESERVED_USERNAMES = new Set([
  'admin',
  'api',
  'app',
  'dashboard',
  'login',
  'logout',
  'register',
  'profile',
  'settings',
  'jobs',
  'u',
  'public',
  'about',
  'help',
  'support',
  'www',
])

// Unique handle for the shareable /u/:username page. partialFilterExpression keeps
// the uniqueness constraint scoped to profiles that actually have a string username,
// so the many profiles with no handle (field absent or null) don't collide.
export async function ensureProfileIndexes(db: Db): Promise<void> {
  await db
    .collection('profiles')
    .createIndex(
      { username: 1 },
      { unique: true, partialFilterExpression: { username: { $type: 'string' } } }
    )
}
