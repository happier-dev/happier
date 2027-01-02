import { INDEPENDENT_OPINION_INSTRUCTIONS_V1 } from '../../reviews/reviewFindingsApplyInputV1.js';
import { ActionApprovalRequestCreatedResultAnswerSchema } from '../actionApprovalRequestCreatedResultV1.js';
import { DiscussionCreateInputV1Schema, DiscussionCreateResultV1Schema, DiscussionInviteResultV1Schema, DiscussionPostInputV1Schema, DiscussionPostResultV1Schema,
  type DiscussionCreateInputV1 } from '../../discussions/actions.js';
import { DiscussionSecondOpinionStartInputV1Schema, projectConfirmedSecondOpinionParticipantsV1, readDiscussionSecondOpinionReviewerLaunchV1, type DiscussionSecondOpinionStartInputV1, type DiscussionSecondOpinionStartResultV1 } from '../../discussions/secondOpinionActions.js';
import { DiscussionSecondOpinionPreviewResponseV1Schema, isDiscussionReviewerOnForeignMachineRefusedV1, resolveDiscussionSecondOpinionSourceGrantsV1, type DiscussionSecondOpinionPreviewInputV1,
  type DiscussionSecondOpinionPreviewV1, type DiscussionSecondOpinionSourceV1 } from '../../discussions/secondOpinion.js';
import { projectNativeJsonValueForTransport, sameStrictJsonValue, type JsonValue } from '../../json/strictJsonValue.js';
import { locateDocPassageV1 } from '../../artifacts/artifactPassageV1.js';
import { DocReadResultV1Schema } from '../../artifacts/artifactCollaborationActionsV1.js';
import { SessionSpawnNewResultV1AnswerSchema, projectSessionSpawnNewRefusalFailureV1 } from '../../sessions/creation/sessionSpawnNewResultV1.js';
import { createPqAccountForeignMachineFailure } from '../../sessions/creation/sessionMachineEncryptionAdmission.js';
import type { DiscussionAddressV1 } from '../../discussions/references.js';
import type { ActionExecuteFailure, ActionExecuteResult } from '../actionExecutionResult.js';
import { DISCUSSION_SECOND_OPINION_START_ACTION_ID_V1 } from '../../discussions/idsV1.js';
import { WORKFLOW_RUN_START_ACTION_ID_V1, type ActionId } from '../actionIds.js';
import { isPresentUserHostInvocation } from '../invocationAuthority.js';
import { readRecord } from '../../inputs/inputRecords.js';
import { invokeHostReviewedChildV1 } from './deploymentRoleChild.js';
import { SessionTranscriptGetResultSchema } from '../actionSpecs.js';
import type { ActionHomeEquivalence } from './coreInvocation.js';
import type { ActionExecutorContext, ActionExecutorDeps } from './types.js';
import { deriveWorkflowReplacementId } from '../../workflows/workflowInvocationIdentityV1.js';
import { WorkflowRunStartResultV1Schema } from '../../workflows/actionsV1.js';
import { computeActionInputApprovalDigestV1 } from '../decisionAuthority.js';

type ExecuteChild = (actionId: ActionId, input: unknown, context: ActionExecutorContext) => Promise<ActionExecuteResult>;
function failure(errorCode: string): ActionExecuteResult { return { ok: false, errorCode, error: errorCode }; }
function toFailureResult({ automationNotices, ...cause }: ActionExecuteFailure) {
  return { ...cause, ...(automationNotices ? { automationNotices: [...automationNotices] } : {}) };
}
/** Names the reviewer's computer that is off; a settled approval keeps no input to read it from. */
function onReviewerComputer(cause: ActionExecuteFailure, selection: DiscussionSecondOpinionPreviewV1['reviewers'][number]['selection']): ActionExecuteFailure {
  if (cause.errorCode !== 'machine_offline' || selection.kind === 'session') return cause;
  const { machineId } = (selection.kind === 'agent' ? selection.placement : selection.launch).executionTarget;
  return { ...cause, details: { ...readRecord(cause.details), machineId } };
}
function refuse(errorCode: string): never { throw Object.assign(new Error(errorCode), { code: errorCode }); }

