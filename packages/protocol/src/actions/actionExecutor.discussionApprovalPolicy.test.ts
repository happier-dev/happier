import { ActionIdSchema } from './actionIds.js';
import { ActionsSettingsV1Schema } from './actionSettings.js';
import { describe, expect, it } from 'vitest';
import { ApprovalRequestV2Schema, type ApprovalRequestV2 } from '../approvals/approvalRequestV1.js';
import { assertApprovalRequestCreationBinding } from '../approvals/creation.js';
import { resolveApprovalExecutor } from '../approvals/resolveApprovalExecutor.js';
import { decideApprovalRequestTransition } from '../approvals/approvalRequestTransition.js';
import type { DiscussionAnswerPolicyV1 } from '../discussions/participants.js';
import { DiscussionAccessGrantMutationResponseV1Schema } from '../discussions/access.js';
import { DiscussionCreateResultV1Schema, DiscussionPostActionInputV1Schema } from '../discussions/actions.js';
import { createActionExecutor, type ActionExecutorContext, type ActionExecutorDeps } from './actionExecutor.js';
import { ActionRequestAttributionV1Schema } from './actionRequestAttributionV1.js';
import { normalizeActionsSettingsV1 } from './actionSettings.js';
import { ApprovalProfileV1Schema } from './approvalProfiles.js';
import { getActionSpec } from './actionSpecs.js';
import { resolveActionApprovalRouting } from './actionApprovalPolicy.js';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '../tasks/entryRefV1.js';
import { API_TOKEN_FULL_GRANT_V1 } from '../auth/apiTokenGrant.js';
import { deriveWorkflowSessionInputLocalIdV2 } from '../sessions/messages/sessionInputAdmission.js';
import { classifySessionMessageReplyPublicationFailureV1, deriveSessionMessageReplyReturnLocalIdV1 } from '../sessions/messages/sessionMessageReplyV1.js';
import { deriveWorkflowDiscussionReplyLocalIdV1 } from '../workflows/workflowInvocationIdentityV1.js';

const input = { discussionId: 'discussion', localId: 'answer', content: { v: 1 as const,
  parts: [{ t: 'text' as const, text: 'Private draft answer' }] }, replyTarget: { kind: 'message' as const, messageId: 'question' } };
const context: ActionExecutorContext = { surface: 'agent', authority: 'account_automation', serverId: 'home', serverIdentityId: 'srv_home',
  runtimeAccountId: 'alice', actionRequestId: 'original-answer', defaultSessionId: 'receiver', defaultSessionMachineId: 'machine',
  actionCaller: { kind: 'session', sessionId: 'receiver', starterDepth: 0, turnDepth: 0 },
  actionsSettings: normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: {
    'discussion.post': ['agent'], 'discussion.reply': ['agent'],
  } }) };

function harness(initialPolicy: DiscussionAnswerPolicyV1 = 'drafts_for_approval', overrides: Partial<ActionExecutorDeps> = {}) {
  let policy: DiscussionAnswerPolicyV1 | null = initialPolicy;
  let stored: ApprovalRequestV2 | null = null;
  let policyReads = 0;
  const publications: ActionExecutorContext[] = [];
  // Only HTTP/persistence/current-machine boundaries are replaced. The real
  // Action admission, V2 parser, decision/CAS transition and replay run below.
  const deps: Partial<ActionExecutorDeps> = {

    // Replace the receiving Session transport; admission/replay stay real.
    sessionSendMessage: async ({ localId }) => ({ status: 'accepted', localId }),
    discussionAction: async ({ actionId, context: executionContext }) => {
      if (actionId === 'discussion.participants.list') { policyReads++; return { discussionId: 'discussion', ownerAccountId: 'alice',
        access: 'owner', grants: [], participants: policy === null ? [] : [{ participant: { kind: 'session', sessionId: 'receiver' },
          answerPolicy: policy, createdAt: 1 }] }; }
      publications.push(executionContext);
      return { v: 1, serverId: 'home', messageSeq: 2, message: {
        id: 'answer-message', discussionId: 'discussion', localId: 'answer', seq: 2, authorAccountId: null,
        accountActor: null, producerV1: null, content: input.content, mentionedAccountIds: [], createdAt: 2,
        messageRef: { kind: 'discussion', discussion: { serverId: 'home', discussionId: 'discussion' }, messageId: 'answer-message' },
      } };
    },
    approvalsCreate: async ({ request }) => { stored = ApprovalRequestV2Schema.parse(request); return { artifactId: 'private-draft' }; },
    approvalsGet: async () => stored,
    approvalsUpdate: async ({ request, expectedStatus }) => {
      if (!stored) throw new Error('Missing approval');
      const transition = decideApprovalRequestTransition(stored, request, { expectedStatus });
      if (!transition.ok) return transition;
      stored = ApprovalRequestV2Schema.parse(request);
      return { ok: true };
    },
    isApprovalExecutionOriginCurrent: async () => true,
    ...overrides,
  };
  const executor = createActionExecutor(deps as ActionExecutorDeps);
  return { executor, deps, publications, stored: () => stored, policyReads: () => policyReads,
    setPolicy: (next: DiscussionAnswerPolicyV1 | null) => { policy = next; },
    replaceApproval: (request: ApprovalRequestV2) => { stored = ApprovalRequestV2Schema.parse(request); },
    approve: () => {
      if (!stored) throw new Error('Missing approval');
      const next = ApprovalRequestV2Schema.parse({ ...stored, status: 'approved', updatedAtMs: stored.updatedAtMs + 1,
        decision: { kind: 'approve', authority: 'present_user', decidedAtMs: stored.updatedAtMs + 1 } });
      expect(decideApprovalRequestTransition(stored, next)).toMatchObject({ ok: true });
      stored = next;
    } };
}

describe('Task change request Activity input', () => {
  it.each(['discussion.post', 'discussion.reply'] as const)('refuses the person-only content mark from a Session on %s', async actionId => {
    const { executor, publications } = harness('when_addressed');
    const result = await executor.execute(actionId,
      { ...input, content: { ...input.content, taskChangeRequest: true } }, context);
    expect(result).toMatchObject({ ok: false, errorCode: 'present_user_required', effectAttempted: false });
    expect(publications).toHaveLength(0);
  });
});

