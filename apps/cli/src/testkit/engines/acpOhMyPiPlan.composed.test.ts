import { expect, it, vi } from 'vitest';
import { readSessionInputContextDisplayTextV1 } from '@happier-dev/protocol/sessions/messages/sessionInputPromptContextV1';
import { DECLINED_PLAN_OPENING } from '@happier-dev/protocol/sessions/permissions/respondRpcParamsV1';

import { ServerBoundPermissionRpcHandlerManager, serverStampedPermissionContext } from '@/agent/permissions/testkit/serverBoundPermissionRpcHandlerManager';

import { withOhMyPiEngine } from './acp';
import { openSession, type EngineConversation } from './host';

const plan = '# Plan\n\n1. Write made.txt THEPLAN\n';
const approve = 'Approve and execute';
const revise = 'Refine plan';
const command = 'echo made > made.txt';

async function respond(
  session: Awaited<ReturnType<typeof openSession>>, answer: object, teammateAccountId?: string,
) {
  const { ownAccountId, rpcHandlerManager, sessionId } = session.readSessionClient();
  if (!(rpcHandlerManager instanceof ServerBoundPermissionRpcHandlerManager) || !ownAccountId) {
    throw new Error('Expected the composed Session and its owner’s RPC boundary');
  }
  const context = serverStampedPermissionContext(sessionId);
  return await rpcHandlerManager.handlers.get('permission')!(answer, {
    ...context,
    authorization: {
      ...context.authorization,
      actor: {
        ...context.authorization.actor,
        accountId: teammateAccountId ?? ownAccountId,
        relationship: teammateAccountId ? 'sharedApprover' : 'owner',
      },
    },
  });
}

function form(body = plan, choices = [approve, revise]) {
  // Oh My Pi 19.8.15, audit out-n2 frame 28.
  return {
    mode: 'form',
    message: `Approve plan "Plan" and start implementation?\n\n${body}`,
    requestedSchema: {
      type: 'object',
      properties: { value: { type: 'string', title: 'Decision', enum: choices } },
      required: ['value'],
    },
  };
}

const review = (session: EngineConversation, body: string) => vi.waitFor(() => {
  expect(Object.values(session.pendingAsks)).toEqual([
    expect.objectContaining({ tool: 'ExitPlanMode', arguments: expect.objectContaining({ plan: body }) }),
  ]);
});

it.each(['default', 'yolo'] as const)('starts the exact form and applies %s to the first command', permission =>
  withOhMyPiEngine(async engine => {
    const { vendor } = engine;
    const session = await openSession({ ...engine, acpSessionModeId: 'plan' }, 'Make a plan',
      undefined, undefined, undefined, permission);
    try {
      await vi.waitFor(() => expect(vendor.prompts[0]?.mode).toBe('plan'));
      const reply = vendor.requestAcpExtension!('elicitation/create', form());
      void reply.catch(() => undefined);
      await review(session, plan);
      await session.answer('approved');
      await expect(reply).resolves.toEqual({ action: 'accept', content: { value: approve } });
      await vendor.replay!([{ method: 'session/update', params: {
        sessionId: '$conversation', update: { sessionUpdate: 'current_mode_update', currentModeId: 'default' },
      } }]);
      if (permission === 'default') {
        const firstCommand = vendor.askForTool!({ name: 'Bash', input: { command } });
        await vi.waitFor(() => expect(session.openAsks).toBe(1));
        await session.answer('approved');
        await expect(firstCommand).resolves.toBe('allowed');
      } else {
        expect(engine.readLaunchArguments!()).toContainEqual(expect.arrayContaining(['--approval-mode', 'yolo']));
        // OMP in yolo sends the completed call without a permission request.
        await vendor.replay!([{ method: 'session/update', params: {
          sessionId: '$conversation', update: { sessionUpdate: 'tool_call', toolCallId: 'first-command',
            kind: 'execute', title: 'Bash', rawInput: { command }, status: 'completed' },
        } }]);
        await vendor.finishTurn();
        expect(await session.outcome()).toMatchObject({ status: 'completed' });
        expect(session.openAsks).toBe(0);
      }
      expect(session.readMetadata()?.sessionModeOverrideV1?.modeId).toBeNull();
    } finally { await session.dispose(); }
  }, undefined, ['default', 'plan']));

