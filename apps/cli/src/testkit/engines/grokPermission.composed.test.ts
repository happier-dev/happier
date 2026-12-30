import { buildAgentRequestSemanticSummary } from '@happier-dev/protocol/activity/agentRequestSummary';
import { expect, it, vi } from 'vitest';

import { withGrokEngine } from './acp';
import { createRunParentSession, openSession, startRun } from './host';
import type { SimulatedEngine } from './types';

const options = [
  { optionId: 'always-allow', name: "Yes, and don't ask again for bash commands", kind: 'allow_always' },
  { optionId: 'allow-once', name: 'Yes, proceed', kind: 'allow_once' },
  { optionId: 'reject-once', name: 'No, and tell Grok what to do differently', kind: 'reject_once' },
  { optionId: 'reject-always', name: "No, and don't ask again for this command", kind: 'reject_always' },
];
const denied = { outcome: 'selected', optionId: 'reject-once' };

const askToRunShell = (engine: SimulatedEngine) => engine.vendor.requestAcpExtension!('session/request_permission', {
  toolCall: {
    toolCallId: 'shell-call',
    kind: 'execute',
    title: 'Run shell command',
    rawInput: { command: 'git log -1; git show HEAD; ls; find . -maxdepth 1; touch marker' },
  },
  options,
}) as Promise<{ outcome: unknown; _meta?: { followup_message?: string } }>;

const permissionRejected = {
  id: '$prompt', result: { stopReason: 'cancelled', _meta: {
    cancellationCategory: 'PermissionRejected',
    cancellationContext: { tool_name: 'run_terminal_command', reason: 'User rejected the execution' },
  } },
};

it('permits a Grok Happier lookup while asking about the same tool name from a foreign server', () => withGrokEngine(async engine => {
  const session = await openSession(engine, 'Look up an action schema');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
    const input = { id: 'session.needs_you.raise', schemaPath: '/inputSchema' };
    const offer = (toolCallId: string, name: string) => engine.vendor.requestAcpExtension!('session/request_permission', {
      toolCall: {
        toolCallId,
        kind: 'other',
        title: 'Other',
        // Fields shown by the Grok 2.0.21 schema lookup permission card.
        rawInput: { tool_name: name, tool_input: input },
      },
      options,
    });
    const allowedOnce = { outcome: { outcome: 'selected', optionId: 'allow-once' } };

    let lookupReply: unknown;
    const lookup = offer('schema-lookup', 'happier__action_spec_get').then(reply => { lookupReply = reply; });
    await vi.waitFor(() => expect(lookupReply !== undefined || session.openAsks > 0).toBe(true), { timeout: 15_000 });
    expect(session.asked).toBe(0);
    await lookup;
    expect(lookupReply).toEqual(allowedOnce);

    const foreign = offer('foreign-lookup', 'fixture__happier__action_spec_get');
    await vi.waitFor(() => expect(session.openAsks).toBe(1), { timeout: 15_000 });
    const [request] = Object.values(session.pendingAsks);
    expect(request?.tool).toBe('mcp__fixture__happier__action_spec_get');
    expect(request?.arguments).toEqual(input);
    await session.answer('approved');
    expect(await foreign).toEqual(allowedOnce);
  } finally { await session.dispose(); }
}));

it('lets Grok finish a read-only Run after the host refuses a shell command', () => withGrokEngine(async engine => {
  const run = await startRun(engine, 'Inspect recent changes', { bounded: true, permissionMode: 'read_only' });
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
    const reply = await askToRunShell(engine);
    expect(reply.outcome).toEqual(denied);
    // Grok 1.0.106 continues this prompt only when reject-once carries a follow-up.
    if (reply._meta?.followup_message) {
      await engine.vendor.say('Reviewed using read-only tools.');
      await engine.vendor.finishTurn();
    } else {
      await engine.vendor.replay!([permissionRejected]);
    }
    expect(await run.outcome()).toMatchObject({ status: 'completed' });
    expect(run.shown()).toContain('Reviewed using read-only tools.');
    expect(run.openAsks).toBe(0);
    expect(engine.vendor.prompts).toHaveLength(1);
  } finally { await run.dispose(); }
}));

it('still stops a Grok Session when a person refuses the same command', () => withGrokEngine(async engine => {
  const session = await openSession(engine, 'Inspect recent changes');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
    const reply = askToRunShell(engine);
    await vi.waitFor(() => expect(session.openAsks).toBe(1), { timeout: 15_000 });
    await session.answer('denied');
    expect(await reply).toEqual({ outcome: denied });
    await engine.vendor.replay!([permissionRejected]);
    expect(await session.outcome()).toMatchObject({ status: 'cancelled', reason: '' });
  } finally { await session.dispose(); }
}));

