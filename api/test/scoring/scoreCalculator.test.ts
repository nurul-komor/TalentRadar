import { describe, it, expect } from 'vitest'
import { computeScore, computeCandidateYears } from '../../src/scoring/scoreCalculator'
import type { ScoreableJob } from '../../src/scoring/scoreCalculator'
import type { JobRequirements, Profile } from '@job-hunter/shared'
import { emptyResume } from '@job-hunter/shared'

const BASE_REQUIREMENTS: JobRequirements = {
  requiredSkills: [],
  niceToHaveSkills: [],
  softSkills: [],
  minExperienceYears: null,
  workAuthRequirement: 'any',
  remoteType: 'fully_remote',
}

const BASE_JOB: ScoreableJob = {
  sourceId: 'remoteok',
  title: 'Full Stack Developer',
  company: 'Acme',
  rawDescription: 'We are hiring a full stack developer to build our Laravel + React SaaS platform.',
  location: null,
  salaryMin: null,
  salaryMax: null,
  extractedRequirements: BASE_REQUIREMENTS,
  govtDetails: null,
}

function baseProfile(overrides: Partial<Profile> = {}): Profile {
  return {
    email: 'user@example.com',
    eligibility: { workAuthorization: 'citizen', countries: ['Bangladesh'] },
    preferences: { targetRoles: [], remoteOnly: true, minSalaryUsd: null, locations: [] },
    cvText: null,
    resume: emptyResume(),
    onboardingCompletedAt: null,
    ...overrides,
  }
}

describe('computeScore — technical skills (cap 30)', () => {
  it('gives neutral half credit when no required skills are listed', () => {
    const { breakdown } = computeScore(BASE_REQUIREMENTS, BASE_JOB, baseProfile())
    expect(breakdown.technicalSkills).toBe(15)
  })

  it('gives zero when there is no CV/skills to match', () => {
    const { breakdown } = computeScore(
      { ...BASE_REQUIREMENTS, requiredSkills: ['php'] },
      { ...BASE_JOB, extractedRequirements: { ...BASE_REQUIREMENTS, requiredSkills: ['php'] } },
      baseProfile({ cvText: null })
    )
    expect(breakdown.technicalSkills).toBe(0)
  })

  it('awards proportional credit up to the 30-pt cap', () => {
    const req = { ...BASE_REQUIREMENTS, requiredSkills: ['php', 'laravel', 'react', 'kubernetes'] }
    const { breakdown } = computeScore(
      req,
      { ...BASE_JOB, extractedRequirements: req },
      baseProfile({ cvText: 'Expert in PHP, Laravel and React.' })
    )
    expect(breakdown.technicalSkills).toBe(Math.round((3 / 4) * 30)) // 23
  })
})

describe('computeScore — experience (cap 20)', () => {
  it('gives full credit when no minimum experience is stated', () => {
    const { breakdown } = computeScore(BASE_REQUIREMENTS, BASE_JOB, baseProfile())
    expect(breakdown.experience).toBe(20)
  })

  it('gives full credit when candidate years meet the minimum', () => {
    const req = { ...BASE_REQUIREMENTS, minExperienceYears: 3 }
    const profile = baseProfile({
      resume: {
        ...emptyResume(),
        experience: [{ company: 'wOow', role: 'SWE', startDate: '2020', endDate: '2026', bullets: [] }],
      },
    })
    const { breakdown } = computeScore(req, { ...BASE_JOB, extractedRequirements: req }, profile)
    expect(breakdown.experience).toBe(20)
  })

  it('pulls experience down when the candidate is short', () => {
    const req = { ...BASE_REQUIREMENTS, minExperienceYears: 8 }
    const profile = baseProfile({
      resume: {
        ...emptyResume(),
        experience: [{ company: 'wOow', role: 'SWE', startDate: '2022', endDate: '2026', bullets: [] }],
      },
    })
    const { breakdown } = computeScore(req, { ...BASE_JOB, extractedRequirements: req }, profile)
    expect(breakdown.experience).toBe(0) // 4 yrs vs 8-yr min, 4 short
  })
})

describe('computeScore — salary (cap 15)', () => {
  it('treats an undisclosed salary as unknown, not ineligible', () => {
    const { breakdown } = computeScore(
      BASE_REQUIREMENTS,
      BASE_JOB,
      baseProfile({ preferences: { targetRoles: [], remoteOnly: true, minSalaryUsd: 100000, locations: [] } })
    )
    expect(breakdown.salary).toBe(11)
  })

  it('gives full credit when salary meets the minimum', () => {
    const { breakdown } = computeScore(
      BASE_REQUIREMENTS,
      { ...BASE_JOB, salaryMax: 120000 },
      baseProfile({ preferences: { targetRoles: [], remoteOnly: true, minSalaryUsd: 100000, locations: [] } })
    )
    expect(breakdown.salary).toBe(15)
  })
})

describe('computeScore — classification + hard-eligibility override', () => {
  it('classifies a strong, eligible job as high priority', () => {
    const req = { ...BASE_REQUIREMENTS, requiredSkills: ['php', 'laravel', 'react'] }
    const result = computeScore(
      req,
      { ...BASE_JOB, salaryMax: 150000, extractedRequirements: req },
      baseProfile({
        cvText: 'PHP Laravel React Node full stack developer',
        preferences: {
          targetRoles: ['Full Stack Developer'],
          remoteOnly: true,
          minSalaryUsd: 100000,
          locations: [],
        },
      })
    )
    expect(result.classification).toBe('high')
    expect(result.eligible).toBe(true)
    expect(result.score).toBeGreaterThanOrEqual(85)
    expect(result.explanation).toContain('High priority')
  })

  it('forces reject + ineligible when the job is citizen-only and the candidate needs a visa', () => {
    const req: JobRequirements = { ...BASE_REQUIREMENTS, workAuthRequirement: 'citizen_only', requiredSkills: ['php'] }
    const result = computeScore(
      req,
      { ...BASE_JOB, salaryMax: 150000, extractedRequirements: req },
      baseProfile({
        cvText: 'php laravel react',
        eligibility: { workAuthorization: 'visa_required', countries: ['Bangladesh'] },
      })
    )
    expect(result.eligible).toBe(false)
    expect(result.classification).toBe('reject')
    expect(result.disqualifiers.length).toBeGreaterThan(0)
  })

  it('forces reject for an unrelated role category even if the tally is decent', () => {
    const result = computeScore(
      BASE_REQUIREMENTS,
      {
        ...BASE_JOB,
        title: 'Registered Nurse',
        rawDescription: 'Provide patient care in our hospital ward. Nursing license required.',
        extractedRequirements: BASE_REQUIREMENTS,
      },
      baseProfile()
    )
    expect(result.classification).toBe('reject')
    expect(result.eligibility.relevant).toBe(false)
  })
})

describe('computeCandidateYears', () => {
  it('merges overlapping ranges so concurrent roles are not double-counted', () => {
    const profile = baseProfile({
      resume: {
        ...emptyResume(),
        experience: [
          { company: 'A', role: 'SWE', startDate: '2020', endDate: '2024', bullets: [] },
          { company: 'B', role: 'Freelance', startDate: '2022', endDate: '2024', bullets: [] },
        ],
      },
    })
    expect(computeCandidateYears(profile)).toBe(4)
  })

  it('returns null when there is no experience to estimate from', () => {
    expect(computeCandidateYears(baseProfile())).toBeNull()
  })
})