describe('settled Task Discussion draft', () => {
  const title = 'The title when the work finished';
  const finish = { taskId: 'task-8', expectedVersion: 4, state: 'completed',
    claim: { kind: 'result', report: 'Found the issue.\n\nHere is the fix.' } };

  const workerContext: ActionExecutorContext = { ...context,
    sessionInputSource: { sourceSessionId: 'receiver', sourceInputId: 'approved-work',
      sourceTurnId: 'work-turn', via: 'action' },
    actionsSettings: normalizeActionsSettingsV1({ v: 1,
    approvalWaivedSurfaces: { 'tasks.internal.transition': ['agent'], 'discussion.post': ['agent'] },
  }) };

  function worker(creator = 'alice', linked = 'discussion', deps: Partial<ActionExecutorDeps> = {}) {
    return harness('when_addressed', {
      internalTaskAction: async () => ({ status: 'applied', scope: { serverId: 'srv_home', accountId: 'alice' }, todo: {
        id: finish.taskId, title, createdBy: creator, createdAt: 1, updatedAt: 2, done: true, state: 'completed', version: 5,
        ...(linked ? { discussion: { serverId: 'srv_home', discussionId: linked } } : {}),
      } }),
      ...deps,
    });
  }

  it('does not publish the settlement or omit its captured Task title and words when direct posting is permitted', async () => {
    const h = worker();
    expect(await h.executor.execute('tasks.internal.transition', finish, workerContext))
      .toMatchObject({ ok: true, result: { status: 'applied' } });
    expect(h.stored()).toMatchObject({ status: 'open', discussionDraftReview: true, actionId: 'discussion.post',
      actionArgs: { discussionId: 'discussion', content: { parts: [
        { t: 'triage_entry', entry: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(finish.taskId, 'alice') } },
        { t: 'text', text: title }, { t: 'text', text: '\n\n' + finish.claim.report },
      ] } } });
    expect(h.publications).toHaveLength(0);
  });

  it('captures exact named editions once and only lets the reviewer remove them', async () => {
    const source = { artifactId: 'original-prices', bodyVersion: 2 };
    const h = worker('alice', 'discussion', {
      artifactAction: async () => ({ artifact: { artifactId: source.artifactId,
        header: { title: 'Delivery prices', kind: 'text' }, body: 'old prices',
        revision: { headerVersion: 1, bodyVersion: 2 }, access: 'owner', seq: 1, createdAt: 1, updatedAt: 1 } }),
      internalTaskAction: async () => ({ status: 'applied', scope: { serverId: 'srv_home', accountId: 'alice' }, todo: {
        id: finish.taskId, title, createdBy: 'alice', createdAt: 1, updatedAt: 2, done: true, state: 'completed', version: 5,
        discussion: { serverId: 'srv_home', discussionId: 'discussion' }, results: [source],
      } }),
    });
    const transition = { ...finish, claim: { ...finish.claim, results: [source] } };
    expect(await h.executor.execute('tasks.internal.transition', transition, workerContext)).toMatchObject({ ok: true });
    const draft = h.stored();
    expect(draft).toMatchObject({ preview: { taskReturnEditions: [{ ...source, copyId: expect.any(String) }] } });
    const content = DiscussionPostActionInputV1Schema.parse(draft!.actionArgs).content;
    expect(content).toMatchObject({ parts: [
      expect.anything(), expect.anything(), { t: 'text', text: '\n\n' + finish.claim.report },
      { t: 'reference', reference: { kind: 'happier.artifactEdition', label: 'Delivery prices' } },
    ] });
    const preview = draft!.preview as { taskReturnEditions: { copyId: string }[] };
    const [{ copyId }] = preview.taskReturnEditions;
    expect(content).toMatchObject({ parts: [expect.anything(), expect.anything(), expect.anything(),
      { reference: { ref: `artifact-edition:${copyId}/1` } }] });
    expect(copyId).not.toBe(source.artifactId);
    const narrow = getActionSpec('discussion.post').approvalNarrowing!.narrow;
    const selection = { reviewedAudience: 'receipt', omittedEditionIds: [copyId] };
    const narrowed = narrow(draft!.actionArgs, selection);
    expect(narrowed).toMatchObject({ reviewedAudience: 'receipt', content: { parts: [
      expect.anything(), expect.anything(), { t: 'text', text: '\n\n' + finish.claim.report },
    ] } });
    expect(narrow(draft!.actionArgs, narrowed)).toEqual(narrowed);
    expect(narrow(draft!.actionArgs, { ...selection, omittedEditionIds: [source.artifactId] })).toBeNull();
    expect(narrow(draft!.actionArgs, { ...selection, discussionId: 'substituted' })).toBeNull();
    await h.executor.execute('tasks.internal.transition', transition, workerContext);
    expect(h.stored()?.preview).toEqual(draft?.preview);
    expect(h.publications).toHaveLength(0);
  });

  it('keeps the original Discussion after relinking and rejects a stale audience without sending', async () => {
    let linked = 'old-discussion';
    const reviewed = 'grown-audience';
    const sent: unknown[] = [];
    const received: unknown[] = [];
    const sessionInputs: string[] = [];
    const daemon = worker('alice', linked, {
      sessionSendMessage: async ({ localId }) => {
        sessionInputs.push(localId);
        return { status: 'accepted', localId };
      },
      internalTaskAction: async () => ({ status: 'applied', scope: { serverId: 'srv_home', accountId: 'alice' }, todo: {
        id: finish.taskId, title, createdBy: 'alice', createdAt: 1, updatedAt: 2, done: true, state: 'completed', version: 5,
        discussion: { serverId: 'srv_home', discussionId: linked },
      } }),
      discussionAction: async ({ actionId, input: post }) => {
        received.push({ actionId, post });
        if (typeof post !== 'object' || post === null || !('reviewedAudience' in post)
          || post.reviewedAudience !== reviewed) {
          return { ok: false, errorCode: 'discussion_audience_changed', error: 'discussion_audience_changed', effectAttempted: false };
        }
        sent.push(post);
        const postInput = getActionSpec('discussion.post').inputSchema.parse(post);
        return { v: 1, serverId: 'home', messageSeq: 2, message: {
          id: 'answer-message', discussionId: 'old-discussion', localId: postInput.localId, seq: 2, authorAccountId: 'alice',
          accountActor: null, producerV1: { v: 1, kind: 'agent', sessionId: 'receiver' }, content: postInput.content, mentionedAccountIds: [], createdAt: 2,
          messageRef: { kind: 'discussion', discussion: { serverId: 'home', discussionId: 'old-discussion' }, messageId: 'answer-message' },
        } };
      },
    });
    expect(await daemon.executor.execute('tasks.internal.transition', finish, workerContext)).toMatchObject({ ok: true });
    linked = 'new-discussion';
    const client = createActionExecutor({
      approvalsGet: daemon.deps.approvalsGet,
      isApprovalExecutionOriginCurrent: daemon.deps.isApprovalExecutionOriginCurrent,
      approvalRequestApprovedReplay: async ({ artifactId, decision, narrowedInput, context: decidingContext }) =>
        daemon.executor.execute('approval.request.decide', { artifactId, decision: decision ?? 'approve', narrowedInput }, decidingContext),
    });
    const post = (reviewedAudience: string) => client.execute('approval.request.decide', {
      artifactId: 'private-draft', decision: 'approve', narrowedInput: { reviewedAudience },
    }, { surface: 'ui', authority: 'present_user', serverId: 'home', serverIdentityId: 'srv_home', runtimeAccountId: 'alice' });
    expect(await post('preview-audience')).toMatchObject({ ok: false, errorCode: 'discussion_audience_changed', effectAttempted: false });
    expect(daemon.stored()).toMatchObject({ status: 'open', actionArgs: { discussionId: 'old-discussion' } });
    expect(sent).toHaveLength(0);
    const posted = await post(reviewed);
    expect(posted, JSON.stringify({ posted, received, draft: daemon.stored() })).toMatchObject({ ok: true, result: { status: 'executed' } });
    expect(sent).toEqual([expect.objectContaining({ discussionId: 'old-discussion', reviewedAudience: reviewed })]);
    expect(sessionInputs).toEqual([]);
  });

  it('does not send to the worker or publish when a person declines the return', async () => {
    const sessionInputs: string[] = [];
    const h = worker('alice', 'discussion', {
      sessionSendMessage: async ({ localId }) => {
        sessionInputs.push(localId);
        return { status: 'accepted', localId };
      },
    });
    expect(await h.executor.execute('tasks.internal.transition', finish, workerContext)).toMatchObject({ ok: true });
    expect(await h.executor.execute('approval.request.decide', { artifactId: 'private-draft', decision: 'reject' },
      { surface: 'ui', authority: 'present_user', serverId: 'home', serverIdentityId: 'srv_home', runtimeAccountId: 'alice' }))
      .toMatchObject({ ok: true });
    expect(h.stored()).toMatchObject({ status: 'rejected' });
    expect(h.publications).toHaveLength(0);
    expect(sessionInputs).toEqual([]);
  });

  it.each([
    ['nobody', null],
    ['another person', { accountId: 'bob', serverId: 'srv_home' }],
  ] as const)('lets the present owner turn down, but not post, a retained draft whose turn names %s', async (_name, requester) => {
    const h = worker();
    expect(await h.executor.execute('tasks.internal.transition', finish, workerContext)).toMatchObject({ ok: true });
    const draft = h.stored()!;
    h.replaceApproval({ ...draft, executionOriginV1: { ...draft.executionOriginV1,
      actionRequestAttributionV1: ActionRequestAttributionV1Schema.parse({ requestRef: 'work-turn', requester,
        persona: { serverId: 'srv_home', sessionId: 'receiver' }, origin: null }) } });
    const decide = (decision: 'approve' | 'reject', caller: Partial<ActionExecutorContext> = {}) =>
      h.executor.execute('approval.request.decide', { artifactId: 'private-draft', decision },
        { surface: 'ui', authority: 'present_user', serverId: 'home', serverIdentityId: 'srv_home', runtimeAccountId: 'alice', ...caller });
    for (const refused of [
      await decide('approve'),
      await decide('reject', { runtimeAccountId: 'bob' }),
      await decide('reject', { serverId: 'other', serverIdentityId: 'srv_other' }),
    ]) expect(refused).toMatchObject({ ok: false, errorCode: 'approval_requester_unavailable' });
    // An Agent's own turn is no person's answer.
    expect(await decide('reject', { surface: 'agent', authority: 'account_automation' })).toMatchObject({ ok: false });
    expect(h.stored()).toMatchObject({ status: 'open' });
    expect(await decide('reject')).toMatchObject({ ok: true });
    expect(h.stored()).toMatchObject({ status: 'rejected' });
    expect(h.publications).toHaveLength(0);
  });

  it('keeps the existing draft without a failure notice when the finish replays in a later turn, and creates a new draft for new work', async () => {
    const approvals = new Map<string, ApprovalRequestV2>();
    const h = worker('alice', 'discussion', {
      approvalsCreate: async ({ request }) => {
        const draft = ApprovalRequestV2Schema.parse(request);
        const id = draft.executionOriginV1.requestId;
        const existing = approvals.get(id);
        if (existing) assertApprovalRequestCreationBinding(existing, draft);
        else approvals.set(id, draft);
        return { artifactId: id, request: existing ?? draft };
      },
    });
    const settle = (expectedVersion: number, sourceTurnId: string) => h.executor.execute('tasks.internal.transition',
      { ...finish, expectedVersion }, { ...workerContext, sessionInputSource: {
        sourceSessionId: 'receiver', sourceInputId: 'approved-work', sourceTurnId, via: 'action',
      } });
    expect(await settle(4, 'work-turn')).toMatchObject({ ok: true, result: { status: 'applied' } });
    const replay = await settle(4, 'later-turn');
    expect(replay).toMatchObject({ ok: true, result: { status: 'applied' } });
    expect(replay).not.toHaveProperty('result.discussionDraftFailure');
    expect(approvals.size).toBe(1);
    expect(await settle(7, 'new-work-turn')).toMatchObject({ ok: true, result: { status: 'applied' } });
    expect(approvals.size).toBe(2);
  });

  it('reports an approval write refusal alongside the committed Task', async () => {
    const h = worker('alice', 'discussion', { approvalsCreate: async () => {
      throw { ok: false, errorCode: 'server_unreachable', error: 'server_unreachable' };
    } });
    expect(await h.executor.execute('tasks.internal.transition', finish, workerContext)).toMatchObject({
      ok: true, result: { status: 'applied', discussionDraftFailure: { errorCode: 'server_unreachable' } },
    });
  });

  it.each(['blank prose', 'another creator', 'removed link', 'a colleague\u2019s turn'])('makes no approval for %s', async fault => {
    const h = worker(fault === 'another creator' ? 'bob' : 'alice', fault === 'removed link' ? '' : 'discussion');
    const transition = fault === 'blank prose' ? { ...finish, claim: { kind: 'result', report: '   ' } } : finish;
    const turn = fault === 'a colleague\u2019s turn' ? { ...workerContext,
      actionRequestAttributionV1: ActionRequestAttributionV1Schema.parse({ requestRef: 'work-turn',
        requester: { accountId: 'bob', serverId: 'srv_home' },
        persona: { serverId: 'srv_home', sessionId: 'receiver' }, origin: null }) } : workerContext;
    const finished = await h.executor.execute('tasks.internal.transition', transition, turn);
    // A colleague's turn doesn't finish the owner's Task, so there is no result to draft.
    expect(finished, JSON.stringify(finished)).toMatchObject(fault === 'a colleague\u2019s turn'
      ? { ok: false, errorCode: 'permission_denied' } : { ok: true, result: { status: 'applied' } });
    expect(h.stored()).toBeNull();
    expect(h.publications).toHaveLength(0);
  });
});

