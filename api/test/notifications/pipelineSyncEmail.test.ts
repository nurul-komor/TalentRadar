import { describe, it, expect, vi } from 'vitest'
import { notifyPipelineSync, renderPipelineSyncEmail } from '../../src/notifications/pipelineSyncEmail'
import type { ResendMailer } from '../../src/notifications/resendMailer'

function fakeMailer(): { mailer: ResendMailer; send: ReturnType<typeof vi.fn> } {
  const send = vi.fn().mockResolvedValue(undefined)
  const mailer: ResendMailer = { from: 'Jobs <jobs@example.com>', send, sendBatch: vi.fn() }
  return { mailer, send }
}

const SUMMARY = {
  ingested: 3,
  qualifiedFound: 2,
  preparedCount: 0,
  jobs: [
    {
      id: 'abc123',
      title: 'Senior Laravel Developer',
      company: 'Acme Remote',
      skills: ['PHP', 'Laravel', 'React'],
      location: 'Remote',
      salary: '$100,000 – $140,000',
      score: 88,
      classification: 'high',
    },
  ],
}

describe('notifyPipelineSync', () => {
  it('no-ops when Resend is not configured', async () => {
    const r = await notifyPipelineSync('u@example.com', SUMMARY, { mailer: null })
    expect(r.sent).toBe(false)
    expect(r.reason).toMatch(/not configured/i)
  })

  it('MAIL_DRY_RUN=true sends to the test/notify inbox, not the candidate', async () => {
    const { mailer, send } = fakeMailer()
    const r = await notifyPipelineSync('candidate@example.com', SUMMARY, {
      mailer,
      env: { MAIL_DRY_RUN: 'true', MAIL_TEST_RECIPIENT: 'notify@example.com' } as NodeJS.ProcessEnv,
    })
    expect(r.sent).toBe(true)
    const email = send.mock.calls[0][0]
    expect(email.to).toBe('notify@example.com')
    expect(email.subject).toContain('3 new jobs')
    expect(email.html).toContain('tech-job-hunter-ai.vercel.app')
  })

  it('MAIL_DRY_RUN=false sends to the candidate profile email', async () => {
    const { mailer, send } = fakeMailer()
    await notifyPipelineSync('candidate@example.com', SUMMARY, {
      mailer,
      env: { MAIL_DRY_RUN: 'false', MAIL_TEST_RECIPIENT: 'notify@example.com' } as NodeJS.ProcessEnv,
    })
    expect(send.mock.calls[0][0].to).toBe('candidate@example.com')
  })

  it('in dry-run, PIPELINE_NOTIFY_EMAIL overrides MAIL_TEST_RECIPIENT', async () => {
    const { mailer, send } = fakeMailer()
    await notifyPipelineSync('candidate@example.com', SUMMARY, {
      mailer,
      env: {
        MAIL_DRY_RUN: 'true',
        PIPELINE_NOTIFY_EMAIL: 'me@example.com',
        MAIL_TEST_RECIPIENT: 'notify@example.com',
      } as NodeJS.ProcessEnv,
    })
    expect(send.mock.calls[0][0].to).toBe('me@example.com')
  })

  it('in dry-run with no test/notify recipient does not send', async () => {
    const { mailer, send } = fakeMailer()
    const r = await notifyPipelineSync('candidate@example.com', SUMMARY, {
      mailer,
      env: { MAIL_DRY_RUN: 'true' } as NodeJS.ProcessEnv,
    })
    expect(r.sent).toBe(false)
    expect(send).not.toHaveBeenCalled()
  })

  it('never throws when the mailer fails', async () => {
    const send = vi.fn().mockRejectedValue(new Error('resend down'))
    const mailer: ResendMailer = { from: 'x', send, sendBatch: vi.fn() }
    const r = await notifyPipelineSync('candidate@example.com', SUMMARY, {
      mailer,
      env: { MAIL_DRY_RUN: 'false' } as NodeJS.ProcessEnv,
    })
    expect(r.sent).toBe(false)
    expect(r.reason).toMatch(/resend down/)
  })

  it('renders a per-job digest: title, skills, location, salary, and a Tech Hunter link', () => {
    const html = renderPipelineSyncEmail(SUMMARY, 'https://tech-job-hunter-ai.vercel.app/')
    expect(html).toContain('Senior Laravel Developer')
    expect(html).toContain('PHP · Laravel · React')
    expect(html).toContain('Remote')
    expect(html).toContain('$100,000 – $140,000')
    // links to the job on Tech Hunter (/my-jobs/:id), with no double slash
    expect(html).toContain('https://tech-job-hunter-ai.vercel.app/my-jobs/abc123')
    expect(html).toContain('View on Tech Hunter')
  })

  it('renders a singular heading for one job', () => {
    const html = renderPipelineSyncEmail(
      { ingested: 1, qualifiedFound: 0, preparedCount: 0, jobs: [] },
      'https://x/'
    )
    expect(html).toContain('1 new job synced')
  })
})
