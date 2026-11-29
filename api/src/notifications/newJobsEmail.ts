import type { Db } from 'mongodb'
import { createResendMailer, RESEND_BATCH_LIMIT, type OutgoingEmail, type ResendMailer } from './resendMailer.js'
import { unsubscribeUrl } from './unsubscribe.js'

const SUBJECT = 'New jobs just added'
const DEFAULT_SITE_URL = 'https://tech-job-hunter-ai.vercel.app'
const DEFAULT_API_URL = 'http://localhost:8787'

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

// First token of the stored full name, used for the greeting. Falls back to a friendly default
// when the user hasn't filled in a name yet.
function firstNameFrom(fullName: string | null | undefined): string {
  const first = fullName?.trim().split(/\s+/)[0]
  return first && first.length > 0 ? first : 'there'
}

// The email body. Inline styles + a single table layout for broad email-client support — this is
// email HTML, not app UI, so the Tailwind/utility conventions don't apply here. Kept near-monochrome
// with one solid (non-gradient) dark button, per the project's restrained-color rules.
export function renderNewJobsEmail(firstName: string, siteUrl: string, unsubscribeUrl?: string): string {
  const jobsUrl = `${siteUrl.replace(/\/$/, '')}/jobs`
  const jobsLabel = `${jobsUrl.replace(/^https?:\/\//, '')}`
  const name = escapeHtml(firstName)
  const unsubscribe = unsubscribeUrl
    ? `<p style="margin:8px 0 0 0;font-size:12px;color:#a1a1aa;">Don't want these? <a href="${escapeHtml(unsubscribeUrl)}" target="_blank" style="color:#a1a1aa;text-decoration:underline;">Unsubscribe</a>.</p>`
    : ''
  return `<!doctype html>
<html lang="en">
  <body style="margin:0;padding:0;background:#f4f4f5;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f5;padding:32px 16px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border:1px solid #e4e4e7;border-radius:14px;overflow:hidden;">
            <tr>
              <td style="padding:40px 40px 8px 40px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
                <h1 style="margin:0 0 20px 0;font-size:22px;line-height:1.3;font-weight:700;color:#18181b;">New jobs just added</h1>
                <p style="margin:0 0 16px 0;font-size:15px;line-height:1.6;color:#3f3f46;">Hi ${name},</p>
                <p style="margin:0 0 24px 0;font-size:15px;line-height:1.6;color:#3f3f46;">Fresh job openings have just been posted. Browse the latest listings, find the role that fits you and apply in just a few clicks with Quick Apply.</p>
              </td>
            </tr>
            <tr>
              <td style="padding:0 40px 28px 40px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
                <table role="presentation" cellpadding="0" cellspacing="0">
                  <tr>
                    <td style="border-radius:10px;background:#18181b;">
                      <a href="${jobsUrl}" target="_blank" style="display:inline-block;padding:13px 26px;font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:10px;">Browse jobs and apply</a>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>
            <tr>
              <td style="padding:0 40px 36px 40px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
                <p style="margin:0 0 16px 0;font-size:14px;line-height:1.6;color:#52525b;">Or visit <a href="${jobsUrl}" target="_blank" style="color:#18181b;font-weight:600;">${jobsLabel}</a> to see all open positions.</p>
                <p style="margin:0;font-size:14px;line-height:1.6;color:#52525b;">Good luck with your search!</p>
              </td>
            </tr>
            <tr>
              <td style="padding:20px 40px;border-top:1px solid #e4e4e7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
                <p style="margin:0;font-size:12px;color:#a1a1aa;">&copy; 2026 Tech Job Hunter AI</p>
                ${unsubscribe}
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`
}

function todayKey(): string {
  // Calendar day (UTC) — matches the aiUsage date-string _id convention.
  return new Date().toISOString().slice(0, 10)
}

