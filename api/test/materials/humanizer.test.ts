import { describe, it, expect, vi } from 'vitest'
import { emptyResume } from '@job-hunter/shared'
import { createHumanizer, validateHumanization, type Humanizer } from '../../src/materials/humanizer'
import { createMaterialsGenerator } from '../../src/materials/materialsGenerator'
import type { LlmProvider } from '../../src/llm/types'

// Fake provider: like the materials-generator tests, it returns `output` directly
// (bypassing the per-request `parse`), so `output` IS what the humanizer reads as
// `result.output.humanized`.
function fakeProvider(humanized: unknown) {
  const complete = vi.fn().mockResolvedValue({
    output: { humanized },
    usage: { inputTokens: 300, outputTokens: 120 },
  })
  const provider: LlmProvider = { name: 'openai', complete }
  return { provider, complete }
}

function throwingProvider() {
  const complete = vi.fn().mockRejectedValue(new Error('rate limited'))
  const provider: LlmProvider = { name: 'openai', complete }
  return { provider, complete }
}

const COVER = `Subject: Application for Backend Engineer - Jane Doe

Dear Hiring Manager,

I built an order-management system that cut processing time by 40% and served 5,000 users. Reach me at jane@example.com or https://janedoe.dev.

Sincerely,
Jane`

const RESUME = `# Jane Doe
Backend Engineer
jane@example.com • https://janedoe.dev

## Summary
Backend engineer with 4 years of experience shipping reliable services.

## Professional Experience
**Backend Engineer, Acme** (Jan 2022 – Present)
- Shipped an API serving 2M requests/day
- Cut p95 latency from 820ms to 190ms
- Reduced infra spend by 35% across 4 services`

describe('validateHumanization', () => {
  it('accepts a faithful cover-letter rewrite', () => {
    const rewrite = COVER.replace('Dear Hiring Manager,', 'Hello,')
    expect(validateHumanization(COVER, rewrite, 'coverLetter')).toBe(true)
  })

  it('rejects a rewrite that drops a number', () => {
    const rewrite = COVER.replace('5,000 users', 'many users')
    expect(validateHumanization(COVER, rewrite, 'coverLetter')).toBe(false)
  })

  it('rejects a rewrite that drops a URL or email', () => {
    expect(validateHumanization(COVER, COVER.replace('https://janedoe.dev', 'my site'), 'coverLetter')).toBe(false)
    expect(validateHumanization(COVER, COVER.replace('jane@example.com', 'email'), 'coverLetter')).toBe(false)
  })

  it('rejects a résumé rewrite that removes a heading', () => {
    const rewrite = RESUME.replace('## Summary\n', '')
    expect(validateHumanization(RESUME, rewrite, 'resume')).toBe(false)
  })

  it('rejects a résumé rewrite that changes the bullet count', () => {
    const rewrite = RESUME + '\n- Mentored 2 junior engineers'
    expect(validateHumanization(RESUME, rewrite, 'resume')).toBe(false)
  })

  it('accepts a résumé rewrite that only smooths wording', () => {
    const rewrite = RESUME.replace(
      'Backend engineer with 4 years of experience shipping reliable services.',
      'Backend engineer, 4 years building reliable services teams can count on.'
    )
    expect(validateHumanization(RESUME, rewrite, 'resume')).toBe(true)
  })

  it('rejects a résumé rewrite that introduces stray bold', () => {
    const rewrite = RESUME.replace('2M requests/day', '**2M requests/day**')
    expect(validateHumanization(RESUME, rewrite, 'resume')).toBe(false)
  })
})

