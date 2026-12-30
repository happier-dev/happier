import { getAgentSessionModeDescriptor } from '@happier-dev/agents';
import { PLAN_WRITE_REFUSED_REASON_V1, READ_ONLY_WRITE_REFUSED_REASON_V1 } from '@happier-dev/protocol/sessions/permissions/v1';
import { namespaceSidechainCallId } from '@happier-dev/protocol/tools/v2/subAgentFamilies';
import { createReducer, projectSidechainMessages, reducer } from '@happier-dev/session-core/reducer';
import { describe, expect, it, vi } from 'vitest';

import { readRetainedExecutionRunRecord } from '@/daemon/executionRunRegistry.testkit';
import { observeWorkflowDetachedExecutionRunInput } from '@/daemon/workflows/stepExecution';

import { withCodeBuddyEngine, withCustomAcpEngine, withQwenEngine, withRecordedCopilotEngine, withRecordedKimiEngine, withRecordedQwenEngine } from './acp';
import deniedTurns from './recordings/acp-denied-turns.json';
import { createRunParentSession, openSession, startRun } from './host';

describe.each([
  ['Session', openSession],
  ['detached kept Run', startRun],
  ['one-time Run', (engine: Parameters<typeof startRun>[0], text: string) => startRun(engine, text, { bounded: true, workflowRunId: 'workflow-acp-stop-reason' })],
] as const)('ACP stop reasons in a %s', (surface, start) => {
  it('explains a provider refusal', () => withCustomAcpEngine(async engine => {
    const conversation = await start(engine, 'First message');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
      await engine.vendor.replay!([{ id: '$prompt', result: { stopReason: 'refusal' } }]);
      expect(await conversation.outcome()).toMatchObject({ status: 'failed', reason: expect.stringMatching(/refused/i) });
      expect(engine.vendor.prompts).toHaveLength(1);
    } finally { await conversation.dispose(); }
  }));

  it('settles a silent end_turn according to its surface', () => withCustomAcpEngine(async engine => {
    const conversation = await start(engine, 'First message');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
      await engine.vendor.replay!([{ id: '$prompt', result: { stopReason: 'end_turn' } }]);
      if ('readRun' in conversation) {
        expect(await conversation.outcome()).toEqual({ status: 'failed', reason: 'The agent finished without returning an answer.' });
        if (surface === 'one-time Run') await conversation.waitForRunTerminal();
        const run = conversation.readRun()!;
        const input = run.inputTurns!.last!;
        expect(input).toMatchObject({ state: 'failed', error: { code: 'acp_empty_provider_response' } });
        expect(input.result).toBeUndefined();
        if (surface === 'one-time Run') {
          const observation = await observeWorkflowDetachedExecutionRunInput({
            runId: run.runId, localInputId: input.inputIds[0]!, get: conversation.readRunResponse,
          });
          expect(observation).toMatchObject({
            kind: 'failed', code: 'acp_empty_provider_response', message: 'The agent finished without returning an answer.',
          });
          expect(observation).not.toHaveProperty('result');
        }
      } else {
        expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
        await vi.waitFor(() => expect(conversation.shown()).toContain('The agent finished without returning an answer.'), { timeout: 15_000 });
      }
      expect(engine.vendor.prompts).toHaveLength(1);
    } finally { await conversation.dispose(); }
  }));
});

describe.each([
  {
    agent: 'Copilot', withEngine: withRecordedCopilotEngine,
    retry: 'Info: Request failed due to a transient API error. Retrying...',
  },
  {
    agent: 'Kimi', withEngine: withRecordedKimiEngine,
    retry: '\n\nModel request failed; retrying (attempt 2) · in 1s · overloaded · Overloaded\n\n',
  },
])('$agent resumes an interrupted answer', ({ withEngine, retry }) => {
  const draft = 'The first unfinished';
  const answer = 'The complete answer.';
  const chunk = (text: string, messageId?: string) => ({
    update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text },
      ...(messageId === undefined ? {} : { messageId }) },
  });
  const recovery = () => [
    chunk(draft, 'first-attempt'), chunk(retry), chunk(answer, 'replacement-attempt'), { stopReason: 'end_turn' },
  ];

  it('keeps only the replacement in the Session', () => withEngine(recovery)(async engine => {
    const session = await openSession(engine, 'Report what happened.');
    try {
      expect(await session.outcome()).toMatchObject({ status: 'completed' });
      const texts = session.readAppTranscriptSources().rows.flatMap(row =>
        row.role === 'agent' ? row.content.flatMap(item => item.type === 'text' ? [item.text] : []) : []);
      expect(texts.join('')).toBe(answer);
    } finally { await session.dispose(); }
  }));

  it('returns only the replacement to a Workflow', () => withEngine(recovery)(async engine => {
    const run = await startRun(engine, 'Report what happened.', {
      bounded: true, workflowRunId: 'workflow-recovered-answer',
    });
    try {
      expect(await run.outcome()).toMatchObject({ status: 'completed' });
      const saved = run.readRun()!;
      const observation = await observeWorkflowDetachedExecutionRunInput({
        runId: saved.runId, localInputId: saved.inputTurns!.last!.inputIds[0]!, get: run.readRunResponse,
      });
      expect(observation).toMatchObject({ kind: 'completed', result: answer });
    } finally { await run.dispose(); }
  }));
});

