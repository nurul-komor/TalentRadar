// Thin Resend (resend.com) email client built on plain fetch — no SDK dependency, mirroring the
// `createX(env): X | null` factory style used by cloudinaryStorage / adzuna. Returns null when the
// feature is unconfigured so callers silently no-op instead of failing.

export interface OutgoingEmail {
  to: string
  subject: string
  html: string
}

export interface ResendMailer {
  /** The verified from-address these emails are sent as (for logging). */
  readonly from: string
  /** Send a single email. Throws on a non-2xx Resend response. */
  send(email: OutgoingEmail): Promise<void>
  /** Send up to 100 emails in one Resend Batch API call. Returns how many the API accepted. */
  sendBatch(emails: OutgoingEmail[]): Promise<number>
}

const RESEND_ENDPOINT = 'https://api.resend.com/emails'
const RESEND_BATCH_ENDPOINT = 'https://api.resend.com/emails/batch'
// Resend caps a single batch request at 100 messages.
export const RESEND_BATCH_LIMIT = 100

async function postJson(url: string, apiKey: string, body: unknown): Promise<Response> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 15_000)
  try {
    return await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    })
  } finally {
    clearTimeout(timeout)
  }
}

export function createResendMailer(env: NodeJS.ProcessEnv): ResendMailer | null {
  const apiKey = env.RESEND_API_KEY?.trim()
  // The verified sender. Resend accepts either a bare address or "Name <addr@domain>".
  const from = env.RESEND_FROM?.trim()
  if (!apiKey || !from) return null

  return {
    from,
    async send(email) {
      const res = await postJson(RESEND_ENDPOINT, apiKey, {
        from,
        to: email.to,
        subject: email.subject,
        html: email.html,
      })
      if (!res.ok) {
        const detail = await res.text().catch(() => '')
        throw new Error(`Resend send failed (${res.status}): ${detail.slice(0, 300)}`)
      }
    },
    async sendBatch(emails) {
      if (emails.length === 0) return 0
      if (emails.length > RESEND_BATCH_LIMIT) {
        throw new Error(`sendBatch accepts at most ${RESEND_BATCH_LIMIT} emails per call`)
      }
      const res = await postJson(
        RESEND_BATCH_ENDPOINT,
        apiKey,
        emails.map((email) => ({ from, to: email.to, subject: email.subject, html: email.html }))
      )
      if (!res.ok) {
        const detail = await res.text().catch(() => '')
        throw new Error(`Resend batch send failed (${res.status}): ${detail.slice(0, 300)}`)
      }
      // Resend returns { data: [{ id }, ...] } — count what it accepted.
      const payload = (await res.json().catch(() => null)) as { data?: unknown[] } | null
      return Array.isArray(payload?.data) ? payload!.data.length : emails.length
    },
  }
}