it('keeps Plan after a bare mode report and refuses the ensuing edit', () =>
  withOhMyPiEngine(async engine => {
    const { vendor } = engine;
    const session = await openSession({ ...engine, acpSessionModeId: 'plan' }, 'Make a plan');
    try {
      await vi.waitFor(() => expect(vendor.prompts[0]?.mode).toBe('plan'));
      await vendor.replay!([{ method: 'session/update', params: {
        sessionId: '$conversation', update: { sessionUpdate: 'current_mode_update', currentModeId: 'default' },
      } }]);
      const attempt = vendor.askForTool!({ name: 'Bash', input: { command } });
      const asked = vi.waitFor(() => expect(session.openAsks).toBe(1)).then(() => 'asked');
      await expect(Promise.race([attempt, asked])).resolves.toBe('refused');
      expect(session.readMetadata()?.sessionModeOverrideV1?.modeId).toBe('plan');
    } finally { await session.dispose(); }
  }, undefined, ['default', 'plan']));

it('withdraws a superseded offer and marks a 30-line plan preview incomplete', () =>
  withOhMyPiEngine(async engine => {
    const { vendor } = engine;
    const session = await openSession({ ...engine, acpSessionModeId: 'plan' }, 'Make a plan');
    try {
      await vi.waitFor(() => expect(vendor.prompts[0]?.mode).toBe('plan'));
      const older = vendor.requestAcpExtension!('elicitation/create', form());
      void older.catch(() => undefined);
      await review(session, plan);
      const [olderId, olderAsk] = Object.entries(session.pendingAsks)[0]!;
      const lines = ['# Plan', ...Array.from({ length: 29 }, (_, index) => `Step ${index + 1}`)];
      const preview = `${lines.slice(0, 12).join('\n')}\n…`;
      const newer = vendor.requestAcpExtension!('elicitation/create', form(preview));
      void newer.catch(() => undefined);
      await review(session, preview);
      expect(session.pendingAsks[olderId]).toBeUndefined();
      await expect(older).resolves.toEqual({ action: 'cancel' });
      await expect(respond(session, {
        id: olderId,
        nativeChoice: { requirementId: olderAsk.nativeChoices!.requirementId, choiceId: 'start' },
      })).resolves.toMatchObject({ ok: false });
      const newerId = Object.keys(session.pendingAsks)[0]!;
      await expect(respond(session, { id: newerId, approved: true })).resolves.toMatchObject({ ok: false });
      expect(Object.values(session.pendingAsks)[0]?.arguments).toMatchObject({
        plan: preview, incomplete: { fullPlanLocation: 'agent_session_plan_file' },
      });
      await session.answer('denied', DECLINED_PLAN_OPENING);
      await expect(newer).resolves.toEqual({ action: 'cancel' });
      expect(session.readMetadata()?.sessionModeOverrideV1?.modeId).toBe('plan');
    } finally { await session.dispose(); }
  }, undefined, ['default', 'plan']));

it.each([true, false])('keeps the form an ordinary question with Plan selected: %s', inPlan =>
  withOhMyPiEngine(async engine => {
    const { vendor } = engine;
    const session = await openSession(inPlan ? { ...engine, acpSessionModeId: 'plan' } : engine, 'Ask a question');
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      const reply = vendor.requestAcpExtension!('elicitation/create',
        form(plan, inPlan ? [approve, revise, 'Skip'] : [approve, revise]));
      void reply.catch(() => undefined);
      await vi.waitFor(() => expect(Object.values(session.pendingAsks)[0]?.tool).toBe('AskUserQuestion'));
      await session.answerQuestions([inPlan ? 'Skip' : revise]);
      await expect(reply).resolves.toEqual({ action: 'accept', content: { value: inPlan ? 'Skip' : revise } });
    } finally { await session.dispose(); }
  }, undefined, ['default', 'plan']));