// Session wire from Qwen Code 0.33.1 and CodeBuddy Code 2.192.0 after a dropped model stream.
describe.each([
  {
    agent: 'Qwen', withEngine: withQwenEngine, messageIds: [undefined, undefined, undefined],
    tool: { title: 'ReadFile', _meta: { toolName: 'read_file', provenance: 'builtin' } },
    interruption: { modelChannel: { channelKey: 'channel', executionId: 'attempt', at: 3, success: false } },
  },
  {
    agent: 'CodeBuddy', withEngine: withCodeBuddyEngine, messageIds: ['before', 'draft', 'answer'],
    tool: { title: 'Read', _meta: { 'codebuddy.ai/toolName': 'Read' } },
    interruption: { 'codebuddy.ai/agentPhase': { phase: 'retrying', startedAt: 3, retry: { reason: 'network' } } },
  },
])('$agent replaces an interrupted answer after a tool call', ({ withEngine, messageIds, tool, interruption }) => {
  const before = 'SAYBEFORE the step.';
  const draft = 'SAYHALF of the answer';
  const answer = 'SAYWHOLE.';
  const update = (value: object) => ({
    method: 'session/update', params: { sessionId: '$conversation', update: value },
  });
  const chunk = (text: string, messageId: string | undefined) => update({
    sessionUpdate: 'agent_message_chunk', content: { type: 'text', text },
    ...(messageId === undefined ? {} : { messageId }),
  });
  const recover = async (engine: Parameters<Parameters<typeof withQwenEngine>[0]>[0]) => {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    await engine.vendor.replay!([
      chunk(before, messageIds[0]),
      update({ sessionUpdate: 'tool_call', toolCallId: 'read', kind: 'read', status: 'pending', rawInput: {}, ...tool }),
      update({ sessionUpdate: 'tool_call_update', toolCallId: 'read', status: 'completed',
        content: [{ type: 'content', content: { type: 'text', text: 'sample content' } }] }),
      chunk(draft, messageIds[1]),
      update({ sessionUpdate: 'session_info_update', _meta: interruption }),
      chunk(answer, messageIds[2]),
      { id: '$prompt', result: { stopReason: 'end_turn' } },
    ]);
  };

  it('keeps the earlier text and the replacement in the Session', () => withEngine(async engine => {
    const session = await openSession(engine, 'Report what happened.');
    try {
      await recover(engine);
      expect(await session.outcome()).toMatchObject({ status: 'completed' });
      const texts = session.readAppTranscriptSources().rows.flatMap(row =>
        row.role === 'agent' ? row.content.flatMap(item => item.type === 'text' ? [item.text] : []) : []);
      expect(texts.join('')).toBe(before + answer);
    } finally { await session.dispose(); }
  }));

  it('returns the earlier text and the replacement to a Workflow', () => withEngine(async engine => {
    const run = await startRun(engine, 'Report what happened.', {
      bounded: true, workflowRunId: 'workflow-recovered-tool-answer',
    });
    try {
      await recover(engine);
      expect(await run.outcome()).toMatchObject({ status: 'completed' });
      const saved = run.readRun()!;
      const observation = await observeWorkflowDetachedExecutionRunInput({
        runId: saved.runId, localInputId: saved.inputTurns!.last!.inputIds[0]!, get: run.readRunResponse,
      });
      expect(observation).toMatchObject({ kind: 'completed', result: before + '\n\n' + answer });
    } finally { await run.dispose(); }
  }));
});