describe('completed answers to a verified person in Discussion', () => {
  it.each([
    { name: 'the exact final answer to a person', person: true, publishes: true },
    { name: 'a second message', person: true, second: true },
    { name: 'the final answer to another Agent', person: false },
    { name: 'the final answer under explicit Require', person: true, require: true },
    { name: 'the final answer with an unreadable receiving profile', person: true, unreadable: true },
    { name: "the Agent's own reply to the person's message", person: true, tool: true },
  ])('uses the existing policy for $name', async scenario => {
    const h = harness('when_addressed');
    const requestLocalId = 'original-input';
    const acceptedTurnId = 'completed-turn';
    const finalLocalId = deriveSessionMessageReplyReturnLocalIdV1({ sessionId: 'receiver', localId: requestLocalId, acceptedTurnId });
    const localId = scenario.second ? 'second-message' : finalLocalId;
    const approvalSettings = normalizeActionsSettingsV1({ v: 1, ...(scenario.require ? {
      actions: { 'discussion.reply': { approvalRequiredSurfaces: ['agent'] } },
    } : {}) });
    const host: ActionExecutorContext & { verifiedPersonDiscussionAnswer?: true } = { ...context,
      actionCaller: scenario.tool ? context.actionCaller : { kind: 'host' },
      actionRequestId: localId, actionsSettings: approvalSettings,
      ...(scenario.unreadable ? { approvalProfileId: 'missing-profile', approvalProfile: {
        profile: null, resolution: { status: 'missing' as const, requestedId: 'missing-profile' },
      } } : { approvalProfileId: null }),
      ...(!scenario.tool && scenario.person ? { verifiedPersonDiscussionAnswer: true } : {}),
      discussionReplyReturn: { serverId: 'srv_home', requestLocalId, acceptedTurnId },
      sessionInputSource: { sourceSessionId: 'receiver', sourceInputId: requestLocalId,
        sourceTurnId: acceptedTurnId, via: 'action', discussionAddressing: {
          discussionId: 'discussion', messageId: 'question', throughSeq: 1, participantSessionId: 'receiver',
        } },
    };
    const outcome = await h.executor.execute('discussion.reply', { ...input, localId }, host);
    if (scenario.publishes) {
      expect(outcome).toMatchObject({ ok: true, result: { message: { id: 'answer-message' } } });
      expect(h.stored()).toBeNull();
    } else {
      expect(outcome).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
      expect(h.stored()).toMatchObject({ status: 'open', actionArgs: { localId } });
    }
    expect(h.publications).toHaveLength(scenario.publishes ? 1 : 0);
  });
});

