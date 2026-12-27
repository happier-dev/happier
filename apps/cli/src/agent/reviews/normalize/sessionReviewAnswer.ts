import type { SessionMessageProvenance } from '@happier-dev/protocol';
import type { ReviewFindingsV2 } from '@happier-dev/protocol/messages/structured/reviewFindingsV2';
import { z } from '@happier-dev/protocol/zodRuntimePolicy';

import type { ExecutionRunStructuredMeta } from '@/agent/executionRuns/profiles/ExecutionRunIntentProfile';
import { parseTrailingJsonObject } from '@/agent/executionRuns/profiles/shared/parseTrailingJsonObject';
import { normalizeParsedReviewContent } from './normalizeStrictJsonReviewOutput';

/** Set on a reviewer step's input: the Session's answer to it is this Review's findings. */
export const SESSION_REVIEW_INPUT_META_KEY = 'happierReviewInputV1';
export type SessionReviewInput = Readonly<{ reviewId: string }>;

export function readSessionReviewInput(meta: unknown): SessionReviewInput | undefined {
  const parsed = z.object({ [SESSION_REVIEW_INPUT_META_KEY]: z.object({ reviewId: z.string().check(z.minLength(1)) }) }).safeParse(meta);
  return parsed.success ? parsed.data[SESSION_REVIEW_INPUT_META_KEY] : undefined;
}

/** Bind a Session review to the Workflow input that actually produced it. */
export function createSessionReviewAnswerRunRef(input: Readonly<{
  runId: string;
  localInputId: string;
  agentId: string;
}>): ReviewFindingsV2['runRef'] {
  return { runId: input.runId, callId: input.localInputId, backendId: input.agentId };
}

/**
 * Says what a reviewer Session's message is: the findings card an Execution Run's result gets, or
 * null for anything that isn't its complete answer. The run reference is the one its comments carry.
 */
export function createSessionReviewAnswerDescriber(input: Readonly<{
  review?: SessionReviewInput;
  provenance?: SessionMessageProvenance;
  localInputId: string | null;
  agentId: string;
}>): ((text: string) => ExecutionRunStructuredMeta | null) | undefined {
  const { review, provenance, localInputId, agentId } = input;
  if (!review || provenance?.kind !== 'workflow_invocation' || !localInputId) return undefined;
  return (text) => {
    const content = normalizeParsedReviewContent({ value: parseTrailingJsonObject(text), generatedAtMs: Date.now() });
    return content && { kind: 'review_findings.v2', payload: { ...content,
      runRef: createSessionReviewAnswerRunRef({ runId: provenance.runId, localInputId, agentId }),
      sessionReview: review } satisfies ReviewFindingsV2 };
  };
}
