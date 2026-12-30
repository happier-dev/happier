import { computeContextPercentUsed } from '@happier-dev/protocol/usage/contextUsage';
import { createReducer, reducer } from '@happier-dev/session-core/reducer';
import { observeWorkflowDetachedExecutionRunInput } from '@/daemon/workflows/stepExecution';

import type { AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';

import { withAntigravityEngine, withCustomAcpEngine, withDroidEngine, withGeminiEngine, withKiloEngine, withMutedGeminiSessionOpen, withQuietAntigravityEngine } from './acp';
import { expect, it, vi } from 'vitest';
import { classifyPrimarySessionRuntimeIssue } from '@/agent/runtime/session/errors/classifyPrimarySessionRuntimeIssue';
import { projectRuntimeIssueForServer } from '@/api/session/client/transport/mutations/projectRuntimeIssueForServer';
import { presentExecutionRunFailure } from '../../../../ui/sources/components/sessions/presentation/sessionRuntimeIssuePresentation';
import { describeEngine } from './engineContract';
import { openSession, startRun, withRuntimeObserver } from './host';

describeEngine('Gemini', withGeminiEngine);
describeEngine('Kilo', withKiloEngine);

it('keeps one partial answer after Stop response from a custom ACP Session', () => withCustomAcpEngine(async engine => {
  const events: AgentSessionRuntimeEvent[] = [];
  const conversation = await openSession(withRuntimeObserver(engine, event => events.push(event)), 'First message');
  const partial = 'This reply was interrupted.';
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    await engine.vendor.say(partial);
    await vi.waitFor(() => expect(conversation.shown()).toContain(partial));
    await conversation.stop();
    await conversation.outcome();

    const { rows, agentState } = conversation.readAppTranscriptSources();
    const { messages } = reducer(createReducer(), rows, agentState, [], { mainHistoryStartLoaded: true });
    expect(messages.filter(message => message.kind === 'agent-text' && message.text.includes(partial))).toHaveLength(1);
    expect(events.filter(event => event.kind === 'transcript-message-committed' && event.text.includes(partial)))
      .toEqual([]);
  } finally {
    await conversation.dispose();
  }
}));

it('keeps the environment guidance at the native Gemini launch boundary', () => withGeminiEngine(async engine => {
  await expect(openSession({ ...engine, launchSecret: undefined }, null)).rejects.toMatchObject({
    code: 'gemini_acp_credentials_unavailable',
    message: expect.stringMatching(/GEMINI_API_KEY.*GOOGLE_API_KEY.*GOOGLE_GENAI_USE_VERTEXAI.*GOOGLE_CLOUD_PROJECT.*GOOGLE_CLOUD_LOCATION/),
  });
}));

it('names the selected tool servers while Gemini opens and after its existing startup deadline', () => withMutedGeminiSessionOpen(async engine => {
  const mcpServers = { reports: { command: 'reports-fixture' }, search: { command: 'search-fixture' } };
  const sessionRuntime = engine.runtime.sessions;
  const runtime = { ...engine.runtime, sessions: { ...sessionRuntime, open: (request, context) =>
    sessionRuntime.open({ ...request, mcpServers, mcpToolPolicy: {
      reports: { unlisted: 'ask', tools: {} }, search: { unlisted: 'ask', tools: {} },
    } }, context) } } satisfies typeof engine.runtime;
  const workStatuses: unknown[] = [];
  // The recorded peer answers initialize and leaves session/new unanswered. Shorten only the
  // existing Gemini startup deadline so this fixture does not need to wait two minutes.
  const setTimeoutBoundary = globalThis.setTimeout;
  const clock = vi.spyOn(globalThis, 'setTimeout').mockImplementation((callback, ms, ...args) =>
    setTimeoutBoundary(callback, ms === 120_000 ? 650 : ms, ...args));
  try {
    const error = await openSession({ ...engine, runtime, onAgentState: state => {
      if (state.workStatus !== undefined && state.workStatus !== workStatuses.at(-1)) workStatuses.push(state.workStatus);
    } }, 'First message').then(async conversation => {
      await conversation.dispose();
      throw new Error('Gemini unexpectedly opened the Session');
    }, (failure: unknown) => failure);
    const issue = classifyPrimarySessionRuntimeIssue({ cause: 'session_error', error,
      provider: 'gemini', startupPhase: 'client_start' });
    expect(issue.failureCause, String(error)).toMatchObject({
      phase: 'thread_open', providerErrorCode: 'acp_mcp_startup_timeout', providerErrorMessage: 'reports, search',
    });
    expect(engine.readOpenMcpNames()).toEqual([['reports', 'search']]);
    expect(engine.vendor.prompts).toEqual([]);
    expect.soft(workStatuses).toEqual([{ kind: 'waiting_for_mcp_servers', serverNames: ['reports', 'search'] }, null]);
    const published = projectRuntimeIssueForServer(issue);
    expect(published.failureCause).toMatchObject({ phase: 'thread_open', providerErrorCode: 'acp_mcp_startup_timeout' });
    expect(published.failureCause).not.toHaveProperty('providerErrorMessage');
  } finally { clock.mockRestore(); }
}));

