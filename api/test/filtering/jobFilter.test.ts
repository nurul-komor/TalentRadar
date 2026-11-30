import { describe, it, expect } from 'vitest'
import { evaluateEligibility, type FilterableJob } from '../../src/filtering/jobFilter'
import type { JobRequirements, Profile } from '@job-hunter/shared'
import { emptyResume } from '@job-hunter/shared'

const REQS: JobRequirements = {
  requiredSkills: ['php', 'laravel'],
  niceToHaveSkills: [],
  softSkills: [],
  minExperienceYears: null,
  workAuthRequirement: 'any',
  remoteType: 'fully_remote',
}

const JOB: FilterableJob = {
  title: 'Senior Laravel Developer',
  company: 'Acme',
  rawDescription:
    'We are hiring a Laravel / PHP developer to build and maintain our SaaS platform with React and Node.',
  location: 'Remote',
  salaryMin: null,
  salaryMax: null,
  extractedRequirements: REQS,
  govtDetails: null,
}

function profile(overrides: Partial<Profile> = {}): Profile {
  return {
    email: 'u@example.com',
    eligibility: { workAuthorization: 'citizen', countries: ['Bangladesh'] },
    preferences: { targetRoles: [], remoteOnly: true, minSalaryUsd: null, locations: [] },
    cvText: null,
    resume: emptyResume(),
    onboardingCompletedAt: null,
    ...overrides,
  }
}

describe('evaluateEligibility', () => {
  it('passes a relevant, eligible software role', () => {
    const r = evaluateEligibility(JOB, profile())
    expect(r.eligible).toBe(true)
    expect(r.relevant).toBe(true)
    expect(r.suspicious).toBe(false)
    expect(r.rejectReasons).toEqual([])
  })

  it('hard-fails a citizen-only job for a visa-required candidate', () => {
    const r = evaluateEligibility(
      { ...JOB, extractedRequirements: { ...REQS, workAuthRequirement: 'citizen_only' } },
      profile({ eligibility: { workAuthorization: 'visa_required', countries: ['Bangladesh'] } })
    )
    expect(r.eligible).toBe(false)
    expect(r.hardFailures.join(' ')).toMatch(/work authorization/i)
  })

  it('hard-fails an explicit US-only posting for a Bangladesh candidate', () => {
    const r = evaluateEligibility(
      { ...JOB, rawDescription: `${JOB.rawDescription} US citizens only.` },
      profile()
    )
    expect(r.eligible).toBe(false)
    expect(r.hardFailures.join(' ')).toMatch(/outside the US/i)
  })

  it('does NOT geo-fail a US-only posting for a US candidate', () => {
    const r = evaluateEligibility(
      { ...JOB, rawDescription: `${JOB.rawDescription} US citizens only.` },
      profile({ eligibility: { workAuthorization: 'citizen', countries: ['United States'] } })
    )
    expect(r.hardFailures.join(' ')).not.toMatch(/outside the US/i)
  })

  it('hard-fails an explicit Bangladesh exclusion', () => {
    const r = evaluateEligibility(
      { ...JOB, rawDescription: `${JOB.rawDescription} Bangladesh need not apply.` },
      profile()
    )
    expect(r.eligible).toBe(false)
    expect(r.hardFailures.join(' ')).toMatch(/bangladesh/i)
  })

  it('hard-fails an expired govt posting past its deadline', () => {
    const r = evaluateEligibility(
      {
        ...JOB,
        govtDetails: {
          jobCode: 'X', vacancy: '1', minAge: null, maxAge: null, genderRequirement: 'any',
          publishedDate: null, deadlineDate: '2000-01-01', advertisementNo: null,
          advertisementPdfUrl: null, applicationPortalUrl: null,
        },
      },
      profile()
    )
    expect(r.eligible).toBe(false)
    expect(r.hardFailures.join(' ')).toMatch(/expired/i)
  })

  it('hard-fails an unpaid position', () => {
    const r = evaluateEligibility(
      { ...JOB, rawDescription: 'Unpaid internship building a React app. No salary.' },
      profile()
    )
    expect(r.eligible).toBe(false)
    expect(r.hardFailures.join(' ')).toMatch(/unpaid/i)
  })

  it('does NOT treat an undisclosed salary as a disqualifier', () => {
    const r = evaluateEligibility({ ...JOB, salaryMin: null, salaryMax: null }, profile())
    expect(r.eligible).toBe(true)
  })

  it('flags an unrelated role category', () => {
    const r = evaluateEligibility(
      { ...JOB, title: 'Sales Manager', rawDescription: 'Drive regional sales and manage the sales team quota.', extractedRequirements: { ...REQS, requiredSkills: [] } },
      profile()
    )
    expect(r.relevant).toBe(false)
    expect(r.rejectReasons).toContain('Unrelated role category')
  })

  it('flags a scam/suspicious listing', () => {
    const r = evaluateEligibility(
      { ...JOB, rawDescription: `${JOB.rawDescription} A registration fee is required to apply.` },
      profile()
    )
    expect(r.suspicious).toBe(true)
    expect(r.rejectReasons).toContain('Suspicious or low-quality listing')
  })
})
