import type { JobClassification, JobRequirements, Profile, ScoreBreakdown } from '@job-hunter/shared'
import { SCORE_FACTOR_CAPS, SCORE_FACTOR_LABELS } from '@job-hunter/shared'
import { evaluateEligibility, type EligibilityResult, type FilterableJob } from '../filtering/jobFilter.js'

// The slice of a job the §5 scorer reads. A superset of FilterableJob with the
// source id (for company-credibility tiering).
export interface ScoreableJob extends FilterableJob {
  sourceId: string
}

export interface ScoreResult {
  score: number
  breakdown: ScoreBreakdown
  classification: JobClassification
  eligible: boolean
  disqualifiers: string[]
  explanation: string
  eligibility: EligibilityResult
}

// Source credibility tiers (§5 company credibility, cap 5). Sources backed by an
// official/structured API score highest; HTML-scraped company pages slightly lower;
// user-added / web-search jobs lowest (least provenance).
const TRUSTED_SOURCES = new Set([
  'remoteok', 'himalayas', 'weworkremotely', 'cefalo', 'enosis', 'bjit',
  'brainstation-23', 'vivasoft', 'adzuna', 'teletalk-govt',
])
const SCRAPED_SOURCES = new Set(['bdtask', 'selise', 'dsinnovators', 'riseup-labs'])

function parseYear(value: string | null | undefined): number | null {
  if (!value) return null
  const match = value.match(/\d{4}/)
  if (!match) return null
  const year = Number(match[0])
  return Number.isFinite(year) ? year : null
}

// Estimate total professional experience in years from the résumé's experience
// entries, merging overlapping year ranges so concurrent roles aren't double-counted.
// Returns null when there's nothing to estimate from (treated as "unknown").
export function computeCandidateYears(profile: Profile): number | null {
  const nowYear = new Date().getFullYear()
  const intervals: Array<[number, number]> = []
  for (const exp of profile.resume?.experience ?? []) {
    const start = parseYear(exp.startDate)
    if (start === null) continue
    const end = parseYear(exp.endDate) ?? nowYear
    intervals.push([start, Math.max(start, end)])
  }
  if (intervals.length === 0) return null
  intervals.sort((a, b) => a[0] - b[0])
  let total = 0
  let [curStart, curEnd] = intervals[0]
  for (let i = 1; i < intervals.length; i++) {
    const [s, e] = intervals[i]
    if (s <= curEnd) {
      curEnd = Math.max(curEnd, e)
    } else {
      total += curEnd - curStart
      ;[curStart, curEnd] = [s, e]
    }
  }
  total += curEnd - curStart
  return total
}

function candidateSkillText(profile: Profile): string {
  const resumeSkills = (profile.resume?.skillGroups ?? []).flatMap((g) => g.skills).join(' ')
  return `${profile.cvText ?? ''}\n${resumeSkills}`.toLowerCase()
}

interface FactorScore {
  points: number
  reason: string
}

function scoreTechnical(req: JobRequirements, profile: Profile): FactorScore {
  const required = req.requiredSkills
  if (required.length === 0) {
    return { points: 15, reason: 'no required skills listed — neutral credit' }
  }
  const text = candidateSkillText(profile).trim()
  if (!text) {
    return { points: 0, reason: 'no CV/skills on file to match against' }
  }
  const matched = required.filter((s) => text.includes(s.toLowerCase()))
  const points = Math.round((matched.length / required.length) * SCORE_FACTOR_CAPS.technicalSkills)
  return { points, reason: `matched ${matched.length} of ${required.length} required skills` }
}

function scoreExperience(req: JobRequirements, profile: Profile): FactorScore {
  const needed = req.minExperienceYears
  if (needed === null) {
    return { points: 20, reason: 'no minimum experience stated — neutral credit' }
  }
  const years = computeCandidateYears(profile)
  if (years === null) {
    return { points: 10, reason: `role wants ${needed}+ yrs; candidate experience unknown` }
  }
  if (years >= needed) {
    return { points: 20, reason: `${years} yrs meets the ${needed}-yr minimum` }
  }
  const deficit = needed - years
  const points = deficit <= 1 ? 14 : deficit <= 2 ? 10 : deficit <= 3 ? 5 : 0
  return { points, reason: `${years} yrs vs ${needed}-yr minimum (${deficit} yr short)` }
}

function scoreLocationEligibility(req: JobRequirements, job: ScoreableJob, profile: Profile): FactorScore {
  // Work-authorization sub-component (0..10).
  const wa = profile.eligibility.workAuthorization
  let authPts: number
  if (wa === 'citizen' || wa === 'permanent_resident') authPts = 10
  else if (wa === 'unknown') authPts = 5
  else {
    switch (req.workAuthRequirement) {
      case 'visa_sponsorship_available': authPts = 10; break
      case 'any': authPts = 7; break
      case 'unknown': authPts = 5; break
      case 'citizen_only': authPts = 0; break
    }
  }

  // Location / remote sub-component (0..10).
  let locPts: number
  let locReason: string
  if (profile.preferences.remoteOnly) {
    switch (req.remoteType) {
      case 'fully_remote': locPts = 10; locReason = 'fully remote'; break
      case 'hybrid': locPts = 4; locReason = 'hybrid (candidate wants remote)'; break
      case 'onsite': locPts = 0; locReason = 'onsite (candidate wants remote)'; break
      case 'unknown': locPts = 5; locReason = 'remote status unknown'; break
    }
  } else {
    const locations = profile.preferences.locations
    if (locations.length === 0) {
      locPts = 9; locReason = 'no location preference'
    } else if (job.location === null) {
      locPts = 5; locReason = 'job location unknown'
    } else {
      const jobLoc = job.location.toLowerCase()
      const match = locations.some((l) => jobLoc.includes(l.toLowerCase()))
      locPts = match ? 10 : 2
      locReason = match ? 'location matches a preference' : 'location outside preferences'
    }
  }

  const points = Math.min(SCORE_FACTOR_CAPS.locationEligibility, authPts + locPts)
  return { points, reason: `work-auth ${authPts}/10, location ${locPts}/10 (${locReason})` }
}

