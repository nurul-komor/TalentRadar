import { useEffect, useMemo, useState } from 'react'
import type { ApiTokenView, CreateApiTokenResponse } from '@job-hunter/shared'
import { apiFetch } from '../api/client'
import { Icon } from '../components/Icon'
import { FormError } from '../components/FormError'

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL ?? 'http://localhost:8787'

function formatDate(value: string | null): string {
  if (!value) return '—'
  return new Date(value).toLocaleString()
}

export function DeveloperPage() {
  const [tokens, setTokens] = useState<ApiTokenView[]>([])
  const [loading, setLoading] = useState(true)
  const [name, setName] = useState('')
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // The one-time plaintext secret, shown only right after creation.
  const [newSecret, setNewSecret] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  // Full secrets revealed on demand (eye icon), keyed by token id. Kept only in memory.
  const [revealed, setRevealed] = useState<Record<string, string>>({})
  const [revealError, setRevealError] = useState<Record<string, string>>({})
  const [revealingId, setRevealingId] = useState<string | null>(null)
  const [copiedId, setCopiedId] = useState<string | null>(null)

  async function load() {
    setLoading(true)
    try {
      const res = await apiFetch('/dev-tokens')
      const body = await res.json().catch(() => null)
      if (res.ok) setTokens((body?.tokens as ApiTokenView[]) ?? [])
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    load()
  }, [])

  async function createToken(e: React.FormEvent) {
    e.preventDefault()
    if (!name.trim()) {
      setError('Give the token a name so you can recognize it later.')
      return
    }
    setCreating(true)
    setError(null)
    setNewSecret(null)
    try {
      const res = await apiFetch('/dev-tokens', {
        method: 'POST',
        body: JSON.stringify({ name: name.trim() }),
      })
      const body = await res.json().catch(() => null)
      if (!res.ok) {
        setError(body?.error ?? 'Failed to create the token.')
        return
      }
      const created = body as CreateApiTokenResponse
      setNewSecret(created.token)
      setTokens((prev) => [created.record, ...prev])
      setName('')
    } finally {
      setCreating(false)
    }
  }

  async function revoke(token: ApiTokenView) {
    if (!window.confirm(`Revoke "${token.name}"? Any automation using it will stop working.`)) return
    setBusyId(token.id)
    setError(null)
    try {
      const res = await apiFetch(`/dev-tokens/${token.id}`, { method: 'DELETE' })
      if (!res.ok) {
        const body = await res.json().catch(() => null)
        setError(body?.error ?? `Couldn't revoke (HTTP ${res.status}).`)
        return
      }
      await load()
    } finally {
      setBusyId(null)
    }
  }

  async function copySecret() {
    if (!newSecret) return
    try {
      await navigator.clipboard.writeText(newSecret)
      setCopied(true)
      setTimeout(() => setCopied(false), 1800)
    } catch {
      /* clipboard blocked — user can select manually */
    }
  }

  // Toggle the full secret for a row. If already shown, hide it; otherwise fetch it from
  // the reveal endpoint (decrypted server-side) and keep it in memory only.
  async function toggleReveal(token: ApiTokenView) {
    setRevealError((prev) => {
      const next = { ...prev }
      delete next[token.id]
      return next
    })
    if (revealed[token.id]) {
      setRevealed((prev) => {
        const next = { ...prev }
        delete next[token.id]
        return next
      })
      return
    }
    setRevealingId(token.id)
    try {
      const res = await apiFetch(`/dev-tokens/${token.id}/reveal`)
      const body = await res.json().catch(() => null)
      if (res.ok && body?.token) {
        setRevealed((prev) => ({ ...prev, [token.id]: body.token as string }))
      } else {
        setRevealError((prev) => ({
          ...prev,
          [token.id]:
            'This token can’t be shown — it was created before reveal was enabled. Create a new one to use this feature.',
        }))
      }
    } finally {
      setRevealingId(null)
    }
  }

  async function copyRevealed(token: ApiTokenView) {
    const value = revealed[token.id]
    if (!value) return
    try {
      await navigator.clipboard.writeText(value)
      setCopiedId(token.id)
      setTimeout(() => setCopiedId((id) => (id === token.id ? null : id)), 1800)
    } catch {
      /* clipboard blocked — user can select manually */
    }
  }

  const curlExample = useMemo(
    () =>
      `curl -X POST "${API_BASE_URL}/pipeline/ingest" \\\n` +
      `  -H "authorization: Bearer ${newSecret ?? '<YOUR_TOKEN>'}" \\\n` +
      `  -H "content-type: application/json" \\\n` +
      `  -d @jobs.json`,
    [newSecret]
  )

  const active = tokens.filter((t) => !t.revokedAt)

  return (
    <div>
      <header className="page-head">
        <div className="wrap">
          <div className="kicker">Developer</div>
          <h1>API tokens</h1>
          <p className="sub">
            Long-lived tokens that let an external automation (e.g. your ChatGPT scheduled
            task) push jobs to <code>/pipeline/ingest</code> without your 7-day login token.
            A token is scoped to the sync pipeline only — it can't change your account.
          </p>
        </div>
      </header>

      <div className="wrap" style={{ paddingBottom: 56 }}>
        {error && <FormError message={error} />}

        {/* One-time secret reveal */}
        {newSecret && (
          <div className="mb-6 rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-4 animate-in fade-in slide-in-from-top-2">
            <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--fg)]">
              <Icon name="checkmark-circle-outline" style={{ fontSize: 18 }} />
              Token created — copy it now
            </div>
            <p className="mt-1 text-[12.5px] text-[var(--muted-text)]">
              This is the only time the full token is shown. Store it somewhere safe.
            </p>
            <div className="mt-3 flex items-center gap-2">
              <code className="flex-1 overflow-x-auto rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 py-2 font-mono text-[12.5px] text-[var(--fg)]">
                {newSecret}
              </code>
              <button
                type="button"
                onClick={copySecret}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--line)] px-3 py-2 text-[12.5px] font-medium text-[var(--fg)] transition-colors hover:bg-[var(--surface)]"
              >
                <Icon name={copied ? 'checkmark-outline' : 'copy-outline'} style={{ fontSize: 15 }} />
                {copied ? 'Copied' : 'Copy'}
              </button>
            </div>
          </div>
        )}

        {/* Create */}
        <form
          onSubmit={createToken}
          className="mb-8 flex flex-wrap items-end gap-3 rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4"
        >
          <label className="flex-1 min-w-[220px]">
            <span className="mb-1.5 block text-[12.5px] font-medium text-[var(--muted-text)]">
              Token name
            </span>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. ChatGPT daily sync"
              maxLength={60}
              className="w-full rounded-lg border border-[var(--line)] bg-[var(--surface-2)] px-3 py-2 text-[13.5px] text-[var(--fg)] outline-none focus:border-[var(--indigo)]"
            />
          </label>
          <button
            type="submit"
            disabled={creating}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--indigo)] px-4 py-2 text-[13px] font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            <Icon name="add-outline" style={{ fontSize: 16 }} />
            {creating ? 'Creating…' : 'Create token'}
          </button>
        </form>

        {/* List */}
        <h2 className="mb-3 text-[14px] font-semibold text-[var(--fg)]">
          Your tokens {active.length > 0 && <span className="text-[var(--muted-text)]">({active.length} active)</span>}
        </h2>
        {loading ? (
          <div className="space-y-2">
            {[0, 1].map((i) => (
              <div key={i} className="sk h-14 rounded-xl" />
            ))}
          </div>
        ) : tokens.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[var(--line)] p-8 text-center text-[13px] text-[var(--muted-text)]">
            <Icon name="lock-closed-outline" style={{ fontSize: 22 }} />
            <p className="mt-2">No tokens yet. Create one above for your ChatGPT sync.</p>
          </div>
        ) : (
          <ul className="space-y-2">
            {tokens.map((t) => (
              <li
                key={t.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--line)] bg-[var(--surface)] px-4 py-3"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-[13.5px] font-medium text-[var(--fg)]">{t.name}</span>
                    {t.revokedAt && (
                      <span className="rounded-md border border-[var(--line)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--muted-text)]">
                        Revoked
                      </span>
                    )}
                  </div>
                  {revealed[t.id] ? (
                    <div className="mt-1.5 flex items-center gap-2">
                      <code className="overflow-x-auto rounded-lg border border-[var(--line)] bg-[var(--surface-2)] px-2.5 py-1.5 font-mono text-[11.5px] text-[var(--fg)]">
                        {revealed[t.id]}
                      </code>
                      <button
                        type="button"
                        onClick={() => copyRevealed(t)}
                        className="inline-flex items-center gap-1 rounded-lg border border-[var(--line)] px-2 py-1.5 text-[11.5px] font-medium text-[var(--muted-text)] transition-colors hover:text-[var(--fg)]"
                      >
                        <Icon
                          name={copiedId === t.id ? 'checkmark-outline' : 'copy-outline'}
                          style={{ fontSize: 13 }}
                        />
                        {copiedId === t.id ? 'Copied' : 'Copy'}
                      </button>
                    </div>
                  ) : (
                    <div className="mt-0.5 font-mono text-[11.5px] text-[var(--muted-text)]">
                      {t.prefix}••••••  ·  created {formatDate(t.createdAt)}  ·  last used {formatDate(t.lastUsedAt)}
                    </div>
                  )}
                  {revealError[t.id] && (
                    <div className="mt-1 text-[11.5px] text-[var(--muted-text)]">{revealError[t.id]}</div>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => toggleReveal(t)}
                    disabled={revealingId === t.id}
                    aria-label={revealed[t.id] ? 'Hide token' : 'View token'}
                    title={revealed[t.id] ? 'Hide token' : 'View token'}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--line)] px-3 py-1.5 text-[12px] font-medium text-[var(--muted-text)] transition-colors hover:text-[var(--fg)] disabled:opacity-50"
                  >
                    <Icon
                      name={revealed[t.id] ? 'eye-off-outline' : 'eye-outline'}
                      style={{ fontSize: 14 }}
                    />
                    {revealed[t.id] ? 'Hide' : revealingId === t.id ? '…' : 'View'}
                  </button>
                  {!t.revokedAt && (
                    <button
                      type="button"
                      onClick={() => revoke(t)}
                      disabled={busyId === t.id}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--line)] px-3 py-1.5 text-[12px] font-medium text-[var(--muted-text)] transition-colors hover:text-[var(--fg)] disabled:opacity-50"
                    >
                      <Icon name="trash-outline" style={{ fontSize: 14 }} />
                      Revoke
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}

        {/* How to use */}
        <h2 className="mt-10 mb-3 text-[14px] font-semibold text-[var(--fg)]">Use it with ChatGPT</h2>
        <p className="mb-3 text-[13px] text-[var(--muted-text)]">
          Paste the token into your ChatGPT "Daily AI Job Hunter" task's curl. It replaces the
          weekly login token, so the daily sync keeps working without re-authenticating.
        </p>
        <pre className="overflow-x-auto rounded-xl border border-[var(--line)] bg-[var(--surface-2)] p-4 font-mono text-[12px] leading-relaxed text-[var(--fg)]">
          {curlExample}
        </pre>
      </div>
    </div>
  )
}
