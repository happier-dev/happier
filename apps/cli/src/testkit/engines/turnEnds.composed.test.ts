import { describe, expect, it, vi } from 'vitest';

import { observeWorkflowDetachedExecutionRunInput } from '@/daemon/workflows/stepExecution';
import { readSessionStartupFailurePreview } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';

import * as acp from './acp';
import { withClaudeEngine } from './claude';
import { withCodexEngine } from './codex';
import { openSession, startRun } from './host';
import { withOpenCodeEngine } from './opencode';
import { withPiEngine } from './pi';
import claudeAutoUnchecked from './recordings/claude-auto-unchecked.json';
import piOutputLimit from './recordings/pi-output-limit.json';
import type { SimulatedEngine, WithSimulatedEngine } from './types';

const partial = 'Half an answ';
const outputLimit = 'The agent stopped at its output limit.';
const claudeLimitText = "API Error: Claude's response exceeded the 128000 output token maximum. To configure this behavior, set the CLAUDE_CODE_MAX_OUTPUT_TOKENS environment variable.";
const codexLimitError = {
  message: 'Incomplete response returned, reason: max_output_tokens',
  codexErrorInfo: 'other', additionalDetails: null, misalignment: null,
};
const waitForPrompt = (engine: SimulatedEngine, count = 1) =>
  vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(count), { timeout: 15_000 });
const replayAcpLimit = async (engine: SimulatedEngine) => {
  await engine.vendor.say(partial);
  await engine.vendor.replay!([{ id: '$prompt', result: { stopReason: 'max_tokens' } }]);
};
const finishOpenCode = (engine: SimulatedEngine, finish: 'stop' | 'length') => {
  const now = Date.now();
  return engine.vendor.replay!([
    {
      type: 'message.updated',
      properties: { sessionID: '$conversation', info: {
        id: '$assistant', sessionID: '$conversation', role: 'assistant', parentID: '$user',
        mode: 'build', agent: 'build', path: { cwd: '$workspace', root: '$workspace' },
        providerID: 'anthropic', modelID: 'claude-opus-5-5', cost: 0,
        tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
        finish, time: { created: now, completed: now + 1 },
      } },
    },
    { type: 'session.status', properties: { sessionID: '$conversation', status: { type: 'idle' } } },
    { type: 'session.idle', properties: { sessionID: '$conversation' } },
  ]);
};
const engines: ReadonlyArray<{
  name: string;
  withEngine: WithSimulatedEngine;
  limit: (engine: SimulatedEngine) => Promise<void>;
  empty?: { replay: (engine: SimulatedEngine) => Promise<void>; reason: RegExp };
}> = [
  // Claude Code stream-json emits an assistant API error before its final result.
  { name: 'Claude', withEngine: withClaudeEngine, limit: engine => engine.vendor.replay!([
    {
      type: 'assistant', uuid: '$id', session_id: '$conversation', parent_tool_use_id: null,
      message: { id: '$id', type: 'message', role: 'assistant', model: 'claude-opus-5-5', stop_reason: null,
        content: [{ type: 'text', text: partial }] },
    },
    {
      type: 'assistant', uuid: '$id', session_id: '$conversation', parent_tool_use_id: null, error: 'max_output_tokens',
      message: { id: '$id', type: 'message', role: 'assistant', model: '<synthetic>', stop_reason: 'stop_sequence',
        content: [{ type: 'text', text: claudeLimitText }] },
    },
    {
      type: 'result', uuid: '$id', session_id: '$conversation', subtype: 'success', is_error: true,
      num_turns: 4, result: claudeLimitText, stop_reason: 'stop_sequence', terminal_reason: 'api_error', permission_denials: [],
    },
  ]) },
  { name: 'Codex', withEngine: withCodexEngine, limit: engine => engine.vendor.replay!([
    {
      method: 'item/agentMessage/delta',
      params: { threadId: '$conversation', turnId: '$turn', itemId: 'msg_1', delta: partial },
    },
    {
      method: 'item/completed',
      params: { threadId: '$conversation', turnId: '$turn',
        item: { type: 'agentMessage', id: 'msg_1', phase: null, text: partial } },
    },
    {
      method: 'error',
      params: { threadId: '$conversation', turnId: '$turn', error: codexLimitError, willRetry: false },
    },
    {
      method: 'turn/completed',
      params: { threadId: '$conversation', turn: { id: '$turn', items: [], itemsView: 'notLoaded',
        status: 'failed', error: codexLimitError } },
    },
  ]) },
  { name: 'OpenCode', withEngine: withOpenCodeEngine, limit: async engine => {
    await engine.vendor.say(partial);
    await finishOpenCode(engine, 'length');
  }, empty: { replay: engine => finishOpenCode(engine, 'stop'), reason: /OpenCode (?:finished|stopped) without writing an answer/ } },
  // Pi RPC from a local Anthropic SSE response with stop_reason max_tokens.
  { name: 'Pi', withEngine: withPiEngine, limit: engine => engine.vendor.replay!(piOutputLimit.frames),
    empty: { replay: engine => engine.vendor.finishTurn(), reason: /The agent finished without returning an answer/ } },
  // ACP v1 PromptResponse.stopReason. Each row exercises the Agent's actual host runtime.
  ...([
    ['Antigravity', acp.withAntigravityEngine], ['Auggie', acp.withAuggieEngine],
    ['CodeBuddy', acp.withCodeBuddyEngine], ['Copilot', acp.withCopilotEngine],
    ['Cursor', acp.withCursorEngine], ['Custom ACP', acp.withCustomAcpEngine],
    ['Devin', acp.withDevinEngine], ['Droid', acp.withDroidEngine], ['FX', acp.withFxEngine],
    ['Gemini', acp.withGeminiEngine], ['Grok', acp.withGrokEngine], ['Kilo', acp.withKiloEngine],
    ['Kimi', acp.withKimiEngine], ['Kiro', acp.withKiroEngine], ['Oh My Pi', acp.withOhMyPiEngine],
    ['Qwen', acp.withQwenEngine],
  ] as const).map(([name, withEngine]) => ({ name, withEngine, limit: replayAcpLimit })),
];
// The Muse relay's documented terminal result has no output-limit reason.
it.skip('Muse — output limit never reported by the tested terminal protocol');