/** Preview sends identities only. Passage text stays with its key-holding source reader. */
export function projectDiscussionSecondOpinionPreviewInputV1(input: Readonly<{
  source: DiscussionSecondOpinionSourceV1;
  reviewers: DiscussionSecondOpinionPreviewInputV1['reviewers'];
  participants?: DiscussionSecondOpinionPreviewInputV1['participants'];
  publisherSessionId?: string;
}>): DiscussionSecondOpinionPreviewInputV1 {
  return { source: input.source.kind === 'session' ? input.source : projectDocPassageSource(input.source.passage),
    reviewers: input.reviewers, ...(input.participants ? { participants: input.participants } : {}),
    ...(input.publisherSessionId ? { publisherSessionId: input.publisherSessionId } : {}) };
}

/** The preview routes by the qualified Doc only; callers resolve an omitted Home before preview (C5 §4). */
function projectDocPassageSource(passage: Extract<DiscussionSecondOpinionSourceV1, { kind: 'doc_passage' }>['passage']) {
  const { serverId } = passage.ref;
  if (!serverId) refuse('discussion_invalid_content');
  return { kind: 'doc_passage' as const, doc: { ref: { ...passage.ref, serverId }, revision: passage.revision } };
}

/** The ordinary create writer serves both Discuss and Second opinion; no second conversation store. */
export function prepareAnchoredDiscussionCreateV1(input: Readonly<{
  source: DiscussionSecondOpinionSourceV1; title: string; quote: string; selectedQuote?: string;
  creationLocalId: string; quoteLocalId: string; participants?: DiscussionCreateInputV1['participants'];
}>): Omit<DiscussionCreateInputV1, 'attachmentSources'> {
  const text = { v: 1 as const, parts: [{ t: 'text' as const, text: (input.selectedQuote ?? input.quote).normalize('NFC') }] };
  return DiscussionCreateInputV1Schema.parse({ title: input.title, creationLocalId: input.creationLocalId,
    ...(input.participants ? { participants: input.participants } : {}),
    anchor: input.source.kind === 'session' ? { kind: 'session', sessionId: input.source.message.session.sessionId,
      messageId: input.source.message.messageId } : { kind: 'doc',
      doc: { ref: input.source.passage.ref, revision: input.source.passage.revision } },
    firstMessage: { localId: input.quoteLocalId, content: input.source.kind === 'session' ? text
      : { kind: 'doc_passage_comment', passage: input.source.passage, content: text },
      ...(input.source.kind === 'doc_passage' ? { replyTarget: { kind: 'doc_passage',
        doc: { ref: input.source.passage.ref, revision: input.source.passage.revision } } } : {}) },
  });
}

/** Several reviewers answer in one Workflow where the asker names a computer and folder for it. Without one, the question itself asks each of them. */
export function readSecondOpinionWorkflowTargetV1(request: Pick<DiscussionSecondOpinionStartInputV1, 'reviewers' | 'project'>,
  target: ActionExecutorContext['externalActionTarget']): ActionExecutorContext['externalActionTarget'] {
  if (request.reviewers.length < 2) return undefined;
  if (request.project) return { kind: 'machine', machineId: request.project.machineId, project: request.project };
  return target?.kind === 'machine' && target.project ? target : undefined;
}

/** Mentions create the ordinary U2 addressed occurrence for each person and each reviewer. The quote is their exact parent. */
export function prepareSecondOpinionQuestionV1(input: Readonly<{
  discussionId: string; sessionIds?: readonly string[]; participants?: DiscussionCreateInputV1['participants'];
  question: string; questionLocalId: string; quoteMessageId: string; independentOpinion?: boolean;
}>) {
  const addressed = [...(input.participants ?? []),
    ...(input.sessionIds ?? []).map(sessionId => ({ kind: 'session' as const, sessionId }))];
  const question = input.independentOpinion && input.sessionIds?.length && addressed.length > 1
    ? `${input.question}\n\n${INDEPENDENT_OPINION_INSTRUCTIONS_V1}` : input.question;
  return DiscussionPostInputV1Schema.parse({ discussionId: input.discussionId, localId: input.questionLocalId,
    content: { v: 1, parts: addressed.length === 0 ? [{ t: 'text', text: question }]
      : addressed.flatMap((participant, index) => [{ t: 'mention', participant },
        { t: 'text', text: index === addressed.length - 1 ? ` ${question}` : ' ' }]) },
    replyTarget: { kind: 'message', messageId: input.quoteMessageId },
  });
}

