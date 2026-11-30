import { createResendMailer, type ResendMailer } from './resendMailer.js'

const DEFAULT_SITE_URL = 'https://tech-job-hunter-ai.vercel.app'

// One fetched job, as shown in the email digest.
export interface PipelineSyncJob {
  id: string // userJob id → links to /my-jobs/:id on Tech Hunter
  title: string
  company: string
  skills: string[]
  location: string | null
  salary: string | null
  score: number | null
  classification: string | null
}

export interface PipelineSyncSummary {
  ingested: number
  qualifiedFound: number
  preparedCount: number
  jobs: PipelineSyncJob[]
}

export interface PipelineSyncResult {
  sent: boolean
  dryRun?: boolean
  reason?: string
}

const MAX_JOBS_IN_EMAIL = 12

function esc(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function renderJobCard(job: PipelineSyncJob, siteBase: string): string {
  const detailUrl = `${siteBase}/my-jobs/${job.id}`
  const meta = [job.company, job.location || 'Location N/A', job.salary || 'Salary N/A']
    .map(esc)
    .join(' &middot; ')
  const skills =
    job.skills.length > 0
      ? `<div style="font-size:12px;color:#c4c4cc;margin-top:8px;">${esc(job.skills.slice(0, 8).join(' · '))}</div>`
      : ''
  const scoreChip =
    job.score != null
      ? `<span style="font-size:11px;color:#9a9aa2;border:1px solid #2a2a31;border-radius:6px;padding:2px 7px;white-space:nowrap;">${job.score}/100${
          job.classification ? ` · ${esc(job.classification)}` : ''
        }</span>`
      : ''
  return `<div style="border:1px solid #23232a;border-radius:10px;padding:14px 16px;margin:0 0 10px;">
    <table role="presentation" width="100%" style="border-collapse:collapse;"><tr>
      <td style="font-size:15px;font-weight:600;color:#ffffff;">${esc(job.title)}</td>
      <td align="right" style="vertical-align:top;">${scoreChip}</td>
    </tr></table>
    <div style="font-size:13px;color:#9a9aa2;margin-top:4px;">${meta}</div>
    ${skills}
    <a href="${detailUrl}" style="display:inline-block;margin-top:10px;font-size:13px;color:#8b8bf5;text-decoration:none;font-weight:600;">View on Tech Hunter →</a>
  </div>`
}

// Minimal, email-safe HTML. Near-monochrome with a single accent button, per the design system.
export function renderPipelineSyncEmail(summary: PipelineSyncSummary, siteUrl: string): string {
  const siteBase = siteUrl.replace(/\/+$/, '')
  const { ingested, qualifiedFound, jobs } = summary
  const jobWord = ingested === 1 ? 'job' : 'jobs'
  const cards = jobs.slice(0, MAX_JOBS_IN_EMAIL).map((j) => renderJobCard(j, siteBase)).join('')
  const more =
    jobs.length > MAX_JOBS_IN_EMAIL
      ? `<p style="font-size:12px;color:#7a7a82;margin:4px 0 0;">+ ${jobs.length - MAX_JOBS_IN_EMAIL} more on the dashboard.</p>`
      : ''
  return `<!doctype html><html><body style="margin:0;background:#0b0b0e;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;">
  <div style="max-width:560px;margin:0 auto;padding:32px 24px;color:#e7e7ea;">
    <div style="font-size:13px;letter-spacing:.08em;text-transform:uppercase;color:#9a9aa2;">Tech Job Hunter AI</div>
    <h1 style="font-size:22px;margin:12px 0 6px;color:#ffffff;">${ingested} new ${jobWord} synced for you</h1>
    <p style="font-size:14px;line-height:1.6;color:#c4c4cc;margin:0 0 20px;">
      Your GPT scheduler just synced <strong style="color:#fff;">${ingested}</strong> new ${jobWord}${
        qualifiedFound > 0 ? `, <strong style="color:#fff;">${qualifiedFound}</strong> qualified` : ''
      }. Review, generate a tailored CV, and apply — nothing is submitted without your approval.
    </p>
    ${cards}
    ${more}
    <a href="${siteBase}/" style="display:inline-block;margin-top:14px;background:#4f46e5;color:#fff;text-decoration:none;font-size:14px;font-weight:600;padding:11px 20px;border-radius:8px;">Open dashboard →</a>
    <p style="font-size:12px;color:#7a7a82;margin:28px 0 0;">Sent because new jobs were synced via your ChatGPT scheduler.</p>
  </div></body></html>`
}

// Best-effort "new jobs synced" email sent to the candidate after the private pipeline
// ingests new jobs. MAIL_DRY_RUN (from .env) is the switch: true → test/notify inbox
// (PIPELINE_NOTIFY_EMAIL, else MAIL_TEST_RECIPIENT); false → the candidate's profile email.
// No-op when Resend is unconfigured; never throws.
export async function notifyPipelineSync(
  profileEmail: string,
  summary: PipelineSyncSummary,
  opts: { env?: NodeJS.ProcessEnv; mailer?: ResendMailer | null; siteUrl?: string } = {}
): Promise<PipelineSyncResult> {
  const env = opts.env ?? process.env
  const mailer = opts.mailer !== undefined ? opts.mailer : createResendMailer(env)
  if (!mailer) return { sent: false, reason: 'resend not configured' }

  const siteUrl = opts.siteUrl ?? env.PUBLIC_SITE_URL?.trim() ?? DEFAULT_SITE_URL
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