// Atomically claim today's single-send slot. Returns true only for the request that wins the race
// (upserts today's doc); every later call today returns false. Guards against a double-click on
// "Sync now" or overlapping cron+manual runs sending twice.
async function claimDailySlot(db: Db): Promise<boolean> {
  // Filter on _id ONLY: when today's doc already exists the upsert matches it and inserts nothing
  // (upsertedCount 0 → already sent); the first caller inserts it (upsertedCount 1 → we won). The
  // unique _id index makes this atomic even under concurrent sync requests.
  const res = await db.collection('emailBlasts').updateOne(
    { _id: todayKey() as never },
    { $setOnInsert: { kind: 'new-jobs', sentAt: new Date().toISOString() } },
    { upsert: true }
  )
  return res.upsertedCount === 1
}

// Release the slot we just claimed — used when the send fails outright so the next sync can retry.
async function releaseDailySlot(db: Db): Promise<void> {
  await db.collection('emailBlasts').deleteOne({ _id: todayKey() as never }).catch(() => {})
}

async function sendInBatches(
  mailer: ResendMailer,
  emails: OutgoingEmail[]
): Promise<{ accepted: number; failedBatches: number }> {
  let accepted = 0
  let failedBatches = 0
  for (let i = 0; i < emails.length; i += RESEND_BATCH_LIMIT) {
    const chunk = emails.slice(i, i + RESEND_BATCH_LIMIT)
    try {
      accepted += await mailer.sendBatch(chunk)
    } catch (reason) {
      failedBatches += 1
      console.error('[new-jobs-email] batch send failed', reason instanceof Error ? reason.message : reason)
    }
  }
  return { accepted, failedBatches }
}

export interface NotifyResult {
  sent: boolean
  reason?: string
  dryRun?: boolean
  recipients?: number
  accepted?: number
}

export interface NotifyOptions {
  // Override the env MAIL_DRY_RUN default (used by the admin "send test" vs "send to all").
  dryRun?: boolean
  // Skip the "no new jobs" count guard AND the once-per-day throttle. Used for an explicit
  // manual admin send ("Send to all users now"), which should go out regardless.
  force?: boolean
}

// Config/status snapshot for the admin email page.
export interface EmailStatus {
  configured: boolean
  from: string | null
  dryRunDefault: boolean
  testRecipient: string | null
  recipientCount: number
  optedOutCount: number
  sentTodayAt: string | null
}

export async function getEmailStatus(db: Db): Promise<EmailStatus> {
  const mailer = createResendMailer(process.env)
  const [recipientCount, optedOutCount, todayDoc] = await Promise.all([
    db.collection('profiles').countDocuments({ email: { $exists: true, $ne: null }, emailOptOut: { $ne: true } }),
    db.collection('profiles').countDocuments({ emailOptOut: true }),
    db.collection('emailBlasts').findOne({ _id: todayKey() as never }),
  ])
  return {
    configured: mailer !== null,
    from: mailer?.from ?? null,
    dryRunDefault: process.env.MAIL_DRY_RUN !== 'false',
    testRecipient: process.env.MAIL_TEST_RECIPIENT?.trim() || null,
    recipientCount,
    optedOutCount,
    sentTodayAt: (todayDoc as { sentAt?: string } | null)?.sentAt ?? null,
  }
}

