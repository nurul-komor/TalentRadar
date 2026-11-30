import type { GovtJobDetails, JobRequirements, Profile } from '@job-hunter/shared'

// The minimal slice of a job the filter reads. Both discovered jobs and user jobs
// resolve to (at least) this shape, so the filter treats them uniformly.
export interface FilterableJob {
  title: string
  company: string
  rawDescription: string
  location: string | null
  salaryMin: number | null
  salaryMax: number | null
  extractedRequirements: JobRequirements | null
  govtDetails?: GovtJobDetails | null
}

export interface EligibilityResult {
  // True when NO hard-eligibility failure applies. A hard failure overrides any
  // numeric score (§5) and forces the job out of the qualified shortlist.
  eligible: boolean
  // Hard-eligibility failures (work authorization, geo-exclusion, expired, unpaid).
  hardFailures: string[]
  // Whether the posting looks like a software-engineering role at all.
  relevant: boolean
  // Whether the posting trips a fake/scam/low-signal heuristic.
  suspicious: boolean
  // The union of every reason this job should be filtered out of the pipeline. Empty
  // means the job passes the filter stage. A job can pass eligibility (no hard fail)
  // yet still be filtered for being unrelated or suspicious.
  rejectReasons: string[]
}

// Signals that a posting is a software-engineering role. Deliberately broad: the
// filter should only reject *clearly* unrelated categories, never a legitimate
// engineering role with unusual wording.
const DEV_KEYWORDS = [
  'developer', 'engineer', 'programmer', 'software', 'full stack', 'fullstack', 'full-stack',
  'backend', 'back-end', 'back end', 'frontend', 'front-end', 'front end', 'web developer',
  'laravel', 'php', 'react', 'next.js', 'nextjs', 'node', 'node.js', 'nodejs', 'typescript',
  'javascript', 'python', 'java', 'golang', 'ruby', 'rails', 'django', 'devops', 'sre',
  'api', 'rest', 'graphql', 'sql', 'mysql', 'mongodb', 'database', 'microservice', 'saas',
]

// Geo-locks that exclude an applicant outside the named region. Each entry pairs the
// detection patterns with the region tokens that would satisfy the lock — if the
// candidate's eligibility countries include one of those tokens, the lock does not
// exclude them.
const GEO_LOCKS: Array<{ patterns: RegExp[]; region: string; countryTokens: string[] }> = [
  {
    region: 'the US',
    countryTokens: ['united states', 'usa', 'us', 'america'],
    patterns: [
      /\b(u\.?s\.?a?|united states)\s+(citizens?|residents?|nationals?)\s+only\b/i,
      /\bmust be (a |an )?(u\.?s\.?|united states)[^.]{0,40}\b(citizen|resident|based|located|authorized)/i,
      /\b(u\.?s\.?|united states)[- ]based\s+(candidates?|applicants?)\s+only\b/i,
      /\bauthorized to work in the (u\.?s\.?|united states)\b/i,
    ],
  },
  {
    region: 'the UK',
    countryTokens: ['united kingdom', 'uk', 'britain', 'england'],
    patterns: [/\b(u\.?k\.?|united kingdom)\s+(citizens?|residents?)\s+only\b/i, /\bmust be (based|located) in the (u\.?k\.?|united kingdom)\b/i],
  },
  {
    region: 'Canada',
    countryTokens: ['canada', 'canadian'],
    patterns: [/\bcanadian?\s+(citizens?|residents?)\s+only\b/i, /\bmust be (based|located) in canada\b/i],
  },
  {
    region: 'the EU/Europe',
    countryTokens: ['europe', 'eu', 'european union'],
    patterns: [/\b(eu|european union|europe)\s+(citizens?|residents?)\s+only\b/i, /\bmust be (based|located) in (the eu|europe|european union)\b/i],
  },
]

// Explicit, unambiguous exclusions of Bangladesh applicants.
const BD_EXCLUSION_PATTERNS = [
  /bangladesh[^.]{0,30}\b(need not apply|not eligible|not accepted|cannot apply)\b/i,
  /\b(no|not open to|excluding)\b[^.]{0,20}\bbangladesh/i,
]