it.each(['heading', 'field'] as const)('keeps an extension question ordinary when the plan %s differs', differsAt =>
  withOhMyPiEngine(async engine => {
    const { vendor } = engine;
    const session = await openSession({ ...engine, acpSessionModeId: 'plan' }, 'Make a plan');
    try {
      await vi.waitFor(() => expect(vendor.prompts[0]?.mode).toBe('plan'));
      const proposal = form();
      const field = differsAt === 'field' ? 'decision' : 'value';
      const reply = vendor.requestAcpExtension!('elicitation/create', {
        ...proposal,
        message: differsAt === 'heading' ? `Continue with this extension's task?\n\n${plan}` : proposal.message,
        requestedSchema: {
          ...proposal.requestedSchema,
          properties: { [field]: proposal.requestedSchema.properties.value },
          required: [field],
        },
      });
      void reply.catch(() => undefined);
      await vi.waitFor(() => expect(Object.values(session.pendingAsks)[0]?.tool).toBe('AskUserQuestion'));
      await session.answerQuestions([revise]);
      await expect(reply).resolves.toEqual({ action: 'accept', content: { [field]: revise } });
    } finally { await session.dispose(); }
  }, undefined, ['default', 'plan']));

it('refuses a teammate’s revision before settling the offer and still lets the owner answer', () =>
  withOhMyPiEngine(async engine => {
    const { vendor } = engine;
    const session = await openSession({ ...engine, acpSessionModeId: 'plan' }, 'Make a plan');
    try {
      await vi.waitFor(() => expect(vendor.prompts[0]?.mode).toBe('plan'));
      const enqueue = vi.spyOn(session.readSessionClient(), 'enqueueSessionUserMessageWithDisposition');
      const reply = vendor.requestAcpExtension!('elicitation/create', form());
      void reply.catch(() => undefined);
      await review(session, plan);
      const [id, ask] = Object.entries(session.pendingAsks)[0]!;
      expect(ask.arguments).toMatchObject({ changes: 'session_owner' });
      const teammate = 'shared-plan-reviewer';
      expect(teammate).not.toBe(session.readSessionClient().ownAccountId);
      await expect(respond(session, {
        id,
        nativeChoice: { requirementId: ask.nativeChoices!.requirementId, choiceId: 'decline',
          feedback: 'Please include a test.' },
      }, teammate)).resolves.toMatchObject({
        ok: false, errorCode: 'permission_response_invalid', failureCause: { errorCode: 'policy_denied_field' },
      });
      expect(session.pendingAsks[id]).toEqual(ask);
      expect(enqueue).not.toHaveBeenCalled();
      await session.answer('approved');
      await expect(reply).resolves.toEqual({ action: 'accept', content: { value: approve } });
    } finally { await session.dispose(); }
  }, undefined, ['default', 'plan']));

