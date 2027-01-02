import type { ActionExecuteResult, ActionExecutorContext } from '../types.js';
import { readActionFailureEnvelope } from '../actionFailureEnvelope.js';
import { readReviewReplayOperand, reviewCaptureScenarioKey, type ReviewCapturedRequest, type ReviewCapturedRequests } from '../../../workflows/workflowReviewCaptureV1.js';
import { maybeParseJson } from '../../../activity/parseJson.js';
import { readRecord } from '../../../inputs/inputRecords.js';
import { sameStrictJsonValue } from '../../../json/sameStrictJsonValue.js';
import { ActionApprovalRequestCreatedResultAnswerSchema } from '../../actionApprovalRequestCreatedResultV1.js';
import { readHappierActionToolPayload, readHappierActionToolResultCandidates } from '../../happierActionToolResult.js';
import { reviewTryItViewIdV1 } from '../../../reviews/reviewTryItViewIdV1.js';
import type { ReviewArtifactV1 } from '../../../reviews/reviewArtifactV1.js';
import { readReviewTryItTargetTurnV1, type ReviewTryItActionV1, type ReviewTryItReportV1, type ReviewTryItStepResultV1 } from '../../../reviews/reviewTryItV1.js';
import { containsTranscriptSecretMask, projectTranscriptBodySemanticContent } from '../../../sessions/messages/transcriptBodySemanticProjection.js';
import { BrowserAutomationActionRequestV1Schema } from '../../../browser/automation/v1.js';
import { BROWSER_RUNTIME_ACTION_INPUT_SCHEMAS } from '../../specs/browser.js';
import { SESSION_STATUS_GET_ACTION_ID_V1, SESSION_TRANSCRIPT_GET_ACTION_ID_V1 } from '../../actionIds.js';
import { SESSION_TRANSCRIPT_GET_MAX_LIMIT, SessionTranscriptGetSemanticSuccessSchema } from '../../specs/session/transcript.js';
import type { WorkflowReviewCaptureRequestV1 } from '../../../workflows/workflowDiscussionCaptureV1.js';

export type ReadSessionAction = (actionId: typeof SESSION_STATUS_GET_ACTION_ID_V1 | typeof SESSION_TRANSCRIPT_GET_ACTION_ID_V1,
  input: unknown, context: ActionExecutorContext) => Promise<ActionExecuteResult>;

type Request = Pick<WorkflowReviewCaptureRequestV1, 'reviewId' | 'roundOrdinal' | 'reviewerId' | 'scenarios'>;

/** What a tester entered, read from the turn that did it: a result carried over from an earlier round has its own. */
export async function readReviewOperands(request: Request, review: Pick<ReviewArtifactV1, 'rounds'>, report: ReviewTryItReportV1,
  context: ActionExecutorContext, read: ReadSessionAction): Promise<ReviewCapturedRequests> {
  const operands = new Map<ReviewTryItActionV1, ReviewCapturedRequest>();
  const selections = new Set(request.scenarios.map(reviewCaptureScenarioKey));
  type Turn = NonNullable<ReviewTryItReportV1['sourceTurn']>;
  const sources = new Map<string, { roundOrdinal: number; reviewerId: string; turn: Turn; steps: ReviewTryItStepResultV1[] }>();
  for (const step of report.steps) {
    if (!selections.has(reviewCaptureScenarioKey(step))) continue;
    const origin = step.carriedFrom ?? request;
    if (origin.reviewId !== request.reviewId) continue;
    const { roundOrdinal, reviewerId } = origin;
    const targetId = step.carriedFrom?.targetId ?? step.targetId;
    const original = roundOrdinal === request.roundOrdinal && reviewerId === request.reviewerId ? report
      : review.rounds.find(item => item.ordinal === roundOrdinal)
        ?.reviewerOutcomes?.find(item => item.reviewerId === reviewerId)?.tryIt;
    const turn = original && readReviewTryItTargetTurnV1(original, targetId);
    if (!turn) continue;
    const key = JSON.stringify([roundOrdinal, reviewerId, turn.sessionId, turn.invocationRecordId,
      turn.startSeqInclusive, turn.endSeqInclusive]);
    const source = sources.get(key);
    if (source) source.steps.push(step);
    else sources.set(key, { roundOrdinal, reviewerId, turn, steps: [step] });
  }
  for (const { roundOrdinal, reviewerId, turn, steps } of sources.values()) {
    const recovered = await readTurnOperands({ ...request, roundOrdinal, reviewerId }, turn, steps, context, read);
    for (const [action, value] of recovered) operands.set(action, value);
  }
  return operands;
}

