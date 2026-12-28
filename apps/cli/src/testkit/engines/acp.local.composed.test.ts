import { expect, it, vi } from 'vitest';
import { createReducer, projectSidechainMessages, reducer } from '@happier-dev/session-core/reducer';
import { resolveToolStatusIndicatorKind } from '@happier-dev/session-core/tools';
import { withCursorEngine, withQuietCursorEngine, withCopilotEngine, withGrokEngine, withDroidEngine } from './acp';
import { describeEngine } from './engineContract';
import { createRunParentSession, openSession, startRun } from './host';
import droidApproval from './recordings/droid-approval.conversation.json';
import grokRefusedTool from './recordings/grok-refused-tool.json';

describeEngine('Cursor', withCursorEngine, undefined, withQuietCursorEngine);
describeEngine('Copilot', withCopilotEngine);
describeEngine('Grok', withGrokEngine);
describeEngine('Droid', withDroidEngine);

it.each([
  ['Session', 'approved'],
  ['attached Run', 'approved'],
  ['Session', 'denied'],
  ['attached Run', 'denied'],
  ['attached Run', 'automatically denied'],
] as const)('shows one tool after a %s permission is %s', (surface, decision) =>
  (decision === 'approved' ? withDroidEngine : withGrokEngine)(async engine => {
    const conversation = surface === 'Session'
      ? await openSession(engine, droidApproval.input)
      : await startRun(engine, droidApproval.input, {
        attached: createRunParentSession(engine),
        ...(decision === 'automatically denied' ? { permissionMode: 'read_only' } : {}),
      });
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
      const approval = droidApproval.steps[0]!.frames;
      const refusal = grokRefusedTool[surface];
      let reply: Promise<unknown> | undefined;
      if (decision === 'approved') {
        await engine.vendor.replay!(approval);
      } else {
        await engine.vendor.replay!(refusal.slice(0, 2));
        // Grok's update log records notifications only. Use the existing ACP permission options.
        const { sessionUpdate, ...toolCall } = refusal[1]!.params.update;
        reply = engine.vendor.requestAcpExtension!('session/request_permission', {
          toolCall, options: approval.find(frame => frame.method === 'session/request_permission')!.params!.options,
        });
      }
      if (decision !== 'automatically denied') await conversation.answer(decision);
      if (reply) {
        expect(await reply).toMatchObject({ outcome: { outcome: 'selected', optionId: 'cancel' } });
        expect(conversation.openAsks).toBe(0);
        await engine.vendor.replay!(refusal.slice(2));
        await engine.vendor.finishTurn();
      } else {
        await engine.vendor.replay!(droidApproval.steps[1]!.frames);
      }
      await conversation.outcome();
      const { rows, agentState, sidechainId } = conversation.readAppTranscriptSources();
      const state = createReducer();
      const { messages } = reducer(state, rows, agentState, [], { mainHistoryStartLoaded: true });
      const tools = (sidechainId ? projectSidechainMessages(state, sidechainId) : messages).flatMap(message =>
        message.kind === 'tool-call' ? [message.tool] : []);
      expect(tools.map(tool => resolveToolStatusIndicatorKind(tool))).toEqual([decision === 'approved' ? 'completed' : 'permission_blocked']);
      const requestIds = Object.keys(agentState.completedRequests ?? {});
      expect(requestIds).toEqual([tools[0]!.permission?.id]);
      expect(tools[0]!.id).not.toBe(requestIds[0]);

      if (surface === 'Session') {
        const transcriptOnly = reducer(createReducer(), rows).messages.flatMap(message =>
          message.kind === 'tool-call' ? [message.tool] : []);
        expect(transcriptOnly.map(tool => resolveToolStatusIndicatorKind(tool))).toEqual([decision === 'approved' ? 'completed' : 'permission_blocked']);
        expect(transcriptOnly[0]!.permission?.id).toBe(requestIds[0]);
      }
    } finally { await conversation.dispose(); }
  }));

it('shows why a Grok hook blocked a message', () => withGrokEngine(async engine => {
  const conversation = await openSession(engine, 'BLOCKME');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
    // A real recording with per-session and per-prompt ids replaced.
    const cancellation = { cancellationCategory: 'HookDenied', cancellationContext: {
      reason: 'QA policy: BLOCKME prompts are not allowed', hook_name: 'project/qa-block:user_prompt_submit[0].hooks[0]',
    } };
    await engine.vendor.replay!([
      { method: '_x.ai/session_notification', params: { sessionId: '$conversation', update: { sessionUpdate: 'turn_completed',
        prompt_id: '$prompt', stop_reason: 'cancelled', _meta: cancellation } } },
      { method: '_x.ai/session/prompt_complete', params: { sessionId: '$conversation', promptId: '$prompt',
        stopReason: 'cancelled', agentResult: null, ...cancellation } },
      { id: '$prompt', result: { stopReason: 'cancelled', _meta: cancellation } },
    ]);
    expect(await conversation.outcome()).toMatchObject({ status: 'failed', reason: expect.stringContaining(cancellation.cancellationContext.reason) });
    expect(conversation.shown()).toContain(cancellation.cancellationContext.reason);
    expect(conversation.shown()).not.toContain(cancellation.cancellationContext.hook_name);
  } finally { await conversation.dispose(); }
}));

it.each(['Session', 'Run'] as const)('identifies Grok commands from their input in a %s', surface => withGrokEngine(async engine => {
  const prompt = 'Run the tests and explain what the command does.';
  const conversation = surface === 'Session'
    ? await openSession(engine, prompt)
    : await startRun(engine, prompt, { attached: createRunParentSession(engine) });
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
    // The first observation has no kind. The description explains the command but does not name the tool.
    const descriptions = ['Write a file', 'Run the tests in this thread', 'Show build details'];
    await engine.vendor.replay!(descriptions.map((description, index) => ({
      method: 'session/update', params: { sessionId: '$conversation', update: {
        sessionUpdate: 'tool_call', toolCallId: `call_${index + 1}`, title: 'run_terminal_command',
        rawInput: { command: 'npm test', description },
      } },
    })));
    await vi.waitFor(() => expect(conversation.readAppTranscriptSources().rows.flatMap(row => row.role === 'agent' ? row.content : [])
      .filter(content => content.type === 'tool-call')).toHaveLength(descriptions.length), { timeout: 5_000 });
    expect(conversation.readAppTranscriptSources().rows.flatMap(row => row.role === 'agent' ? row.content : [])
      .filter(content => content.type === 'tool-call').map(tool => tool.name)).toEqual(descriptions.map(() => 'Bash'));
    await engine.vendor.finishTurn();
    expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
  } finally { await conversation.dispose(); }
}));
