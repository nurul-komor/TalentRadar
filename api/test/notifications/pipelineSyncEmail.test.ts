import { describe, it, expect, vi } from 'vitest'
import { notifyPipelineSync, renderPipelineSyncEmail } from '../../src/notifications/pipelineSyncEmail'
import type { ResendMailer } from '../../src/notifications/resendMailer'

function fakeMailer(): { mailer: ResendMailer; send: ReturnType<typeof vi.fn> } {
  const send = vi.fn().mockResolvedValue(undefined)
  const mailer: ResendMailer = { from: 'Jobs <jobs@example.com>', send, sendBatch: vi.fn() }
  return { mailer, send }
}

const SUMMARY = { ingested: 3, qualifiedFound: 2, preparedCount: 0 }

describe('notifyPipelineSync', () => {
  it('no-ops when Resend is not configured', async () => {
    const r = await notifyPipelineSync('u@example.com', SUMMARY, { mailer: null })
    expect(r.sent).toBe(false)
    expect(r.reason).toMatch(/not configured/i)
  })

  it('always sends to MAIL_TEST_RECIPIENT regardless of MAIL_DRY_RUN', async () => {
    const { mailer, send } = fakeMailer()
    const r = await notifyPipelineSync('candidate@example.com', SUMMARY, {
      mailer,
      // Even with dry-run OFF, the fixed notify inbox (MAIL_TEST_RECIPIENT) wins.
      env: { MAIL_DRY_RUN: 'false', MAIL_TEST_RECIPIENT: 'notify@example.com' } as NodeJS.ProcessEnv,
    })
    expect(r.sent).toBe(true)
    const email = send.mock.calls[0][0]
    expect(email.to).toBe('notify@example.com')
    expect(email.subject).toContain('3 new jobs')
    expect(email.html).toContain('tech-job-hunter-ai.vercel.app')
  })

  it('PIPELINE_NOTIFY_EMAIL overrides the test recipient', async () => {
    const { mailer, send } = fakeMailer()
    await notifyPipelineSync('candidate@example.com', SUMMARY, {
      mailer,
      env: { PIPELINE_NOTIFY_EMAIL: 'me@example.com', MAIL_TEST_RECIPIENT: 'notify@example.com' } as NodeJS.ProcessEnv,
    })
    expect(send.mock.calls[0][0].to).toBe('me@example.com')
  })

  it('falls back to the candidate email when no fixed inbox is configured', async () => {
    const { mailer, send } = fakeMailer()
    await notifyPipelineSync('candidate@example.com', SUMMARY, {
      mailer,
      env: {} as NodeJS.ProcessEnv,
    })
    expect(send.mock.calls[0][0].to).toBe('candidate@example.com')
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

  it('renders a singular subject/body for one job', () => {
    const html = renderPipelineSyncEmail({ ingested: 1, qualifiedFound: 0, preparedCount: 0 }, 'https://x/')
    expect(html).toContain('New job synced')
  })
})