it('fails a Session-owned kept ACP Run when its next turn is silent', () => withCustomAcpEngine(async engine => {
  const conversation = await startRun(engine, 'First message', { attached: createRunParentSession(engine) });
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
    await engine.vendor.say('The first answer');
    await engine.vendor.finishTurn();
    expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
    expect(conversation.readRun()?.inputTurns?.last?.result).toEqual({ kind: 'text', value: 'The first answer' });

    await conversation.send('Finish silently');
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(2), { timeout: 15_000 });
    await engine.vendor.finishTurn();
    expect(await conversation.outcome()).toMatchObject({ status: 'failed', reason: 'The agent finished without returning an answer.' });
    expect(conversation.readRun()).toMatchObject({ status: 'failed', inputTurns: {
      last: { state: 'failed', error: { code: 'acp_empty_provider_response' } },
    } });
    expect(conversation.readRun()?.inputTurns?.last?.result).toBeUndefined();
  } finally { await conversation.dispose(); }
}));

it('explains when the ACP Agent ends the Session turn itself', () => withCustomAcpEngine(async engine => {
  const conversation = await openSession(engine, 'First message');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
    await engine.vendor.replay!([{ id: '$prompt', result: { stopReason: 'cancelled' } }]);
    expect(await conversation.outcome()).toMatchObject({
      status: 'failed', reason: expect.stringMatching(/ended the turn itself/i),
    });
  } finally { await conversation.dispose(); }
}));

it('explains an ACP cancellation with the redacted Agent error', () => withCustomAcpEngine(async engine => {
  const conversation = await openSession(engine, 'First message');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
    const errorLine = 'AsyncFiberError: An asynchronous Effect was executed with Effect.runSync';
    const fakeKey = 'test-secret-never-show';
    await engine.vendor.replay!([{ stderr: `${errorLine} api_key=${fakeKey}` },
      { id: '$prompt', result: { stopReason: 'cancelled' } }]);
    const outcome = await conversation.outcome();
    expect(outcome).toMatchObject({ status: 'failed', reason: expect.stringContaining(errorLine) });
    expect(outcome.reason).not.toContain(fakeKey);
  } finally { await conversation.dispose(); }
}));

// Grok answers a refused tool by ending the prompt as cancelled.
describe.each([
  ['Session', openSession],
  ['detached kept Run', startRun],
  ['one-task Run', (engine: Parameters<typeof startRun>[0], text: string) => startRun(engine, text, { bounded: true })],
] as const)('an ACP Agent that ends a %s after a tool answer', (_surface, start) => {
  it.each([
    ['refuses it', ['denied'], 'cancelled', /^$/],
    ['refuses one and allows the next', ['denied', 'approved'], 'failed', /ended the turn itself/i],
  ] as const)('when the person %s', (_name, answers, status, reason) => withCustomAcpEngine(async engine => {
    const conversation = await start(engine, 'First message');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
      for (const answer of answers) {
        const asked = engine.vendor.askForTool({ name: 'Bash', input: { command: `echo ${answer}` } });
        await vi.waitFor(() => expect(conversation.openAsks).toBe(1), { timeout: 15_000 });
        await conversation.answer(answer);
        expect(await asked).toBe(answer === 'denied' ? 'refused' : 'allowed');
      }
      await engine.vendor.replay!([{ id: '$prompt', result: { stopReason: 'cancelled' } }]);
      expect(await conversation.outcome()).toMatchObject({ status, reason: expect.stringMatching(reason) });
      if (start === openSession || start === startRun) expect(engine.vendor.stops).toBe(0);
    } finally { await conversation.dispose(); }
  }));
});

it('keeps a requested Stop as a cancellation', () => withCustomAcpEngine(async engine => {
  const conversation = await openSession(engine, 'First message');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
    await conversation.stop();
    expect(await conversation.outcome()).toMatchObject({ status: 'cancelled', reason: '' });
    expect(conversation.shown()).not.toContain('ended the turn itself');
  } finally { await conversation.dispose(); }
}));

