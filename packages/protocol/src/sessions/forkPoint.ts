import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

/**
 * The one transcript cutoff vocabulary: `latest`, or an exact
 * `seq`/`upToSeqInclusive` bound.
 *
 * It is owned here rather than inside the fork RPC module because three
 * unrelated owners need the cutoff without needing the fork request: the fork
 * RPC itself, the source-context spawn recipe, and the bounded same-Session
 * context pass. Keeping it in a module whose only import is `zod` also stops a
 * consumer from dragging the fork request's LLM-task and backend-target schemas
 * into its bundle graph.
 *
 * `sessions/fork.ts` re-exports this symbol, so every existing importer and the
 * protocol index entry are unaffected.
 *
 * Do NOT introduce a second cutoff field (for example `throughSeqInclusive`).
 */
export const SessionForkPointSchema = lazyZodSchema(() => z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('latest') }),
  z.strictObject({
      type: z.literal('seq'),
      upToSeqInclusive: z.number().check(z.int(), z.nonnegative()),
    }),
]));
export type SessionForkPoint = z.infer<typeof SessionForkPointSchema>;

/** A committed user prompt may follow host or Agent startup rows. */
export function isFirstPromptForkTarget(
  sequence: number | null,
  role: 'user' | 'agent' | null | undefined,
  firstUserSequence: number | null = 1,
): boolean {
  return sequence !== null && sequence === firstUserSequence && role === 'user';
}

/** Resolve the replay boundary from the committed message selected by the person. */
export function resolveSelectedForkMessageBoundary(params: Readonly<{
  sequence: number;
  role: 'user' | 'agent';
  firstUserSequence?: number | null;
}>): Readonly<{ cutoffSeqInclusive: number; firstPrompt: boolean }> {
  if (isFirstPromptForkTarget(params.sequence, params.role, params.firstUserSequence)) {
    return { cutoffSeqInclusive: 0, firstPrompt: true };
  }
  return { cutoffSeqInclusive: params.role === 'user' ? params.sequence - 1 : params.sequence, firstPrompt: false };
}
