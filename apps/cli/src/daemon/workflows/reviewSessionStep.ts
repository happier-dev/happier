import type { ActionExecutorContext, ActionExecutorDeps } from '@happier-dev/protocol/actions/actionExecutor';
import type { ReviewCommentActionExecutor } from '@/agent/reviews/comments/executor';
import type { ReviewStartTerminalValueV1Schema } from '@happier-dev/protocol/actions/specs/executionRunCompletion';
import type { z } from '@happier-dev/protocol/zodRuntimePolicy';
import { ReviewPreparedRoundV1Schema, ReviewSessionInputV1Schema } from '@happier-dev/protocol/reviews/reviewRoundActionsV1';
import { ScmComparisonCaptureOutputSchema, ScmDiffFileResponseSchema, type ScmComparisonCaptureActionInput, type ScmDiffFileActionRequest } from '@happier-dev/protocol/scm';
import { projectReviewQuestionSummaryV1 } from '@happier-dev/protocol/reviews/reviewPublicationEvidence';
import type { ReviewRecordPortV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import type { ReviewCommentWorkspaceV1 } from '@happier-dev/protocol/reviews/comments/v1';
import { createWorkflowActionRequestIdV1 } from '@happier-dev/protocol/workflows/workflowSessionScopeV1';

import { createSessionReviewAnswerRunRef } from '@/agent/reviews/normalize/sessionReviewAnswer';
import { normalizeParsedReviewContent } from '@/agent/reviews/normalize/normalizeStrictJsonReviewOutput';
import { parseTrailingJsonObject } from '@/agent/executionRuns/profiles/shared/parseTrailingJsonObject';
import { createReviewRunCommentService } from '@/agent/executionRuns/profiles/review/reviewComments';
import type { WorkflowStepExecutionResult, WorkflowStepExecutor } from './coordinator';
import { readWorkflowSessionReplyFailureCode } from './stepExecution';

/** Actual Session input correspondence supplied by the Session execution owner. */
export type WorkflowSessionReviewInput = Readonly<{
  params: Parameters<WorkflowStepExecutor>[0];
  sessionId: string;
  localInputId: string;
  rawText: string;
}>;

/** The Review round and reviewer an input was prepared for, when it is a reviewer's. */
export function readWorkflowSessionReviewStep(input: Parameters<WorkflowStepExecutor>[0]['input']) {
  const selection = input.values.map(value => ReviewSessionInputV1Schema.safeParse(value)).find(value => value.success);
  const prepared = input.values.map(value => ReviewPreparedRoundV1Schema.safeParse(value)).find(value => value.success);
  return selection?.success && prepared?.success ? { reviewerId: selection.data.reviewerId, prepared: prepared.data } : null;
}

/** A terminal reviewer outcome is a Review receipt so sibling reviewers can finish. */
export function projectWorkflowSessionReviewResult(
  params: Parameters<WorkflowStepExecutor>[0],
  result: WorkflowStepExecutionResult,
): WorkflowStepExecutionResult {
  if (result.kind !== 'failed' && result.kind !== 'cancelled') return result;
  if (result.kind === 'cancelled' && params.signal?.aborted) return result;
  const step = readWorkflowSessionReviewStep(params.input);
  if (!step) return result;
  return { kind: 'completed', resultEncoding: 'typed',
    ...(result.usage ? { usage: result.usage } : {}),
    ...(result.replyOutcome ? { replyOutcome: result.replyOutcome } : {}),
    result: projectNativeJsonValueForTransport({ reviewRound: step.prepared.reviewRound,
      reviewedFingerprint: null, commentIds: [], perEngineOutcome: [{ key: step.reviewerId,
        outcome: result.kind,
        ...(result.kind === 'failed' ? { errorCode: result.code } : {}),
        ...(result.kind === 'failed' && result.failureCause ? { failureCause: result.failureCause } : {}),
        ...(result.kind === 'failed' && result.runtimeIssueV1 ? { runtimeIssueV1: result.runtimeIssueV1 } : {}),
        finishedAt: Date.now() }],
    } satisfies z.infer<typeof ReviewStartTerminalValueV1Schema>),
  };
}

/** Publish Session-authored content through the same signed ReviewComment owner as native reviews. */
export async function materializeWorkflowSessionReview(input: WorkflowSessionReviewInput & Readonly<{
  context: ActionExecutorContext;
  comments: NonNullable<ActionExecutorDeps['reviewCommentAction']>;
  reviewRecords?: ReviewRecordPortV1;
  executeCapturedFile?: (request: ScmDiffFileActionRequest) => Promise<unknown>;
  executeCapturedComparison?: (request: ScmComparisonCaptureActionInput) => Promise<unknown>;
  workspace: ReviewCommentWorkspaceV1;
  agentId: string;
  serverId: string;
}>): Promise<WorkflowStepExecutionResult> {
  const step = readWorkflowSessionReviewStep(input.params.input);
  if (!step) return { kind: 'failed', code: 'invalid_parameters' };
  const { reviewRound, comparisonId, comparison, inlineThreshold } = step.prepared;
  const { executeCapturedFile, executeCapturedComparison } = input;
  const originSessionId = input.params.originSessionId;
  const readCapturedFile = executeCapturedFile && comparison && comparison.id === comparisonId
    && comparison.source.kind === 'pullRequest' ? async (path: string) => {
      const result = ScmDiffFileResponseSchema.safeParse(await executeCapturedFile({
        cwd: input.workspace.path, captured: { comparisonId, source: comparison.source, path,
          ...(originSessionId ? { sessionId: originSessionId } : {}) },
      }));
      return result.success && result.data.success && result.data.capturedFile?.path === path
        ? result.data.capturedFile : null;
    } : undefined;
  const intentInput = { reviewRound, inlineThreshold, ...(comparisonId ? { comparisonId } : {}), ...(comparison ? { comparison } : {}) };
  const content = normalizeParsedReviewContent({ value: parseTrailingJsonObject(input.rawText), intentInput, generatedAtMs: Date.now() });
  if (!content) return { kind: 'failed', code: readWorkflowSessionReplyFailureCode(input.rawText, 'invalid_output') };
  const service = createReviewRunCommentService({ cwd: input.workspace.path, scope: { workspace: input.workspace },
    ...(input.reviewRecords ? { reviewRecords: input.reviewRecords } : {}),
    execute: Object.assign((...[actionId, value, options]: Parameters<ReviewCommentActionExecutor>) => input.comments({ actionId, input: value,
      ...(options?.principal ? { reviewCommentPrincipal: options.principal } : {}),
      ...(input.context.signal ? { signal: input.context.signal } : {}) }), {
      createBatch: input.comments.createBatch && ((...[items, options]: Parameters<NonNullable<ReviewCommentActionExecutor['createBatch']>>) => input.comments.createBatch!(items, {
        ...options, serverId: input.serverId, ...(input.context.signal ? { signal: input.context.signal } : {}),
      })),
    }),
  });
  const materialized = await service.materialize({ session: {
    sessionId: input.sessionId, localInputId: input.localInputId, workflowRunId: input.params.runId,
    stepId: input.params.step.id, invocationId: input.params.invocationRecordId ?? input.params.invocation.logicalInvocationRecordId,
    reviewerId: step.reviewerId, agentId: input.agentId, cwd: input.workspace.path, intentInput,
  }, findings: content.findings, reviewedFingerprint: null, review: reviewRound,
    ...(comparison ? { comparison } : {}),
    ...(readCapturedFile ? { readCapturedFile } : {}),
    ...(executeCapturedComparison ? { readCapturedComparisonPage: async request =>
      ScmComparisonCaptureOutputSchema.safeParse(await executeCapturedComparison(request)).data ?? null } : {}),
    workflowScope: {
      actionRequestId: createWorkflowActionRequestIdV1({ runId: input.params.runId,
        logicalInvocationId: input.params.invocation.logicalInvocationRecordId, attempt: input.params.invocation.attempt }),
      invocationId: input.params.invocationRecordId ?? input.params.invocation.logicalInvocationRecordId,
      sessions: [{ serverId: input.serverId, sessionId: input.sessionId }],
    },
  });
  const questionSummary = projectReviewQuestionSummaryV1({
    ...content,
    runRef: createSessionReviewAnswerRunRef({
      runId: input.params.runId,
      localInputId: input.localInputId,
      agentId: input.agentId,
    }),
  });
  const materialization = materialized.status === 'materialized' ? { kind: 'complete' as const }
    : { kind: materialized.status, errorCode: materialized.failures[0]?.errorCode ?? 'review_comment_request_failed' };
  return { kind: 'completed', resultEncoding: 'typed', result: projectNativeJsonValueForTransport({
    reviewRound, reviewedFingerprint: null, commentIds: [...materialized.commentIds],
    perEngineOutcome: [{ key: step.reviewerId, outcome: content.reviewOutcome === 'failed' ? 'failed' : 'completed',
      reviewOutcome: content.reviewOutcome, quality: content.quality, materialization,
      ...(questionSummary ? { questionSummary } : {}), finishedAt: Date.now() }],
  } satisfies z.infer<typeof ReviewStartTerminalValueV1Schema>) };
}