describe('Discussion direct-user creation policy', () => {
  it.each([
    { policy: 'drafts_for_approval', errorCode: 'approval_requester_unavailable' },
    { policy: 'when_addressed', errorCode: 'approval_context_unavailable' },
  ] as const)('classifies a cross-Account native answer with an unreadable profile under $policy', async ({ policy, errorCode }) => {
    const state = harness(policy);
    const requestLocalId = 'original-input';
    const acceptedTurnId = 'original-turn';
    const home = 'srv_home';
    const addressing = { discussionId: input.discussionId, messageId: input.replyTarget.messageId,
      throughSeq: 1, participantSessionId: 'receiver' };
    const localId = deriveSessionMessageReplyReturnLocalIdV1({ sessionId: 'receiver', localId: requestLocalId, acceptedTurnId });
    const terminal: ActionExecutorContext = { ...context,
      actionCaller: { kind: 'host' }, actionRequestId: localId, verifiedPersonDiscussionAnswer: true,
      discussionReplyReturn: { serverId: home, requestLocalId, acceptedTurnId },
      sessionInputSource: { sourceSessionId: 'receiver', sourceInputId: requestLocalId, sourceTurnId: acceptedTurnId,
        via: 'action', discussionAddressing: addressing },
      actionRequestAttributionV1: { requestRef: requestLocalId, requester: { serverId: home, accountId: 'bob' },
        persona: { serverId: home, sessionId: 'receiver' }, origin: { kind: 'discussion',
          discussion: { serverId: home, discussionId: addressing.discussionId }, messageId: addressing.messageId } },
    };
    const result = await state.executor.execute('discussion.reply', { ...input, localId }, {
      ...terminal, approvalProfileId: 'unreadable-profile', approvalProfile: {
        profile: null, resolution: { status: 'missing', requestedId: 'unreadable-profile' },
      },
    });
    expect(result).toMatchObject({ ok: false, errorCode });
    expect(state.stored()).toBeNull();
    expect(state.publications).toHaveLength(0);
    if (result.ok) throw new Error('Expected an approval admission refusal');
    expect(classifySessionMessageReplyPublicationFailureV1(result.errorCode, 'action_admission'))
      .toEqual({ code: errorCode, phase: 'action_admission', retryable: true });
    if (policy === 'when_addressed') {
      expect(await state.executor.execute('discussion.reply', { ...input, localId }, {
        ...terminal, approvalProfileId: 'unreadable-profile', approvalProfile: {
          profile: ApprovalProfileV1Schema.parse({ id: 'unreadable-profile', name: 'Standard' }),
          resolution: { status: 'available', requestedId: 'unreadable-profile' },
        },
      })).toMatchObject({ ok: true, result: { message: { id: 'answer-message' } } });
      expect(state.stored()).toBeNull();
      expect(state.publications).toHaveLength(1);
    }
  });

  it('prepares participant policy once for the same admitted dispatch and reads it afresh for a new request', async () => {
    const state = harness('when_addressed');
    const prepared = await state.executor.prepare('discussion.reply', input, context);
    if (prepared.kind !== 'ready') throw new Error('Expected an admitted reply');
    expect(state.policyReads()).toBe(1);
    state.setPolicy('reads_only');
    expect(await prepared.invocation.run()).toMatchObject({ ok: true });
    expect(state.policyReads()).toBe(1);
    expect(state.publications).toHaveLength(1);
    expect(await state.executor.execute('discussion.reply', input, context))
      .toMatchObject({ ok: false, errorCode: 'discussion_answer_policy_denied' });
    expect(state.policyReads()).toBe(2);
    expect(state.publications).toHaveLength(1);
  });
  it.each(['session', 'host'] as const)('hands a private Post decision to its daemon before recording consent on the reviewing client (%s)', async caller => {
    const daemon = harness('drafts_for_approval', {  });
    const publisher: ActionExecutorContext = caller === 'host' ? { ...context, actionCaller: { kind: 'host' },
      discussionReplyReturn: { serverId: 'srv_home', requestLocalId: 'original-input', acceptedTurnId: 'original-turn' } } : context;
    expect(await daemon.executor.execute('discussion.reply', input, publisher))
      .toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    let receivedStatus: string | undefined;
    let localWrites = 0;
    const client = createActionExecutor({
      approvalsGet: daemon.deps.approvalsGet,
      approvalsUpdate: async args => { localWrites += 1; return await daemon.deps.approvalsUpdate!(args); },
      isApprovalExecutionOriginCurrent: daemon.deps.isApprovalExecutionOriginCurrent,
      sessionSendMessage: daemon.deps.sessionSendMessage,
      // The host transport is the process boundary. Both sides retain the real
      // approval admission/CAS/replay owner and the same persisted Artifact.
      approvalRequestApprovedReplay: async ({ artifactId, request, decision, context: decidingContext }) => {
        receivedStatus = request.status;
        return await daemon.executor.execute('approval.request.decide', { artifactId, decision: decision ?? 'approve' }, decidingContext);
      },
    });
    const result = await client.execute('approval.request.decide', { artifactId: 'private-draft', decision: 'approve' },
      { surface: 'ui', authority: 'present_user', serverId: 'home', serverIdentityId: 'srv_home', runtimeAccountId: 'alice' });
    expect(receivedStatus).toBe('open');
    expect(result).toMatchObject({ ok: true, result: { status: 'executed' } });
    expect(localWrites).toBe(0);
    expect(daemon.stored()).toMatchObject({ status: 'executed', execution: { ok: true } });
    expect(await client.execute('approval.request.decide', { artifactId: 'private-draft', decision: 'approve' },
      { surface: 'ui', authority: 'present_user', serverId: 'home', serverIdentityId: 'srv_home', runtimeAccountId: 'alice' }))
      .toMatchObject({ ok: true, result: { status: 'executed' } });
    expect(daemon.publications).toHaveLength(1);
  });
  it.each(['reject', 'cancel'] as const)('lets the ordinary approval owner %s a person-attributed non-Session Workflow return without Session settlement', async decision => {
    const settlements: unknown[] = [];
    const state = harness('when_addressed', {
      sessionMessageReply: async request => { settlements.push(request); return { ok: false, errorCode: 'unexpected_session_settlement' }; } });
    state.setPolicy(null);
    const producer = { v: 1 as const, kind: 'workflow' as const, runId: 'run', invocationRecordId: 'leaf', invocationAttempt: '0',
      execution: { kind: 'action' as const, actionId: 'plugin:external/check' }, outcome: 'answer' as const };
    const localId = deriveWorkflowDiscussionReplyLocalIdV1(producer);
    const host: ActionExecutorContext = { surface: 'agent', authority: 'account_automation', serverId: 'home',
      serverIdentityId: 'srv_home', runtimeAccountId: 'alice', defaultSessionMachineId: 'machine',
      actionCaller: { kind: 'workflowRun', runId: 'run', authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } },
      actionRequestId: localId, actionsSettings: normalizeActionsSettingsV1({ v: 1,
        actions: { 'discussion.reply': { approvalRequiredSurfaces: ['agent'] } } }),
      actionRequestAttributionV1: { requestRef: 'person-input', requester: { serverId: 'home', accountId: 'alice' },
        persona: { serverId: 'home', sessionId: 'receiver' }, origin: null },
      discussionReplyReturn: { kind: 'workflow_invocation', serverId: 'srv_home', producer,
        origin: { discussion: { serverId: 'home', discussionId: 'discussion' }, messageId: 'question', throughSeq: 1 } } };
    expect(await state.executor.execute('discussion.reply', { ...input, localId }, host))
      .toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    expect(await state.executor.execute('approval.request.decide', { artifactId: 'private-draft', decision },
      { surface: 'ui', authority: 'present_user', serverId: 'home', runtimeAccountId: 'alice' })).toMatchObject({ ok: true });
    expect(state.stored()).toMatchObject({ status: decision === 'reject' ? 'rejected' : 'canceled' });
    expect(settlements).toEqual([]);
    expect(state.publications).toEqual([]);
  });
  it('keeps default informational return available but refuses personless explicit Ask for non-Session Workflow custody', async () => {
    const state = harness('when_addressed', {  });
    state.setPolicy(null);
    const producer = { v: 1 as const, kind: 'workflow' as const, runId: 'run', invocationRecordId: 'leaf', invocationAttempt: '0',
      execution: { kind: 'action' as const, actionId: 'plugin:external/check' }, outcome: 'answer' as const };
    const localId = deriveWorkflowDiscussionReplyLocalIdV1(producer);
    const host: ActionExecutorContext = { surface: 'agent', authority: 'account_automation', serverId: 'home',
      serverIdentityId: 'srv_home', runtimeAccountId: 'alice', defaultSessionMachineId: 'machine',
      actionCaller: { kind: 'workflowRun', runId: 'run', authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } },
      actionRequestId: localId, actionsSettings: normalizeActionsSettingsV1({ v: 1 }),
      discussionReplyReturn: { kind: 'workflow_invocation', serverId: 'srv_home', producer,
        origin: { discussion: { serverId: 'home', discussionId: 'discussion' }, messageId: 'question', throughSeq: 1 } } };
    expect(await state.executor.execute('discussion.reply', { ...input, localId }, host)).toMatchObject({ ok: true });
    expect(state.publications).toHaveLength(1);
    expect(state.stored()).toBeNull();
    expect(await state.executor.execute('discussion.reply', { ...input, localId }, { ...host,
      actionsSettings: normalizeActionsSettingsV1({ v: 1, actions: { 'discussion.reply': { approvalRequiredSurfaces: ['agent'] } } }) }))
      .toMatchObject({ ok: false, errorCode: 'approval_requester_unavailable' });
    expect(state.publications).toHaveLength(1);
    expect(state.stored()).toBeNull();
  });
  it.each(['text', 'typed'] as const)('lets an exact host Workflow original reach the trusted publisher without enrolling its implicit leaf (%s)', async resultKind => {
    const state = harness('when_addressed', {  });
    state.setPolicy(null);
    const workflow = { runId: 'workflow-run', invocationRecordId: 'leaf', invocationAttempt: '0' };
    const requestLocalId = deriveWorkflowSessionInputLocalIdV2({ purpose: 'invocation', runId: workflow.runId, invocationRecordId: workflow.invocationRecordId });
    const marker = { serverId: 'srv_home', requestLocalId, acceptedTurnId: 'leaf-turn', workflow };
    const localId = deriveSessionMessageReplyReturnLocalIdV1({ sessionId: 'receiver', localId: requestLocalId, acceptedTurnId: 'leaf-turn' });
    const publication = { ...input, localId, ...(resultKind === 'typed' ? { content: { kind: 'workflow_result' as const, value: { checked: true },
      summary: 'Workflow result', source: workflow } } : {}) };
    const host: ActionExecutorContext = { ...context, actionsSettings: normalizeActionsSettingsV1({ v: 1 }),
      actionCaller: { kind: 'host' }, actionRequestId: localId,
      discussionReplyReturn: marker, sessionInputSource: { sourceSessionId: 'receiver', sourceInputId: requestLocalId,
        sourceTurnId: 'leaf-turn', via: 'action', discussionAddressing: {
          discussionId: 'discussion', messageId: 'question', throughSeq: 1, participantSessionId: 'receiver' } } };
    // This is eligibility to call the existing publisher boundary. Its native
    // original/index/content proof remains mandatory before any append.
    expect(await state.executor.execute('discussion.reply', publication, host)).toMatchObject({ ok: true });
    expect(state.publications).toHaveLength(1);
    expect(await state.executor.execute('discussion.reply', publication, { ...host,
      sessionInputSource: { ...host.sessionInputSource!, sourceInputId: 'another-input' } })).toMatchObject({ ok: false });
    expect(await state.executor.execute('discussion.reply', { ...publication, replyTarget: { kind: 'message', messageId: 'another-question' } }, host))
      .toMatchObject({ ok: false });
    state.setPolicy('reads_only');
    expect(await state.executor.execute('discussion.reply', publication, host)).toMatchObject({ ok: false, errorCode: 'discussion_answer_policy_denied' });
    expect(state.publications).toHaveLength(1);
    state.setPolicy('when_addressed');
    expect(await state.executor.execute('discussion.reply', publication, { ...host, actionsSettings: normalizeActionsSettingsV1({ v: 1,
      actions: { 'discussion.reply': { approvalRequiredSurfaces: ['agent'] } } }) }))
      .toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    expect(state.publications).toHaveLength(1);
    expect(await state.executor.execute('discussion.post', { discussionId: input.discussionId, localId: 'new-post', content: input.content },
      { ...context, actionsSettings: normalizeActionsSettingsV1({ v: 1 }) }))
      .toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    expect(state.publications).toHaveLength(1);
    state.setPolicy('drafts_for_approval');
    expect(await state.executor.execute('discussion.reply', publication, host))
      .toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    expect(state.stored()).toMatchObject({ discussionDraftReview: true });
    expect(state.publications).toHaveLength(1);
  });
  const createInput = { title: 'Release review', creationLocalId: 'create-review',
    firstMessage: { localId: 'first-review', content: { v: 1, parts: [{ t: 'text', text: 'What should we check?' }] } } } as const;
  const message = { id: 'first-message', localId: 'first-review', seq: 1,
    authorAccountId: 'alice', accountActor: { v: 1, accountId: 'alice', profile: null }, producerV1: null, createdAt: 1 } as const;
  const created = DiscussionCreateResultV1Schema.parse({ v: 1, serverId: 'home', discussion: {
    id: 'discussion', ownerAccountId: 'alice', encryptionMode: 'plain', anchor: null, access: 'owner',
    keyReadiness: true, dataEncryptionKey: null, creationLocalId: 'create-review', title: 'Release review',
    latestMessage: message, messageSeq: 1, lastReadSeq: 1, unreadCount: 0, unreadMentionCount: 0,
    recentAuthorAccountIds: ['alice'], archivedAt: null,
    capabilities: { postMessages: true, rename: true, archive: true, restore: false, askAgent: true,
      sendToSession: true, manageAccess: true, leave: false },
  }, firstMessage: { ...message, discussionId: 'discussion', content: createInput.firstMessage.content, mentionedAccountIds: [],
    messageRef: { kind: 'discussion', discussion: { serverId: 'home', discussionId: 'discussion' }, messageId: message.id } } });

  it('refuses a Doc anchor from a different Home before its creation reaches the host transport', async () => {
    const writes: unknown[] = [];
    const executor = createActionExecutor({ discussionAction: async ({ input }) => { writes.push(input); return created; } });
    const anchor = { kind: 'doc', doc: { ref: { kind: 'doc', artifactId: 'doc', serverId: 'foreign-home' },
      revision: { headerVersion: 1, bodyVersion: 2 } } };
    expect(await executor.execute('discussion.create', { ...createInput, anchor },
      { serverId: 'home', surface: 'ui', authority: 'present_user' }))
      .toMatchObject({ ok: false, errorCode: 'server_target_mismatch' });
    expect(writes).toEqual([]);
    const localAnchor = { ...anchor, doc: { ...anchor.doc, ref: { ...anchor.doc.ref, serverId: 'home' } } };
    expect(await executor.execute('discussion.create', { ...createInput, anchor: localAnchor },
      { serverId: 'home', surface: 'ui', authority: 'present_user' })).toMatchObject({ ok: true });
    expect(writes).toEqual([{ ...createInput, anchor: localAnchor }]);
    const portableAnchor = { ...anchor, doc: { ...anchor.doc, ref: { ...anchor.doc.ref, serverId: 'srv_same_home' } } };
    expect(await executor.execute('discussion.create', { ...createInput, anchor: portableAnchor },
      { serverId: 'local-profile', serverIdentityId: 'srv_same_home', surface: 'ui', authority: 'present_user' }))
      .toMatchObject({ ok: true });
    expect(writes).toHaveLength(2);
  });

  it.each(['agent-session', 'person-cli-global', 'person-cli-contextual'] as const)(
    'keeps every initial participant, asked for by an Agent or typed by the person (%s)', async path => {
      const writes: unknown[] = [];
      const h = harness('when_addressed', {
        discussionAction: async ({ input }) => { writes.push(input); return created; } });
      const invocation: ActionExecutorContext = path === 'agent-session' ? context : {
        surface: 'cli', authority: 'present_user', serverId: 'home', serverIdentityId: 'srv_home',
        runtimeAccountId: 'alice', actionCaller: { kind: 'host' }, actionRequestId: `create-${path}`,
        ...(path === 'person-cli-contextual' ? { defaultSessionId: 'receiver', defaultSessionMachineId: 'machine' } : {}),
      };
      const authored = { ...createInput, participants: [
        { kind: 'session', sessionId: 'first' }, { kind: 'session', sessionId: 'second' },
      ] };
      const outcome = await h.executor.execute('discussion.create', authored, invocation);
      if (path !== 'agent-session') {
        // The person named the participants in the command they typed: that is their yes.
        expect(outcome).toMatchObject({ ok: true, result: created });
        expect(h.stored()).toBeNull();
        expect(writes).toEqual([authored]);
        return;
      }
      expect(outcome).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
      expect(h.stored()).toMatchObject({ actionArgs: authored, executionOriginV1: { sessionTargetsV1: {
        field: 'participants.*.sessionId', targets: [
          { serverId: 'home', sessionId: 'first' }, { serverId: 'home', sessionId: 'second' },
        ], operands: [
          { field: 'participants.0.sessionId', target: { serverId: 'home', sessionId: 'first' } },
          { field: 'participants.1.sessionId', target: { serverId: 'home', sessionId: 'second' } },
        ],
      } } });
      expect(writes).toEqual([]);
      h.approve();
      expect(await h.executor.replayApprovedApprovalRequest({ artifactId: 'private-draft', callerAuthority: 'present_user', currentAccount: { accountId: 'alice', serverId: 'home', serverIdentityId: 'srv_home' } }))
        .toMatchObject({ ok: true });
      expect(writes).toEqual([authored]);
    });

  it('still refuses a Discussion proposal with no captured Home origin before storage or effect', async () => {
    const h = harness('when_addressed', {  });
    expect(await h.executor.execute('discussion.invite', { discussionId: 'discussion', participant: { kind: 'account', accountId: 'bob' } }, {
      surface: 'cli', authority: 'present_user', actionRequestId: 'originless-invite',
    })).toMatchObject({ ok: false, errorCode: 'approval_origin_unavailable' });
    expect(h.stored()).toBeNull();
    expect(h.publications).toEqual([]);
  });

  it('creates directly for the present UI user but defers an Agent request to human approval', async () => {
    const approvals: ApprovalRequestV2[] = [];
    const writes: string[] = [];
    // Only the stored HTTP result and approval persistence are system boundaries;
    // catalog normalization, authority admission and approval routing remain real.
    const executor = createActionExecutor({
      discussionAction: async ({ actionId }) => { writes.push(actionId); return created; },
      approvalsCreate: async ({ request }) => {
        approvals.push(ApprovalRequestV2Schema.parse(request));
        return { artifactId: 'create-approval' };
      },
    });
    const base = { serverId: 'home', runtimeAccountId: 'alice', actionRequestId: 'create-request',
      defaultSessionId: 'receiver', defaultSessionMachineId: 'machine',
      actionCaller: { kind: 'host' }, actionsSettings: normalizeActionsSettingsV1({ v: 1 }) } as const;
    expect(await executor.execute('discussion.create', createInput,
      { ...base, surface: 'ui', authority: 'present_user' })).toEqual({ ok: true, result: created });
    expect(approvals).toEqual([]);
    expect(writes).toEqual(['discussion.create']);

    expect(await executor.execute('discussion.create', createInput,
      { ...base, surface: 'agent', authority: 'account_automation' }))
      .toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'create-approval' } });
    expect(approvals).toHaveLength(1);
    expect(approvals[0]).toMatchObject({ actionId: 'discussion.create', actionArgs: createInput,
      approval: { flow: 'deferred' }, status: 'open' });
    expect(writes).toEqual(['discussion.create']);

    expect(await executor.execute('discussion.create', createInput, { ...base, surface: 'agent',
      authority: 'account_automation', actionsSettings: normalizeActionsSettingsV1({ v: 1,
        approvalWaivedSurfaces: { 'discussion.create': ['agent'] } }) }))
      .toMatchObject({ ok: true, result: created });
    expect(writes).toEqual(['discussion.create', 'discussion.create']);
  });

  it('routes explicit UI Ask through native confirmation and keeps ownership transfer distinct from archive', () => {
    const ui = { surface: 'ui', authority: 'present_user' } as const;
    const spec = getActionSpec('discussion.create');
    expect(resolveActionApprovalRouting({ actionId: spec.id, spec, context: ui,
      settings: normalizeActionsSettingsV1({ v: 1, actions: {
        'discussion.create': { approvalRequiredSurfaces: ['ui'] },
      } }) })).toMatchObject({ required: false, uiConfirmationRequired: true });
    for (const actionId of ['discussion.archive', 'discussion.restore', 'discussion.leave'] as const) {
      const spec = getActionSpec(actionId);
      expect(resolveActionApprovalRouting({ actionId, spec, context: ui }).required, actionId).toBe(false);
      expect(spec.requiredAuthority, actionId).toBe('present_user');
      expect(resolveActionApprovalRouting({ actionId, spec,
        context: { surface: 'agent', authority: 'account_automation' } }), actionId)
        .toMatchObject({ required: true, flow: 'deferred' });
    }
    const transfer = getActionSpec('discussion.owner.transfer');
    expect(resolveActionApprovalRouting({ actionId: transfer.id, spec: transfer, context: ui }))
      .toMatchObject({ required: false, uiConfirmationRequired: true });
    expect(transfer.requiredAuthority).toBe('present_user');
  });

  it('resolves initial Session slots once before one atomic create and retains concrete approval operands', async () => {
    let selected = 'chosen';
    const writes: unknown[] = [];
    const reads: string[] = [];
    const h = harness('when_addressed', { readActionsSettings: context => ActionsSettingsV1Schema.parse({ v: 1, actions: { ['discussion.create']: { approvalRequiredSurfaces: [context.surface ?? 'ui'] } } }),
      discussionAction: async ({ actionId, input, context }) => {
      if (actionId === 'discussion.participants.list') {
        reads.push(context.serverId!);
        return { discussionId: 'source-discussion', ownerAccountId: 'alice', access: 'owner', grants: [],
          participants: [{ participant: { kind: 'session', sessionId: selected }, answerPolicy: 'when_addressed', createdAt: 1 }] };
      }
      writes.push(input);
      return created;
    } });
    const authored = { ...createInput, participants: [{ kind: 'account', accountId: 'bob' },
      { kind: 'session', sessionId: { selector: 'discussion', discussionId: 'source-discussion' } }] };
    const observations: unknown[] = [];
    const caller = { ...context, surface: 'agent' as const, authority: 'account_automation' as const,
      onSessionTargetsResolved: (resolution: unknown) => { observations.push(resolution); } };
    expect(await h.executor.execute('discussion.create', authored, caller))
      .toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    const concrete = { ...authored, participants: [{ kind: 'account', accountId: 'bob' }, { kind: 'session', sessionId: 'chosen' }] };
    expect(observations).toMatchObject([{ actionId: 'discussion.create', input: concrete }]);
    expect(h.stored()).toMatchObject({ actionArgs: concrete, executionOriginV1: { sessionTargetsV1: {
      actionId: 'discussion.create', field: 'participants.*.sessionId', targets: [{ serverId: 'home', sessionId: 'chosen' }],
      operands: [{ field: 'participants.1.sessionId', target: { serverId: 'home', sessionId: 'chosen' } }],
    } } });
    expect(writes).toEqual([]);
    selected = 'later';
    h.approve();
    expect(await h.executor.replayApprovedApprovalRequest({ artifactId: 'private-draft', callerAuthority: 'present_user', currentAccount: { accountId: 'alice', serverId: 'home', serverIdentityId: 'srv_home' } })).toMatchObject({ ok: true });
    expect(reads).toEqual(['home']);
    expect(writes).toEqual([concrete]);
    expect(observations).toHaveLength(1);
  });

  it('invites from a captured-Home Discussion roster without inventing a default Session', async () => {
    const writes: unknown[] = [];
    const executor = createActionExecutor({ discussionAction: async ({ actionId, input, context }) => {
      expect(context.serverId).toBe('home');
      if (actionId === 'discussion.participants.list') return { discussionId: 'source-discussion', ownerAccountId: 'alice',
        access: 'owner', grants: [], participants: [{ participant: { kind: 'session', sessionId: 'chosen' },
          answerPolicy: 'when_addressed', createdAt: 1 }] };
      writes.push(input);
      return DiscussionAccessGrantMutationResponseV1Schema.parse({ discussionId: 'destination', ownerAccountId: 'alice',
        access: 'owner', grants: [], changed: true });
    } });
    expect(await executor.execute('discussion.invite', { discussionId: 'destination',
      participant: { kind: 'session', sessionId: { selector: 'discussion', discussionId: 'source-discussion' } } },
    { serverId: 'home', surface: 'ui', authority: 'present_user' })).toMatchObject({ ok: true });
    expect(writes).toEqual([{ discussionId: 'destination', participant: { kind: 'session', sessionId: 'chosen' } }]);
  });

  it.each([{ sessionIds: [] }, { sessionIds: ['one', 'two'] }])('requires exactly one Session per authored invitation slot ($sessionIds)', async ({ sessionIds }) => {
    const writes: unknown[] = [];
    const executor = createActionExecutor({ discussionAction: async ({ actionId, input }) => {
      if (actionId === 'discussion.participants.list') return { discussionId: 'source', ownerAccountId: 'alice', access: 'owner', grants: [],
        participants: sessionIds.map(sessionId => ({ participant: { kind: 'session', sessionId }, answerPolicy: 'when_addressed', createdAt: 1 })) };
      writes.push(input); return created;
    } });
    const participant = { kind: 'session', sessionId: { selector: 'discussion', discussionId: 'source' } };
    for (const [actionId, input] of [['discussion.create', { ...createInput, participants: [participant] }],
      ['discussion.invite', { discussionId: 'destination', participant }]] as const) {
      expect(await executor.execute(actionId, input, { serverId: 'home', surface: 'ui', authority: 'present_user' }))
        .toMatchObject({ ok: false, errorCode: 'session_target_cardinality_mismatch' });
    }
    expect(writes).toEqual([]);
  });

  it('checks every concrete initial Session against the current credential before any create effect', async () => {
    const writes: unknown[] = [];
    const executor = createActionExecutor({ discussionAction: async ({ input }) => { writes.push(input); return created; } });
    expect(await executor.execute('discussion.create', { ...createInput,
      participants: [{ kind: 'session', sessionId: 'allowed' }, { kind: 'session', sessionId: 'denied' }] },
    { serverId: 'home', surface: 'ui', authority: 'present_user', externalActionCredential: {
      accountId: 'alice', principalId: 'principal', credentialId: 'credential', grant: { ...API_TOKEN_FULL_GRANT_V1,
        targets: { sessions: ['allowed'], machines: [] } },
    } })).toMatchObject({ ok: false, errorCode: 'credential_scope_denied' });
    expect(writes).toEqual([]);
  });

  it('does not custody a foreign-Home initial Session through explicit approval creation', async () => {
    const h = harness('when_addressed', { resolveSessionReference: async () => ({ kind: 'unique',
      address: { serverId: 'foreign-home', sessionId: 'chosen' } }) });
    const result = await h.executor.execute('approval.request.create', {
      actionId: 'discussion.create', actionArgs: { ...createInput,
        participants: [{ kind: 'session', sessionId: { selector: 'self', of: 'chosen' } }] },
      summary: 'Review invitations', createdBy: { surface: 'cli' },
    }, { ...context, surface: 'ui', authority: 'present_user' });
    expect(result).toMatchObject({ ok: false, errorCode: 'server_target_mismatch' });
    expect(h.stored()).toBeNull();
  });

  it.each(['slot', 'target-list', 'home'] as const)('rejects a reviewed initial operand with changed %s correspondence', async change => {
    const writes: unknown[] = [];
    const h = harness('when_addressed', { readActionsSettings: context => ActionsSettingsV1Schema.parse({ v: 1, actions: { ['discussion.create']: { approvalRequiredSurfaces: [context.surface ?? 'ui'] } } }),
      discussionAction: async ({ input }) => { writes.push(input); return created; } });
    await h.executor.execute('discussion.create', { ...createInput, participants: [{ kind: 'session', sessionId: 'chosen' }] }, context);
    const request = h.stored();
    const snapshot = request?.executionOriginV1.sessionTargetsV1;
    if (!request || !snapshot?.operands) throw new Error('Missing reviewed Session operands');
    h.replaceApproval({ ...request, executionOriginV1: { ...request.executionOriginV1, sessionTargetsV1: {
      ...snapshot,
      ...(change === 'target-list' ? { targets: [{ serverId: 'home', sessionId: 'different' }] } : {}),
      operands: snapshot.operands.map(operand => change === 'slot' ? { ...operand, field: 'participants.0.accountId' }
        : change === 'home' ? { ...operand, target: { ...operand.target, serverId: 'foreign' } } : operand),
    } } });
    h.approve();
    expect(await h.executor.replayApprovedApprovalRequest({ artifactId: 'private-draft', callerAuthority: 'present_user', currentAccount: { accountId: 'alice', serverId: 'home', serverIdentityId: 'srv_home' } }))
      .toMatchObject({ ok: true, result: { status: 'failed', execution: { errorCode: 'approval_stale' } } });
    expect(writes).toEqual([]);
  });
});