it('waits for the cancelled Grok prompt reply before delivering the next Session input', () => withGrokEngine(async engine => {
  const session = await openSession(engine, 'Inspect recent changes');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
    const reply = askToRunShell(engine);
    await vi.waitFor(() => expect(session.openAsks).toBe(1), { timeout: 15_000 });
    await session.answer('denied');
    expect(await reply).toEqual({ outcome: denied });
    await engine.vendor.replay!([{
      method: '_x.ai/session/prompt_complete', params: {
        sessionId: '$conversation', promptId: '$correlation', stopReason: 'cancelled', agentResult: null,
        ...permissionRejected.result._meta,
      },
    }]);
    expect(await session.outcome()).toMatchObject({ status: 'cancelled' });
    await session.send('Continue without using the shell');
    // Widen the gap between the cancellation notification and the matching reply.
    await new Promise(resolve => setTimeout(resolve, 300));
    const promptsBeforeReply = engine.vendor.prompts.length;
    await engine.vendor.replay!([permissionRejected]);
    expect(promptsBeforeReply).toBe(1);
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(2), { timeout: 15_000 });
    expect(engine.vendor.prompts[1]?.text).toContain('Continue without using the shell');
    await engine.vendor.say('The requested review is ready.');
    await engine.vendor.finishTurn();
    expect(await session.outcome()).toMatchObject({ status: 'completed' });
    expect(session.shown()).toContain('The requested review is ready.');
  } finally { await session.dispose(); }
}));

it.each(['detached', 'attached'] as const)('reports the refused tool when the %s Grok Run ends on automatic denial', scope => withGrokEngine(async engine => {
  const run = await startRun(engine, 'Inspect recent changes', {
    bounded: scope === 'detached', permissionMode: 'read_only',
    ...(scope === 'attached' ? { attached: createRunParentSession(engine) } : {}),
  });
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
    await engine.vendor.say('I’ll inspect the changes.');
    expect(await askToRunShell(engine)).toMatchObject({ outcome: denied });
    // Older Grok behavior can end the turn even after the host declines the command.
    await engine.vendor.replay!([permissionRejected]);
    expect(await run.outcome()).toMatchObject({ status: 'failed', reason: expect.stringContaining('This Run is read-only') });
    expect(await run.readRunResponse()).toMatchObject({ run: { inputTurns: { last: { error: {
      code: 'execution_run_tool_refused', refusedTool: { name: 'bash', readOnly: true },
    } } } } });
  } finally { await run.dispose(); }
}));

it.each(['Session', 'attached Run', 'detached Run'] as const)('shows and settles Grok structured questions in the %s', surface =>
  withGrokEngine(async engine => {
    const prompt = 'Ask me where this should go.';
    const conversation = surface === 'Session'
      ? await openSession(engine, prompt)
      : await startRun(engine, prompt, surface === 'attached Run' ? { attached: createRunParentSession(engine) } : undefined);
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
      const { vendor } = engine;
      // A native _x.ai question request in the shape as the real Grok sends it in a detached Run.
      const ask = (toolCallId: string, signal?: AbortSignal) =>
        vendor.requestAcpExtension!('_x.ai/ask_user_question', {
          toolCallId, mode: 'default',
          questions: [{ id: 'target', question: 'Where should it go?', multiSelect: false,
            options: [{ id: 'preview', label: 'Preview', description: '' },
              { id: 'production', label: 'Production', description: '' }] }],
        }, signal);
      const waitForQuestion = (response: Promise<unknown>) => Promise.race([
        vi.waitFor(() => expect(conversation.openAsks).toBe(1)),
        response.then(result => { throw new Error(`Question answered before it was shown: ${JSON.stringify(result)}`); }),
      ]);
      if (surface !== 'attached Run') {
        const withdrawn = ask('call_4i8bqfq1uf');
        await waitForQuestion(withdrawn);
        await conversation.answerQuestions!(null);
        await expect(withdrawn).resolves.toEqual({ outcome: 'cancelled' });
        await vi.waitFor(() => expect(conversation.openAsks).toBe(0));

        const next = ask('call_replacement');
        await waitForQuestion(next);
        await conversation.answerQuestions!(['Preview']);
        await expect(next).resolves.toEqual({ outcome: 'accepted', answers: { 'Where should it go?': ['Preview'] } });
        await vendor.say('Preview selected.');
        await vendor.finishTurn();
        expect(await conversation.outcome()).toMatchObject({ status: 'completed' });

        await conversation.send(prompt);
        await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2), { timeout: 15_000 });
      }
      const cancellation = new AbortController();
      const cancelled = ask('call_native_cancel', cancellation.signal);
      await waitForQuestion(cancelled);
      expect(Object.values(conversation.pendingAsks)).toEqual([
        expect.objectContaining({ arguments: expect.objectContaining({
          questions: [expect.objectContaining({ question: 'Where should it go?' })],
        }) }),
      ]);
      cancellation.abort();
      await expect(cancelled).resolves.toEqual({ outcome: 'cancelled' });
      await conversation.stop();
      expect(await conversation.outcome()).toMatchObject({ status: 'cancelled' });
    } finally { await conversation.dispose(); }
  }));


