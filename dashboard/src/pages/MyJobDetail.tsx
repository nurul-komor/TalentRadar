import { Icon } from '../components/Icon'
import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import type { Profile, UserJob, UserJobVisibility } from '@job-hunter/shared'
import { SCORE_FACTOR_CAPS, SCORE_FACTOR_LABELS } from '@job-hunter/shared'
import { apiFetch } from '../api/client'
import { PublicNav } from '../components/Nav'
import { FormError } from '../components/FormError'
import { Pill } from '../components/Pill'
import { ScoreRing } from '../components/ScoreRing'
import { LogoChip } from '../components/LogoChip'
import { ApplyDrawer } from '../components/ApplyDrawer'
import { Footer } from '../components/Footer'
import { absoluteLocalTime, relativeTimeFromNow } from '../lib/relativeTime'

function formatSalary(job: Pick<UserJob, 'salaryMin' | 'salaryMax'>): string {
  if (job.salaryMin == null && job.salaryMax == null) return 'N/A'
  if (job.salaryMin != null && job.salaryMax != null) {
    return `$${job.salaryMin.toLocaleString()} – $${job.salaryMax.toLocaleString()}`
  }
  return `$${(job.salaryMin ?? job.salaryMax)?.toLocaleString()}`
}

// Posted/added dates read as "2 hours ago" against the browser clock, with the
// exact local timestamp kept in the tooltip.
function PostedAt({ value }: { value: string | null | undefined }) {
  if (!value) return <>N/A</>
  return <span title={absoluteLocalTime(value)}>{relativeTimeFromNow(value)}</span>
}

function hostFromUrl(url: string | null): string | null {
  if (!url) return null
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return null
  }
}