it('returns Refine plan when the queue has already accepted the revision words', () =>
  withOhMyPiEngine(async engine => {
    const { vendor } = engine;
    const session = await openSession({ ...engine, acpSessionModeId: 'plan' }, 'Make a plan');
    try {
      await vi.waitFor(() => expect(vendor.prompts[0]?.mode).toBe('plan'));
      const client = session.readSessionClient();
      const enqueue = client.enqueueSessionUserMessageWithDisposition.bind(client);
      vi.spyOn(client, 'enqueueSessionUserMessageWithDisposition').mockImplementationOnce(async input => {
        const admitted = await enqueue(input);
        expect(admitted.status).toBe('accepted');
        return { status: 'alreadyAccepted', localId: input.localId };
      });
      const reply = vendor.requestAcpExtension!('elicitation/create', form());
      void reply.catch(() => undefined);
      await review(session, plan);
      const [id, ask] = Object.entries(session.pendingAsks)[0]!;
      await expect(respond(session, {
        id, nativeChoice: {
          requirementId: ask.nativeChoices!.requirementId, choiceId: 'decline', feedback: 'Write a test before editing.',
        },
      })).resolves.toBeUndefined();
      await expect(reply).resolves.toEqual({ action: 'accept', content: { value: revise } });
      await vendor.finishTurn();
      await vi.waitFor(() => expect(vendor.prompts.map(({ text }) => readSessionInputContextDisplayTextV1(text) ?? text)).toEqual([
        'Make a plan', 'Write a test before editing.',
      ]));
    } finally { await session.dispose(); }
  }, undefined, ['default', 'plan']));

it.each(['input refused', 'settlement failed'] as const)('keeps the offer and admits the words once when %s', failure =>
  withOhMyPiEngine(async engine => {
    const { vendor } = engine;
    const session = await openSession({ ...engine, acpSessionModeId: 'plan' }, 'Make a plan');
    try {
      await vi.waitFor(() => expect(vendor.prompts[0]?.mode).toBe('plan'));
      const reply = vendor.requestAcpExtension!('elicitation/create', form());
      void reply.catch(() => undefined);
      await review(session, plan);
      const [id, ask] = Object.entries(session.pendingAsks)[0]!;
      const feedback = 'Write a test before editing.';
      const answer = { id, nativeChoice: { requirementId: ask.nativeChoices!.requirementId, choiceId: 'decline', feedback } };
      const client = session.readSessionClient();
      const enqueue = client.enqueueSessionUserMessageWithDisposition.bind(client);
      const admittedIds = new Set<string>();
      const cause = { phase: 'session.pending.admission', errorClass: 'RpcError', errorCode: 'session_input_invalid', httpStatus: null };
      const admit = vi.spyOn(client, 'enqueueSessionUserMessageWithDisposition').mockImplementation(async input => {
        if (failure === 'input refused' && admit.mock.calls.length === 1) {
          return { status: 'rejected', code: 'session_input_invalid', failureCause: cause };
        }
        if (admittedIds.has(input.localId)) return { status: 'alreadyAccepted', localId: input.localId };
        const receipt = await enqueue(input);
        if (receipt.status === 'accepted') admittedIds.add(input.localId);
        return receipt;
      });
      if (failure === 'settlement failed') {
        const update = client.updateAgentState.bind(client);
        let refuseTerminalWrite = true;
        vi.spyOn(client, 'updateAgentState').mockImplementation(async (updater, push) => {
          const state = client.getAgentStateSnapshot();
          if (state && refuseTerminalWrite && updater(state).completedRequests?.[id]) {
            refuseTerminalWrite = false;
            throw new Error('Home refused the terminal write');
          }
          return await update(updater, push);
        });
        await expect(respond(session, answer)).rejects.toThrow('Home refused the terminal write');
        expect(admittedIds.size).toBe(1);
      } else {
        await expect(respond(session, answer)).resolves.toMatchObject({
          ok: false, errorCode: 'permission_response_invalid', failureCause: cause,
        });
        expect(admittedIds.size).toBe(0);
      }
      expect(session.pendingAsks[id]).toEqual(ask);
      await expect(respond(session, answer)).resolves.toBeUndefined();
      await expect(reply).resolves.toEqual({ action: 'accept', content: { value: revise } });
      expect([...admittedIds]).toEqual([id]);
      await vendor.finishTurn();
      await vi.waitFor(() => expect(vendor.prompts.map(({ text }) => readSessionInputContextDisplayTextV1(text) ?? text)).toEqual([
        'Make a plan', feedback,
      ]));
    } finally { await session.dispose(); }
  }, undefined, ['default', 'plan']));

