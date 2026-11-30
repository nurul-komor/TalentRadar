import { z } from 'zod'
import { JobRequirementsSchema, ScoreBreakdownSchema, JobClassificationSchema } from './job.js'

// Jobs a user adds themselves — either typed in manually or synced from a pasted
// URL. These are kept entirely separate from the global discovery `jobs`
// collection (which has a fixed source enum and feeds scoring/verification);
// a userJob is owned by one profile and its private/public visibility is the
// owner's to manage.
export const UserJobVisibilitySchema = z.enum(['private', 'public'])

export const UserJobSchema = z.object({
  _id: z.string().optional(),
  profileId: z.string(),
  title: z.string(),
  company: z.string(),
  description: z.string(),
  location: z.string().nullable(),
  salaryMin: z.number().nullable(),
  salaryMax: z.number().nullable(),
  url: z.string().nullable(),
  visibility: UserJobVisibilitySchema,
  createdAt: z.string(),
  updatedAt: z.string(),
  // Structured hiring requirements, extracted lazily the first time materials are
  // generated for this job (discovery jobs get these during scoring; user jobs
  // have no scoring pass, so they're filled in on demand and cached here).
  // Optional so jobs added before this field existed still validate.
  extractedRequirements: JobRequirementsSchema.nullable().optional(),
  extractedAt: z.string().nullable().optional(),
  // Where this job came from when ingested by the private ChatGPT sync pipeline
  // (e.g. 'chatgpt', or a board name ChatGPT found it on). Null for manually-added
  // jobs. `discoveredAt` is when the external agent found it.
  source: z.string().nullable().optional(),
  discoveredAt: z.string().nullable().optional(),
  // §5 scoring outputs, written by the private pipeline. All optional/nullable so
  // manually-added jobs (never scored) and jobs added before this existed validate.
  score: z.number().int().min(0).max(100).nullable().optional(),
  scoreBreakdown: ScoreBreakdownSchema.nullable().optional(),
  classification: JobClassificationSchema.nullable().optional(),
  eligible: z.boolean().nullable().optional(),
  disqualifiers: z.array(z.string()).nullable().optional(),
  scoreExplanation: z.string().nullable().optional(),
  scoredAt: z.string().nullable().optional(),
})

// Payload the external ChatGPT scheduler POSTs to the private sync endpoint — one
// discovered job. Deliberately lenient (description optional) so the agent can push
// partial finds; the server fills requirements/score. `source` records where ChatGPT
// found it (e.g. 'linkedin', 'remoteok').
export const ExternalJobIngestSchema = z.object({
  title: z.string().trim().min(1, 'Title is required.'),
  company: z.string().trim().min(1, 'Company is required.'),
  description: z.string().default(''),
  location: z.string().nullable().optional(),
  salaryMin: z.number().nullable().optional(),
  salaryMax: z.number().nullable().optional(),
  url: z.string().url().nullable().optional(),
  source: z.string().trim().min(1).optional(),
  postedAt: z.string().nullable().optional(),
})

// The full private-sync request: a batch of discovered jobs plus run options.
export const PipelineIngestRequestSchema = z.object({
  jobs: z.array(ExternalJobIngestSchema).min(1).max(50),
  dailyTarget: z.number().int().positive().max(50).optional(),
  generateMaterials: z.boolean().optional(),
})

// Options for re-running score+prepare over already-ingested private jobs (no ingest).
export const PipelineRunRequestSchema = z.object({
  dailyTarget: z.number().int().positive().max(50).optional(),
  generateMaterials: z.boolean().optional(),
})

// Payload for saving a job (from the manual form or an edited sync preview).
// New jobs default to private; the owner flips them public later if they choose.
export const UserJobInputSchema = z.object({
  title: z.string().trim().min(1, 'Title is required.'),
  company: z.string().trim().min(1, 'Company is required.'),
  description: z.string().default(''),
  location: z.string().nullable().optional(),
  salaryMin: z.number().nullable().optional(),
  salaryMax: z.number().nullable().optional(),
  url: z.string().url().nullable().optional(),
  visibility: UserJobVisibilitySchema.default('private'),
})

// Partial update — today only the visibility toggle is exposed, but the shape
// leaves room to edit saved fields later.
export const UserJobUpdateSchema = z
  .object({
    visibility: UserJobVisibilitySchema.optional(),
  })
  .refine((value) => value.visibility !== undefined, {
    message: 'Nothing to update.',
  })

// The not-yet-saved result of syncing a URL. Same shape as a saved job minus
// ownership/persistence fields, so the form can bind to it directly.
export const UserJobPreviewSchema = z.object({
  title: z.string(),
  company: z.string(),
  description: z.string(),
  location: z.string().nullable(),
  salaryMin: z.number().nullable(),
  salaryMax: z.number().nullable(),
  url: z.string(),
})

export type UserJobVisibility = z.infer<typeof UserJobVisibilitySchema>
export type UserJob = z.infer<typeof UserJobSchema>
export type UserJobInput = z.infer<typeof UserJobInputSchema>
export type UserJobUpdate = z.infer<typeof UserJobUpdateSchema>
export type UserJobPreview = z.infer<typeof UserJobPreviewSchema>
export type ExternalJobIngest = z.infer<typeof ExternalJobIngestSchema>
export type PipelineIngestRequest = z.infer<typeof PipelineIngestRequestSchema>
export type PipelineRunRequest = z.infer<typeof PipelineRunRequestSchema>