it('answers a default Run Action wait with the finished turn while keeping the Run open', () => withCodexEngine(async engine => {
  const run = await startRun(engine, 'First prompt');
  try {
    await waitForPrompt(engine);
    await engine.vendor.say('MAPLE');
    await engine.vendor.finishTurn();
    expect(await run.outcome()).toMatchObject({ status: 'completed' });
    await expect(run.waitForAppRunAction({ timeoutSeconds: 1 })).resolves.toMatchObject({
      ok: true, result: { status: 'running', disposition: 'snapshot', result: { run: {
        turnInFlight: false, inputTurns: { last: { state: 'completed', result: { kind: 'text', value: 'MAPLE' } } },
      } } },
    });
    await expect(run.waitForAppRunAction({ condition: 'terminal', timeoutSeconds: 1 })).resolves.toMatchObject({
      ok: true, result: { status: 'running', disposition: 'observation_timeout' },
    });
  } finally { await run.dispose(); }
}), 25_000);

const surfaces = [
  { name: 'Session', start: openSession, retained: true, terminal: 'failed' },
  { name: 'kept Run', start: startRun, retained: true, terminal: 'completed' },
  { name: 'one-task Run', start: (engine: SimulatedEngine, prompt: string) => startRun(engine, prompt, { bounded: true }),
    retained: false, terminal: 'failed' },
] as const;