// The audit's F/own cases 03–06 replay ACP v1 PromptResponse stop reasons.
describe.each([
  ['max_tokens', 'output limit'],
  ['max_turn_requests', 'request limit'],
] as const)('ACP %s', (stopReason, detail) => {
  it.each([['Session', openSession], ['finite Run', (engine: Parameters<typeof startRun>[0], text: string) =>
    startRun(engine, text, { bounded: true })]] as const)('explains the limit in a %s', (surface, start) => withCustomAcpEngine(async engine => {
    const conversation = await start(engine, 'First message');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
      await engine.vendor.say('Half an answer');
      await engine.vendor.replay!([{ id: '$prompt', result: { stopReason } }]);
      expect(await conversation.outcome()).toMatchObject({ status: 'failed', reason: expect.stringContaining(detail) });
      if (surface === 'Session') expect(conversation.shown()).toContain('Half an answer');
      expect(engine.vendor.prompts).toHaveLength(1);
    } finally { await conversation.dispose(); }
  }));

  it('commits the partial answer once and delivers the waiting message in the same kept Run', () => withCustomAcpEngine(async engine => {
    const conversation = await startRun(engine, 'First message');
    try {
      await vi.waitFor(() => {
        expect(engine.vendor.prompts).toHaveLength(1);
        expect(conversation.working).toBe(true);
      });
      await engine.vendor.say('Half an ');
      await engine.vendor.say('answer');
      const waiting = conversation.sendWhileBusy('Next message', 'wait for turn');
      void waiting.catch(() => undefined);
      await engine.vendor.replay!([{ id: '$prompt', result: { stopReason } }]);
      await waiting;
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(2), { timeout: 15_000 });
      const partialTurn = { state: 'completed', result: { kind: 'text', value: 'Half an answer' } };
      const run = conversation.readRun()!;
      expect(run).toMatchObject({ status: 'running', inputTurns: { last: partialTurn } });
      await vi.waitFor(async () => {
        expect((await readRetainedExecutionRunRecord(run.runId))?.state.inputTurns?.last).toMatchObject(partialTurn);
      });
      expect(engine.vendor.prompts[1]).toMatchObject({ conversation: engine.vendor.prompts[0]!.conversation,
        text: expect.stringContaining('Next message') });
      await engine.vendor.say('The second answer');
      await engine.vendor.finishTurn();
      expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
      expect(conversation.readRun()).toMatchObject({ status: 'running', inputTurns: {
        last: { state: 'completed', result: { kind: 'text', value: 'The second answer' } },
      } });
    } finally { await conversation.dispose(); }
  }));
});

// Real ACP turns captured with the loopback model. The replay waits for the recorded permission reply.
describe.each([
  { name: 'Copilot', withEngine: withRecordedCopilotEngine(() => deniedTurns.copilot) },
  { name: 'Qwen', withEngine: withRecordedQwenEngine(() => deniedTurns.qwen) },
])('$name ends after the person says No', ({ withEngine }) => {
  it.each(['Session', 'kept Run', 'one-task Run'] as const)('settles a %s after its pre-tool narration', surface =>
    withEngine(async engine => {
      const conversation = surface === 'Session'
        ? await openSession(engine, 'Inspect the workspace.')
        : await startRun(engine, 'Inspect the workspace.', surface === 'one-task Run'
          ? { bounded: true, workflowRunId: 'workflow-refused-tool' }
          : {});
      try {
        await vi.waitFor(() => expect(conversation.openAsks).toBe(1));
        await conversation.answer('denied');
        if (surface === 'Session') {
          expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
        } else if (surface === 'kept Run') {
          expect(await conversation.outcome()).toMatchObject({ status: 'cancelled' });
        } else {
          expect(await conversation.outcome()).toMatchObject({ status: 'failed' });
          if (!('readRun' in conversation)) throw new Error('Expected the Workflow Run');
          const run = conversation.readRun()!;
          const input = run.inputTurns!.last!;
          const result = await observeWorkflowDetachedExecutionRunInput({
            runId: run.runId, localInputId: input.inputIds[0]!, get: conversation.readRunResponse,
          });
          expect(result).toMatchObject({ kind: 'failed', code: 'execution_run_tool_refused' });
          expect(result).not.toHaveProperty('result');
        }
      } finally { await conversation.dispose(); }
    }));
});