function scoreSalary(job: ScoreableJob, profile: Profile): FactorScore {
  const min = profile.preferences.minSalaryUsd
  if (min === null) {
    return { points: 15, reason: 'no salary preference set — full credit' }
  }
  const effectiveMax = job.salaryMax ?? job.salaryMin
  if (effectiveMax === null) {
    return { points: 11, reason: 'salary undisclosed — treated as unknown, not penalized' }
  }
  if (effectiveMax >= min) {
    return { points: 15, reason: 'meets the salary minimum' }
  }
  if (effectiveMax >= min * 0.8) {
    return { points: 7, reason: 'within 20% of the salary minimum' }
  }
  return { points: 0, reason: 'below the salary minimum' }
}

function scoreResponsibilities(job: ScoreableJob, profile: Profile): FactorScore {
  const roles = profile.preferences.targetRoles
  if (roles.length === 0) {
    return { points: 7, reason: 'no target roles set — neutral credit' }
  }
  const text = `${job.title}\n${job.rawDescription}`.toLowerCase()
  const matchedRole = roles.find((r) => r.trim() && text.includes(r.toLowerCase()))
  if (matchedRole) {
    return { points: 10, reason: `matches target role "${matchedRole}"` }
  }
  const titleLower = job.title.toLowerCase()
  const partial = roles.some((r) =>
    r.toLowerCase().split(/\s+/).some((token) => token.length > 2 && titleLower.includes(token))
  )
  if (partial) {
    return { points: 6, reason: 'partially overlaps a target role' }
  }
  return { points: 3, reason: 'no target-role overlap' }
}

function scoreCompanyCredibility(job: ScoreableJob): FactorScore {
  let points = TRUSTED_SOURCES.has(job.sourceId) ? 5 : SCRAPED_SOURCES.has(job.sourceId) ? 4 : 3
  let reason = TRUSTED_SOURCES.has(job.sourceId)
    ? 'sourced from a verified board/ATS'
    : SCRAPED_SOURCES.has(job.sourceId)
      ? 'sourced from a company career page'
      : 'user-added or web-sourced'
  if (!job.company.trim()) {
    points = Math.max(0, points - 2)
    reason += '; company name missing'
  }
  return { points, reason }
}

function classify(score: number): JobClassification {
  if (score >= 85) return 'high'
  if (score >= 70) return 'good'
  return 'reject'
}

// §5 scorer: six capped factors (sum = 100), classification tiers (85/70), a
// hard-eligibility override, and a transparent per-factor explanation. The
// `requirements` passed in win over `job.extractedRequirements` so freshly-extracted
// requirements feed both the score and the eligibility filter.
export function computeScore(
  requirements: JobRequirements,
  job: ScoreableJob,
  profile: Profile
): ScoreResult {
  const factors: Record<keyof ScoreBreakdown, FactorScore> = {
    technicalSkills: scoreTechnical(requirements, profile),
    experience: scoreExperience(requirements, profile),
    locationEligibility: scoreLocationEligibility(requirements, job, profile),
    salary: scoreSalary(job, profile),
    responsibilities: scoreResponsibilities(job, profile),
    companyCredibility: scoreCompanyCredibility(job),
  }

  const breakdown: ScoreBreakdown = {
    technicalSkills: factors.technicalSkills.points,
    experience: factors.experience.points,
    locationEligibility: factors.locationEligibility.points,
    salary: factors.salary.points,
    responsibilities: factors.responsibilities.points,
    companyCredibility: factors.companyCredibility.points,
  }
  const score =
    breakdown.technicalSkills +
    breakdown.experience +
    breakdown.locationEligibility +
    breakdown.salary +
    breakdown.responsibilities +
    breakdown.companyCredibility

  const eligibility = evaluateEligibility({ ...job, extractedRequirements: requirements }, profile)

  // Hard-eligibility (or category/quality) failures override the numeric score: the
  // job cannot be "high"/"good" even with a strong tally.
  const classification: JobClassification =
    eligibility.rejectReasons.length > 0 ? 'reject' : classify(score)

  const lines = (Object.keys(factors) as Array<keyof ScoreBreakdown>).map(
    (key) =>
      `${SCORE_FACTOR_LABELS[key]} ${factors[key].points}/${SCORE_FACTOR_CAPS[key]} — ${factors[key].reason}`
  )
  const tierLabel =
    classification === 'high' ? 'High priority' : classification === 'good' ? 'Good match' : 'Reject'
  let explanation = `${lines.join('. ')}. Overall ${score}/100 → ${tierLabel}.`
  if (eligibility.rejectReasons.length > 0) {
    explanation += ` Filtered out: ${eligibility.rejectReasons.join('; ')}.`
  }

  return {
    score,
    breakdown,
    classification,
    eligible: eligibility.eligible,
    disqualifiers: eligibility.hardFailures,
    explanation,
    eligibility,
  }
}