async function readTurnOperands(request: Request, source: NonNullable<ReviewTryItReportV1['sourceTurn']>,
  steps: readonly ReviewTryItStepResultV1[], context: ActionExecutorContext, read: ReadSessionAction): Promise<ReviewCapturedRequests> {
  const recovered = new Map<ReviewTryItActionV1, ReviewCapturedRequest>();
  const pending = new Map<string, ReviewTryItActionV1>();
  const key = (viewId: string, requestId: string) => JSON.stringify([viewId, requestId]);
  for (const step of steps) {
    const viewId = reviewTryItViewIdV1(request, request.reviewerId, step.targetId, source.invocationRecordId);
    for (const action of step.actions) {
      if (action.withheldOperand?.protection === 'unobserved') pending.set(key(viewId, action.requestId), action);
    }
  }
  if (!pending.size) return recovered;
  const { sessionId, startSeqInclusive, endSeqInclusive } = source;
  const status = await read(SESSION_STATUS_GET_ACTION_ID_V1, { sessionId }, context);
  if (!status.ok) return recovered;
  const session = readRecord(readRecord(status.result).session);
  if (session.id !== sessionId || session.archivedAt != null) return recovered;

  const candidates: { wanted: ReviewTryItActionV1; callId: string; captured: ReviewCapturedRequest }[] = [];
  const refused = new Set<string>();
  let before = endSeqInclusive + 1;
  while (before > startSeqInclusive) {
    context.signal?.throwIfAborted();
    const response = await read(SESSION_TRANSCRIPT_GET_ACTION_ID_V1, { sessionId, direction: 'before', cursor: String(before),
      limit: Math.min(SESSION_TRANSCRIPT_GET_MAX_LIMIT, before - startSeqInclusive), scope: 'all', includeTools: true, includeRaw: true, maxRawPayloadChars: null }, context);
    if (!response.ok) return recovered;
    const page = SessionTranscriptGetSemanticSuccessSchema.safeParse(response.result);
    if (!page.success || page.data.sessionId !== sessionId) return recovered;
    for (const item of page.data.items) {
      if (item.seq === undefined || item.seq < startSeqInclusive || item.seq >= before || item.rawTruncated) continue;
      const message = projectTranscriptBodySemanticContent(item.raw);
      for (const result of message?.toolResults ?? []) {
        if (result.isError || readHappierActionToolResultCandidates(result.output).some(candidate => {
          const outcome = readRecord(candidate);
          return readActionFailureEnvelope(candidate) !== null
            || ActionApprovalRequestCreatedResultAnswerSchema.safeParse(outcome.ok === true ? outcome.result : candidate).success;
        })) refused.add(result.callId);
      }
      for (const call of message?.toolCalls ?? []) {
        const tool = readRecord(readHappierActionToolPayload(call.input));
        const input = readRecord(maybeParseJson(tool.input));
        if (input.browserSessionId !== sessionId || typeof input.viewId !== 'string' || typeof input.automationRequestId !== 'string') continue;
        const address = key(input.viewId, input.automationRequestId);
        const wanted = pending.get(address);
        if (!wanted || tool.actionId !== wanted.actionId || !Object.hasOwn(BROWSER_RUNTIME_ACTION_INPUT_SCHEMAS, wanted.actionId)) continue;
        const schema = BROWSER_RUNTIME_ACTION_INPUT_SCHEMAS[wanted.actionId as keyof typeof BROWSER_RUNTIME_ACTION_INPUT_SCHEMAS];
        const action = BrowserAutomationActionRequestV1Schema.safeParse(input);
        if (!action.success || !schema.safeParse(action.data).success) continue;
        const operand = readReviewReplayOperand(action.data);
        if (operand === undefined || containsTranscriptSecretMask(JSON.stringify(action.data))) continue;
        candidates.push({ wanted, callId: call.callId, captured: { request: action.data, operand } });
      }
    }
    if (!page.data.hasMore) break;
    const next = Number(page.data.nextCursor);
    if (!Number.isSafeInteger(next) || next >= before) return recovered;
    before = next;
  }
  // An earlier admitted call can disagree with the newest one, even across transcript pages.
  const ambiguous = new Set<ReviewTryItActionV1>();
  for (const { wanted, callId, captured } of candidates) {
    if (refused.has(callId) || ambiguous.has(wanted)) continue;
    const prior = recovered.get(wanted);
    if (prior && !sameStrictJsonValue(prior.request, captured.request)) {
      recovered.delete(wanted);
      ambiguous.add(wanted);
    } else {
      recovered.set(wanted, captured);
    }
  }
  return recovered;
}