it('delivers revision words once, links the next offer to the first, and ends the chain on decline', () =>
  withOhMyPiEngine(async engine => {
    const { vendor } = engine;
    const session = await openSession({ ...engine, acpSessionModeId: 'plan' }, 'Make a plan');
    try {
      await vi.waitFor(() => expect(vendor.prompts[0]?.mode).toBe('plan'));
      const reply = vendor.requestAcpExtension!('elicitation/create', form());
      void reply.catch(() => undefined);
      await review(session, plan);
      const [id, ask] = Object.entries(session.pendingAsks)[0]!;
      await expect(respond(session, {
        id,
        nativeChoice: { requirementId: ask.nativeChoices!.requirementId, choiceId: 'decline',
          feedback: 'Write a test before editing.' },
      })).resolves.toBeUndefined();
      await expect(reply).resolves.toEqual({ action: 'accept', content: { value: revise } });
      expect(vendor.prompts).toHaveLength(1);
      await vendor.finishTurn();
      await vi.waitFor(() => expect(vendor.prompts.map(({ text }) => readSessionInputContextDisplayTextV1(text) ?? text)).toEqual([
        'Make a plan', 'Write a test before editing.',
      ]));
      expect(vendor.prompts[1]?.mode).toBe('plan');

      const revisedPlan = '# Plan v2\n\n1. Write a test before editing.';
      const revised = vendor.requestAcpExtension!('elicitation/create', form(revisedPlan));
      void revised.catch(() => undefined);
      await review(session, revisedPlan);
      const [revisedId, revisedAsk] = Object.entries(session.pendingAsks)[0]!;
      expect(revisedId).not.toBe(id);
      expect(revisedAsk.revisesPlanRequestId).toBe(id);
      await expect(respond(session, {
        id: revisedId,
        nativeChoice: { requirementId: revisedAsk.nativeChoices!.requirementId, choiceId: 'decline',
          feedback: DECLINED_PLAN_OPENING },
      })).resolves.toBeUndefined();
      await expect(revised).resolves.toEqual({ action: 'cancel' });

      const freshPlan = '# New plan\n\n1. Read the project.';
      const fresh = vendor.requestAcpExtension!('elicitation/create', form(freshPlan));
      void fresh.catch(() => undefined);
      await review(session, freshPlan);
      expect(Object.values(session.pendingAsks)[0]).not.toHaveProperty('revisesPlanRequestId');
      expect(vendor.prompts).toHaveLength(2);
      await session.answer('denied');
      await expect(fresh).resolves.toEqual({ action: 'cancel' });
    } finally { await session.dispose(); }
  }, undefined, ['default', 'plan']));

it('withdraws the old form when the Session reopens and allows the restarted review', () =>
  withOhMyPiEngine(async engine => {
    const { vendor } = engine;
    const session = await openSession({ ...engine, acpSessionModeId: 'plan' }, 'Make a plan');
    try {
      await vi.waitFor(() => expect(vendor.prompts[0]?.mode).toBe('plan'));
      const old = vendor.requestAcpExtension!('elicitation/create', form());
      void old.catch(() => undefined);
      await review(session, plan);
      const oldId = Object.keys(session.pendingAsks)[0]!;
      const reopened = await session.reopen('Continue planning');
      try {
        await vi.waitFor(() => expect(vendor.prompts[1]?.mode).toBe('plan'));
        expect(reopened.pendingAsks[oldId]).toBeUndefined();
        const reply = vendor.requestAcpExtension!('elicitation/create', form());
        void reply.catch(() => undefined);
        await review(reopened, plan);
        await reopened.answer('denied');
        await expect(reply).resolves.toEqual({ action: 'cancel' });
        expect(reopened.readMetadata()?.sessionModeOverrideV1?.modeId).toBe('plan');
      } finally { await reopened.dispose(); }
    } finally { await session.dispose(); }
  }, undefined, ['default', 'plan']));