/** Reads the exact committed source under its ordinary owner; missing keys/text never become an authored quote. */
export async function readDiscussionSecondOpinionSourceV1(source: DiscussionSecondOpinionSourceV1,
  execute: ExecuteChild, context: ActionExecutorContext): Promise<string> {
  if (source.kind === 'doc_passage') {
    const result = await execute('doc.read', { ref: source.passage.ref, revision: source.passage.revision }, context);
    if (!result.ok) refuse(result.errorCode);
    // Doc Read resolves the requested Home alias and returns the bound Home.
    const doc = DocReadResultV1Schema.safeParse(result.result);
    if (!doc.success || typeof doc.data.artifact.body !== 'string'
      || doc.data.ref.artifactId !== source.passage.ref.artifactId
      || doc.data.ref.serverId !== context.serverId
      || locateDocPassageV1({ target: source.passage, source: doc.data.artifact.body,
        revision: doc.data.artifact.revision }).state !== 'exact') refuse('discussion_content_unavailable');
    return source.passage.quote;
  }
  const result = await execute('session.transcript.get', { sessionId: source.message.session.sessionId,
    messageId: source.message.messageId, includeTools: false, includeReasoning: false, includeEvents: false,
    maxCharsPerMessage: null }, context);
  if (!result.ok) refuse(result.errorCode);
  const parsed = SessionTranscriptGetResultSchema.safeParse(result.result);
  if (!parsed.success) refuse('invalid_action_output');
  const value = parsed.data;
  if (!value.ok) refuse(value.errorCode);
  if (!('items' in value) || 'projection' in value || value.sessionId !== source.message.session.sessionId
    || value.items.length !== 1 || value.hasMore || value.nextCursor !== null) refuse('discussion_content_unavailable');
  const item = value.items[0];
  if (!item || item.id !== source.message.messageId || item.truncated || item.semanticRole !== 'assistant'
    || typeof item.text !== 'string' || !item.text.trim()) {
    refuse('discussion_content_unavailable');
  }
  return item.text.normalize('NFC');
}

/** A grant already committed by this retry may fill a planned gap; it may never add a new disclosure recipient. */
function matchesConfirmedPreview(current: DiscussionSecondOpinionPreviewV1, confirmed: DiscussionSecondOpinionPreviewV1): boolean {
  if (!sameStrictJsonValue(current.source, confirmed.source) || current.reviewers.length !== confirmed.reviewers.length
    || !sameStrictJsonValue(current.discussionAudienceAccountIds, confirmed.discussionAudienceAccountIds)
    || !sameStrictJsonValue(current.additionalDiscussionAccountIds ?? [], confirmed.additionalDiscussionAccountIds ?? [])
    || current.requesterAppStartsReviewers !== confirmed.requesterAppStartsReviewers
    || !sameStrictJsonValue(current.publisher, confirmed.publisher)
    || !current.missingDiscussionSourceAccountIds.every(id => confirmed.missingDiscussionSourceAccountIds.includes(id))) return false;
  return current.reviewers.every((reviewer, index) => {
    const prior = confirmed.reviewers[index]!;
    return sameStrictJsonValue(reviewer.selection, prior.selection)
      && reviewer.runtimeAccountId === prior.runtimeAccountId && reviewer.participantSlotId === prior.participantSlotId
      && sameStrictJsonValue(reviewer.audienceAccountIds, prior.audienceAccountIds)
      && reviewer.missingSourceAccountIds.every(id => prior.missingSourceAccountIds.includes(id));
  });
}