describe('Task sharing approval', () => {
  const grant = { taskId: 'task', scope: { serverId: 'home', accountId: 'alice' },
    principal: { kind: 'account' as const, accountId: 'bob' } };
  const share = { ...grant, accessLevel: 'edit' as const };
  const person: ActionExecutorContext = { ...context, surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } };

  function sharing() {
    const effects: unknown[] = [];
    let confirmations = 0;
    const h = harness('when_addressed', {
      presentUserActionConfirmation: async () => { confirmations++; return true; },
      internalTaskAction: async ({ input }) => {
        effects.push(input);
        return 'accessLevel' in (input as typeof share)
          ? { status: 'applied', scope: grant.scope, todo: { id: 'task', title: 'Share a Task',
            createdAt: 1, updatedAt: 2, done: false, state: 'unstarted', version: 1 } }
          : { status: 'access', ownerAccountId: 'alice', taskId: 'task', access: 'owner', grants: [], ownerDisplayName: null };
      },
    });
    return { ...h, effects, confirmations: () => confirmations };
  }

  it.each(['agent', 'mcp'] as const)('holds a Task grant from %s until the person approves the exact step', async surface => {
    const h = sharing();
    expect(await h.executor.execute('tasks.internal.share', share, { ...context, surface }))
      .toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'private-draft' } });
    expect(h.stored()).toMatchObject({ status: 'open', actionId: 'tasks.internal.share', actionArgs: share });
    expect(h.effects).toEqual([]);
    h.approve();
    expect(await h.executor.replayApprovedApprovalRequest({ artifactId: 'private-draft', callerAuthority: 'present_user',
      currentAccount: { accountId: 'alice', serverId: 'home', serverIdentityId: 'srv_home' } }))
      .toMatchObject({ ok: true, result: { status: 'executed' } });
    expect(h.effects).toEqual([share]);
  });

  it('shares directly from the App and respects a saved Task Share waiver', async () => {
    const h = sharing();
    expect(await h.executor.execute('tasks.internal.share', share, person))
      .toMatchObject({ ok: true, result: { status: 'applied' } });
    expect(await h.executor.execute('tasks.internal.share', share, { ...context, actionsSettings: normalizeActionsSettingsV1({
      v: 1, approvalWaivedSurfaces: { 'tasks.internal.share': ['agent'] },
    }) })).toMatchObject({ ok: true, result: { status: 'applied' } });
    expect(h.effects).toEqual([share, share]);
    expect(h.stored()).toBeNull();
    expect(h.confirmations()).toBe(0);
  });

  it('still revokes a Task grant directly for both the Agent and the person', async () => {
    const h = sharing();
    for (const caller of [context, person]) {
      expect(await h.executor.execute('tasks.internal.unshare', grant, caller))
        .toMatchObject({ ok: true, result: { status: 'access', grants: [] } });
    }
    expect(h.effects).toEqual([grant, grant]);
    expect(h.stored()).toBeNull();
    expect(h.confirmations()).toBe(0);
  });
});

