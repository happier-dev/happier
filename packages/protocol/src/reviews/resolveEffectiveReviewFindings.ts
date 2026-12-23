import type { ExecutionRunStructuredRunRef } from '../messages/structured/executionRunStructuredRunRef.js';
import type { ReviewFollowUpV1 } from '../messages/structured/reviewFollowUpV1.js';
import type { ReviewFinding } from './ReviewFinding.js';
import type { ReviewQuestion } from './ReviewQuestion.js';

export type ReviewFindingThreadEntry = Readonly<{
  threadId: string;
  requestMarkdown: string;
  answerMarkdown: string;
  generatedAtMs: number;
  updatedFinding: ReviewFinding | null;
  previousFinding: ReviewFinding | null;
}>;

export type EffectiveReviewFindings = Readonly<{
  findings: readonly ReviewFinding[];
  questions: readonly ReviewQuestion[];
  threadRefsByFindingId: Readonly<Record<string, readonly string[]>>;
  threadsByFindingId: Readonly<Record<string, readonly ReviewFindingThreadEntry[]>>;
  originalByFindingId: Readonly<Record<string, ReviewFinding>>;
}>;

export function reviewFollowUpParentKey(ref: ExecutionRunStructuredRunRef): string {
  return JSON.stringify([ref.runId, ref.callId, ref.backendId]);
}

/** Apply validated answers in canonical transcript order, scoped to the complete review Run. */
export function resolveEffectiveReviewFindingFollowUps(params: Readonly<{
  runRef: ExecutionRunStructuredRunRef;
  initialFindings: readonly ReviewFinding[];
  initialQuestions?: readonly ReviewQuestion[];
  followUps: readonly ReviewFollowUpV1[];
}>): EffectiveReviewFindings {
  const findingById = new Map<string, ReviewFinding>();
  const questionById = new Map((params.initialQuestions ?? []).map(question => [question.id, question]));
  const threadRefsByFindingId = new Map<string, string[]>();
  const threadsByFindingId = new Map<string, ReviewFindingThreadEntry[]>();
  const originalByFindingId = new Map<string, ReviewFinding>();
  for (const finding of params.initialFindings) {
    findingById.set(finding.id, finding);
  }
  const parentKey = reviewFollowUpParentKey(params.runRef);
  for (const followUp of params.followUps) {
    if (reviewFollowUpParentKey(followUp.parentRunRef) !== parentKey) continue;
    for (const question of followUp.questions ?? []) questionById.set(question.id, question);
    if (followUp.replyToQuestionId) {
      const question = questionById.get(followUp.replyToQuestionId);
      if (question?.status === 'open') questionById.set(question.id, { ...question, status: 'answered' });
    }
    const updatedById = new Map((followUp.updatedFindings ?? []).map((finding) => [finding.id, finding]));
    const askedIds = new Set([...(followUp.findingIds ?? []), ...updatedById.keys()]);
    for (const findingId of askedIds) {
      const previous = findingById.get(findingId) ?? null;
      const proposed = updatedById.get(findingId) ?? null;
      // Wording updates do not erase the host's persisted finding/comment identity.
      const updated = proposed && !proposed.comment && previous?.comment
        ? { ...proposed, comment: previous.comment } : proposed;
      if (updated) {
        if (previous && !originalByFindingId.has(findingId)) originalByFindingId.set(findingId, previous);
        findingById.set(findingId, updated);
      }
      if (!findingById.has(findingId)) continue;
      const refs = threadRefsByFindingId.get(findingId) ?? [];
      if (!refs.includes(followUp.threadId)) refs.push(followUp.threadId);
      threadRefsByFindingId.set(findingId, refs);
      const entries = threadsByFindingId.get(findingId) ?? [];
      entries.push({
        threadId: followUp.threadId, requestMarkdown: followUp.requestMarkdown,
        answerMarkdown: followUp.answerMarkdown, generatedAtMs: followUp.generatedAtMs,
        updatedFinding: updated, previousFinding: updated ? previous : null,
      });
      threadsByFindingId.set(findingId, entries);
    }
  }
  return {
    findings: [...findingById.values()],
    questions: [...questionById.values()],
    threadRefsByFindingId: Object.fromEntries(threadRefsByFindingId),
    threadsByFindingId: Object.fromEntries(threadsByFindingId),
    originalByFindingId: Object.fromEntries(originalByFindingId),
  };
}
