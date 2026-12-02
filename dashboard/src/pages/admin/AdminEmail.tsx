import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { apiFetch } from '../../api/client'
import { Button } from '../../components/Button'
import { FormError } from '../../components/FormError'
import { Icon } from '../../components/Icon'
import { useConfirm } from '../../components/ConfirmDialog'
import { relativeTimeFromNow, absoluteLocalTime } from '../../lib/relativeTime'

const CARD: React.CSSProperties = {
  background: 'var(--surface)',
  border: '1px solid var(--line)',
  borderRadius: 12,
}

interface EmailStatus {
  configured: boolean
  from: string | null
  dryRunDefault: boolean
  testRecipient: string | null
  recipientCount: number
  optedOutCount: number
  sentTodayAt: string | null
}

interface SendResult {
  mode: 'test' | 'all'
  sent: boolean
  reason?: string
  dryRun?: boolean
  recipients?: number
  accepted?: number
}

export function AdminEmailPage() {
  const [status, setStatus] = useState<EmailStatus | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [sending, setSending] = useState<'test' | 'all' | null>(null)
  const { confirm, dialog } = useConfirm()

  async function loadStatus() {
    try {
      const res = await apiFetch('/admin/notifications/email-status')
      if (!res.ok) {
        setError('Failed to load email status.')
        return
      }
      setStatus((await res.json()) as EmailStatus)
    } catch {
      setError('Failed to load email status.')
    }
  }

  useEffect(() => {
    loadStatus()
  }, [])

  async function handleSend(mode: 'test' | 'all') {
    setError(null)
    setSending(mode)
    try {
      const res = await apiFetch('/admin/notifications/send-new-jobs', {
        method: 'POST',
        body: JSON.stringify({ mode }),
      })
      const data = (await res.json().catch(() => null)) as SendResult | { error?: string } | null
      if (!res.ok || !data || 'error' in data) {
        setError((data as { error?: string })?.error ?? 'Send failed.')
        return
      }
      const result = data as SendResult
      if (result.sent) {
        toast.success(
          result.dryRun
            ? `Test email sent${result.recipients ? ` to ${status?.testRecipient ?? 'your test address'}` : ''}.`
            : `Sent to ${result.accepted ?? result.recipients ?? 0} user${(result.accepted ?? result.recipients) === 1 ? '' : 's'}.`,
        )
      } else {
        toast.error(`Not sent: ${result.reason ?? 'unknown reason'}.`)
      }
      await loadStatus()
    } catch {
      setError('Could not reach the server.')
    } finally {
      setSending(null)
    }
  }

  async function handleSendAll() {
    if (!status) return
    const ok = await confirm({
      title: `Email all ${status.recipientCount} users?`,
      message:
        'This sends the "New jobs just added" email to every subscribed user right now, bypassing the once-per-day limit. Opted-out users are skipped. This cannot be undone.',
      confirmLabel: 'Send to all',
      cancelLabel: 'Cancel',
      destructive: true,
    })
    if (ok) handleSend('all')
  }

  return (
    <>
      <header className="page-head">
        <div className="wrap">
          <div className="kicker">Admin</div>
          <h1>Email</h1>
          <p>Send the “New jobs just added” notification to users on demand.</p>
        </div>
      </header>

      <section className="pt-0 pb-24">
        <div className="wrap" style={{ display: 'grid', gap: 20, maxWidth: 720 }}>
          {error && <FormError message={error} />}

          {/* Config + recipient status */}
          <div style={CARD}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '16px 20px',
                borderBottom: '1px solid var(--line)',
              }}
            >
              <b style={{ fontSize: 14 }}>Delivery status</b>
              {status && (
                <span className={`pill${status.configured ? '' : ''}`} style={{ opacity: status.configured ? 1 : 0.7 }}>
                  {status.configured ? 'Configured' : 'Not configured'}
                </span>
              )}
            </div>

            {status === null ? (
              <div style={{ padding: 20, display: 'grid', gap: 10 }}>
                {Array.from({ length: 4 }).map((_, i) => (
                  <span key={i} className="sk" style={{ width: '60%', height: 12 }} />
                ))}
              </div>
            ) : (
              <dl
                className="grid grid-cols-1 gap-x-4 sm:grid-cols-[minmax(130px,max-content)_1fr]"
                style={{ margin: 0, padding: '8px 20px 16px', rowGap: 2, fontSize: 13.5 }}
              >
                <Row label="Sender">{status.from ?? <Muted>— not set —</Muted>}</Row>
                <Row label="Recipients">
                  <b className="tabular-nums">{status.recipientCount}</b> subscribed
                  {status.optedOutCount > 0 && (
                    <Muted> · {status.optedOutCount} opted out</Muted>
                  )}
                </Row>
                <Row label="Default mode">
                  {status.dryRunDefault ? (
                    <span>
                      Dry-run <Muted>(auto-sends only to test address)</Muted>
                    </span>
                  ) : (
                    <span>Live (auto-sends to all users)</span>
                  )}
                </Row>
                <Row label="Test address">{status.testRecipient ?? <Muted>— not set —</Muted>}</Row>
                <Row label="Sent today">
                  {status.sentTodayAt ? (
                    <span title={absoluteLocalTime(status.sentTodayAt)}>
                      {relativeTimeFromNow(status.sentTodayAt)}
                    </span>
                  ) : (
                    <Muted>Not yet today</Muted>
                  )}
                </Row>
              </dl>
            )}
          </div>

          {status && !status.configured && (
            <FormError message="Resend isn’t configured. Set RESEND_API_KEY and RESEND_FROM in the API environment, then reload." />
          )}

          {/* Actions */}
          <div style={{ ...CARD, padding: 20, display: 'grid', gap: 16 }}>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
              <div className="min-w-0">
                <b style={{ fontSize: 14 }}>Send a test</b>
                <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--muted-text)' }}>
                  Sends one preview to the test address{status?.testRecipient ? ` (${status.testRecipient})` : ''}. Safe
                  to run repeatedly.
                </p>
              </div>
              <Button
                variant="ghost"
                className="btn-sm inline-flex w-full items-center justify-center gap-1.5 sm:w-auto sm:flex-shrink-0"
                disabled={!status?.configured || sending !== null}
                onClick={() => handleSend('test')}
              >
                <Icon name="mail-outline" size={16} />
                {sending === 'test' ? 'Sending…' : 'Send test to me'}
              </Button>
            </div>

            <div
              className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4"
              style={{ borderTop: '1px solid var(--line)', paddingTop: 16 }}
            >
              <div className="min-w-0">
                <b style={{ fontSize: 14 }}>Send to all users</b>
                <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--muted-text)' }}>
                  Emails every subscribed user now, bypassing the once-per-day limit. Opted-out users are skipped.
                </p>
              </div>
              <Button
                variant="ghost"
                className="btn-danger inline-flex w-full items-center justify-center gap-1.5 sm:w-auto sm:flex-shrink-0"
                disabled={!status?.configured || sending !== null || (status?.recipientCount ?? 0) === 0}
                onClick={handleSendAll}
              >
                <Icon name="send-outline" size={16} />
                {sending === 'all' ? 'Sending…' : `Send to all${status ? ` (${status.recipientCount})` : ''}`}
              </Button>
            </div>
          </div>
        </div>
      </section>
      {dialog}
    </>
  )
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="pt-2.5 pb-0 sm:py-1.5" style={{ color: 'var(--muted-text)' }}>
        {label}
      </dt>
      <dd className="pt-0 pb-1 sm:py-1.5" style={{ margin: 0, color: 'var(--fg)' }}>
        {children}
      </dd>
    </>
  )
}

function Muted({ children }: { children: React.ReactNode }) {
  return <span style={{ color: 'var(--muted-text)' }}>{children}</span>
}