// Best-effort: notify all users that new jobs landed, at most once per calendar day. Reads all
// config from env so callers (both the manual and cron discovery paths) stay unchanged. Never
// throws — a failure here must never break a job sync.
//
// Config (api/.env):
//   RESEND_API_KEY        Resend API key (required to send anything)
//   RESEND_FROM           verified sender, e.g. "Tech Job Hunter AI <jobs@yourdomain.com>"
//   PUBLIC_SITE_URL       site base for the "Browse jobs" links (default tech-job-hunter-ai.vercel.app)
//   PUBLIC_API_URL        this API's base, for the unsubscribe link (default http://localhost:8787)
//   MAIL_DRY_RUN          defaults to "true" — only emails MAIL_TEST_RECIPIENT and does NOT claim
//                         the daily slot (repeatable). Set to "false" to blast all users for real.
//   MAIL_TEST_RECIPIENT   where the dry-run email goes (e.g. your own address)
export async function notifyNewJobs(
  db: Db,
  discoveredCount: number,
  opts: NotifyOptions = {}
): Promise<NotifyResult> {
  try {
    if (!opts.force && discoveredCount <= 0) return { sent: false, reason: 'no new jobs' }

    const mailer = createResendMailer(process.env)
    if (!mailer) {
      console.warn('[new-jobs-email] skipped — RESEND_API_KEY / RESEND_FROM not configured')
      return { sent: false, reason: 'mailer not configured' }
    }

    const siteUrl = process.env.PUBLIC_SITE_URL?.trim() || DEFAULT_SITE_URL
    const apiUrl = process.env.PUBLIC_API_URL?.trim() || DEFAULT_API_URL
    const secret = process.env.JWT_SECRET ?? ''
    // Safe default: do NOT blast real users until explicitly turned on. Only "false" enables prod.
    // An explicit admin action can override via opts.dryRun.
    const dryRun = opts.dryRun ?? process.env.MAIL_DRY_RUN !== 'false'

    if (dryRun) {
      const to = process.env.MAIL_TEST_RECIPIENT?.trim()
      if (!to) {
        console.warn('[new-jobs-email] dry-run on but MAIL_TEST_RECIPIENT unset — nothing sent')
        return { sent: false, reason: 'dry-run without MAIL_TEST_RECIPIENT', dryRun: true }
      }
      // Preview uses a sample unsubscribe link so it mirrors the real email.
      const previewUnsub = unsubscribeUrl(apiUrl, 'preview', secret)
      await mailer.send({ to, subject: SUBJECT, html: renderNewJobsEmail('there', siteUrl, previewUnsub) })
      console.log(`[new-jobs-email] DRY RUN — sent one preview to ${to} (${discoveredCount} new jobs)`)
      return { sent: true, dryRun: true, recipients: 1, accepted: 1 }
    }

    // Real send — claim today's slot first so we can't double-send. A forced manual admin send
    // bypasses the once-per-day throttle (but still records today's slot so the automated path
    // won't also fire later today).
    const won = await claimDailySlot(db)
    if (!won && !opts.force) return { sent: false, reason: 'already sent today' }

    const profiles = await db
      .collection('profiles')
      .find(
        // Skip anyone who unsubscribed via the email footer link.
        { email: { $exists: true, $ne: null }, emailOptOut: { $ne: true } },
        { projection: { email: 1, 'resume.fullName': 1 } }
      )
      .toArray()

    const emails: OutgoingEmail[] = profiles
      .map((p) => ({
        to: String(p.email),
        subject: SUBJECT,
        html: renderNewJobsEmail(
          firstNameFrom(p.resume?.fullName),
          siteUrl,
          unsubscribeUrl(apiUrl, String(p._id), secret)
        ),
      }))
      .filter((e) => e.to.includes('@'))

    if (emails.length === 0) {
      await releaseDailySlot(db)
      return { sent: false, reason: 'no recipients' }
    }

    const { accepted, failedBatches } = await sendInBatches(mailer, emails)
    // If every batch failed, free the slot so the next sync retries today.
    if (accepted === 0) {
      await releaseDailySlot(db)
      return { sent: false, reason: 'all sends failed', recipients: emails.length, accepted: 0 }
    }
    console.log(
      `[new-jobs-email] sent to ${accepted}/${emails.length} users (${discoveredCount} new jobs${failedBatches ? `, ${failedBatches} batch(es) failed` : ''})`
    )
    return { sent: true, recipients: emails.length, accepted }
  } catch (reason) {
    console.error('[new-jobs-email] unexpected failure', reason instanceof Error ? reason.message : reason)
    return { sent: false, reason: 'unexpected failure' }
  }
}