/** Composes existing admitted owners; it owns no grant, native turn, key, queue or retry ledger. */
export async function executeDiscussionSecondOpinionV1(input: unknown, deps: ActionExecutorDeps,
  context: ActionExecutorContext, execute: ExecuteChild,
  executeDraftChild: (actionId: ActionId, input: unknown, context: ActionExecutorContext, draftDigest: string) => Promise<ActionExecuteResult>,
  sameHome: ActionHomeEquivalence): Promise<ActionExecuteResult> {
  const authored = DiscussionSecondOpinionStartInputV1Schema.parse(input);
  const replay = context.approvedActionReplay;
  const appPublication = replay?.requesterAppStartsReviewers && replay.personDecision && replay.artifactId
    && replay.origin?.caller.kind === 'session' && context.surface === 'ui' && isPresentUserHostInvocation(context)
    ? { sessionId: replay.origin.caller.sessionId, artifactId: replay.artifactId } : undefined;
  const actualPublisher = appPublication?.sessionId ?? (context.actionCaller?.kind === 'session' ? context.actionCaller.sessionId
    : context.surface === 'agent' ? context.defaultSessionId : undefined);
  if (authored.publisherSessionId !== undefined && authored.publisherSessionId !== actualPublisher) return failure('discussion_post_denied');
  const request = { ...authored, ...(actualPublisher ? { publisherSessionId: actualPublisher } : {}) };
  const draftDigest = request.intent === 'ask' ? computeActionInputApprovalDigestV1('discussion.second_opinion.start', request) : null;
  const workflowTarget = readSecondOpinionWorkflowTargetV1(request, context.externalActionTarget);
  const sourceServerId = request.source.kind === 'session' ? request.source.message.session.serverId : request.source.passage.ref.serverId;
  if (!context.serverId || !sourceServerId || !sameHome(sourceServerId, context.serverId) || request.reviewers.some(({ selection }) => !sameHome(
    selection.kind === 'session' ? selection.session.serverId
      : selection.kind === 'agent' ? selection.placement.executionTarget.serverId : selection.launch.executionTarget.serverId,
    context.serverId))) return failure('server_target_mismatch');
  if (!deps.discussionAction) return failure('unsupported_action');
  const grantedAccountIds: string[] = [];
  let discussion: DiscussionAddressV1 | undefined;
  let stage: 'grant' | 'create' | 'invite' | 'ask' | 'workflow' = 'grant';
  const pending = (cause: string | ActionExecuteFailure): ActionExecuteResult => ({ ok: true, result: {
    status: 'pending', stage, ...(typeof cause === 'string' ? { errorCode: cause } : { errorCode: cause.errorCode, failure: toFailureResult(cause) }), grantedAccountIds, ...(discussion ? { discussion } : {}),
  } satisfies DiscussionSecondOpinionStartResultV1 });
  // Every mutating child either settles or yields to its own approval; an
  // approval request is never an output to parse or a step to skip.
  const child: ExecuteChild = async (actionId, childInput, childContext) => {
    const result = draftDigest
      ? await executeDraftChild(actionId, childInput, childContext, draftDigest)
      : await execute(actionId, childInput, childContext);
    return result.ok && ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result).success
      ? failure('approval_required') : result;
  };
  const preview = async () => {
    const raw = await deps.discussionAction!({ actionId: 'discussion.second_opinion.start',
      input: { ...request, intent: 'preview' }, context, ...(context.signal ? { signal: context.signal } : {}) });
    const parsed = DiscussionSecondOpinionPreviewResponseV1Schema.safeParse(raw);
    if (!parsed.success) {
      if (raw && typeof raw === 'object' && 'errorCode' in raw && typeof raw.errorCode === 'string') refuse(raw.errorCode);
      refuse('invalid_action_output');
    }
    if (!parsed.data.ok) refuse(parsed.data.error);
    const value = parsed.data.value;
    if (!sameStrictJsonValue(value.source, projectDiscussionSecondOpinionPreviewInputV1(request).source)
      || value.publisher?.sessionId !== actualPublisher
      || value.reviewers.length !== request.reviewers.length
      || value.reviewers.some((reviewer, index) => !sameStrictJsonValue(reviewer.selection, request.reviewers[index]!.selection))) {
      refuse('invalid_action_output');
    }
    return value;
  };
  try {
    const current = await preview();
    if (!current.sourceContentReady) return failure('encryption_material_unavailable');
    // Preview itself returns plaintext into the invoking Agent's native context.
    // Its audience must be admitted before opening the source, not only at Ask.
    if (current.publisher && !current.publisher.disclosure.ok) return failure('discussion_access_forbidden');
    // A person may approve in the app, but the retained result still belongs
    // to the proposing Voice operation. Keep its stricter source privacy.
    const sourceContext = context.presentUserApproval?.requestSurface === 'voice'
      ? { ...context, surface: 'voice' as const } : context;
    const quote = await readDiscussionSecondOpinionSourceV1(request.source, execute, sourceContext);
    if (request.intent === 'preview') return { ok: true, result: { status: 'preview', preview: current, sourceText: quote } };
    if (!request.confirmedPreview || !matchesConfirmedPreview(current, request.confirmedPreview)) {
      return { ok: true, result: { status: 'preview_changed', preview: current, grantedAccountIds } };
    }
    if (current.requesterAppStartsReviewers && !appPublication) return failure('present_user_required');
    const grants = resolveDiscussionSecondOpinionSourceGrantsV1(current, replay?.personDecision === true);
    if (!grants.ok) return current.reviewers.some(isDiscussionReviewerOnForeignMachineRefusedV1)
      ? createPqAccountForeignMachineFailure() : failure(grants.errorCode);
    for (const accountId of grants.accountIds) {
      const grant = request.source.kind === 'session'
        ? await child('session.access.grant.set', { sessionId: request.source.message.session.sessionId,
          subject: { kind: 'account', accountId }, accessLevel: 'view', canApprovePermissions: false }, context)
        : await child('artifact.access.grants.set', { artifactId: request.source.passage.ref.artifactId,
          principal: { kind: 'account', accountId }, accessLevel: 'view' }, context);
      if (!grant.ok) return pending(grant);
      grantedAccountIds.push(accountId);
    }
    // The approved question can open a private Discussion without returning it to the asking Session.
    const publicationContext: ActionExecutorContext = grants.publishWithoutSession ? {
      ...context, surface: 'ui', actionCaller: { kind: 'host' },
      externalActionExecutionAuthorization: undefined, externalActionCredential: undefined, rpcSessionAuthorization: undefined,
      approvalOrigin: undefined, discussionReplyReturn: undefined,
    } : context;
    const authoredPublicationContext = appPublication && !grants.publishWithoutSession
      ? { ...publicationContext, approvedDiscussionSessionPublication: appPublication } : publicationContext;
    stage = 'create';
    const created = await child('discussion.create', prepareAnchoredDiscussionCreateV1({ source: request.source,
      title: request.title, quote, selectedQuote: request.selectedQuote,
      creationLocalId: request.retry.creationLocalId, quoteLocalId: request.retry.quoteLocalId,
      participants: projectConfirmedSecondOpinionParticipantsV1(request) }), authoredPublicationContext);
    if (!created.ok) return pending(created);
    const resource = DiscussionCreateResultV1Schema.safeParse(created.result);
    if (!resource.success || !sameHome(resource.data.serverId, context.serverId)) return pending('invalid_action_output');
    discussion = { serverId: resource.data.serverId, discussionId: resource.data.discussion.id };
    stage = 'invite';
    if (actualPublisher && !grants.publishWithoutSession && !request.reviewers.some(selected => selected.selection.kind === 'session' && selected.selection.session.sessionId === actualPublisher)) {
      const publisher = await child('discussion.invite', { discussionId: discussion.discussionId,
        participant: { kind: 'session', sessionId: actualPublisher }, answerPolicy: 'when_addressed' }, context);
      if (!publisher.ok) return pending(publisher);
    }
    const sessionIds: string[] = [];
    for (const selected of request.reviewers) {
    const invited = await child('discussion.invite', { discussionId: discussion.discussionId,
      participant: selected.selection.kind === 'session'
        ? { kind: 'session', sessionId: selected.selection.session.sessionId }
        : { ...selected.selection, ...(selected.selection.kind === 'model' ? { launch: readDiscussionSecondOpinionReviewerLaunchV1(selected.selection.launch) } : {}),
          participantSlotId: selected.participantSlotId },
      answerPolicy: 'when_addressed' }, publicationContext);
    if (!invited.ok) return pending(onReviewerComputer(invited, selected.selection));
    let sessionId: string;
    if (selected.selection.kind === 'session') sessionId = selected.selection.session.sessionId;
    else {
      const reservation = DiscussionInviteResultV1Schema.safeParse(invited.result);
      const resultRecord = invited.result && typeof invited.result === 'object' ? invited.result as Record<string, unknown> : {};
      const started = SessionSpawnNewResultV1AnswerSchema.safeParse(resultRecord.sessionStart);
      if (started.success && started.data.type === 'error') return pending(onReviewerComputer(projectSessionSpawnNewRefusalFailureV1(started.data), selected.selection));
      if (!reservation.success || !started.success || !reservation.data.modelParticipant?.sessionId) {
        return pending('outcome_unknown');
      }
      sessionId = reservation.data.modelParticipant.sessionId;
    }
    sessionIds.push(sessionId);
    }
    stage = 'ask';
    // Reviewers in Fresh opinions get the question from that Workflow; everybody else asked is addressed here.
    const question = prepareSecondOpinionQuestionV1({ discussionId: discussion.discussionId, participants: request.participants,
      ...(workflowTarget ? {} : { sessionIds, independentOpinion: true }), question: request.question,
      questionLocalId: request.retry.questionLocalId, quoteMessageId: resource.data.firstMessage.id });
    const asked = await child('discussion.post', question, authoredPublicationContext);
    if (!asked.ok) return pending(asked);
    const message = DiscussionPostResultV1Schema.safeParse(asked.result);
    if (!message.success || !sameStrictJsonValue(message.data.message.messageRef.discussion, discussion)) return pending('invalid_action_output');
    if (workflowTarget) {
      stage = 'workflow';
      const workflowContext = { ...context, externalActionTarget: workflowTarget };
      const runId = deriveWorkflowReplacementId(['discussion.second_opinion', discussion, request.retry.questionLocalId]);
      const workflowInput = { runId, source: { kind: 'catalog', workflow: 'builtin:fresh-opinions' },
        inputs: { question: request.question, participants: sessionIds.map(sessionId => ({ kind: 'session', session: { serverId: discussion!.serverId, sessionId } })) },
        origin: { kind: 'discussion', discussion, addressingMessageId: message.data.message.id },
        onComplete: { kind: 'originating_discussion' } };
      const started = workflowContext.surface === 'ui' && !workflowContext.actionRequestAttributionV1
        && isPresentUserHostInvocation(workflowContext)
        ? await invokeHostReviewedChildV1({
          parent: { actionId: DISCUSSION_SECOND_OPINION_START_ACTION_ID_V1,
            input: projectNativeJsonValueForTransport(request) as Record<string, JsonValue> },
          context: workflowContext,
          child: { action: WORKFLOW_RUN_START_ACTION_ID_V1, role: WORKFLOW_RUN_START_ACTION_ID_V1, input: workflowInput },
          execute: (input, context) => child(WORKFLOW_RUN_START_ACTION_ID_V1, input, context),
        })
        : await child(WORKFLOW_RUN_START_ACTION_ID_V1, workflowInput, workflowContext);
      if (!started.ok) return pending(started);
      const result = WorkflowRunStartResultV1Schema.safeParse(started.result);
      if (!result.success || result.data.run.id !== runId) return pending('invalid_action_output');
      return { ok: true, result: { status: 'asked', mode: 'fresh_opinions', discussion,
        messageRef: message.data.message.messageRef, grantedAccountIds, runId } satisfies DiscussionSecondOpinionStartResultV1 };
    }
    return { ok: true, result: { status: 'asked', mode: 'ask', discussion, messageRef: message.data.message.messageRef, grantedAccountIds } };
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? error.code : 'outcome_unknown';
    return request.intent === 'preview' ? failure(code) : pending(code);
  }
}
