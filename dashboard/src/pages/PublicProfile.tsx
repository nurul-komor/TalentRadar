import { useEffect, useRef, useState } from 'react'
import { useParams, Link } from 'react-router-dom'
import type { PublicProfile } from '@job-hunter/shared'
import { apiFetch } from '../api/client'

type LoadState =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'notfound' }
  | { status: 'ready'; data: PublicProfile }

function normalizeUrl(value: string): string {
  return /^https?:\/\//i.test(value) ? value : `https://${value}`
}

// Resume data can carry a bare "null"/"undefined" string (from CV extraction) in
// place of a real URL. Treat those — and blanks — as "no link" so we never build a
// broken `https://null` iframe.
function cleanUrl(value: string | null | undefined): string | null {
  if (!value) return null
  const v = value.trim()
  if (!v || v.toLowerCase() === 'null' || v.toLowerCase() === 'undefined') return null
  return normalizeUrl(v)
}

function linkLabel(value: string): string {
  return value.replace(/^https?:\/\//i, '').replace(/\/$/, '')
}

// Turn a Cloudinary raw delivery URL into a forced-download URL by inserting the
// `fl_attachment` flag after `/upload/`, so the browser saves the original CV file
// instead of opening it inline. Any non-Cloudinary URL is returned unchanged.
function cvDownloadUrl(url: string): string {
  const marker = '/upload/'
  const idx = url.indexOf(marker)
  if (idx === -1) return url
  const insertAt = idx + marker.length
  return `${url.slice(0, insertAt)}fl_attachment/${url.slice(insertAt)}`
}

// Dark, single-accent palette mirroring the reference portfolio. One teal accent
// over a slate monochrome — no gradients, in line with the project styling rules.
const ACCENT = '#5eead4' // teal-300

// Brand/contact glyphs as inline SVG (lucide ships no brand marks). 24×24 viewBox.
function BrandIcon({ name }: { name: 'github' | 'linkedin' | 'mail' | 'phone' | 'globe' | 'resume' }) {
  const common = { width: 22, height: 22, 'aria-hidden': true as const }
  switch (name) {
    case 'github':
      return (
        <svg {...common} viewBox="0 0 24 24" fill="currentColor">
          <path d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.531 1.032 1.531 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0 1 12 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.02 10.02 0 0 0 22 12.017C22 6.484 17.522 2 12 2Z" />
        </svg>
      )
    case 'linkedin':
      return (
        <svg {...common} viewBox="0 0 24 24" fill="currentColor">
          <path d="M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286ZM5.337 7.433a2.062 2.062 0 0 1-2.063-2.065 2.064 2.064 0 1 1 2.063 2.065Zm1.782 13.019H3.555V9h3.564v11.452ZM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003Z" />
        </svg>
      )
    case 'mail':
      return (
        <svg {...common} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
          <rect x="2" y="4" width="20" height="16" rx="2" />
          <path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7" />
        </svg>
      )
    case 'phone':
      return (
        <svg {...common} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
          <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.127.96.36 1.903.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.907.34 1.85.573 2.81.7A2 2 0 0 1 22 16.92Z" />
        </svg>
      )
    case 'globe':
      return (
        <svg {...common} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
          <circle cx="12" cy="12" r="10" />
          <path d="M2 12h20M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10Z" />
        </svg>
      )
    case 'resume':
      return (
        <svg {...common} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
          <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
          <polyline points="14 2 14 8 20 8" />
          <path d="M12 12v6" />
          <path d="m9 15 3 3 3-3" />
        </svg>
      )
  }
}

function SocialLink({
  href,
  label,
  children,
}: {
  href: string
  label: string
  children: React.ReactNode
}) {
  return (
    <a
      href={href}
      target={href.startsWith('http') ? '_blank' : undefined}
      rel="noreferrer noopener"
      aria-label={label}
      className="pp-social block"
    >
      {children}
    </a>
  )
}

interface LinkPreviewData {
  image: string | null
  favicon: string | null
  title: string | null
  siteName: string | null
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

// Image-placeholder glyph used as the dummy preview when there's no live link or no
// OpenGraph image is available.
function PlaceholderGlyph() {
  return (
    <svg
      width="28"
      height="28"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <circle cx="9" cy="9" r="2" />
      <path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21" />
    </svg>
  )
}

// Preview of a project's own site beside the project. Fetches an OpenGraph preview
// (image/title) from the API via link-preview-js and shows the real thumbnail image
// — far more reliable than embedding the site, which most hosts block (X-Frame-
// Options). No link, or no image available → a neutral dummy-image placeholder.
function ProjectPreview({ url, name }: { url: string | null; name: string }) {
  // undefined = still loading; null = no preview available.
  const [data, setData] = useState<LinkPreviewData | null | undefined>(url ? undefined : null)
  const [imgError, setImgError] = useState(false)

  useEffect(() => {
    if (!url) {
      setData(null)
      return
    }
    let cancelled = false
    setData(undefined)
    setImgError(false)
    apiFetch(`/public/link-preview?url=${encodeURIComponent(url)}`)
      .then(async (r) => {
        if (cancelled) return
        setData(r.ok ? ((await r.json()) as LinkPreviewData) : null)
      })
      .catch(() => {
        if (!cancelled) setData(null)
      })
    return () => {
      cancelled = true
    }
  }, [url])

  const showImage = !!data && !!data.image && !imgError

  const body = (
    <>
      {data === undefined ? (
        <div className="absolute inset-0 animate-pulse bg-slate-700/40" />
      ) : showImage ? (
        <img
          src={data!.image!}
          alt={`${name} preview`}
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setImgError(true)}
          className="absolute inset-0 h-full w-full object-cover object-top"
        />
      ) : (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 text-slate-500">
          <PlaceholderGlyph />
          <span className="max-w-[90%] truncate text-[10px] font-medium uppercase tracking-wider">
            {url ? hostOf(url) : 'No live link'}
          </span>
        </div>
      )}
      {url && (
        <span className="absolute inset-0 flex items-center justify-center bg-slate-900/0 opacity-0 transition duration-200 group-hover/prev:bg-slate-900/50 group-hover/prev:opacity-100">
          <span
            className="inline-flex items-center gap-1 rounded-md bg-slate-900/90 px-2.5 py-1 text-[11px] font-semibold"
            style={{ color: ACCENT }}
          >
            Visit site →
          </span>
        </span>
      )}
    </>
  )

  const boxClass = 'relative w-full overflow-hidden rounded-md border border-slate-700 bg-slate-800'

  if (!url) {
    return (
      <div aria-hidden className={boxClass} style={{ paddingTop: '62%' }}>
        {body}
      </div>
    )
  }
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer noopener"
      aria-label={`Open ${name} live site`}
      className={`group/prev block ${boxClass}`}
      style={{ paddingTop: '62%' }}
    >
      {body}
    </a>
  )
}