it('explains missing Gemini credentials in a Run and its Workflow step', () => withGeminiEngine(async engine => {
  const workflowRunId = 'workflow-gemini-refusal';
  const run = await startRun({ ...engine, launchSecret: undefined }, 'Say hello.', { workflowRunId });
  try {
    await run.waitForRunTerminal();
    const response = await run.readAppRun();
    if (!('run' in response)) throw new Error(JSON.stringify(response));
    expect(response.run.status).toBe('failed');
    expect(response.run.error?.code).toBe('gemini_acp_credentials_unavailable');
    const message = presentExecutionRunFailure(response.run.error)?.message;
    expect(message).toMatch(/Gemini.*API key/);
    expect(message).not.toContain('GEMINI_API_KEY');
    const terminalRun = run.readRun()!;
    const observation = await observeWorkflowDetachedExecutionRunInput({
      runId: terminalRun.runId, localInputId: terminalRun.inputTurns!.last!.inputIds[0]!, get: run.readRunResponse,
    });
    expect(observation).toMatchObject({ kind: 'failed', code: response.run.error?.code });
  } finally {
    await run.dispose();
  }
}));

it('withdraws an ACP form and steers the same turn after the provider moves on', () => withAntigravityEngine(async engine => {
  const { vendor } = engine;
  const conversation = await openSession(engine, 'First message');
  try {
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 5_000 });
    const requestedSchema = {
      type: 'object',
      properties: { choice: { type: 'string', title: 'Which change?', enum: ['Keep', 'Replace'] } },
      required: ['choice'],
    };
    const cancellation = new AbortController();
    const first = vendor.requestAcpExtension!('elicitation/create', {
      mode: 'form', message: 'Choose a change', requestedSchema,
    }, cancellation.signal);
    void first.catch(() => undefined);
    await vi.waitFor(() => expect(conversation.openAsks).toBe(1));
    const [withdrawnId] = Object.keys(conversation.pendingAsks);
    // Home holds the queued message until the provider's movement is visible.
    const queuedSteer = vi.waitFor(() => {
      const parts = conversation.readAppTranscriptSources().rows.flatMap(row => row.role === 'agent' ? row.content : []);
      expect(parts.some(part => part.type === 'text' && part.text.includes('Moving on')),
        'the provider update appeared in the transcript').toBe(true);
    }, { timeout: 5_000 }).then(() => conversation.sendWhileBusy('Also check this', 'steer now'));
    void queuedSteer.catch(() => undefined);

    cancellation.abort();
    await vi.waitFor(() => expect(conversation.openAsks, 'the cancelled form is withdrawn').toBe(0));
    await expect(first).resolves.toEqual({ action: 'cancel' });
    expect(vendor.steers).toEqual([]);

    await vendor.say('Moving on');
    await queuedSteer;
    await vi.waitFor(() => expect(vendor.steers).toEqual([expect.stringContaining('Also check this')]), { timeout: 5_000 });

    const next = vendor.requestAcpExtension!('elicitation/create', {
      mode: 'form', message: 'Choose again', requestedSchema,
    });
    void next.catch(() => undefined);
    await vi.waitFor(() => expect(Object.keys(conversation.pendingAsks)).toHaveLength(1));
    expect(conversation.pendingAsks[withdrawnId!]).toBeUndefined();
    await conversation.answerQuestions(['Keep']);
    await expect(next).resolves.toEqual({ action: 'accept', content: { choice: 'Keep' } });
    await vendor.finishTurn();
    expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
    expect(vendor.prompts).toHaveLength(1);
    expect(vendor.stops).toBe(0);
  } finally {
    await conversation.dispose();
  }
}));

