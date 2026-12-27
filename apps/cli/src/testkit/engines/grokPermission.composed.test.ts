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

it('delivers the next Grok Session input after cancellation evidence, with the old RPC still pending', () => withGrokEngine(async engine => {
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
