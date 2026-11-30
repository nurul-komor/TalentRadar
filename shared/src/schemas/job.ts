import { z } from 'zod'

export const JobSourceIdSchema = z.enum([
  'remoteok',
  'weworkremotely',
  'himalayas',
  'teletalk-govt',
  'brainstation-23',
  'riseup-labs',
  'enosis',
  'bdtask',
  'selise',
  'bjit',
  'cefalo',
  'vivasoft',
  'dsinnovators',
  'adzuna',
])

export const JobStatusSchema = z.enum(['discovered', 'verified', 'rejected'])

export const JobRequirementsSchema = z.object({
  requiredSkills: z.array(z.string()),
  niceToHaveSkills: z.array(z.string()),
  // Soft skills / personal traits the posting asks for (communication, teamwork,
  // problem-solving, etc.). Defaults to [] so documents extracted before this
  // field existed still validate when read back.
  softSkills: z.array(z.string()).default([]),
  minExperienceYears: z.number().int().nonnegative().nullable(),
  workAuthRequirement: z.enum(['any', 'citizen_only', 'visa_sponsorship_available', 'unknown']),
  remoteType: z.enum(['fully_remote', 'hybrid', 'onsite', 'unknown']),
})

// The §5 scoring model: five… six capped factors summing to 100. Factor caps are
// technical 30 / experience 20 / location+eligibility 20 / salary 15 /
// responsibilities 10 / company credibility 5. Each stored value is the awarded
// points for that factor (0..cap).
export const ScoreBreakdownSchema = z.object({
  technicalSkills: z.number().int(),
  experience: z.number().int(),
  locationEligibility: z.number().int(),
  salary: z.number().int(),
  responsibilities: z.number().int(),
  companyCredibility: z.number().int(),
})

// Caps per factor, exported so the UI can render "awarded / cap" without hard-coding.
export const SCORE_FACTOR_CAPS: Record<keyof ScoreBreakdown, number> = {
  technicalSkills: 30,
  experience: 20,
  locationEligibility: 20,
  salary: 15,
  responsibilities: 10,
  companyCredibility: 5,
}

// Human-facing labels for each factor (UI + explanation text).
export const SCORE_FACTOR_LABELS: Record<keyof ScoreBreakdown, string> = {
  technicalSkills: 'Technical skills',
  experience: 'Experience',
  locationEligibility: 'Location & eligibility',
  salary: 'Salary',
  responsibilities: 'Responsibilities',
  companyCredibility: 'Company credibility',
}

// §5 classification tiers. A hard-eligibility failure forces 'reject' regardless of
// the numeric score (eligible=false on the job), per "Hard eligibility failures must
// override numerical scores."
export const JobClassificationSchema = z.enum(['high', 'good', 'reject'])

export const GovtJobDetailsSchema = z.object({
  jobCode: z.string(),
  vacancy: z.string(),
  minAge: z.number().int().nullable(),
  maxAge: z.number().int().nullable(),
  genderRequirement: z.enum(['male', 'female', 'any', 'unknown']),
  publishedDate: z.string().nullable(),
  deadlineDate: z.string().nullable(),
  advertisementNo: z.string().nullable(),
  advertisementPdfUrl: z.string().nullable(),
  applicationPortalUrl: z.string().nullable(),
})

export const JobSchema = z.object({
  _id: z.string().optional(),
  sourceId: JobSourceIdSchema,
  sourceJobId: z.string(),
  normalizedUrl: z.string(),
  title: z.string(),
  company: z.string(),
  rawDescription: z.string(),
  location: z.string().nullable(),
  salaryMin: z.number().nullable(),
  salaryMax: z.number().nullable(),
  postedAt: z.string().nullable(),
  status: JobStatusSchema,
  discoveredAt: z.string(),
  updatedAt: z.string(),
  verifiedAt: z.string().nullable(),
  verificationEvidence: z.string().nullable(),
  contentHash: z.string().nullable(),
  extractedRequirements: JobRequirementsSchema.nullable(),
  extractedAt: z.string().nullable(),
  score: z.number().int().min(0).max(100).nullable(),
  scoreBreakdown: ScoreBreakdownSchema.nullable(),
  scoredAt: z.string().nullable(),
  // §5 outputs, written alongside the numeric score. All optional/nullable so jobs
  // scored before this model existed (or not yet re-scored) still validate.
  // `classification` buckets the score (high/good/reject); `eligible` is false when a
  // hard-eligibility failure applies (which also forces classification 'reject');
  // `disqualifiers` lists those hard failures; `scoreExplanation` is the transparent
  // per-factor rationale required by the spec ("Save a transparent explanation").
  classification: JobClassificationSchema.nullable().optional(),
  eligible: z.boolean().nullable().optional(),
  disqualifiers: z.array(z.string()).nullable().optional(),
  scoreExplanation: z.string().nullable().optional(),
  govtDetails: GovtJobDetailsSchema.nullable(),
  // Semantic embedding of the job (title + description + required skills), used by
  // /suggestions for vector similarity. Optional so documents written before this
  // feature — and jobs not yet embedded — still validate. embeddingHash is the sha256
  // of the exact text that was embedded, so a changed description triggers a re-embed.
  embedding: z.array(z.number()).nullable().optional(),
  embeddingModel: z.string().nullable().optional(),
  embeddingHash: z.string().nullable().optional(),
  embeddedAt: z.string().nullable().optional(),
})

export const PublicFeaturedJobSchema = z.object({
  _id: z.string(),
  title: z.string(),
  company: z.string(),
  location: z.string().nullable(),
  sourceId: JobSourceIdSchema,
  postedAt: z.string().nullable(),
  discoveredAt: z.string(),
})

export const PublicSourceSummarySchema = z.object({
  sourceId: JobSourceIdSchema,
  count: z.number().int().nonnegative(),
})

export const PublicJobsSummarySchema = z.object({
  totalJobs: z.number().int().nonnegative(),
  bySource: z.array(PublicSourceSummarySchema),
  featuredJobs: z.array(PublicFeaturedJobSchema),
})

export type JobSourceId = z.infer<typeof JobSourceIdSchema>
export type JobStatus = z.infer<typeof JobStatusSchema>
export type JobRequirements = z.infer<typeof JobRequirementsSchema>
export type ScoreBreakdown = z.infer<typeof ScoreBreakdownSchema>
export type JobClassification = z.infer<typeof JobClassificationSchema>
export type GovtJobDetails = z.infer<typeof GovtJobDetailsSchema>
export type Job = z.infer<typeof JobSchema>
export type PublicFeaturedJob = z.infer<typeof PublicFeaturedJobSchema>
export type PublicSourceSummary = z.infer<typeof PublicSourceSummarySchema>
export type PublicJobsSummary = z.infer<typeof PublicJobsSummarySchema>

export const UNSCORED_JOB_SOURCE_IDS: JobSourceId[] = ['teletalk-govt']