describe('Discussion direct-user invitation policy', () => {
  it.each([
    { actionId: 'discussion.invite', input: { discussionId: 'discussion',
      participant: { kind: 'account', accountId: 'bob' } } },
    { actionId: 'discussion.access.grants.set', input: { discussionId: 'discussion',
      principal: { kind: 'account', accountId: 'bob' }, accessLevel: 'edit' } },
    { actionId: 'discussion.participant.policy.set', input: { discussionId: 'discussion',
      participant: { kind: 'session', sessionId: 'reviewer' }, answerPolicy: 'reads_only' } },
    { actionId: 'discussion.participant.remove', input: { discussionId: 'discussion',
      participant: { kind: 'session', sessionId: 'reviewer' } } },
    { actionId: 'discussion.participant.remove', input: { discussionId: 'discussion',
      participant: { kind: 'model', participantSlotId: 'unbound-reviewer' } } },
  ] as const)('admits $actionId directly for the UI user while retaining Agent approval and explicit Ask', async ({ actionId, input }) => {
    const granted = DiscussionAccessGrantMutationResponseV1Schema.parse({ discussionId: 'discussion',
      ownerAccountId: 'alice', access: 'owner', changed: true, grants: [{
        principal: { kind: 'account', accountId: 'bob' }, accessLevel: 'edit',
        createdByAccountId: 'alice', createdAt: 1, display: { name: 'Bob' },
      }] });
    const approvals: ApprovalRequestV2[] = [];
    const writes: string[] = [];
    let confirmations = 0;
    // HTTP and approval storage are the only substituted system boundaries.
    const executor = createActionExecutor({
      presentUserActionConfirmation: async () => { confirmations++; return true; },
      discussionAction: async ({ actionId }) => { writes.push(actionId); return granted; },
      approvalsCreate: async ({ request }) => {
        approvals.push(ApprovalRequestV2Schema.parse(request));
        return { artifactId: 'invite-approval' };
      },
    });
    const base = { serverId: 'home', runtimeAccountId: 'alice', actionRequestId: 'invite-request',
      defaultSessionId: 'receiver', defaultSessionMachineId: 'machine',
      actionCaller: { kind: 'host' }, actionsSettings: normalizeActionsSettingsV1({ v: 1 }) } as const;
    expect(await executor.execute(actionId, input, { ...base, surface: 'ui', authority: 'present_user' }))
      .toEqual({ ok: true, result: granted });
    expect(approvals).toEqual([]);
    expect(writes).toEqual([actionId]);

    expect(await executor.execute(actionId, input, { ...base, surface: 'agent', authority: 'account_automation' }))
      .toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'invite-approval' } });
    expect(approvals[0]).toMatchObject({ actionId, actionArgs: input, status: 'open', approval: { flow: 'deferred' } });
    expect(writes).toEqual([actionId]);

    expect(await executor.execute(actionId, input, { ...base, surface: 'ui', authority: 'present_user',
      actionsSettings: normalizeActionsSettingsV1({ v: 1, actions: {
        [actionId]: { approvalRequiredSurfaces: ['ui'] },
      } }) })).toEqual({ ok: true, result: granted });
    expect(approvals).toHaveLength(1);
    expect(confirmations).toBe(1);
    expect(writes).toEqual([actionId, actionId]);

    expect(await executor.execute(actionId, input, { ...base, surface: 'agent', authority: 'account_automation',
      actionsSettings: normalizeActionsSettingsV1({ v: 1, actions: {
        [actionId]: { approvalRequiredSurfaces: ['agent'] },
      } }) })).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'invite-approval' } });
    expect(approvals).toHaveLength(2);
    expect(writes).toEqual([actionId, actionId]);
  });
});