it.each([
  { surface: 'Session', open: openSession, quoted: true, expected: 'completed' },
  { surface: 'Run', open: startRun, quoted: true, expected: 'completed' },
  { surface: 'Session', open: openSession, quoted: false, expected: 'failed' },
  { surface: 'Run', open: startRun, quoted: false, expected: 'failed' },
])('settles an Antigravity $surface warning (quoted: $quoted) as $expected',
  ({ open, quoted, expected }) => withQuietAntigravityEngine(async engine => {
    // The standalone warning is the agy ACP usage-limit fixture followed by end_turn.
    const warning = '\n\u26a0 5-hour usage limit reached. Resets in 2h.\n';
    const conversation = await open(engine, quoted ? 'Explain what the warning means' : 'First message');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
      const explanation = 'The limit resets after two hours. The CLI shows this example:';
      if (quoted) await engine.vendor.say(explanation);
      await engine.vendor.say(warning);
      await engine.vendor.finishTurn();
      expect(await conversation.outcome()).toMatchObject({ status: expected });
      if (quoted) {
        expect(conversation.shown()).toContain(explanation);
        expect(conversation.shown()).toContain(warning.trim());
      }
    } finally {
      await conversation.dispose();
    }
  }));

it.each([
  { surface: 'Session', open: openSession },
  { surface: 'Run', open: startRun },
])('keeps the Antigravity quota reset in a refused $surface turn', ({ open }) => withQuietAntigravityEngine(async engine => {
  const events: AgentSessionRuntimeEvent[] = [];
  const conversation = await open(withRuntimeObserver(engine, event => { events.push(event); }), 'First message');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
    const before = Date.now();
    // agy 1.5.x quota warning observed in ACP, followed by its refusal response.
    await engine.vendor.say('\n⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 142h7m6s.\n');
    await engine.vendor.replay!([{ id: '$prompt', result: { stopReason: 'refusal' } }]);
    expect(await conversation.outcome()).toMatchObject({ status: 'failed' });
    const terminal = events.find(event => event.kind === 'turn-failed');
    const retryAfterMs = (142 * 3600 + 7 * 60 + 6) * 1000;
    expect(terminal).toMatchObject({ diagnostic: { details: { usageLimit: {
      quotaScope: 'account', retryAfterMs, resetAtMs: expect.any(Number),
    } } } });
    const details = terminal?.diagnostic.details as { usageLimit: { resetAtMs: number } };
    expect(details.usageLimit.resetAtMs).toBeGreaterThanOrEqual(before + retryAfterMs);
    expect(details.usageLimit.resetAtMs).toBeLessThanOrEqual(Date.now() + retryAfterMs);
  } finally {
    await conversation.dispose();
  }
}));

it.each([
  { surface: 'Session', open: openSession },
  { surface: 'Run', open: startRun },
])('isolates foreign ACP updates in a $surface', ({ surface, open }) => withDroidEngine(async engine => {
  const events: AgentSessionRuntimeEvent[] = [];
  const conversation = await open(withRuntimeObserver(engine, event => { events.push(event); }), 'First message');
  try {
    const { vendor } = engine;
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 5_000 });
    const acp = vendor.acp!;
    const notify = (update: Record<string, unknown>, conversationId?: string) =>
      acp.notify('session/update', update, conversationId);
    const session = surface === 'Session' && 'readMetadata' in conversation ? conversation : null;
    const parentMode = session?.readMetadata()?.sessionModesV2?.currentModeId;
    const parentChoice = session?.shownChoice();
    const firstPromptEvent = events.length;
    notify({ sessionUpdate: 'usage_update', used: 12_775, size: 250_000 });
    notify({ sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'parent', description: 'Parent command' }] });

    // The audit's foreign-agent ACP probe, with Droid's mode and model option ids.
    const child = 'child-9';
    notify({ sessionUpdate: 'current_mode_update', currentModeId: 'normal' }, child);
    notify({ sessionUpdate: 'usage_update', used: 777, size: 1000 }, child);
    notify({ sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'childonly', description: 'Child command' }] }, child);
    notify({ sessionUpdate: 'session_info_update', title: 'Child title' }, child);
    notify({ sessionUpdate: 'plan', entries: [{ content: 'Child plan', priority: 'medium', status: 'pending' }] }, child);
    notify({ sessionUpdate: 'config_option_update', configOptions: [
      { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'default-model',
        options: [{ value: 'default-model', name: 'Default model' }, { value: 'chosen-model', name: 'Chosen model' }] },
    ] }, child);
    notify({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Child answer' } }, child);
    await vendor.say('Parent answer');
    await vendor.finishTurn();
    expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
    expect(conversation.shown()).toContain('Parent answer');
    expect.soft(events.flatMap(event => event.kind === 'available-commands' ? event.commands.map(command => command.name) : [])).toEqual(['parent']);
    expect.soft(events.flatMap(event => event.kind === 'usage-observed' && event.context ? [event.context.usedTokens] : [])).toEqual([12_775]);
    expect.soft(events.slice(firstPromptEvent).some(event => event.kind === 'config-options')).toBe(false);
    const visible = conversation.shown() + JSON.stringify(session?.readMetadata());
    for (const foreignText of ['Child answer', 'Child title', 'Child plan']) {
      expect.soft(visible).not.toContain(foreignText);
    }
    if (session) {
      const state = createReducer();
      const { rows, agentState } = session.readTranscriptSources();
      reducer(state, rows, agentState);
      expect.soft(state.latestUsage?.contextSnapshot?.usedTokens).toBe(12_775);
      expect.soft(session.readMetadata()?.sessionModesV2?.currentModeId).toBe(parentMode);
      expect(session.shownChoice()).toEqual(parentChoice);
    }
  } finally {
    await conversation.dispose();
  }
}));