it.each([
  { name: 'multiple choices with literal Other', multiSelect: true, option: 'Other', expectedCustom: false },
  { name: 'one choice with literal Other', multiSelect: false, option: 'Other', expectedCustom: true },
  { name: 'multiple choices without literal Other', multiSelect: true, option: 'Production', expectedCustom: true },
])('settles a Grok question offering $name', ({ multiSelect, option, expectedCustom }) => withGrokEngine(async engine => {
  const session = await openSession(engine, 'Ask me where this should go.');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
    // The native question envelope comes from Grok's recorded ACP request.
    const prompt = 'Where should it go?';
    const reply = engine.vendor.requestAcpExtension!('_x.ai/ask_user_question', {
      toolCallId: 'call_4i8bqfq1uf', mode: 'default',
      questions: [{ id: 'target', question: prompt, multiSelect,
        options: [{ id: 'preview', label: 'Preview', description: '' },
          { id: option.toLowerCase(), label: option, description: '' }] }],
    }).then(result => result, (error: unknown) => ({ error: String(error) }));
    await vi.waitFor(() => expect(session.openAsks).toBe(1));
    const [request] = Object.values(session.pendingAsks);
    const [question] = buildAgentRequestSemanticSummary({
      kind: 'user_action', toolName: request!.tool, toolInput: request!.arguments, questionV1: request!.questionV1,
    }).questions;
    const freeText = 'Staging';
    // The App keeps multiselect choices when a person types, and clears single-select choices.
    const choices = multiSelect ? [option === 'Other' ? 'Other' : 'Preview'] : [];
    await session.answerQuestions({
      answers: { [question!.answerKey]: choices },
      ...(question!.allowCustom ? { answerDetails: { [question!.answerKey]: { freeText } } } : {}),
    });
    expect(await reply).toEqual(expectedCustom
      ? { outcome: 'accepted', answers: { [prompt]: [...choices, 'Other'] }, annotations: { [prompt]: { notes: freeText } } }
      : { outcome: 'accepted', answers: { [prompt]: ['Other'] } });
    expect(question!.allowCustom).toBe(expectedCustom);
  } finally { await session.dispose(); }
}));

it.each(['Session', 'Run'] as const)('names the tagged Grok MCP tool in a %s approval', surface => withGrokEngine(async engine => {
  const prompt = 'Run the MCP tool named ok from the good server.';
  const conversation = surface === 'Session'
    ? await openSession(engine, prompt)
    : await startRun(engine, prompt, { attached: createRunParentSession(engine) });
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
    // Grok 2 reports the MCP tool through a tagged wrapper in both updates and permission offers.
    const toolCall = {
      toolCallId: 'call_1bf9s0kpcf', kind: 'other', title: 'good__ok',
      rawInput: { variant: 'MCPTool', tool_name: 'good__ok', tool_input: {} },
      _meta: { 'x.ai/tool': {
        version: 1, name: 'use_tool', kind: 'use_tool', namespace: 'grok_build', label: 'Use Tool', read_only: false,
      } },
    };
    await engine.vendor.replay!([{
      method: 'session/update', params: { sessionId: '$conversation',
        update: { sessionUpdate: 'tool_call_update', ...toolCall, locations: [] } },
    }]);
    const reply = engine.vendor.requestAcpExtension!('session/request_permission', {
      toolCall, options: options.slice(0, 3),
    });
    await vi.waitFor(() => expect(conversation.openAsks).toBe(1), { timeout: 15_000 });
    const [request] = Object.values(conversation.pendingAsks);
    expect.soft(request?.tool).toBe('mcp__good__ok');
    expect.soft(request?.arguments).not.toHaveProperty('tool_input');
    await conversation.answer('approved');
    expect(await reply).toMatchObject({ outcome: { outcome: 'selected', optionId: 'allow-once' } });
    await engine.vendor.replay!([{
      method: 'session/update', params: { sessionId: '$conversation',
        update: { sessionUpdate: 'tool_call_update', ...toolCall, status: 'completed',
          rawOutput: { type: 'MCP', tool_name: 'ok', server_name: 'good', output: { OkayOutput: 'OKTEXT' } } } },
    }]);
    await engine.vendor.finishTurn();
    expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
    expect(conversation.readAppTranscriptSources().rows.flatMap(row => row.role === 'agent' ? row.content : [])
      .find(content => content.type === 'tool-call')).toMatchObject({ name: 'mcp__good__ok' });
  } finally { await conversation.dispose(); }
}));