const EXPIRED_PATTERNS = [
  /no longer accepting applications/i,
  /this (job|position|posting|vacancy) (has|is) (closed|expired|filled)/i,
  /applications? (are )?closed/i,
]

const UNPAID_PATTERNS = [/\bunpaid\b/i, /\bvolunteer(ing)?\b/i, /\bno salary\b/i, /\bequity[- ]only\b/i]

const SCAM_PATTERNS = [
  /registration fee/i, /processing fee/i, /\bpay (a |an )?fee\b/i, /send money/i,
  /western union/i, /wire transfer/i, /upfront payment/i, /security deposit/i,
]

function haystack(job: FilterableJob): string {
  const skills = job.extractedRequirements?.requiredSkills.join(' ') ?? ''
  return `${job.title}\n${job.rawDescription}\n${skills}`.toLowerCase()
}

function countryMatches(profileCountries: string[], tokens: string[]): boolean {
  const lower = profileCountries.map((c) => c.toLowerCase())
  return tokens.some((token) => lower.some((c) => c.includes(token) || token.includes(c)))
}

// Candidate's own countries (for geo-locks) default to Bangladesh when unspecified,
// matching the profile's documented primary location, so an unconfigured profile
// still gets sensible geo-exclusion behavior.
function candidateCountries(profile: Profile): string[] {
  const countries = profile.eligibility.countries ?? []
  return countries.length > 0 ? countries : ['Bangladesh']
}

function isExpired(job: FilterableJob, text: string): boolean {
  const deadline = job.govtDetails?.deadlineDate
  if (deadline) {
    const parsed = Date.parse(deadline)
    if (!Number.isNaN(parsed) && parsed < Date.now()) return true
  }
  return EXPIRED_PATTERNS.some((re) => re.test(text))
}

// Evaluate a job against the candidate's hard-eligibility rules and category/quality
// filters (§4). Pure and deterministic — the scoring engine uses the result to
// override the numeric score, and the pipeline uses it to drop jobs before prepare.
export function evaluateEligibility(job: FilterableJob, profile: Profile): EligibilityResult {
  const text = haystack(job)
  const fullText = `${job.title}\n${job.rawDescription}`.toLowerCase()
  const hardFailures: string[] = []

  // 1. Work authorization the candidate does not hold.
  const workAuthReq = job.extractedRequirements?.workAuthRequirement
  if (workAuthReq === 'citizen_only' && profile.eligibility.workAuthorization === 'visa_required') {
    hardFailures.push('Requires citizenship/work authorization the candidate does not hold')
  }

  // 2. Geo-exclusions (explicit "<region> only") not covering the candidate.
  const countries = candidateCountries(profile)
  for (const lock of GEO_LOCKS) {
    if (lock.patterns.some((re) => re.test(fullText)) && !countryMatches(countries, lock.countryTokens)) {
      hardFailures.push(`Excludes applicants outside ${lock.region}`)
    }
  }
  if (BD_EXCLUSION_PATTERNS.some((re) => re.test(fullText))) {
    hardFailures.push('Explicitly excludes Bangladesh applicants')
  }

  // 3. Expired / closed.
  if (isExpired(job, fullText)) {
    hardFailures.push('Posting is expired or no longer accepting applications')
  }

  // 4. Unpaid (not approved).
  if (UNPAID_PATTERNS.some((re) => re.test(fullText))) {
    hardFailures.push('Unpaid or equity-only position')
  }

  // Relevance: is this a software-engineering role at all?
  const relevant = DEV_KEYWORDS.some((kw) => text.includes(kw))

  // Suspicious: scam markers, or a suspiciously thin description.
  const suspicious =
    SCAM_PATTERNS.some((re) => re.test(fullText)) || job.rawDescription.trim().length < 80

  const eligible = hardFailures.length === 0
  const rejectReasons = [...hardFailures]
  if (!relevant) rejectReasons.push('Unrelated role category')
  if (suspicious) rejectReasons.push('Suspicious or low-quality listing')

  return { eligible, hardFailures, relevant, suspicious, rejectReasons }
}