it('shows the same Droid context occupancy and capacity after reopening a Session', () => withDroidEngine(async engine => {
  const { vendor } = engine;
  const conversation = await openSession(engine, 'First message');
  const live = createReducer();
  const readContext = ({ latestUsage }: typeof live) => {
    const snapshot = latestUsage?.contextSnapshot;
    return snapshot ? { used: snapshot.usedTokens, size: snapshot.windowTokens, percent: computeContextPercentUsed(snapshot) } : null;
  };
  try {
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 5_000 });
    // Droid's two usage_update frames in recordings/droid-approval.conversation.json.
    vendor.acp!.notify('session/update', { sessionUpdate: 'usage_update', used: 12_775, size: 250_000 });
    await vendor.say('Done');
    vendor.acp!.notify('session/update', { sessionUpdate: 'usage_update', used: 12_814, size: 250_000 });
    await vendor.finishTurn();
    expect(await conversation.outcome()).toMatchObject({ status: 'completed' });

    let read = 0;
    await vi.waitFor(() => {
      const { rows, agentState } = conversation.readTranscriptSources();
      reducer(live, rows.slice(read), agentState);
      read = rows.length;
      expect(readContext(live)).toEqual({ used: 12_814, size: 250_000, percent: 5.1256 });
    });

    const { rows, agentState } = conversation.readTranscriptSources();
    const reopened = createReducer();
    reducer(reopened, rows, agentState, [], { mainHistoryStartLoaded: true });
    expect(readContext(reopened)).toEqual(readContext(live));
  } finally {
    await conversation.dispose();
  }
}));

it.each([
  { surface: 'Session', open: openSession },
  { surface: 'kept Run', open: startRun },
])('shows the next ACP answer in a $surface after two Stops', async ({ open }) => {
  const cancelledReplies: Array<() => Promise<void>> = [];
  await withCustomAcpEngine(async engine => {
    const { vendor } = engine;
    const conversation = await open(engine, 'First message');
    const stop = async (count: number) => {
      await vi.waitFor(() => {
        expect(vendor.prompts).toHaveLength(count);
        expect(conversation.working).toBe(true);
      }, { timeout: 5_000 });
      await vendor.say(`Partial answer ${count}`);
      const stopping = conversation.stop();
      await vi.waitFor(() => expect(cancelledReplies).toHaveLength(count));
      await cancelledReplies[count - 1]!();
      await stopping;
      expect((await conversation.outcome()).status).toBe('cancelled');
    };
    try {
      await stop(1);
      await conversation.send('Second message');
      await stop(2);
      await conversation.send('Third message');
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(3), { timeout: 5_000 });
      await vendor.say('The third answer');
      await vendor.finishTurn();
      expect((await conversation.outcome()).status).toBe('completed');
      expect(conversation.shown()).toContain('The third answer');
      expect(new Set(vendor.prompts.map(prompt => prompt.conversation)).size).toBe(1);
    } finally {
      await conversation.dispose();
    }
  }, reply => cancelledReplies.push(reply));
});

it('shows the next ACP answer in a one-off Run after two replacements', async () => {
  const cancelledReplies: Array<() => Promise<void>> = [];
  await withCustomAcpEngine(async engine => {
    const { vendor } = engine;
    const run = await startRun(engine, 'First message', { bounded: true });
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 5_000 });
      for (const [index, message] of ['Second message', 'Third message'].entries()) {
        const replacing = run.sendWhileBusy(message, 'stop and send');
        await vi.waitFor(() => expect(cancelledReplies).toHaveLength(index + 1));
        await cancelledReplies[index]!();
        await replacing;
        await vi.waitFor(() => expect(vendor.prompts).toHaveLength(index + 2), { timeout: 5_000 });
        expect(vendor.prompts[index + 1]).toMatchObject({ text: expect.stringContaining(message) });
      }
      await vendor.say('The third answer');
      await vendor.finishTurn();
      await vi.waitFor(() => expect(run.readRun()?.status).toBe('succeeded'), { timeout: 5_000 });
      expect(run.shown()).toContain('The third answer');
      expect(new Set(vendor.prompts.map(prompt => prompt.conversation)).size).toBe(1);
    } finally {
      await run.dispose();
    }
  }, reply => cancelledReplies.push(reply));
});

