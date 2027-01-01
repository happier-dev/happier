import type { ActionExecuteResult, ActionExecutorContext, ActionExecutorDeps } from './types.js';
import { readActionFailureEnvelope } from './actionFailureEnvelope.js';
import { DiscussionReadResultV1Schema, type DiscussionOpenedMessageV1 } from '../../discussions/actions.js';
import { areServerProfileIdentifiersEquivalent } from '../../features/payload/capabilities/serverIdentityCapabilities.js';
import { captureWorkflowDiscussionV1, WorkflowCaptureActionRequestV1Schema, WorkflowDefinitionCaptureResultV1Schema, WorkflowReviewCaptureResultV1Schema } from '../../workflows/workflowDiscussionCaptureV1.js';
import { captureWorkflowReviewV1 } from '../../workflows/workflowReviewCaptureV1.js';
import { WorkflowRunGetResultV1Schema } from '../../workflows/actionsV1.js';
import { captureWorkflowSessionV1 } from '../../workflows/workflowSessionCaptureV1.js';
import { WorkflowSessionCaptureSourcesV1Schema } from '../../workflows/workflowSessionCaptureSourcesV1.js';
import { validateWorkflowDefinition } from '../../workflows/workflowValidationV1.js';
import { readDiscussionAttachmentPayloadsV1 } from '../../discussions/content.js';
import { readAccountChangeRefusalV1 } from '../actionRequestAttributionV1.js';
import { readReviewOperands, type ReadSessionAction } from './review/readReplayOperands.js';