describe('Discussions another person\'s work may write in', () => {
  const discussion = { serverId: 'home', discussionId: 'discussion' };
  const comment = { discussionRef: discussion, target: { ref: { kind: 'doc', artifactId: 'doc' }, revision: { headerVersion: 1, bodyVersion: 1 },
    range: { start: 0, end: 4 }, quote: 'Text' }, localId: 'comment', content: input.content };
  const post = { discussionId: 'discussion', localId: 'post', content: input.content };
  const taskPost = { anchorTask: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('task') }, localId: 'post', content: input.content };
  const filed = { actionId: 'discussion.reply', actionArgs: input, summary: 'Ask', createdBy: { surface: 'agent' } };
  const step: Partial<ActionExecutorContext> = { actionCaller: { kind: 'workflowRun', runId: 'run',
    authorization: { principal: { kind: 'session', sessionId: 'receiver' }, admittedPermissionCeiling: 'safe-yolo' } } };
  const asked = (accountId: string, origin: unknown = null): ActionExecutorContext => ({ ...context,
    actionRequestAttributionV1: ActionRequestAttributionV1Schema.parse({ requestRef: 'turn', requester: { serverId: 'home', accountId },
      persona: { serverId: 'home', sessionId: 'receiver' }, origin }) });
  const refusal = { ok: false, errorCode: 'permission_denied', error: expect.stringContaining('Ask the Session owner to send this request') };

  it.each([
    ['a reply', 'discussion.reply', input, {}],
    ['a post', 'discussion.post', post, {}],
    ['an Ask to reply', 'approval.request.create', filed, {}],
    ['a comment on a document', 'doc.comment.reply', comment, {}],
    ['a Workflow step', 'discussion.post', post, step],
  ] as const)('%s: only where this Session takes part', async (_name, actionId, sent, caller) => {
    const outside = harness();
    outside.setPolicy(null);
    expect(await outside.executor.execute(actionId, sent, { ...asked('guest'), ...caller })).toMatchObject(refusal);
    expect(outside.stored()).toBeNull();
    expect(outside.publications).toEqual([]);
    expect(await harness().executor.execute(actionId, sent, { ...asked('guest'), ...caller })).not.toMatchObject(refusal);
    expect(await outside.executor.execute(actionId, sent, { ...asked('alice'), ...caller })).not.toMatchObject(refusal);
  });

  it.each([['when_addressed', false], ['drafts_for_approval', true], ['reads_only', true]] as const)(
    'a suggested edit in a document thread asks first when the Session takes part as %s: %s', async (policy, asks) => {
      const thread = harness(policy);
      const result = await thread.executor.execute('doc.edit.propose', { target: comment.target, discussionRef: discussion, localId: 'proposal',
        baseRevision: comment.target.revision, before: 'Text', after: 'New text', reason: 'Asked for' }, { ...asked('alice'), approvalProfileId: null });
      expect(result.ok, JSON.stringify(result)).toBe(true);
      expect(Boolean(thread.stored())).toBe(asks);
      expect(thread.publications).toHaveLength(asks ? 0 : 1);
    });

  it.each([
    ['"Require approval" for it', { approvalProfileId: null, actionsSettings: normalizeActionsSettingsV1({ v: 1,
      actions: { 'doc.edit.propose': { approvalRequiredSurfaces: ['agent'] } } }) }],
    ['an approval profile that asks', { approvalProfileId: 'careful', approvalProfile: {
      profile: ApprovalProfileV1Schema.parse({ id: 'careful', name: 'Careful',
        actions: { 'doc.edit.propose': { approvalRequiredSurfaces: ['agent'] } } }),
      resolution: { status: 'available' as const, requestedId: 'careful' } } }],
    ['an approval profile that is gone', { approvalProfileId: 'gone', approvalProfile: {
      profile: null, resolution: { status: 'missing' as const, requestedId: 'gone' } } }],
  ])('a suggested edit still asks first under %s', async (_name, chosen) => {
    const thread = harness('when_addressed');
    const result = await thread.executor.execute('doc.edit.propose', { target: comment.target, discussionRef: discussion, localId: 'proposal',
      baseRevision: comment.target.revision, before: 'Text', after: 'New text', reason: 'Asked for' }, { ...asked('alice'), ...chosen });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    expect(thread.publications).toEqual([]);
  });

  it('lets a Workflow step answer the Discussion the request came from', async () => {
    const h = harness();
    h.setPolicy(null);
    const origin = { kind: 'discussion', discussion, messageId: 'question' };
    expect(await h.executor.execute('discussion.post', post, { ...asked('guest', origin), ...step })).not.toMatchObject(refusal);
    expect(await h.executor.execute('discussion.post', post,
      { ...asked('guest', { ...origin, discussion: { ...discussion, discussionId: 'another' } }), ...step })).toMatchObject(refusal);
  });

  it('opens no Discussion on a Task that has none', async () => {
    const h = harness('drafts_for_approval', { discussionAction: async ({ actionId }) => {
      if (actionId !== 'discussion.get') throw new Error(`Unexpected ${actionId}`);
      return { ok: false, errorCode: 'discussion_not_found', error: 'discussion_not_found' };
    } });
    expect(await h.executor.execute('discussion.post', taskPost, asked('guest'))).toMatchObject(refusal);
    expect(h.stored()).toBeNull();
  });
});

