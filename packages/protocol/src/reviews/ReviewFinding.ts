import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { SessionImageMediaReferenceV1Schema } from '../sessions/media/imageReferenceV1.js';
import { ReviewFindingExtensionsSchema } from './findingExtensions.js';

import { REVIEW_FINDING_SUMMARY_PLACEMENT_V1, ReviewFindingSeveritySchema, ReviewFindingCategorySchema, ReviewFindingScopeAttributionSchema } from './reviewFindingClassification.js';
import { ReviewCommentScopeV1Schema, ReviewCommentStateV1Schema, validateReviewCommentScopeV1 } from './comments/v1.js';
export { ReviewFindingSeveritySchema, ReviewFindingCategorySchema, reviewFindingFallsBelowThreshold, type ReviewFindingSeverity, type ReviewFindingCategory } from './reviewFindingClassification.js';

const testEvidenceText = () => z.string().check(z.trim(), z.minLength(1));

export const ReviewCommentTestEvidenceV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('test'),
  testResultRef: z.string().check(z.minLength(1)),
  status: z.enum(['passed', 'failed', 'mixed']),
  summary: z.optional(z.string().check(z.minLength(1))),
}));

export const ReviewFindingTestEvidenceV1Schema = lazyZodSchema(() => z.strictObject({
  ...ReviewCommentTestEvidenceV1Schema.shape,
  testResultRef: testEvidenceText().check(z.describe('Reference to the actual test or check result.')),
  summary: testEvidenceText().check(z.describe('What you personally ran or opened for this finding.')),
  expected: testEvidenceText(),
  observed: testEvidenceText(),
  picture: z.optional(SessionImageMediaReferenceV1Schema.check(z.describe('An existing Session image reference from the actual check. Omit it otherwise.'))),
}));

export const ReviewFindingCommentReferenceV1Schema = lazyZodSchema(() => z.strictObject({
  id: z.string().check(z.minLength(1)),
  state: ReviewCommentStateV1Schema,
  serverRevision: z.number().check(z.int(), z.positive()),
  ...ReviewCommentScopeV1Schema.shape,
  sessionId: z.optional(z.string().check(z.minLength(1))),
  runId: z.optional(z.string().check(z.minLength(1))),
}).check(z.superRefine(validateReviewCommentScopeV1)));

export const ReviewFindingSchema = lazyZodSchema(() => z.looseObject({
  id: z.string().check(z.minLength(1)),
  title: z.string().check(z.minLength(1)),
  severity: ReviewFindingSeveritySchema,
  category: ReviewFindingCategorySchema,
  filePath: z.optional(z.string().check(z.minLength(1))),
  startLine: z.optional(z.number().check(z.int(), z.minimum(1))),
  endLine: z.optional(z.number().check(z.int(), z.minimum(1))),
  summary: z.string().check(z.minLength(1)),
  whyItMatters: z.optional(z.string().check(z.minLength(1))),
  evidence: z.optional(z.string().check(z.minLength(1))),
  test: z.optional(ReviewFindingTestEvidenceV1Schema.check(z.describe(
    'Only if you personally ran a test or opened the behavior for this finding: give what you tried, expected and observed. Omit for findings based on reading alone.'))),
  confidence: z.optional(z.number().check(z.minimum(0), z.maximum(1))),
  suggestion: z.optional(z.string().check(z.minLength(1))),
  patch: z.optional(z.string().check(z.minLength(1))),
  extensions: z.optional(ReviewFindingExtensionsSchema),
  comment: z.optional(ReviewFindingCommentReferenceV1Schema),
  attributionConfidence: z.optional(z.string().check(z.minLength(1))),
  scopeAttribution: z.optional(ReviewFindingScopeAttributionSchema),
  /** Opaque reviewer-tool identifier for this occurrence, independent of how the finding is worded. */
  toolFindingKey: z.optional(z.string().check(z.minLength(1))),
  /** Reviewers word one problem anew each time, so a later round's reviewer names the finding it saw instead. */
  earlierFindingId: z.optional(z.string().check(z.describe(
    'Only when the review lists earlier findings: the id of the listed finding that is this same problem. Omit it for a different problem, even a similar one.'))),
}));

export type ReviewFinding = z.infer<typeof ReviewFindingSchema>;
export type ReviewFindingId = string;

/** Durable finding content excludes the mutable reference back to its owning comment and the reviewer's pointer to it. */
export const ReviewFindingContentSchema = lazyZodSchema(() => z.object({
  ...z.omit(ReviewFindingSchema, { comment: true, earlierFindingId: true }).shape,
  publicationPlacement: z.optional(z.literal(REVIEW_FINDING_SUMMARY_PLACEMENT_V1)),
}));
export type ReviewFindingContent = z.infer<typeof ReviewFindingContentSchema>;

/** Model-authored content excludes host references and plugin-owned evidence namespaces. */
export const ReviewModelFindingSchema = lazyZodSchema(() => z.strictObject({
  ...z.omit(ReviewFindingSchema, {
    comment: true, attributionConfidence: true, scopeAttribution: true, extensions: true, toolFindingKey: true,
  }).shape,
  patch: z.optional(z.string().check(z.minLength(1),
    z.describe('The suggested fix as a unified diff against the reviewed file, with @@ hunk headers and - and + lines. Omit it when there is no exact fix.'))),
}));
