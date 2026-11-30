import { createResendMailer, type ResendMailer } from './resendMailer.js'

const DEFAULT_SITE_URL = 'https://tech-job-hunter-ai.vercel.app/'

export interface PipelineSyncSummary {
  ingested: number
  qualifiedFound: number
  preparedCount: number
}

export interface PipelineSyncResult {
  sent: boolean
  dryRun?: boolean
  reason?: string
}

// Minimal, on-brand HTML for the "new jobs synced" email. Near-monochrome with a single
// accent button, per the design system.
export function renderPipelineSyncEmail(summary: PipelineSyncSummary, siteUrl: string): string {
  const { ingested, qualifiedFound } = summary
  const jobWord = ingested === 1 ? 'job' : 'jobs'
  return `<!doctype html><html><body style="margin:0;background:#0b0b0e;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;">
  <div style="max-width:520px;margin:0 auto;padding:32px 24px;color:#e7e7ea;">
    <div style="font-size:13px;letter-spacing:.08em;text-transform:uppercase;color:#9a9aa2;">Tech Job Hunter AI</div>
    <h1 style="font-size:22px;margin:12px 0 8px;color:#fff;">New ${jobWord} synced for you</h1>
    <p style="font-size:15px;line-height:1.6;color:#c4c4cc;margin:0 0 20px;">
      Your GPT scheduler just synced <strong style="color:#fff;">${ingested}</strong> new ${jobWord} to your private list${
        qualifiedFound > 0 ? `, with <strong style="color:#fff;">${qualifiedFound}</strong> qualified for review` : ''
      }. Open the dashboard to review, generate a tailored CV, and apply — nothing is submitted without your approval.
    </p>
    <a href="${siteUrl}" style="display:inline-block;background:#4f46e5;color:#fff;text-decoration:none;font-size:14px;font-weight:600;padding:11px 20px;border-radius:8px;">Review new jobs →</a>
    <p style="font-size:12px;color:#7a7a82;margin:28px 0 0;">Sent because new jobs were synced via your ChatGPT scheduler.</p>
  </div></body></html>`
}

// Best-effort "new jobs synced" email sent to the candidate after the private pipeline
// ingests new jobs. Mirrors notifyNewJobs' env contract: no-op when Resend is unconfigured;
// honors MAIL_DRY_RUN (default true → only sends to MAIL_TEST_RECIPIENT). Never throws.
export async function notifyPipelineSync(
  profileEmail: string,
  summary: PipelineSyncSummary,
  opts: { env?: NodeJS.ProcessEnv; mailer?: ResendMailer | null; siteUrl?: string } = {}
): Promise<PipelineSyncResult> {
  const env = opts.env ?? process.env
  const mailer = opts.mailer !== undefined ? opts.mailer : createResendMailer(env)
  if (!mailer) return { sent: false, reason: 'resend not configured' }

  const siteUrl = opts.siteUrl ?? env.DASHBOARD_PUBLIC_URL?.trim() ?? DEFAULT_SITE_URL
  // MAIL_DRY_RUN (from .env) is the switch: true → send to the safe test inbox
  // (PIPELINE_NOTIFY_EMAIL, else MAIL_TEST_RECIPIENT); false → send to the candidate's
  // real profile email.
  const dryRun = env.MAIL_DRY_RUN !== 'false'
  const testInbox = env.PIPELINE_NOTIFY_EMAIL?.trim() || env.MAIL_TEST_RECIPIENT?.trim() || ''
  const to = dryRun ? testInbox : profileEmail
  if (!to) {
    return {
      sent: false,
      dryRun,
      reason: dryRun ? 'dry-run without a test/notify recipient' : 'no profile email',
    }
  }

  const jobWord = summary.ingested === 1 ? 'job' : 'jobs'
  const subject = `${summary.ingested} new ${jobWord} synced to Tech Job Hunter AI`
  try {
    await mailer.send({ to, subject, html: renderPipelineSyncEmail(summary, siteUrl) })
    return { sent: true, dryRun }
  } catch (reason) {
    return { sent: false, dryRun, reason: reason instanceof Error ? reason.message : String(reason) }
  }
}
