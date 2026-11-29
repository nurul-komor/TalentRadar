import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { emptyResume } from '@job-hunter/shared'
import type { Profile, Resume } from '@job-hunter/shared'
import { apiFetch } from '../api/client'
import { Button } from '@/components/ui/button'
import { Icon } from '../components/Icon'
import { materialFileName } from '../lib/filename'

// The structured resume carries free-form date strings; CV extraction can also leave
// a literal "null"/"undefined" in a URL field. Treat those — and blanks — as empty so
// the rendered CV never shows "https://null" or a stray "undefined".
function clean(value: string | null | undefined): string | null {
  if (!value) return null
  const v = value.trim()
  if (!v || v.toLowerCase() === 'null' || v.toLowerCase() === 'undefined') return null
  return v
}

function stripScheme(url: string): string {
  return url.replace(/^https?:\/\//i, '').replace(/\/$/, '')
}

function withScheme(url: string): string {
  return /^https?:\/\//i.test(url) ? url : `https://${url}`
}

function dateRange(startDate: string, endDate: string | null): string {
  const start = clean(startDate)
  const end = clean(endDate)
  if (start && end) return `${start} – ${end}`
  if (start) return `${start} – Present`
  return end ?? ''
}

function resumeIsEmpty(resume: Resume): boolean {
  return (
    !clean(resume.fullName) &&
    !clean(resume.headline) &&
    !clean(resume.summary) &&
    resume.experience.length === 0 &&
    resume.projects.length === 0 &&
    resume.skillGroups.length === 0 &&
    resume.education.length === 0
  )
}

export function GeneratedCvPage() {
  const [profile, setProfile] = useState<Profile | null>(null)
  const [resume, setResume] = useState<Resume>(emptyResume)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [downloading, setDownloading] = useState(false)
  const [downloadError, setDownloadError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    apiFetch('/profile')
      .then(async (res) => {
        if (cancelled) return
        if (!res.ok) {
          setLoadError(true)
          return
        }
        const data: Profile = await res.json()
        setProfile(data)
        setResume({ ...emptyResume(), ...data.resume })
      })
      .catch(() => {
        if (!cancelled) setLoadError(true)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

  async function handleDownloadPdf() {
    setDownloadError(null)
    setDownloading(true)
    try {
      const res = await apiFetch('/profile/cv/export')
      if (!res.ok) {
        setDownloadError('Failed to generate the PDF. Try printing to PDF instead.')
        return
      }
      const blob = await res.blob()
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = materialFileName({ fullName: resume.fullName, kind: 'cv', ext: 'pdf' })
      document.body.appendChild(link)
      link.click()
      link.remove()
      URL.revokeObjectURL(url)
    } catch {
      setDownloadError('Failed to generate the PDF. Try printing to PDF instead.')
    } finally {
      setDownloading(false)
    }
  }

  const name = clean(resume.fullName) ?? clean(profile?.username) ?? 'Your name'
  const email = clean(profile?.email)
  const phone = clean(resume.phone)
  const city = clean(resume.location?.city)
  const country = clean(resume.location?.country)
  const place = [city, country].filter(Boolean).join(', ')
  const linkedin = clean(resume.linkedin)
  const github = clean(resume.github)
  const links = resume.links.map(clean).filter((l): l is string => l !== null)

  const contactItems: Array<{ label: string; href?: string }> = []
  if (place) contactItems.push({ label: place })
  if (phone) contactItems.push({ label: phone, href: `tel:${phone}` })
  if (email) contactItems.push({ label: email, href: `mailto:${email}` })
  if (linkedin) contactItems.push({ label: stripScheme(linkedin), href: withScheme(linkedin) })
  if (github) contactItems.push({ label: stripScheme(github), href: withScheme(github) })
  for (const link of links) contactItems.push({ label: stripScheme(link), href: withScheme(link) })

  return (
    <div className="page-enter min-h-screen bg-muted/40 print:bg-white">
      {/* Toolbar — screen only; hidden when printing / saving to PDF */}
      <div className="sticky top-0 z-10 border-b border-border bg-background/80 backdrop-blur print:hidden">
        <div className="mx-auto flex max-w-[860px] items-center gap-3 px-4 py-3">
          <Link
            to="/profile"
            className="inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
          >
            <Icon name="arrow-back-outline" style={{ fontSize: 16 }} /> Profile
          </Link>
          <span className="ml-1 text-sm font-semibold text-foreground">Generated CV</span>
          <div className="ml-auto flex items-center gap-2">
            <Button type="button" variant="outline" onClick={() => window.print()}>
              <Icon name="print-outline" style={{ fontSize: 16 }} /> Print
            </Button>
            <Button type="button" onClick={handleDownloadPdf} disabled={downloading}>
              <Icon name="download-outline" style={{ fontSize: 16 }} />
              {downloading ? 'Preparing…' : 'Download PDF'}
            </Button>
          </div>
        </div>
        {downloadError && (
          <div className="mx-auto max-w-[860px] px-4 pb-2 text-xs text-destructive">{downloadError}</div>
        )}
      </div>

      <div className="mx-auto max-w-[860px] px-4 py-8 print:max-w-none print:p-0">
        {loading ? (
          <div className="skeleton rounded-xl bg-white p-10" aria-hidden="true">
            <div className="sk" style={{ width: '40%', height: 28 }} />
            <div className="sk" style={{ width: '60%', marginTop: 12 }} />
            <div className="sk" style={{ width: '90%', marginTop: 24 }} />
            <div className="sk" style={{ width: '85%', marginTop: 8 }} />
          </div>
        ) : loadError ? (
          <div className="rounded-xl border border-border bg-card p-10 text-center">
            <p className="font-semibold text-foreground">Couldn't load your profile.</p>
            <p className="mt-1 text-sm text-muted-foreground">Please try again in a moment.</p>
          </div>
        ) : resumeIsEmpty(resume) ? (
          <div className="rounded-xl border border-dashed border-border bg-card p-10 text-center">
            <p className="font-semibold text-foreground">Not enough profile data to generate a CV yet.</p>
            <p className="mt-1 text-sm text-muted-foreground">
              Add your headline, summary, experience and skills on your profile, then come back.
            </p>
            <Link
              to="/profile"
              className="mt-4 inline-flex items-center gap-1.5 text-sm font-semibold text-primary hover:underline"
            >
              <Icon name="person-outline" style={{ fontSize: 16 }} /> Go to profile
            </Link>
          </div>
        ) : (
          // The CV sheet renders as paper (always light) in both themes so it reads as a
          // document and prints correctly regardless of the app's theme.
          <article className="mx-auto rounded-xl bg-white p-10 text-slate-900 shadow-sm ring-1 ring-black/5 print:rounded-none print:p-0 print:shadow-none print:ring-0 sm:p-12">
            {/* Header */}
            <header className="border-b border-slate-200 pb-5">
              <h1 className="text-3xl font-bold tracking-tight text-slate-900">{name}</h1>
              {clean(resume.headline) && (
                <p className="mt-1 text-base font-medium text-slate-600">{resume.headline}</p>
              )}
              {contactItems.length > 0 && (
                <p className="mt-3 flex flex-wrap gap-x-3 gap-y-1 text-[13px] text-slate-600">
                  {contactItems.map((item, i) => (
                    <span key={i} className="inline-flex items-center">
                      {i > 0 && <span className="mr-3 text-slate-300">·</span>}
                      {item.href ? (
                        <a href={item.href} className="hover:text-slate-900 hover:underline">
                          {item.label}
                        </a>
                      ) : (
                        item.label
                      )}
                    </span>
                  ))}
                </p>
              )}
            </header>

            {clean(resume.summary) && (
              <Section title="Summary">
                <p className="whitespace-pre-line text-[13.5px] leading-relaxed text-slate-700">
                  {resume.summary}
                </p>
              </Section>
            )}

            {resume.experience.length > 0 && (
              <Section title="Experience">
                <div className="space-y-4">
                  {resume.experience.map((exp, i) => (
                    <div key={i} className="break-inside-avoid">
                      <div className="flex items-baseline justify-between gap-4">
                        <h3 className="text-[14px] font-semibold text-slate-900">
                          {clean(exp.role)}
                          {clean(exp.company) && (
                            <span className="font-normal text-slate-600"> · {exp.company}</span>
                          )}
                        </h3>
                        <span className="shrink-0 text-[12px] text-slate-500">
                          {dateRange(exp.startDate, exp.endDate)}
                        </span>
                      </div>
                      {exp.bullets.length > 0 && (
                        <ul className="mt-1.5 list-disc space-y-1 pl-5 text-[13px] leading-relaxed text-slate-700 marker:text-slate-400">
                          {exp.bullets.filter(Boolean).map((b, j) => (
                            <li key={j}>{b}</li>
                          ))}
                        </ul>
                      )}
                    </div>
                  ))}
                </div>
              </Section>
            )}

            {resume.projects.length > 0 && (
              <Section title="Projects">
                <div className="space-y-4">
                  {resume.projects.map((proj, i) => (
                    <div key={i} className="break-inside-avoid">
                      <div className="flex items-baseline justify-between gap-4">
                        <h3 className="text-[14px] font-semibold text-slate-900">
                          {clean(proj.url) ? (
                            <a
                              href={withScheme(proj.url!)}
                              className="hover:underline"
                              target="_blank"
                              rel="noreferrer noopener"
                            >
                              {clean(proj.name)}
                            </a>
                          ) : (
                            clean(proj.name)
                          )}
                          {clean(proj.role) && (
                            <span className="font-normal text-slate-600"> · {proj.role}</span>
                          )}
                        </h3>
                      </div>
                      {proj.technologies.length > 0 && (
                        <p className="mt-0.5 text-[12px] text-slate-500">
                          {proj.technologies.filter(Boolean).join(' · ')}
                        </p>
                      )}
                      {proj.bullets.length > 0 && (
                        <ul className="mt-1.5 list-disc space-y-1 pl-5 text-[13px] leading-relaxed text-slate-700 marker:text-slate-400">
                          {proj.bullets.filter(Boolean).map((b, j) => (
                            <li key={j}>{b}</li>
                          ))}
                        </ul>
                      )}
                    </div>
                  ))}
                </div>
              </Section>
            )}

            {resume.skillGroups.length > 0 && (
              <Section title="Skills">
                <div className="space-y-1.5">
                  {resume.skillGroups.map((group, i) => (
                    <p key={i} className="text-[13px] leading-relaxed text-slate-700">
                      {clean(group.category) && (
                        <span className="font-semibold text-slate-900">{group.category}: </span>
                      )}
                      {group.skills.filter(Boolean).join(', ')}
                    </p>
                  ))}
                </div>
              </Section>
            )}

            {resume.education.length > 0 && (
              <Section title="Education">
                <div className="space-y-2">
                  {resume.education.map((edu, i) => (
                    <div key={i} className="break-inside-avoid text-[13px] leading-relaxed">
                      <span className="font-semibold text-slate-900">{clean(edu.institution)}</span>
                      {clean(edu.credential) && (
                        <span className="text-slate-600"> — {edu.credential}</span>
                      )}
                    </div>
                  ))}
                </div>
              </Section>
            )}
          </article>
        )}
      </div>
    </div>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mt-6">
      <h2 className="mb-2 text-[11px] font-bold uppercase tracking-[0.12em] text-slate-500">{title}</h2>
      {children}
    </section>
  )
}