describe.each(engines)('$name turn endings', ({ limit, empty, withEngine }) => {
  it.each(surfaces)('keeps the partial answer and explains the limit in a $name', ({ name, start, retained, terminal }) => withEngine(async engine => {
    const conversation = await start(engine, 'First prompt');
    try {
      await waitForPrompt(engine);
      await limit(engine);
      const outcome = await conversation.outcome();
      expect(outcome).toMatchObject({ status: terminal });
      if ('readRun' in conversation) {
        if (name === 'one-task Run') await conversation.waitForRunTerminal();
        expect(conversation.readRun()).toMatchObject({ status: retained ? 'running' : 'failed' });
        expect(conversation.readRun()?.inputTurns?.last?.result).toMatchObject({ kind: 'text', value: expect.stringContaining(partial) });
        expect(conversation.readRun()?.inputTurns?.last?.error?.message).toBe(outputLimit);
      } else {
        expect(conversation.shown()).toContain(partial);
        expect(outcome.reason).toContain(outputLimit);
        expect(outcome.reason.split(outputLimit)).toHaveLength(2);
      }
      if (!retained) return;
      await conversation.send('Next prompt');
      await waitForPrompt(engine, 2);
      await engine.vendor.say('Complete answer');
      await engine.vendor.finishTurn();
      expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
      await vi.waitFor(() => expect(conversation.shown()).toContain('Complete answer'));
    } finally { await conversation.dispose(); }
  }), 25_000);

  if (empty) {
    it.each(surfaces)('shows the specific reason for an empty answer in a $name', ({ start }) => withEngine(async engine => {
      const conversation = await start(engine, 'First prompt');
      try {
        await waitForPrompt(engine);
        await empty.replay(engine);
        expect(await conversation.outcome()).toEqual({ status: 'failed', reason: expect.stringMatching(empty.reason) });
      } finally { await conversation.dispose(); }
    }), 25_000);
  }
});

it.each(surfaces)('completes the answered Claude turn after an unchecked Auto tool in a $name', ({ name }) => withClaudeEngine(async engine => {
  const bounded = name === 'one-task Run';
  const conversation = name === 'Session'
    ? await openSession(engine, 'First prompt', undefined, undefined, undefined, 'workspace_write')
    : await startRun(engine, 'First prompt', { ...(bounded ? { bounded: true } : {}), permissionMode: 'workspace_write', workflowRunId: 'workflow-auto' });
  try {
    await waitForPrompt(engine);
    await engine.vendor.replay!(claudeAutoUnchecked.frames);
    expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
    if ('readRun' in conversation) {
      if (bounded) await conversation.waitForRunTerminal();
      const run = conversation.readRun()!;
      expect(run.status).toBe(bounded ? 'succeeded' : 'running');
      const observation = await observeWorkflowDetachedExecutionRunInput({
        runId: run.runId, localInputId: run.inputTurns!.last!.inputIds[0]!, get: conversation.readRunResponse,
      });
      expect(observation).toMatchObject({ kind: 'completed', result: expect.stringContaining('The full answer 2.') });
    } else {
      await vi.waitFor(() => {
        expect(conversation.shown()).toContain('The full answer 2.');
        expect(JSON.stringify(conversation.readAppTranscriptSources().rows)).toContain('Auto mode could not evaluate this action');
      });
    }
  } finally { await conversation.dispose(); }
}));

it.each([true, false])('Pi does not hand the Workflow partial output (bounded=%s)', bounded => withPiEngine(async engine => {
  const run = await startRun(engine, 'First prompt', { bounded, workflowRunId: 'workflow-output-limit' });
  try {
    await waitForPrompt(engine);
    await engine.vendor.replay!(piOutputLimit.frames);
    await run.outcome();
    if (bounded) await run.waitForRunTerminal();
    const publicRun = run.readRun()!;
    const observation = await observeWorkflowDetachedExecutionRunInput({
      runId: publicRun.runId, localInputId: publicRun.inputTurns!.last!.inputIds[0]!, get: run.readRunResponse,
    });
    expect(observation).toMatchObject({ kind: 'failed', message: outputLimit });
    expect(observation).not.toHaveProperty('result');
    expect(publicRun.inputTurns?.last?.result).toEqual({ kind: 'text', value: partial });
  } finally { await run.dispose(); }
}));

it('explains a missing ACP conversation using the Session startup reason', () => acp.withCustomAcpEngine(async engine => {
  const run = await startRun(engine, 'First prompt');
  try {
    await waitForPrompt(engine);
    await engine.vendor.say('First answer');
    await engine.vendor.finishTurn();
    expect(await run.outcome()).toMatchObject({ status: 'completed' });
    engine.vendor.loseConversation();
    const reason = readSessionStartupFailurePreview('AGENT_RESUME_PROVIDER_STATE_MISSING');
    await expect(run.reopenAfterHostExit('Second prompt')).rejects.toThrow('execution_run_provider_state_missing: ' + reason);
    expect(engine.vendor.prompts).toHaveLength(1);
  } finally { await run.dispose(); }
}));