/** Definition capture composes the existing authorized source readers. */
export async function captureWorkflowDefinitionV1(input: unknown, context: ActionExecutorContext,
  deps: Pick<ActionExecutorDeps, 'discussionAction' | 'workflowAction' | 'resolveServerProfileScopeId' | 'reviewRecords' | 'readSessionWorkflowCaptureSources'>,
  readReview: (reviewId: string, context: ActionExecutorContext) => Promise<ActionExecuteResult>,
  readSession?: ReadSessionAction): Promise<unknown> {
  const request = WorkflowCaptureActionRequestV1Schema.parse(input);
  const unavailable = () => ({ ok: false, errorCode: 'content_unavailable', error: 'capture_source_unavailable' } as const);
  const sameHome = (left: string, right: string) => areServerProfileIdentifiersEquivalent(left, right,
    id => id === context.serverId && context.serverIdentityId ? context.serverIdentityId : deps.resolveServerProfileScopeId?.(id));
  if ('kind' in request && request.kind === 'session') {
    if (!deps.readSessionWorkflowCaptureSources) return unavailable();
    context.signal?.throwIfAborted();
    const raw = await deps.readSessionWorkflowCaptureSources({ session: request.session, context });
    const failure = readActionFailureEnvelope(raw);
    if (failure) return failure;
    const sources = WorkflowSessionCaptureSourcesV1Schema.safeParse(raw);
    if (!sources.success) return unavailable();
    context.signal?.throwIfAborted();
    if (!('itemIds' in request)) return sources.data;
    const ids = new Set(request.itemIds);
    const selected = sources.data.items.filter(item => ids.has(item.id)).sort((left, right) => left.order - right.order);
    if (selected.length !== ids.size || request.choices?.some(choice => !ids.has(choice.id))) {
      return { ok: false, errorCode: 'invalid_input', error: 'invalid_capture_selection' } as const;
    }
    const draft = captureWorkflowSessionV1(request, selected);
    return draft.definition && !validateWorkflowDefinition(draft.definition).valid ? unavailable() : draft;
  }
  if ('kind' in request) {
    // A borrowed requester keeps the same Session restriction as review.get.
    if (readAccountChangeRefusalV1(context)) {
      const access = await readReview(request.reviewId, context);
      if (!access.ok) return access;
    }
    const review = await deps.reviewRecords?.(context).read(request.reviewId, context.signal);
    const round = review?.rounds.find(item => item.ordinal === request.roundOrdinal);
    const report = round?.reviewerOutcomes?.find(item => item.reviewerId === request.reviewerId)?.tryIt;
    if (!report || round?.state === 'running') return unavailable();
    context.signal?.throwIfAborted();
    const operands = readSession && review && (context.surface === 'ui' || context.surface === 'cli')
      ? await readReviewOperands(request, review, report, context, readSession) : undefined;
    const captured = captureWorkflowReviewV1(request, report, operands);
    if (captured.drafts.some(draft => draft.definition && !validateWorkflowDefinition(draft.definition).valid)) return unavailable();
    return WorkflowReviewCaptureResultV1Schema.parse(captured);
  }
  if (!deps.discussionAction || !deps.workflowAction) return unavailable();
  if (!context.serverId || !sameHome(context.serverId, request.discussion.serverId)) return unavailable();
  const messages = new Map<string, DiscussionOpenedMessageV1>();
  let throughSeq: number | undefined;
  // Exact reads share the first observed frontier; unrelated history is never opened.
  for (const messageId of request.messageIds) {
    context.signal?.throwIfAborted();
    const raw = await deps.discussionAction({ actionId: 'discussion.read', context,
      input: { discussionId: request.discussion.discussionId, messageId,
        ...(throughSeq === undefined ? {} : { throughSeq }) }, ...(context.signal ? { signal: context.signal } : {}) });
    const failure = readActionFailureEnvelope(raw);
    if (failure) return failure;
    const page = DiscussionReadResultV1Schema.safeParse(raw);
    if (!page.success || !sameHome(page.data.serverId, request.discussion.serverId)
      || page.data.discussionId !== request.discussion.discussionId) return unavailable();
    throughSeq ??= page.data.messageSeq;
    const message = page.data.messages[0];
    if (page.data.messages.length !== 1 || page.data.hasMoreOlder || !message || message.id !== messageId
      || !sameHome(message.messageRef.discussion.serverId, request.discussion.serverId)
      || message.discussionId !== request.discussion.discussionId || message.seq > throughSeq
      || !message.content) return unavailable();
    messages.set(message.id, message);
  }
  const selected = [...messages.values()].sort((a, b) => a.seq - b.seq);
  const captured = captureWorkflowDiscussionV1(request, selected);
  const firstKeptMessageByRun = new Map<string, string>();
  for (const step of captured.steps) {
    if (step.role === 'exclude') continue;
    const producer = messages.get(step.messageId)?.producerV1;
    const runId = producer?.kind === 'workflow' ? producer.runId
      : producer?.kind === 'agent' ? producer.replyReturn?.workflow?.runId : undefined;
    if (runId && !firstKeptMessageByRun.has(runId)) firstKeptMessageByRun.set(runId, step.messageId);
  }
  const attachmentMessageIds = new Set(selected.filter(message => message.content
    && readDiscussionAttachmentPayloadsV1(message.content).length > 0).map(message => message.id));
  // Accepted-run restoration can bypass narrative graph reconstruction, but
  // cannot turn a selected binary source into a successful text-only capture.
  const unsupportedAttachments = captured.unresolved.some(item => item.reason === 'unsupported_content'
    && attachmentMessageIds.has(item.messageId));
  let draft;
  if (unsupportedAttachments) {
    draft = captured;
  } else if (firstKeptMessageByRun.size === 1) {
    const runId = firstKeptMessageByRun.keys().next().value!;
    const raw = await deps.workflowAction({ actionId: 'workflow.run.get', input: { runId, includeUsage: false }, context,
      ...(context.signal ? { signal: context.signal } : {}) });
    const failure = readActionFailureEnvelope(raw);
    if (failure) return failure;
    const run = WorkflowRunGetResultV1Schema.safeParse(raw);
    if (!run.success || run.data.run.id !== runId) return unavailable();
    const origin = 'origin' in run.data.acceptedContext ? run.data.acceptedContext.origin.discussion : undefined;
    if (!origin || origin.discussion.discussionId !== request.discussion.discussionId
      || !sameHome(origin.discussion.serverId, request.discussion.serverId)) return unavailable();
    const source = run.data.acceptedContext.source;
    const provenanceSource = { kind: source.kind,
      ...('definitionId' in source && source.definitionId ? { definitionId: source.definitionId } : {}),
      ...('sourceArtifactId' in source && source.sourceArtifactId ? { definitionId: source.sourceArtifactId } : {}),
      ...('revision' in source && source.revision ? { revision: source.revision } : {}),
      ...('ref' in source ? { ref: source.ref, version: source.version } : {}),
      ...('automationId' in source ? { automationId: source.automationId } : {}),
      ...(source.kind === 'repo' ? { ref: source.workflow } : {}),
    };
    draft = { status: 'ready' as const, name: request.name ?? run.data.acceptedContext.metadata?.title ?? 'Untitled pattern',
      definition: run.data.authoredDefinition, steps: captured.steps,
      inputs: Object.fromEntries(run.data.authoredDefinition.inputs.flatMap(input =>
        run.data.acceptedContext.inputs[input.name] === undefined ? [] : [[input.name, run.data.acceptedContext.inputs[input.name]]])), unresolved: [],
      provenance: { ...captured.provenance, workflow: { runId, source: provenanceSource } },
    };
  } else {
    draft = captured;
    if (firstKeptMessageByRun.size > 1) draft = { ...draft, status: 'needs_review', definition: null,
      unresolved: [{ messageId: firstKeptMessageByRun.values().next().value!, reason: 'ambiguous_workflow' }] };
  }
  if (draft.definition && !validateWorkflowDefinition(draft.definition).valid) return unavailable();
  context.signal?.throwIfAborted();
  return WorkflowDefinitionCaptureResultV1Schema.parse(draft);
}