it.each([{}, { bounded: true }] as const)('fails a read-only Copilot Run that stops at a refused edit (%j)', options =>
  withRecordedCopilotEngine(() => deniedTurns.copilotReadOnly)(async engine => {
    const run = await startRun(engine, 'Inspect the workspace.', { ...options, permissionMode: 'read_only' });
    try {
      expect(await run.outcome()).toMatchObject({ status: 'failed', reason: expect.stringContaining('This Run is read-only') });
      expect(run.openAsks).toBe(0);
      expect(run.readRun()?.inputTurns?.last).toMatchObject({ state: 'failed', error: { code: 'execution_run_tool_refused' } });
    } finally { await run.dispose(); }
  }));

it('completes when Kimi gives an answer after the refusal', () =>
  withRecordedKimiEngine(() => deniedTurns.kimiContinued)(async engine => {
    const run = await startRun(engine, 'Inspect the workspace.', { bounded: true, permissionMode: 'read_only' });
    try {
      expect(await run.outcome()).toMatchObject({ status: 'completed' });
      expect(run.readRun()?.inputTurns?.last?.result).toMatchObject({ kind: 'text', value: expect.stringContaining('SAYLAST.') });
    } finally { await run.dispose(); }
  }));

const copilotPlanMode = getAgentSessionModeDescriptor('copilot').planModeId!;

it.each([
  { label: 'Read only', permissionMode: 'read_only', selectedMode: undefined, reason: READ_ONLY_WRITE_REFUSED_REASON_V1 },
  { label: 'Plan', permissionMode: 'plan', selectedMode: copilotPlanMode, reason: PLAN_WRITE_REFUSED_REASON_V1 },
] as const)('stores and displays one refused Copilot write after the introduction in a delegated Run in $label', ({
  permissionMode, selectedMode, reason,
}) =>
  withRecordedCopilotEngine(() => deniedTurns.copilotReadOnly.slice(4))(async engine => {
    const run = await startRun({ ...engine, acpSessionModeId: selectedMode }, 'Write a short note.', {
      exposeDrafts: true,
      attached: createRunParentSession(engine),
      delegatedByParent: true,
      notifyParentOnCompletion: false,
      ioMode: 'streaming',
      permissionMode,
    });
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      if (selectedMode) expect(engine.vendor.prompts[0]).toMatchObject({ mode: selectedMode });
      expect(await run.outcome()).toMatchObject({ status: 'failed' });
      expect(run.openAsks).toBe(0);
      const { rows, sidechainId } = run.readRunTranscriptSources();
      expect(sidechainId).toBeDefined();
      const callId = namespaceSidechainCallId({ sidechainId: sidechainId!, toolCallId: 'call_7pzwsawz56' });
      const contents = rows.filter(row => row.role === 'agent' && row.sidechainId === sidechainId)
        .flatMap(row => row.role === 'agent' ? row.content : []);
      const journal = contents.flatMap(content => {
        if (content.type === 'text') return [content.text];
        if (content.type === 'tool-call') return [content.permission ? `refusal:${content.permission.toolCallId}` : `call:${content.id}`];
        if (content.type === 'tool-result') return [`result:${content.tool_use_id}`];
        return [];
      });
      const toolRows = contents.filter(content => content.type === 'tool-call' && !content.permission);
      expect.soft(toolRows.map(content => content.id), JSON.stringify(journal)).toEqual([callId]);
      expect.soft(contents.flatMap(content => content.type === 'tool-result' ? [content.tool_use_id] : []), JSON.stringify(journal))
        .toEqual([callId]);
      const intro = contents.findIndex(content => content.type === 'text' && content.text.includes('SAYWRITE.'));
      expect.soft(intro, JSON.stringify(journal)).toBeGreaterThanOrEqual(0);
      expect.soft(intro, JSON.stringify(journal)).toBeLessThan(contents.indexOf(toolRows[0]!));
      const state = createReducer();
      reducer(state, rows, null, []);
      const messages = projectSidechainMessages(state, sidechainId!);
      const calls = messages.filter(message => message.kind === 'tool-call');
      expect.soft(calls.map(message => message.tool)).toEqual([
        expect.objectContaining({ id: callId, state: 'error', permission: expect.objectContaining({ reason }) }),
      ]);
      const narration = messages.findIndex(message => message.kind === 'agent-text' && message.text.includes('SAYWRITE.'));
      expect.soft(narration).toBeGreaterThanOrEqual(0);
      expect.soft(narration).toBeLessThan(messages.indexOf(calls[0]!));
    } finally { await run.dispose(); }
  }, undefined, ['default', copilotPlanMode]));
