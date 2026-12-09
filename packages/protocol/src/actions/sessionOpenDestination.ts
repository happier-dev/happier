import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { SCM_COMPARISON_VIEWS, ScmComparisonSourceSchema } from '../scm/comparison.js';

/** The same Session pane destination is retained across main and window presentation. */
export const SessionOpenDestinationSchema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('scmReview'),
  comparison: ScmComparisonSourceSchema,
  view: z.enum(SCM_COMPARISON_VIEWS),
  explain: z.optional(z.boolean()),
  comparisonId: z.optional(z.string().check(z.regex(/^[a-f0-9]{64}$/))),
}));
export type SessionOpenDestination = z.infer<typeof SessionOpenDestinationSchema>;

/**
 * The one definition of a headless Resume: a Session-open input that resumes an exact
 * Session with nothing to present (no Workspace destination, tab or presentation).
 * Placement, the resume request's address rule, scope admission and Machine routing read it.
 */
export function isHeadlessSessionOpenResumeInputV1(input: unknown): boolean {
  return typeof input === 'object' && input !== null && !Array.isArray(input)
    && 'intent' in input && input.intent === 'resume'
    && !('destination' in input) && !('tabId' in input) && !('presentation' in input);
}