// Bullet list that collapses past a threshold. Long résumé entries (8+ bullets)
// dominate the page, so show the first few and tuck the rest behind a toggle.
const BULLET_LIMIT = 4
function BulletList({ bullets }: { bullets: string[] }) {
  const [expanded, setExpanded] = useState(false)
  if (bullets.length === 0) return null
  const hasMore = bullets.length > BULLET_LIMIT
  const shown = expanded ? bullets : bullets.slice(0, BULLET_LIMIT)
  return (
    <>
      <ul className="mt-2 list-disc space-y-1 pl-4 text-sm leading-normal text-slate-400">
        {shown.map((bullet, bi) => (
          <li key={bi}>{bullet}</li>
        ))}
      </ul>
      {hasMore && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="mt-2 inline-flex items-center gap-1 text-xs font-semibold transition-colors hover:brightness-110"
          style={{ color: ACCENT }}
          aria-expanded={expanded}
        >
          {expanded ? 'Show less' : `Show ${bullets.length - BULLET_LIMIT} more`}
          <svg
            width="13"
            height="13"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2.5}
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden
            className={expanded ? 'rotate-180 transition-transform' : 'transition-transform'}
          >
            <path d="m6 9 6 6 6-6" />
          </svg>
        </button>
      )}
    </>
  )
}

function CenteredNotice({ children }: { children: React.ReactNode }) {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center bg-slate-900 px-6 text-center text-slate-400">
      {children}
    </main>
  )
}