describe('createHumanizer', () => {
  it('returns the rewrite when it passes validation', async () => {
    const rewrite = COVER.replace('Dear Hiring Manager,', 'Hi there,')
    const { provider, complete } = fakeProvider(rewrite)
    const humanize = createHumanizer(provider, 'gpt-4o-mini')

    const result = await humanize({ text: COVER, kind: 'coverLetter' })

    expect(result.status).toBe('humanized')
    expect(result.humanized).toBe(true)
    expect(result.text).toBe(rewrite)
    expect(result.usage).toEqual({ inputTokens: 300, outputTokens: 120 })
    const req = complete.mock.calls[0][0]
    expect(req.model).toBe('gpt-4o-mini')
    expect(req.user).toContain('COVER LETTER')
  })

  it('falls back to the original when the provider throws (never throws)', async () => {
    const { provider } = throwingProvider()
    const humanize = createHumanizer(provider, 'gpt-4o-mini')

    const result = await humanize({ text: COVER, kind: 'coverLetter' })

    expect(result.status).toBe('failed')
    expect(result.humanized).toBe(false)
    expect(result.text).toBe(COVER)
  })

  it('falls back to the original when the rewrite drops a fact', async () => {
    const bad = COVER.replace('40%', 'significantly')
    const { provider } = fakeProvider(bad)
    const humanize = createHumanizer(provider, 'gpt-4o-mini')

    const result = await humanize({ text: COVER, kind: 'coverLetter' })

    expect(result.status).toBe('failed')
    expect(result.text).toBe(COVER)
  })

  it('skips empty text without calling the provider', async () => {
    const { provider, complete } = fakeProvider('anything')
    const humanize = createHumanizer(provider, 'gpt-4o-mini')

    const result = await humanize({ text: '', kind: 'coverLetter' })

    expect(result.status).toBe('skipped')
    expect(result.text).toBe('')
    expect(complete).not.toHaveBeenCalled()
  })

  it('sends the résumé structural contract for kind "resume"', async () => {
    const { provider, complete } = fakeProvider(RESUME)
    const humanize = createHumanizer(provider, 'gpt-4o-mini')
    await humanize({ text: RESUME, kind: 'resume' })
    expect(complete.mock.calls[0][0].user).toContain('RÉSUMÉ')
  })
})

// --- Generator integration: humanizer is wired as the optional 5th arg ---

const PARSED_CONTENT = {
  unmetRequirements: [],
  tailoredCv: 'Tailored CV text',
  coverLetter: 'Cover letter text',
  outreachMessage: 'Outreach text',
}

const PROFILE = {
  email: 'user@example.com',
  eligibility: { workAuthorization: 'citizen' as const, countries: [] },
  preferences: { targetRoles: [], remoteOnly: true, minSalaryUsd: null, locations: [] },
  cvText: 'Experienced backend engineer.',
  resume: emptyResume(),
  onboardingCompletedAt: null,
}

function fakeGenerationProvider() {
  const complete = vi.fn().mockResolvedValue({
    output: PARSED_CONTENT,
    usage: { inputTokens: 4000, outputTokens: 1200 },
  })
  const provider: LlmProvider = { name: 'openai', complete }
  return { provider }
}

describe('createMaterialsGenerator with humanizer', () => {
  const job = { title: 'Backend Engineer', company: 'Acme', rawDescription: 'desc' }

  it('humanizes the cover letter + CV and accumulates humanizer usage', async () => {
    const { provider } = fakeGenerationProvider()
    const humanize: Humanizer = vi.fn(async ({ text, kind }) => ({
      text: `${text} [${kind}]`,
      humanized: true,
      status: 'humanized' as const,
      usage: { inputTokens: 10, outputTokens: 5 },
      latencyMs: 1,
    }))

    const generator = createMaterialsGenerator(provider, 'gpt-4o-mini', false, null, humanize)
    const result = await generator({ job, profile: PROFILE, requirements: null })

    expect(result.content.coverLetter).toBe('Cover letter text [coverLetter]')
    expect(result.content.tailoredCv).toBe('Tailored CV text [resume]')
    // 4000/1200 generation + 2×(10/5) humanizer calls.
    expect(result.usage).toEqual({ inputTokens: 4020, outputTokens: 1210 })
    expect(humanize).toHaveBeenCalledTimes(2)
  })

  it('leaves content byte-identical when no humanizer is provided', async () => {
    const { provider } = fakeGenerationProvider()
    const generator = createMaterialsGenerator(provider, 'gpt-4o-mini', false)
    const result = await generator({ job, profile: PROFILE, requirements: null })

    expect(result.content.coverLetter).toBe('Cover letter text')
    expect(result.content.tailoredCv).toBe('Tailored CV text')
    expect(result.usage).toEqual({ inputTokens: 4000, outputTokens: 1200 })
  })
})