export function MyJobDetailPage() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const [job, setJob] = useState<UserJob | null>(null)
  const [profile, setProfile] = useState<Profile | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [syncBusy, setSyncBusy] = useState(false)
  const [syncMessage, setSyncMessage] = useState<string | null>(null)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [scoreExpanded, setScoreExpanded] = useState(false)

  useEffect(() => {
    apiFetch(`/user-jobs/${id}`).then(async (res) => {
      if (!res.ok) {
        setError(res.status === 404 ? 'Job not found.' : 'Failed to load job.')
        return
      }
      setJob(await res.json())
    })
    apiFetch('/profile')
      .then((res) => (res.ok ? (res.json() as Promise<Profile>) : null))
      .then(setProfile)
      .catch(() => setProfile(null))
  }, [id])

  async function toggleVisibility() {
    if (!job?._id) return
    const next: UserJobVisibility = job.visibility === 'private' ? 'public' : 'private'
    setBusy(true)
    try {
      const res = await apiFetch(`/user-jobs/${job._id}`, {
        method: 'PATCH',
        body: JSON.stringify({ visibility: next }),
      })
      if (res.ok) setJob(await res.json())
    } finally {
      setBusy(false)
    }
  }

  // Re-fetch this job from its original URL and refresh the stored fields in
  // place. Only available for link-synced jobs (those that carry a `url`).
  async function forceSync() {
    if (!job?._id || syncBusy) return
    setSyncBusy(true)
    setSyncMessage(null)
    try {
      const res = await apiFetch(`/user-jobs/${job._id}/resync`, { method: 'POST' })
      const body = await res.json().catch(() => null)
      if (!res.ok) {
        setSyncMessage(body?.error ?? 'Force sync failed.')
        return
      }
      setJob(body)
      setSyncMessage('Synced from source.')
    } catch {
      setSyncMessage('Force sync failed.')
    } finally {
      setSyncBusy(false)
    }
  }

  async function remove() {
    if (!job?._id) return
    setBusy(true)
    try {
      const res = await apiFetch(`/user-jobs/${job._id}`, { method: 'DELETE' })
      if (res.ok) {
        navigate('/jobs')
        return
      }
    } finally {
      setBusy(false)
    }
  }

  if (!job && !error) {
    return (
      <div>
        <PublicNav />
        <div className="wrap crumbs" aria-hidden="true">
          <div className="sk" style={{ width: 40 }} />
          <span>/</span>
          <div className="sk" style={{ width: 140 }} />
        </div>

        <div className="wrap job-layout" aria-hidden="true" aria-busy="true">
          <div>
            <div className="job-head">
              <div className="sk" style={{ width: 56, height: 56, borderRadius: 14, flex: '0 0 auto' }} />
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12, flex: 1 }}>
                <div className="sk" style={{ width: '60%', height: 26 }} />
                <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
                  <div className="sk" style={{ width: 110 }} />
                  <div className="sk" style={{ width: 90 }} />
                  <div className="sk" style={{ width: 120 }} />
                  <div className="sk" style={{ width: 100 }} />
                </div>
                <div style={{ display: 'flex', gap: 8 }}>
                  <div className="sk" style={{ width: 90, height: 22, borderRadius: 999 }} />
                  <div className="sk" style={{ width: 70, height: 22, borderRadius: 999 }} />
                </div>
              </div>
            </div>

            <div className="prose" style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 24 }}>
              <div className="sk" style={{ width: 140, height: 20 }} />
              <div className="sk" style={{ width: '100%' }} />
              <div className="sk" style={{ width: '96%' }} />
              <div className="sk" style={{ width: '90%' }} />
              <div className="sk" style={{ width: '98%' }} />
              <div className="sk" style={{ width: '70%' }} />
            </div>
          </div>

          <aside className="evidence">
            <div className="ev-card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div className="sk" style={{ width: '50%', height: 18 }} />
              <div className="sk" style={{ width: '100%' }} />
              <div className="sk" style={{ width: '100%' }} />
              <div className="sk" style={{ width: '100%' }} />
            </div>
            <div className="ev-card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div className="sk" style={{ width: '60%' }} />
              <div className="sk" style={{ width: '40%' }} />
            </div>
          </aside>
        </div>
      </div>
    )
  }

  if (error || !job) {
    return (
      <div>
        <PublicNav />
        <div className="wrap" style={{ marginTop: 24 }}>
          <FormError message={error ?? 'Job not found.'} />
        </div>
      </div>
    )
  }

  const sourceHost = hostFromUrl(job.url)

  return (
    <div>
      <PublicNav />
      <div className="wrap crumbs">
        <Link to="/jobs">Jobs</Link>
        <span>/</span>
        <span>{job.title}</span>
      </div>

      <div className="wrap job-layout">
        <div>
          <div className="job-head">
            <LogoChip name={job.company} size={56} />
            <div>
              <div className="flex items-center gap-3 flex-wrap">
                <h1>{job.title}</h1>
                {job.url && (
                  <a
                    href={job.url}
                    target="_blank"
                    rel="noreferrer"
                    className="title-link"
                    title="View original posting"
                    aria-label="View original posting"
                  >
                    <Icon name="open-outline" style={{ fontSize: 18 }} />
                  </a>
                )}
              </div>
              <div className="meta">
                <span>
                  <Icon name="business-outline" />
                  {job.company}
                </span>
                <span>
                  <Icon name="location-outline" />
                  {job.location ?? 'Location unknown'}
                </span>
                <span>
                  <Icon name="wallet-outline" />
                  {formatSalary(job)}
                </span>
                <span>
                  <Icon name="calendar-outline" />
                  <PostedAt value={job.createdAt} />
                </span>
              </div>
              <div className="flex gap-1.5 mt-3 flex-wrap" style={{ marginTop: 12 }}>
                <Pill tone={job.visibility === 'public' ? 'verified' : 'mono'}>
                  {job.visibility === 'public' ? 'Public' : 'Private'}
                </Pill>
                <Pill tone="mono">Added by you</Pill>
              </div>
            </div>
          </div>

          <div className="prose">
            <h2>Description</h2>
            {job.description ? (
              <p style={{ whiteSpace: 'pre-wrap' }}>{job.description}</p>
            ) : (
              <p style={{ color: 'var(--muted-text)' }}>No description added for this job.</p>
            )}
          </div>
        </div>

        <aside className="evidence">
          {job.score != null && job.scoreBreakdown && (
            <div className="ev-card">
              <button
                type="button"
                className="head w-full cursor-pointer appearance-none border-0 bg-transparent p-0 text-left"
                aria-expanded={scoreExpanded}
                onClick={() => setScoreExpanded((v) => !v)}
              >
                <div>
                  <div className="t">Match score</div>
                  <div className="v">
                    {job.source === 'chatgpt' ? 'Synced via ChatGPT' : 'Scored'}
                  </div>
                </div>
                <ScoreRing score={job.score} size={56} strokeWidth={5} />
              </button>
              {scoreExpanded && (
              <div className="score-reveal">
              <div className="bars">
                {(Object.keys(SCORE_FACTOR_CAPS) as Array<keyof typeof SCORE_FACTOR_CAPS>).map((k) => {
                  const value = job.scoreBreakdown?.[k] ?? 0
                  const pct = Math.round((value / SCORE_FACTOR_CAPS[k]) * 100)
                  return (
                    <div className="bar-row" key={k}>
                      <span className="lbl">{SCORE_FACTOR_LABELS[k]}</span>
                      <div className="flex-1 h-1.5 rounded-full bg-surface-2 overflow-hidden">
                        <div className="bar-fill" style={{ width: `${pct}%` }} />
                      </div>
                      <span className="pct">
                        {value}/{SCORE_FACTOR_CAPS[k]}
                      </span>
                    </div>
                  )
                })}
              </div>
              {(job.classification === 'high' || job.classification === 'good' || job.eligible === false) && (
                <div className="mt-3 flex items-center gap-2">
                  {(job.classification === 'high' || job.classification === 'good') && (
                    <span className="inline-flex items-center rounded-lg border border-[var(--line)] bg-[var(--surface-2)] px-2 py-0.5 text-[11px] font-medium text-[var(--muted-text)]">
                      {{ high: 'High priority', good: 'Good match' }[job.classification]}
                    </span>
                  )}
                  {job.eligible === false && (
                    <span className="inline-flex items-center rounded-lg border border-[var(--line)] px-2 py-0.5 text-[11px] font-medium text-[var(--muted-text)]">
                      Ineligible
                    </span>
                  )}
                </div>
              )}
              </div>
              )}
            </div>
          )}
          <div className="ev-card">
            <div className="ev-kv">
              <div>
                <div className="t">Compensation</div>
                <div className="v">{formatSalary(job)}</div>
              </div>
              <div>
                <div className="t">Visibility</div>
                <div className="v">{job.visibility === 'public' ? 'Public' : 'Private'}</div>
              </div>
            </div>
          </div>

          {job.url && (
            <div className="ev-card">
              <div className="src-link">
                <span className="fav">{(sourceHost ?? job.company).slice(0, 2).toUpperCase()}</span>
                <div>
                  <span>{job.company}</span>
                  <small>{sourceHost ? `via ${sourceHost}` : 'Added manually'}</small>
                </div>
              </div>
            </div>
          )}

          <div className="ev-card">
            <div className="ev-actions">
              <button type="button" className="btn btn-indigo" onClick={() => setDrawerOpen(true)}>
                Apply
              </button>
              <button type="button" className="btn btn-ghost" disabled={busy} onClick={toggleVisibility}>
                Make {job.visibility === 'private' ? 'public' : 'private'}
              </button>
              {job.url && (
                <button type="button" className="btn btn-ghost" disabled={syncBusy} onClick={forceSync}>
                  <Icon name="refresh-outline" />
                  {syncBusy ? 'Syncing…' : 'Force sync'}
                </button>
              )}
              <button type="button" className="btn btn-ghost aj-danger" disabled={busy} onClick={remove}>
                <Icon name="trash-outline" />
                Delete
              </button>
            </div>
            {syncMessage && <p className="ev-sync-msg">{syncMessage}</p>}
          </div>
        </aside>
      </div>

      <ApplyDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        sourceId="userJob"
        sourceJobId={job._id ?? ''}
        company={job.company}
        title={job.title}
        applyUrl={job.url}
        profile={profile}
        onProfileChange={setProfile}
      />

      <Footer />
    </div>
  )
}