export function PublicProfilePage() {
  const { username } = useParams<{ username: string }>()
  const [state, setState] = useState<LoadState>({ status: 'loading' })
  const [activeSection, setActiveSection] = useState<string>('about')
  const glowRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!username) {
      setState({ status: 'notfound' })
      return
    }
    let cancelled = false
    setState({ status: 'loading' })
    apiFetch(`/public/profile/${encodeURIComponent(username)}`)
      .then(async (res) => {
        if (cancelled) return
        if (res.status === 404) return setState({ status: 'notfound' })
        if (!res.ok) return setState({ status: 'error' })
        setState({ status: 'ready', data: (await res.json()) as PublicProfile })
      })
      .catch(() => {
        if (!cancelled) setState({ status: 'error' })
      })
    return () => {
      cancelled = true
    }
  }, [username])

  // Reflect the person's name in the tab title for a real "shared link" feel.
  useEffect(() => {
    if (state.status !== 'ready') return
    const name = state.data.resume.fullName?.trim() || state.data.username
    const previous = document.title
    document.title = name
    return () => {
      document.title = previous
    }
  }, [state])

  // Entrance is a pure CSS animation (.pp-reveal in index.css) — time-based, so it
  // never leaves content stuck hidden the way a JS/rAF reveal can in a backgrounded
  // tab, and it's disabled under prefers-reduced-motion.

  // Cursor-following glow (a blurred solid circle, not a gradient) — the subtle
  // spotlight effect from the reference, within the no-gradient rule.
  useEffect(() => {
    if (state.status !== 'ready') return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    function onMove(e: MouseEvent) {
      const g = glowRef.current
      if (!g) return
      g.style.transform = `translate(${e.clientX - 300}px, ${e.clientY - 300}px)`
      g.style.opacity = '1'
    }
    window.addEventListener('mousemove', onMove)
    return () => window.removeEventListener('mousemove', onMove)
  }, [state])

  // Highlight the nav item for the section currently in view.
  useEffect(() => {
    if (state.status !== 'ready') return
    const sections = Array.from(document.querySelectorAll<HTMLElement>('section[id]'))
    if (sections.length === 0) return
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) setActiveSection(entry.target.id)
        }
      },
      { rootMargin: '-40% 0px -55% 0px', threshold: 0 }
    )
    sections.forEach((s) => observer.observe(s))
    return () => observer.disconnect()
  }, [state])

  if (state.status === 'loading') {
    return <main className="min-h-dvh bg-slate-900" aria-busy="true" />
  }

  if (state.status === 'notfound') {
    return (
      <CenteredNotice>
        <h1 className="text-3xl font-bold text-slate-200">Profile not found</h1>
        <p className="mt-3 max-w-sm text-sm text-slate-400">
          This profile link isn’t available. The handle may have changed or no longer exists.
        </p>
        <Link
          to="/"
          className="mt-6 text-sm font-semibold"
          style={{ color: ACCENT }}
        >
          Go home →
        </Link>
      </CenteredNotice>
    )
  }

  if (state.status === 'error') {
    return (
      <CenteredNotice>
        <h1 className="text-3xl font-bold text-slate-200">Something went wrong</h1>
        <p className="mt-3 text-sm text-slate-400">Couldn’t load this profile. Please try again.</p>
      </CenteredNotice>
    )
  }

  const { resume, email, cvFileUrl } = state.data
  const name = resume.fullName?.trim() || state.data.username
  const locationParts = [resume.location.city, resume.location.country].filter(Boolean)
  const summaryParagraphs = (resume.summary ?? '').split(/\n{2,}|\n/).map((s) => s.trim()).filter(Boolean)
  const extraLinks = resume.links.filter(Boolean)
  const allSkills = resume.skillGroups.flatMap((g) => g.skills).filter(Boolean)

  const navItems = [
    { id: 'about', label: 'About', show: true },
    { id: 'experience', label: 'Experience', show: resume.experience.length > 0 },
    { id: 'projects', label: 'Projects', show: resume.projects.length > 0 },
    { id: 'education', label: 'Education', show: resume.education.length > 0 },
  ].filter((i) => i.show)

  return (
    <div className="pp-page min-h-dvh bg-slate-900 font-sans leading-relaxed text-slate-400 antialiased selection:bg-teal-300/20 selection:text-teal-200">
      {/* Cursor spotlight — solid translucent teal, blurred. Hidden until first move. */}
      <div
        ref={glowRef}
        aria-hidden
        className="pointer-events-none fixed left-0 top-0 z-30 hidden h-[600px] w-[600px] rounded-full opacity-0 transition-opacity duration-300 lg:block"
        style={{ background: 'rgba(45,212,191,0.06)', filter: 'blur(100px)' }}
      />

      <div className="mx-auto min-h-dvh max-w-screen-xl px-6 py-12 font-sans md:px-12 md:py-16 lg:px-24 lg:py-0">
        <div className="lg:flex lg:justify-between lg:gap-4">
          {/* LEFT — sticky identity column */}
          <header className="lg:sticky lg:top-0 lg:flex lg:max-h-screen lg:w-[48%] lg:flex-col lg:justify-between lg:py-24">
            <div>
              {/* Spacing comes from the wrapper's flex gap, not per-element margins:
                  the app's global `h1,h2,h3{margin:0}` (unlayered) would otherwise
                  override Tailwind mt-* utilities here and collapse the gaps to 0. */}
              <div className="pp-reveal flex flex-col gap-3">
                <h1 className="text-4xl font-bold tracking-tight text-slate-200 sm:text-5xl">{name}</h1>
                {resume.headline && (
                  <h2 className="max-w-md text-lg font-medium leading-snug tracking-tight text-slate-200 sm:text-xl">
                    {resume.headline}
                  </h2>
                )}
                {locationParts.length > 0 && (
                  <p className="inline-flex items-center gap-1.5 text-sm text-slate-500">
                    <svg
                      width="15"
                      height="15"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={2}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden
                    >
                      <path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z" />
                      <circle cx="12" cy="10" r="3" />
                    </svg>
                    {locationParts.join(', ')}
                  </p>
                )}
              </div>

              {/* Section nav with the sliding-line indicator */}
              <nav className="pp-reveal hidden lg:block" aria-label="In-page jump">
                <ul className="mt-16 w-max">
                  {navItems.map((item) => {
                    const active = activeSection === item.id
                    return (
                      <li key={item.id}>
                        <a className="group flex items-center py-3" href={`#${item.id}`}>
                          <span
                            className={
                              'mr-4 h-px transition-all motion-reduce:transition-none ' +
                              (active
                                ? 'w-16 bg-slate-200'
                                : 'w-8 bg-slate-600 group-hover:w-16 group-hover:bg-slate-200')
                            }
                          />
                          <span
                            className={
                              'text-xs font-bold uppercase tracking-widest transition-colors ' +
                              (active ? 'text-slate-200' : 'text-slate-500 group-hover:text-slate-200')
                            }
                          >
                            {item.label}
                          </span>
                        </a>
                      </li>
                    )
                  })}
                </ul>
              </nav>
            </div>

            {/* Social / contact row */}
            <ul className="pp-reveal ml-1 mt-8 flex items-center gap-5" aria-label="Contact and social">
              {resume.github && (
                <li>
                  <SocialLink href={normalizeUrl(resume.github)} label="GitHub">
                    <BrandIcon name="github" />
                  </SocialLink>
                </li>
              )}
              {resume.linkedin && (
                <li>
                  <SocialLink href={normalizeUrl(resume.linkedin)} label="LinkedIn">
                    <BrandIcon name="linkedin" />
                  </SocialLink>
                </li>
              )}
              {extraLinks.map((link) => (
                <li key={link}>
                  <SocialLink href={normalizeUrl(link)} label={linkLabel(link)}>
                    <BrandIcon name="globe" />
                  </SocialLink>
                </li>
              ))}
              {email && (
                <li>
                  <SocialLink href={`mailto:${email}`} label="Email">
                    <BrandIcon name="mail" />
                  </SocialLink>
                </li>
              )}
              {resume.phone && (
                <li>
                  <SocialLink href={`tel:${resume.phone}`} label="Phone">
                    <BrandIcon name="phone" />
                  </SocialLink>
                </li>
              )}
              {cvFileUrl && (
                <li>
                  <a
                    href={cvDownloadUrl(cvFileUrl)}
                    download
                    rel="noreferrer noopener"
                    aria-label="Download résumé"
                    className="pp-social block"
                  >
                    <BrandIcon name="resume" />
                  </a>
                </li>
              )}
            </ul>
          </header>

          {/* RIGHT — scrolling content column */}
          <main className="pt-16 lg:w-[52%] lg:py-24">
            {/* About */}
            <section id="about" className="mb-16 scroll-mt-16 lg:mb-24 lg:scroll-mt-24" aria-label="About">
              <div className="pp-reveal space-y-4 text-slate-400">
                {summaryParagraphs.length > 0 ? (
                  summaryParagraphs.map((p, i) => <p key={i}>{p}</p>)
                ) : (
                  <p>{name} hasn’t written a summary yet.</p>
                )}
                {allSkills.length > 0 && (
                  <ul className="flex flex-wrap pt-2" aria-label="Skills">
                    {allSkills.map((skill) => (
                      <li key={skill} className="mb-2 mr-1.5">
                        <span
                          className="flex items-center rounded-full px-3 py-1 text-xs font-medium leading-5"
                          style={{ background: 'rgba(45,212,191,0.1)', color: ACCENT }}
                        >
                          {skill}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                {cvFileUrl && (
                  <p className="pt-2">
                    <a
                      href={cvFileUrl}
                      target="_blank"
                      rel="noreferrer noopener"
                      className="group inline-flex items-center font-semibold"
                      style={{ color: '#e2e8f0' }}
                    >
                      <span className="border-b border-transparent pb-px transition group-hover:border-teal-300">
                        Download Résumé
                      </span>
                      <span aria-hidden className="ml-1 transition-transform group-hover:translate-x-1">
                        →
                      </span>
                    </a>
                  </p>
                )}
              </div>
            </section>

            {/* Experience */}
            {resume.experience.length > 0 && (
              <section id="experience" className="mb-16 scroll-mt-16 lg:mb-24 lg:scroll-mt-24" aria-label="Experience">
                <ol className="group/list">
                  {resume.experience.map((entry, i) => (
                    <li key={i} className="pp-reveal mb-12">
                      <div className="group relative grid pb-1 transition-all sm:grid-cols-8 sm:gap-8 md:gap-4 lg:hover:!opacity-100 lg:group-hover/list:opacity-50">
                        <div className="absolute -inset-x-4 -inset-y-4 z-0 hidden rounded-md transition motion-reduce:transition-none lg:-inset-x-6 lg:block lg:group-hover:bg-slate-800/50 lg:group-hover:shadow-[inset_0_1px_0_0_rgba(148,163,184,0.1)]" />
                        <header className="z-10 mb-2 mt-1 text-xs font-semibold uppercase tracking-wide text-slate-500 sm:col-span-2">
                          {entry.startDate}
                          {(entry.startDate || entry.endDate) && ' — '}
                          {entry.endDate || 'Present'}
                        </header>
                        <div className="z-10 sm:col-span-6">
                          <h3 className="font-medium leading-snug text-slate-200">
                            {entry.role}
                            {entry.company && <span className="text-slate-200"> · {entry.company}</span>}
                          </h3>
                          <BulletList bullets={entry.bullets} />
                        </div>
                      </div>
                    </li>
                  ))}
                </ol>
              </section>
            )}

            {/* Projects */}
            {resume.projects.length > 0 && (
              <section id="projects" className="mb-16 scroll-mt-16 lg:mb-24 lg:scroll-mt-24" aria-label="Projects">
                <ol className="group/list">
                  {resume.projects.map((entry, i) => {
                    const projectUrl = cleanUrl(entry.url)
                    return (
                    <li key={i} className="pp-reveal mb-12">
                      <div className="group relative grid gap-4 pb-1 transition-all sm:grid-cols-8 sm:gap-8 md:gap-4 lg:hover:!opacity-100 lg:group-hover/list:opacity-50">
                        <div className="absolute -inset-x-4 -inset-y-4 z-0 hidden rounded-md transition motion-reduce:transition-none lg:-inset-x-6 lg:block lg:group-hover:bg-slate-800/50 lg:group-hover:shadow-[inset_0_1px_0_0_rgba(148,163,184,0.1)]" />
                        <div className="z-10 mb-3 sm:col-span-3 sm:mb-0">
                          <ProjectPreview url={projectUrl} name={entry.name} />
                        </div>
                        <div className="z-10 sm:col-span-5">
                          <h3 className="font-medium leading-snug text-slate-200">
                            {projectUrl ? (
                              <a
                                href={projectUrl}
                                target="_blank"
                                rel="noreferrer noopener"
                                className="pp-link group/link inline-flex items-baseline"
                              >
                                <span>{entry.name}</span>
                                <svg
                                  aria-hidden
                                  viewBox="0 0 24 24"
                                  width="16"
                                  height="16"
                                  fill="none"
                                  stroke="currentColor"
                                  strokeWidth={2}
                                  strokeLinecap="round"
                                  strokeLinejoin="round"
                                  className="ml-1 translate-y-px transition-transform group-hover/link:-translate-y-0.5 group-hover/link:translate-x-0.5"
                                >
                                  <path d="M7 17 17 7M8 7h9v9" />
                                </svg>
                              </a>
                            ) : (
                              entry.name
                            )}
                            {entry.role && <span className="text-slate-400"> · {entry.role}</span>}
                          </h3>
                          <BulletList bullets={entry.bullets} />
                          {entry.technologies.length > 0 && (
                            <ul className="mt-2 flex flex-wrap" aria-label="Technologies used">
                              {entry.technologies.map((tech) => (
                                <li key={tech} className="mr-1.5 mt-2">
                                  <span
                                    className="flex items-center rounded-full px-3 py-1 text-xs font-medium leading-5"
                                    style={{ background: 'rgba(45,212,191,0.1)', color: ACCENT }}
                                  >
                                    {tech}
                                  </span>
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      </div>
                    </li>
                    )
                  })}
                </ol>
              </section>
            )}

            {/* Education */}
            {resume.education.length > 0 && (
              <section id="education" className="mb-16 scroll-mt-16 lg:mb-24 lg:scroll-mt-24" aria-label="Education">
                <ol className="group/list">
                  {resume.education.map((entry, i) => (
                    <li key={i} className="pp-reveal mb-8">
                      <div className="group relative grid pb-1 transition-all sm:grid-cols-8 sm:gap-8 md:gap-4 lg:hover:!opacity-100 lg:group-hover/list:opacity-50">
                        <div className="absolute -inset-x-4 -inset-y-4 z-0 hidden rounded-md transition motion-reduce:transition-none lg:-inset-x-6 lg:block lg:group-hover:bg-slate-800/50 lg:group-hover:shadow-[inset_0_1px_0_0_rgba(148,163,184,0.1)]" />
                        <div className="z-10 sm:col-span-8">
                          <h3 className="font-medium leading-snug text-slate-200">{entry.institution}</h3>
                          {entry.credential && (
                            <p className="mt-1 text-sm leading-normal text-slate-400">{entry.credential}</p>
                          )}
                        </div>
                      </div>
                    </li>
                  ))}
                </ol>
              </section>
            )}

            <footer className="pp-reveal max-w-md pb-16 text-sm text-slate-500">
              <Link to="/" className="hover:text-slate-300">
                Powered by Job Hunter
              </Link>
            </footer>
          </main>
        </div>
      </div>

      {/* Floating promo CTA — invites visitors to build their own portfolio.
          Fixed bottom-right, above the cursor glow (z-30). Entrance reuses
          .pp-reveal with a short delay so it settles in after the page content;
          reduced-motion is covered by the global guard + .pp-reveal. */}
      <Link
        to="/register"
        aria-label="Create your own portfolio with Hunter"
        className="pp-reveal group fixed bottom-5 right-5 z-40 flex items-center gap-2.5 rounded-full border border-slate-700/80 bg-slate-800/90 py-2 pl-2.5 pr-3.5 text-sm font-medium text-slate-200 shadow-lg shadow-slate-950/40 backdrop-blur transition duration-200 [animation-delay:0.7s] hover:-translate-y-0.5 hover:border-teal-300/60 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-300/50 sm:bottom-6 sm:right-6"
      >
        <span className="flex h-6 w-6 shrink-0 items-center justify-center overflow-hidden rounded-full bg-slate-900 ring-1 ring-slate-700/80">
          <img src="/logo.png" alt="" className="h-4 w-4 object-contain" />
        </span>
        <span className="whitespace-nowrap">
          Create your <span className="text-teal-300">own portfolio</span>
        </span>
        <svg
          aria-hidden
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
          className="h-4 w-4 shrink-0 text-slate-400 transition-transform duration-200 group-hover:translate-x-0.5 group-hover:text-teal-300"
        >
          <path d="M5 12h14" />
          <path d="m12 5 7 7-7 7" />
        </svg>
      </Link>
    </div>
  )
}
