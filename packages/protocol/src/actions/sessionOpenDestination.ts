import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { SCM_COMPARISON_VIEWS, ScmComparisonSourceSchema } from '../scm/comparison.js';

/** The same exact place in a Session is retained across main and window presentation. */
export const SessionOpenDestinationSchema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('scmReview'),
    comparison: ScmComparisonSourceSchema,
    view: z.enum(SCM_COMPARISON_VIEWS),
    explain: z.optional(z.boolean()),
    comparisonId: z.optional(z.string().check(z.regex(/^[a-f0-9]{64}$/))),
  }),
  z.strictObject({ kind: z.literal('run'), runId: z.string().check(z.trim(), z.minLength(1)) }),
  // Its place, not its id: every transcript read and search hit has it, also when Voice may not hear the text.
  z.strictObject({ kind: z.literal('message'), seq: z.int().check(z.positive()) }),
]));
/** Voice's tool list keeps a field's description but not its named shape, so this states both. */
export const SESSION_OPEN_DESTINATION_DESCRIPTION = 'What to show in the Session. A Run: {"kind":"run","runId":"<from that Session\'s Run list>"}. A message: {"kind":"message","seq":<that message\'s own seq from getSessionTranscript>}. A memory search hit covers many messages: find the message in that Session\'s transcript first. Omit it to show the Session itself.';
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