it('preserves the exact answer when an ordinary detached Run completes a checklist', () => withKiloEngine(async engine => {
  const { vendor } = engine;
  const run = await startRun(engine, 'Inspect the sample file and summarize it.');
  try {
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 5_000 });
    const todos = [{ content: 'Inspect the sample file', status: 'completed', priority: 'medium' }];
    vendor.acp!.notify('session/update', {
      sessionUpdate: 'tool_call', toolCallId: 'checklist', kind: 'other', title: 'todowrite', status: 'pending', rawInput: { todos },
    });
    vendor.acp!.notify('session/update', {
      sessionUpdate: 'tool_call_update', toolCallId: 'checklist', status: 'completed', title: '1 todo', rawOutput: { metadata: { todos } },
    });
    const answer = 'The sample file contains one configuration entry.';
    await vendor.say(answer);
    await vendor.finishTurn();

    expect(await run.outcome()).toMatchObject({ status: 'completed' });
    const response = await run.readRunResponse();
    expect(response.run.inputTurns?.last?.result).toEqual({ kind: 'text', value: answer });
  } finally {
    await run.dispose();
  }
}));

it('keeps the ACP sign-in refusal reason and code in a failed background Run', async () => {
  await withGeminiEngine(async engine => {
    const reason = 'Use the company account selected in your browser.';
    const secret = 'fake-acp-auth-secret-token';
    engine.vendor.refuseStart(`${reason} Bearer ${secret}`, -32000);
    const run = await startRun(engine, 'First message');
    try {
      expect((await run.outcome()).status).toBe('failed');
      expect(run.readRun()?.error).toMatchObject({
        message: expect.stringContaining(reason),
        runtimeIssueV1: { source: 'auth_error', failureCause: {
          failureReason: 'authentication_required', providerErrorCode: -32000,
          providerErrorMessage: expect.stringContaining(reason),
        } },
      });
      expect(run.shown()).not.toContain(secret);
      expect(engine.vendor.prompts).toEqual([]);
    } finally {
      await run.dispose();
    }
  });
});

it('settles a Droid Run when the recorded sign-in refusal prevents opening its conversation', async () => {
  await withDroidEngine(async engine => {
    // Droid 1.40.0, session/new after initialize with FACTORY_API_KEY=invalid.
    engine.vendor.refuseStart(
      'Authentication required: Authentication failed. Please log in using /login or set a valid FACTORY_API_KEY environment variable.',
      -32000,
    );
    const run = await startRun(engine, 'First message');
    try {
      expect((await run.outcome()).status).toBe('failed');
      expect(run.readRun()?.error?.runtimeIssueV1).toMatchObject({
        source: 'auth_error', code: 'provider_endpoint_auth_required',
        failureCause: { phase: 'authentication', failureReason: 'authentication_required', providerErrorCode: -32000 },
      });
      expect(engine.vendor.prompts).toEqual([]);
    } finally {
      await run.dispose();
    }
  });
});

it('leaves no turn running when the Agent refuses a message it already holds, and takes the next one', async () => {
  await withGeminiEngine(async engine => {
    const { vendor } = engine;
    const conversation = await openSession(engine, 'First message');
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 5_000 });
      await vendor.finishTurn();
      await conversation.outcome();
      vendor.refuseNextMessage!('This image format is not supported.');
      await conversation.send('Refused message');
      await vi.waitFor(() => expect(conversation.shown()).toContain('acp_input_rejected_before_effect'), { timeout: 5_000 });
      await vi.waitFor(() => expect(conversation.working).toBe(false), { timeout: 15_000 });
      await conversation.outcome();
      await conversation.send('Next message');
      await vi.waitFor(() => expect(vendor.prompts.map(prompt => prompt.text)).toEqual(
        ['First message', 'Next message'].map(text => expect.stringContaining(text))), { timeout: 5_000 });
      await vi.waitFor(() => expect(conversation.working).toBe(true), { timeout: 15_000 });
      await vendor.finishTurn();
      expect(await conversation.outcome()).toEqual({ status: 'completed', reason: '' });
    } finally {
      await conversation.dispose();
    }
  });
});