describe('Discussion participant publication policy', () => {
  it.each(['discussion.post', 'discussion.reply'] as const)('keeps %s private despite ordinary confirmation waiver and bypass', async actionId => {
    const h = harness();
    const result = await h.executor.execute(actionId, input, { ...context, bypassApprovals: true });
    expect(result).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'private-draft' } });
    expect(h.publications).toEqual([]);
    expect(h.stored()).toMatchObject({ v: 2, status: 'open', actionId, actionArgs: input,
      discussionDraftReview: true, approval: { flow: 'deferred', result: 'required' },
      executionOriginV1: { caller: context.actionCaller, accountId: 'alice' } });
    const stored = h.stored();
    if (!stored) throw new Error('Missing private draft');
    const { discussionDraftReview: _purpose, ...withoutPurpose } = stored;
    expect(decideApprovalRequestTransition(stored, { ...withoutPurpose, status: 'rejected', updatedAtMs: stored.updatedAtMs + 1,
      decision: { kind: 'reject', decidedAtMs: stored.updatedAtMs + 1 } }))
      .toMatchObject({ ok: false, errorCode: 'subject_mismatch' });
  });

  it('retains the original host return publisher for draft review', async () => {
    const h = harness();
    const result = await h.executor.execute('discussion.reply', input, { ...context, actionCaller: { kind: 'host' },
      discussionReplyReturn: { serverId: 'srv_home', requestLocalId: 'original-input' }, bypassApprovals: true });
    expect(result).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    expect(h.publications).toEqual([]);
    expect(resolveApprovalExecutor(ApprovalRequestV2Schema.parse(h.stored()))).toEqual({ kind: 'daemon', machineId: 'machine', sessionId: 'receiver' });
  });

  it('refuses a reads-only or removed participant before creating a draft or publishing', async () => {
    const h = harness('reads_only');
    expect(await h.executor.execute('discussion.reply', input, { ...context, bypassApprovals: true }))
      .toMatchObject({ ok: false, errorCode: 'discussion_answer_policy_denied' });
    h.setPolicy(null);
    expect(await h.executor.execute('discussion.reply', input, context))
      .toMatchObject({ ok: false, errorCode: 'discussion_participant_required' });
    expect(h.publications).toEqual([]);
    expect(h.stored()).toBeNull();
  });

  it.each(['session', 'host'] as const)('publishes once from the original %s executor only after a current human review replay', async caller => {
    const h = harness();
    const publicationContext: ActionExecutorContext = caller === 'host' ? { ...context,
      actionCaller: { kind: 'host' }, discussionReplyReturn: { serverId: 'srv_home', requestLocalId: 'original-input' } } : context;
    await h.executor.execute('discussion.reply', input, publicationContext);
    expect(await h.executor.execute('approval.request.decide', { artifactId: 'private-draft', decision: 'approve' },
      { surface: 'cli', authority: 'account_automation', actionCaller: { kind: 'host' }, serverId: 'home' }))
      .toMatchObject({ ok: false, errorCode: 'present_user_required' });
    expect(h.stored()?.status).toBe('open');
    h.approve();
    expect(await h.executor.replayApprovedApprovalRequest({ artifactId: 'private-draft' }))
      .toMatchObject({ ok: false, errorCode: 'present_user_required' });
    expect(h.publications).toEqual([]);
    expect(await h.executor.replayApprovedApprovalRequest({ artifactId: 'private-draft', callerAuthority: 'present_user', currentAccount: { accountId: 'alice', serverId: 'home', serverIdentityId: 'srv_home' } }))
      .toMatchObject({ ok: true, result: { status: 'executed' } });
    expect(h.publications).toHaveLength(1);
    expect(h.publications[0]).toMatchObject({ actionCaller: publicationContext.actionCaller, authority: 'account_automation',
      approvedActionReplay: { artifactId: 'private-draft' }, presentUserApproval: { decidingAccountId: 'alice', actionId: 'discussion.reply' } });
    expect(await h.executor.replayApprovedApprovalRequest({ artifactId: 'private-draft', callerAuthority: 'present_user', currentAccount: { accountId: 'alice', serverId: 'home', serverIdentityId: 'srv_home' } }))
      .toMatchObject({ ok: true, result: { status: 'executed' } });
    expect(h.publications).toHaveLength(1);
  });

  it('declines a private draft through the existing decision transition without publication', async () => {
    const h = harness();
    expect(await h.executor.execute('discussion.reply', input, context))
      .toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    expect(await h.executor.execute('approval.request.decide', { artifactId: 'private-draft', decision: 'reject' },
      { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
        serverId: 'deciding-device-profile', serverIdentityId: 'srv_home', runtimeAccountId: 'alice' }))
      .toMatchObject({ ok: true, result: { status: 'rejected',
        delivery: { status: 'accepted', localId: 'approval-result:private-draft' } } });
    expect(h.stored()?.status).toBe('rejected');
    expect(h.publications).toEqual([]);
  });

  it.each([
    { decision: 'reject', policy: 'drafts_for_approval' }, { decision: 'cancel', policy: 'drafts_for_approval' },
    { decision: 'reject', policy: 'when_addressed' }, { decision: 'cancel', policy: 'when_addressed' },
  ] as const)('keeps an addressed $policy draft recoverable until $decision settles', async ({ decision, policy }) => {
    const settlements: unknown[] = [];
    const observedStatuses: unknown[] = [];
    const terminal = decision === 'reject' ? 'rejected' : 'canceled';
    const nativeOutcome = { kind: 'answer', result: { sessionId: 'receiver', messageId: 'native-final' } };
    const publication = { kind: 'failed', failure: { code: decision === 'reject' ? 'approval_rejected' : 'approval_canceled',
      phase: 'action_admission', retryable: false } };
    let loseReplyResponse = true;
    const h = harness(policy, {
      readActionsSettings: context => ActionsSettingsV1Schema.parse({ v: 1, actions: Object.fromEntries(ActionIdSchema.options.map(actionId => [actionId, { approvalRequiredSurfaces: [context.surface ?? 'ui'] }])) }),
      // Existing authenticated original-input HTTP persistence is the boundary;
      // V2 creation, decision/CAS and terminal retry use the real owners.
      sessionMessageReply: async request => {
        observedStatuses.push(h.stored()?.status);
        // Retried executions rebuild host callbacks; compare the authenticated
        // caller and the exact HTTP settlement, not callback identity.
        settlements.push({ ...request, context: { authority: request.context.authority,
          runtimeAccountId: request.context.runtimeAccountId, actionCaller: request.context.actionCaller } });
        if (loseReplyResponse) {
          loseReplyResponse = false;
          return { ok: false, errorCode: 'server_unreachable', error: 'server_unreachable' };
        }
        return { v: 1, ok: true, progress: { v: 1, mode: 'return', discussion: {
          discussionId: 'discussion', messageId: 'question', throughSeq: 1, participantSessionId: 'receiver',
        }, acceptedTurnId: 'original-turn', disposition: 'released',
          ...(policy === 'drafts_for_approval' ? { outcome: { kind: 'declined' } }
            : { outcome: nativeOutcome, returnPublication: publication }) } };
      },
    });
    await h.executor.execute('discussion.reply', input, { ...context, actionCaller: { kind: 'host' },
      actionsSettings: normalizeActionsSettingsV1({ v: 1, actions: { 'discussion.reply': { approvalRequiredSurfaces: ['agent'] } } }),
      discussionReplyReturn: { serverId: 'srv_home', requestLocalId: 'original-input', acceptedTurnId: 'original-turn' } });
    const person: ActionExecutorContext = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
      serverId: 'deciding-device-profile', runtimeAccountId: 'alice' };
    expect(await h.executor.execute('approval.request.decide', { artifactId: 'private-draft', decision }, person))
      .toMatchObject({ ok: false, errorCode: 'server_unreachable' });
    expect(h.stored()?.status).toBe('open');
    expect(observedStatuses).toEqual(['open']);
    expect(settlements).toEqual([{ context: expect.objectContaining({ authority: 'present_user' }),
      sessionId: 'receiver', requestLocalId: 'original-input', serverId: 'srv_home',
      reviewDecision: policy === 'drafts_for_approval'
        ? { kind: 'discussion_review', discussionId: 'discussion', messageId: 'question', acceptedTurnId: 'original-turn', decision }
        : { kind: 'discussion_publication', discussionId: 'discussion', messageId: 'question', acceptedTurnId: 'original-turn',
            approvalArtifactId: 'private-draft', publication } }]);
    expect(h.publications).toEqual([]);
    expect(await h.executor.execute('approval.request.decide', { artifactId: 'private-draft', decision }, person))
      .toMatchObject({ ok: true, result: { status: terminal } });
    expect(h.stored()?.status).toBe(terminal);
    expect(settlements).toHaveLength(2);
    expect(settlements[1]).toEqual(settlements[0]);
    expect(await h.executor.replayApprovedApprovalRequest({ artifactId: 'private-draft', callerAuthority: 'present_user', currentAccount: { accountId: 'alice', serverId: 'home', serverIdentityId: 'srv_home' } }))
      .toMatchObject({ ok: false, errorCode: 'approval_not_approved' });
    expect(h.publications).toEqual([]);
  });

  it.each(['reject', 'cancel'] as const)('requires original settlement support before the addressed %s decision', async decision => {
    const h = harness();
    await h.executor.execute('discussion.reply', input, { ...context, actionCaller: { kind: 'host' },
      discussionReplyReturn: { serverId: 'srv_home', requestLocalId: 'original-input' } });
    expect(await h.executor.execute('approval.request.decide', { artifactId: 'private-draft', decision },
      { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: 'home', runtimeAccountId: 'alice' }))
      .toMatchObject({ ok: false, errorCode: 'unsupported_action' });
    expect(h.stored()?.status).toBe('open');
    expect(h.publications).toEqual([]);
  });

  it.each([['discussion_post_denied', 'failed'], ['discussions_unavailable', 'failed'], ['outcome_unknown', 'outcome_unknown']] as const)(
    'tells the original answer once and for all that its approved post ended with %s', async (errorCode, status) => {
    const settlements: unknown[] = [];
    const h = harness('drafts_for_approval', {
      discussionAction: async ({ actionId }) => actionId === 'discussion.participants.list'
        ? { discussionId: 'discussion', ownerAccountId: 'alice', access: 'owner', grants: [],
          participants: [{ participant: { kind: 'session', sessionId: 'receiver' }, answerPolicy: 'drafts_for_approval', createdAt: 1 }] }
        : { ok: false, errorCode, error: errorCode },
      sessionMessageReply: async ({ sessionId, requestLocalId, reviewDecision }) => {
        settlements.push({ sessionId, requestLocalId, reviewDecision });
        return { v: 1, ok: true, progress: { v: 1, mode: 'return', discussion: {
          discussionId: 'discussion', messageId: 'question', throughSeq: 1, participantSessionId: 'receiver',
        }, acceptedTurnId: 'original-turn', disposition: 'released', outcome: { kind: 'pass' } } };
      },
    });
    await h.executor.execute('discussion.reply', input, { ...context, actionCaller: { kind: 'host' },
      discussionReplyReturn: { serverId: 'srv_home', requestLocalId: 'original-input', acceptedTurnId: 'original-turn' } });
    expect(await h.executor.execute('approval.request.decide', { artifactId: 'private-draft', decision: 'approve' },
      { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: 'home', serverIdentityId: 'srv_home', runtimeAccountId: 'alice' }))
      .toMatchObject({ ok: true, result: { status, execution: { ok: false, errorCode } } });
    expect(h.stored()).toMatchObject({ status, actionArgs: null, execution: { errorCode } });
    expect(settlements).toEqual([{ sessionId: 'receiver', requestLocalId: 'original-input', reviewDecision: {
      kind: 'discussion_publication', discussionId: 'discussion', messageId: 'question', acceptedTurnId: 'original-turn',
      approvalArtifactId: 'private-draft', publication: { kind: 'failed',
        failure: { code: errorCode, phase: 'action_admission', retryable: false } } } }]);
  });

  it('rechecks the participant policy after review before executing the publication', async () => {
    const h = harness();
    await h.executor.execute('discussion.reply', input, context);
    h.approve();
    h.setPolicy('reads_only');
    expect(await h.executor.replayApprovedApprovalRequest({ artifactId: 'private-draft', callerAuthority: 'present_user', currentAccount: { accountId: 'alice', serverId: 'home', serverIdentityId: 'srv_home' } }))
      .toMatchObject({ ok: true, result: { status: 'failed' } });
    expect(h.publications).toEqual([]);
  });
});
