import { HUMANIZER_SYSTEM_PROMPT, buildHumanizerUserPrompt } from '../llm/prompts.js'
import type { LlmProvider, LlmUsage } from '../llm/types.js'
import { analyzeReadability } from './materialsGenerator.js'

// A reusable, best-effort "humanizer": it rewrites an already-generated cover
// letter or tailored CV so it reads more like a real person wrote it, WITHOUT
// changing any fact or (for the CV) the ATS-friendly Markdown structure. It never
// throws — on an API error OR on detected fact/format drift it returns the ORIGINAL
// text, so a weak rewrite can never degrade or break a generation. Mirrors the
// best-effort skill-audit pass in materialsGenerator.ts.

export type HumanizeKind = 'resume' | 'coverLetter'

export type HumanizeStatus = 'humanized' | 'skipped' | 'failed'

export interface HumanizeResult {
  // The text to use downstream: the rewrite when it passed validation, else the
  // original (so callers can always use `result.text` unconditionally).
  text: string
  humanized: boolean
  status: HumanizeStatus
  usage: LlmUsage
  latencyMs: number
}

export type Humanizer = (input: { text: string; kind: HumanizeKind }) => Promise<HumanizeResult>

const ZERO_USAGE: LlmUsage = { inputTokens: 0, outputTokens: 0 }

const HUMANIZED_JSON_SCHEMA = {
  type: 'object',
  properties: { humanized: { type: 'string' } },
  required: ['humanized'],
  additionalProperties: false,
} satisfies Record<string, unknown>

// Every number, URL, and email that appears in the original MUST survive the
// rewrite — these are the facts the humanizer is forbidden to touch. `\d[\d,.]*`
// captures figures like "90", "4.2", "2,000", "99.9"; URLs and emails are matched
// as whole tokens. Matching is substring-based so surrounding punctuation changes
// (e.g. "90%." -> "90% of") don't trip a false negative.
const NUMBER_RE = /\d[\d,.]*\d|\d/g
const URL_RE = /https?:\/\/[^\s)]+/gi
const EMAIL_RE = /[^\s@]+@[^\s@]+\.[^\s@)]+/gi

function tokens(text: string, re: RegExp): string[] {
  return (text.match(re) ?? []).map((t) => t.replace(/[.,]+$/, '')).filter(Boolean)
}

function markdownHeadings(text: string): string[] {
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => /^#{1,6}\s+/.test(l))
}

function bulletCount(text: string): number {
  return text.split('\n').filter((l) => /^\s*[-*]\s+/.test(l)).length
}

// Guards the rewrite against the two failure modes that matter: dropped facts and,
// for the résumé, a broken ATS/Markdown shape. Returns false -> caller falls back
// to the original. Deliberately conservative: when in doubt, reject.
export function validateHumanization(original: string, candidate: string, kind: HumanizeKind): boolean {
  if (!candidate || !candidate.trim()) return false

  // Fact preservation (both kinds): every number/URL/email in the original must
  // still be present somewhere in the rewrite.
  for (const re of [NUMBER_RE, URL_RE, EMAIL_RE]) {
    for (const token of tokens(original, re)) {
      if (!candidate.includes(token)) return false
    }
  }

  if (kind === 'resume') {
    // Structure preservation: identical headings (text + order), identical total
    // bullet count, and no NEW stray bold beyond what the original already had
    // (reuses the generator's own ATS readability check so the bar matches).
    const origHeadings = markdownHeadings(original)
    const candHeadings = markdownHeadings(candidate)
    if (origHeadings.length !== candHeadings.length) return false
    if (origHeadings.some((h, i) => h !== candHeadings[i])) return false
    if (bulletCount(original) !== bulletCount(candidate)) return false
    if (analyzeReadability(candidate).strayBold.length > analyzeReadability(original).strayBold.length) {
      return false
    }
  }

  return true
}

export function createHumanizer(provider: LlmProvider, model: string): Humanizer {
  return async ({ text, kind }) => {
    // Nothing to do for empty content (e.g. the cover letter in cvOnly mode).
    if (!text || !text.trim()) {
      return { text, humanized: false, status: 'skipped', usage: ZERO_USAGE, latencyMs: 0 }
    }

    const start = Date.now()
    try {
      const result = await provider.complete<{ humanized: string }>({
        model,
        maxOutputTokens: 8000,
        reasoning: false,
        system: HUMANIZER_SYSTEM_PROMPT,
        user: buildHumanizerUserPrompt({ kind, text }),
        schemaName: 'humanized_content',
        jsonSchema: HUMANIZED_JSON_SCHEMA,
        parse: (raw: string): { humanized: string } => {
          const parsed: unknown = JSON.parse(raw)
          const value =
            typeof parsed === 'object' && parsed !== null
              ? (parsed as { humanized?: unknown }).humanized
              : null
          return { humanized: typeof value === 'string' ? value : '' }
        },
      })

      const latencyMs = Date.now() - start
      const candidate = result.output.humanized

      if (!validateHumanization(text, candidate, kind)) {
        // Fact or format drift — keep the original, but still report the tokens we
        // spent so the caller can account for them.
        console.warn(
          `[humanizer] ${kind} rewrite rejected by validation; using original`,
          { model, status: 'failed', latencyMs, usage: result.usage }
        )
        return { text, humanized: false, status: 'failed', usage: result.usage, latencyMs }
      }

      console.log('[humanizer] ok', { kind, model, status: 'humanized', latencyMs, usage: result.usage })
      return { text: candidate, humanized: true, status: 'humanized', usage: result.usage, latencyMs }
    } catch (error) {
      // Never let a humanizer failure cost the user their generated materials.
      const latencyMs = Date.now() - start
      console.error(
        `[humanizer] ${kind} failed; using original`,
        error instanceof Error ? error.message : error
      )
      return { text, humanized: false, status: 'failed', usage: ZERO_USAGE, latencyMs }
    }
  }
}
