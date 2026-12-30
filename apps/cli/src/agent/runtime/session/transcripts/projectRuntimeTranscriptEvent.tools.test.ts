import { describe, expect, it, vi } from 'vitest';

import {
  AgentSessionRuntimeEventV1Schema,
  type AgentSessionRuntimeEventV1,
} from '@happier-dev/protocol';

import { createKeyedStreamedTranscriptBridge } from '@/api/session/createKeyedStreamedTranscriptBridge';
import { NormalizedToolTurnChangeTracker } from '@/agent/tools/diff/normalizedToolTurnChangeTracker';
import { createAcpToolIdentity } from '@/agent/acp/toolCalls';
import { normalizeToolCallV2 } from '@/agent/tools/normalization';
import type { EphemeralSendOutcome } from '@/api/session/client/transcript/ephemeralSendOutcome';
import { buildAcpAgentMessageEnvelope } from '@/api/session/acpMessageEnvelope';
import { TranscriptRawAgentRecordV1Schema } from '@happier-dev/protocol/sessions/messages/transcriptRawRecordV1';
import {
  createRuntimeTranscriptProjector,
  useSessionScopedRuntimeToolIds,
  type RuntimeTranscriptProjectionSession,
} from '@happier-dev/agent-session-host/projectRuntimeTranscriptEvent';

let nextRuntimeEventSequence = 0;

function canonicalRuntimeEvent(input: Readonly<Record<string, unknown>>): AgentSessionRuntimeEventV1 {
  return AgentSessionRuntimeEventV1Schema.parse({
    sequence: ++nextRuntimeEventSequence,
    ...input,
  });
}

function toolIdentity(params: Readonly<{
  toolCallId: string;
  sidechainId?: string | null;
}>): ReturnType<typeof createAcpToolIdentity> {
  return createAcpToolIdentity({
    sessionId: 'session-1',
    turnId: 'turn-1',
    sidechainId: params.sidechainId ?? null,
    toolCallId: params.toolCallId,
  });
}

function createRuntimeToolProjectionFixture(
  ephemeralOutcomes: EphemeralSendOutcome[] = [{ accepted: true, epoch: 1 }],
) {
  const durableWrites: Array<Readonly<{
    localId: string;
    body: Record<string, unknown>;
  }>> = [];
  const durableRows = new Map<string, Record<string, unknown>>();
  const sendOrder: string[] = [];
  const sendAgentMessageEphemeral = vi.fn(async (
    _provider: string,
    body: Record<string, unknown>,
    opts: { localId: string },
  ) => {
    sendOrder.push(`ephemeral:${opts.localId}`);
    return ephemeralOutcomes.shift() ?? {
      accepted: false as const,
      epoch: 0,
      reason: 'transport_unavailable' as const,
    };
  });
  const enqueueAgentMessageCommitted = vi.fn(async (
    _provider: string,
    body: Record<string, unknown>,
    opts: { localId: string },
  ): Promise<Readonly<{ persisted: boolean; delivered: boolean }>> => {
    sendOrder.push(`durable:${opts.localId}`);
    durableWrites.push({ localId: opts.localId, body });
    durableRows.set(opts.localId, body);
    return { persisted: true as const, delivered: true as const };
  });
  const session = {
    sessionId: 'session-1',
    sendUserTextMessage: vi.fn(),
    sendAgentMessageCommitted: vi.fn(async () => undefined),
    sendAgentMessageEphemeral,
    getEphemeralStreamConnectionEpoch: vi.fn(() => 1),
    enqueueAgentMessageCommitted,
  };
  return {
    durableRows,
    durableWrites,
    sendOrder,
    runtimeMessageDeltaBridge: createKeyedStreamedTranscriptBridge({ provider: 'codex', createSessionForStream: () => session }),
    session,
  };
}

function mergedToolProgress(overrides: Record<string, unknown> = {}) {
  return {
    sessionId: 'session-1',
    turnId: 'turn-1',
    sidechainId: null,
    toolCallId: 'call-1',
    localId: 'acp-call-v1:bounded-call',
    resultLocalId: 'acp-result-v1:bounded-result',
    toolName: 'Read',
    title: 'Read README',
    kind: 'read',
    status: 'running',
    rawInput: { path: 'README.md' },
    locations: [{ path: 'README.md', line: 2 }],
    observedAtMs: 101,
    ...overrides,
  };
}

describe('projectRuntimeTranscriptEvent tool lifecycle', () => {
  it('settles only pending foreground tools and preserves the projection identity of late native results', async () => {
    const { createRuntimeTranscriptProjector } = await import('./projectRuntimeTranscriptEvent');
    const fixture = createRuntimeToolProjectionFixture();
    const projector = createRuntimeTranscriptProjector();
    const project = (event: Record<string, unknown>) => projector({
      session: fixture.session, provider: 'claude', runtimeMessageDeltaBridge: fixture.runtimeMessageDeltaBridge,
      event: canonicalRuntimeEvent({ sessionId: 'session-1', emittedAtMs: nextRuntimeEventSequence + 1, ...event }),
    });
    for (const scope of [{ turnId: 'turn-1' }, { turnId: 'other-turn' },
      { turnId: 'turn-1', sidechainId: 'child' }, {}]) {
      await project({ kind: 'tool-call', ...scope, toolCallId: 'pending-action', toolName: 'action_execute',
        input: { actionId: 'session.presentation.apply', input: { intent: { kind: 'viewer.open', source: 'computer' } } } });
    }
    await project({ kind: 'tool-call', turnId: 'turn-1', toolCallId: 'ordinary-task', toolName: 'task', input: {} });
    for (const isError of [false, true]) {
      await project({ kind: 'tool-call', turnId: 'turn-1', toolCallId: `settled-${isError}`, toolName: 'action_execute', input: {} });
      await project({ kind: 'tool-result', turnId: 'turn-1', toolCallId: `settled-${isError}`, output: { ok: !isError }, isError });
    }
    await project({ kind: 'turn-cancelled', turnId: 'turn-1', cause: 'user' });
    const resultId = toolIdentity({ toolCallId: 'pending-action' }).resultLocalId;
    expect([...fixture.durableRows.values()].filter(row => row.type === 'tool-result')).toEqual([
      expect.objectContaining({ callId: 'settled-false', output: { ok: true }, isError: false }),
      expect.objectContaining({ callId: 'settled-true', output: { ok: false }, isError: true }),
      expect.objectContaining({ callId: 'pending-action', id: resultId, isError: true,
        output: expect.objectContaining({ status: 'cancelled' }) }),
      expect.objectContaining({ callId: 'ordinary-task', isError: true, output: expect.objectContaining({ status: 'cancelled' }) }),
    ]);
    const resultsBeforeDuplicate = fixture.durableWrites.filter(write => write.body.type === 'tool-result');
    await project({ kind: 'turn-cancelled', turnId: 'turn-1', cause: 'user' });
    await project({ kind: 'turn-cancelled', turnId: 'empty-turn', cause: 'user' });
    expect(fixture.durableWrites.filter(write => write.body.type === 'tool-result')).toEqual(resultsBeforeDuplicate);
    await project({ kind: 'tool-result', turnId: 'turn-1', toolCallId: 'pending-action', output: { ok: true }, isError: false });
    expect(fixture.durableRows.get(resultId)).toMatchObject({ callId: 'pending-action', output: { ok: true }, isError: false });
    expect(fixture.durableWrites.filter(write => write.localId === resultId)).toHaveLength(2);
    for (const { body } of fixture.durableWrites) {
      const envelope = buildAcpAgentMessageEnvelope({ provider: 'claude', body });
      expect(TranscriptRawAgentRecordV1Schema.parse(envelope.content)).toMatchObject({ type: 'acp', data: body });
    }
  });

  it('retains the settlement obligation when durable result custody is refused', async () => {
    const { createRuntimeTranscriptProjector } = await import('./projectRuntimeTranscriptEvent');
    const fixture = createRuntimeToolProjectionFixture();
    const projector = createRuntimeTranscriptProjector();
    const project = (event: Record<string, unknown>) => projector({ session: fixture.session, provider: 'claude',
      runtimeMessageDeltaBridge: fixture.runtimeMessageDeltaBridge,
      event: canonicalRuntimeEvent({ sessionId: 'session-1', turnId: 'turn-1', emittedAtMs: 10, ...event }),
    });
    await project({ kind: 'tool-call', toolCallId: 'pending-action', toolName: 'action_execute', input: {} });
    const persist = fixture.session.enqueueAgentMessageCommitted.getMockImplementation()!;
    let refuseResult = true;
    fixture.session.enqueueAgentMessageCommitted.mockImplementation(async (...args) => {
      if (args[1].type === 'tool-result' && refuseResult) {
        refuseResult = false;
        return { persisted: false, delivered: false };
      }
      return await persist(...args);
    });
    await expect(project({ kind: 'turn-cancelled', cause: 'user' })).rejects.toMatchObject({
      code: 'runtime_transcript_required_admission_failed', reason: 'durable_custody_rejected', eventKind: 'tool-result',
    });
    await project({ kind: 'turn-cancelled', cause: 'user' });
    expect([...fixture.durableRows.values()].filter(row => row.type === 'tool-result')).toEqual([
      expect.objectContaining({ callId: 'pending-action', isError: true, output: expect.objectContaining({ status: 'cancelled' }) }),
    ]);
  });

  it.each(['turn-complete', 'turn-failed'] as const)('settles unanswered foreground calls, including a helper, on %s', async kind => {
    const { createRuntimeTranscriptProjector } = await import('./projectRuntimeTranscriptEvent');
    const fixture = createRuntimeToolProjectionFixture();
    const projector = createRuntimeTranscriptProjector();
    const project = (event: Record<string, unknown>) => projector({ session: fixture.session, provider: 'claude',
      runtimeMessageDeltaBridge: fixture.runtimeMessageDeltaBridge,
      event: canonicalRuntimeEvent({ sessionId: 'session-1', turnId: 'turn-1', emittedAtMs: 10, ...event }),
    });
    await project({ kind: 'tool-call', toolCallId: 'pending-action', toolName: 'action_execute', input: {} });
    await project({ kind: 'tool-call', toolCallId: 'foreground-task', toolName: 'Task', input: { prompt: 'Investigate' } });
    await project({ kind: 'tool-call', toolCallId: 'sidechain-helper', sidechainId: 'child', toolName: 'SubAgent', input: {} });
    await project({ kind, ...(kind === 'turn-failed' ? { diagnostic: { code: 'provider_failed', severity: 'error' } } : {}) });
    expect([...fixture.durableRows.values()].filter(row => row.type === 'tool-result')).toEqual([
      expect.objectContaining({ callId: 'pending-action', isError: true, output: expect.objectContaining({ status: 'failed' }) }),
      expect.objectContaining({ callId: 'foreground-task', isError: true, output: expect.objectContaining({ status: 'failed' }) }),
    ]);
  });

  // OpenCode publishes its background agents outside any turn, because they outlive it.
  it.each([{ turnId: 'turn-1' }, { turnId: undefined }])('lets the real result of a background agent revise the row its launch acknowledgement wrote: %j', async ({ turnId }) => {
    const { createRuntimeTranscriptProjector } = await import('./projectRuntimeTranscriptEvent');
    const fixture = createRuntimeToolProjectionFixture();
    const projector = createRuntimeTranscriptProjector();
    const project = (event: Record<string, unknown>) => projector({ session: fixture.session, provider: 'opencode',
      runtimeMessageDeltaBridge: fixture.runtimeMessageDeltaBridge,
      event: canonicalRuntimeEvent({ sessionId: 'session-1', ...(turnId ? { turnId } : {}), toolCallId: 'launch', ...event }),
    });
    await project({ kind: 'tool-call', emittedAtMs: 10, toolName: 'SubAgent', input: {} });
    await project({ kind: 'tool-result', emittedAtMs: 20, output: { status: 'async_launched', output: 'Working in the background' } });
    await project({ kind: 'tool-result', emittedAtMs: 30, isError: true, output: { status: 'failed', error: 'Model unavailable' } });
    // The Server takes a second write of one row as a revision only when it keeps the row's creation time.
    const results = fixture.session.enqueueAgentMessageCommitted.mock.calls.filter(([, body]) => body.type === 'tool-result');
    expect(results.map(([, , opts]) => opts)).toEqual([
      expect.objectContaining({ createdAt: 20, updatedAt: 20 }),
      expect.objectContaining({ createdAt: 20, updatedAt: 30 }),
    ]);
    expect([...fixture.durableRows.values()].filter(row => row.type === 'tool-result')).toEqual([
      expect.objectContaining({ callId: 'launch', isError: true, output: { status: 'failed', error: 'Model unavailable' } }),
    ]);
  });

  it('keeps one result row across helper launch acknowledgment, parent Stop, and native completion', async () => {
    const { createRuntimeTranscriptProjector } = await import('./projectRuntimeTranscriptEvent');
    const fixture = createRuntimeToolProjectionFixture();
    const projector = createRuntimeTranscriptProjector();
    const project = (event: Record<string, unknown>) => projector({
      session: fixture.session, provider: 'opencode', runtimeMessageDeltaBridge: fixture.runtimeMessageDeltaBridge,
      event: canonicalRuntimeEvent({ sessionId: 'session-1', turnId: 'turn-1', ...event }),
    });
    const results = () => [...fixture.durableRows.values()].filter(row => row.type === 'tool-result');

    await project({ kind: 'tool-call', emittedAtMs: 10, toolCallId: 'launch', toolName: 'SubAgent', input: {} });
    await project({ kind: 'tool-result', emittedAtMs: 20, toolCallId: 'launch', output: { status: 'async_launched' } });
    await project({ kind: 'turn-cancelled', emittedAtMs: 30, cause: 'user' });
    expect(results()).toEqual([expect.objectContaining({
      callId: 'launch', output: { status: 'unknown', code: 'native_helper_stop_unconfirmed' },
    })]);

    await project({ kind: 'tool-result', emittedAtMs: 40, toolCallId: 'launch', output: { status: 'completed', output: 'Native result' } });
    expect(results()).toEqual([expect.objectContaining({
      callId: 'launch', output: { status: 'completed', output: 'Native result' },
    })]);
  });

  it('keeps the creation time of a call whose name or input arrives later', async () => {
    const { createRuntimeTranscriptProjector } = await import('./projectRuntimeTranscriptEvent');
    const fixture = createRuntimeToolProjectionFixture();
    const projector = createRuntimeTranscriptProjector();
    const project = (event: Record<string, unknown>) => projector({ session: fixture.session, provider: 'copilot',
      runtimeMessageDeltaBridge: fixture.runtimeMessageDeltaBridge,
      event: canonicalRuntimeEvent({ sessionId: 'session-1', turnId: 'turn-1', kind: 'tool-call', toolCallId: 'refined', ...event }),
    });
    await project({ emittedAtMs: 10, toolName: 'Bash', input: {} });
    await project({ emittedAtMs: 20, toolName: 'Bash', input: { command: 'ls' } });
    expect(fixture.session.enqueueAgentMessageCommitted.mock.calls.map(([, , opts]) => opts)).toEqual([
      expect.objectContaining({ createdAt: 10, updatedAt: 10 }),
      expect.objectContaining({ createdAt: 10, updatedAt: 20 }),
    ]);
  });

  it.each([{}, { sidechainId: 'child-1' }, { sidechainId: 'child-1', turnId: 'old-turn', agentTurnId: 'native-child' }])(
    'retains session-scoped tools without flushing or changing the foreground turn: %j', async (scope) => {
      const { projectRuntimeTranscriptEvent } = await import('./projectRuntimeTranscriptEvent');
      const fixture = createRuntimeToolProjectionFixture();
      fixture.runtimeMessageDeltaBridge.appendAssistantDelta({ streamKey: 'foreground', sidechainId: null, foregroundTurnId: 'foreground', deltaText: 'Before ' });
      const tracker = new NormalizedToolTurnChangeTracker({ provider: 'codex' });
      tracker.beginTurn({ turnId: 'foreground', agentTurnId: 'native-foreground', sequence: 1 });
      const project = (event: Record<string, unknown>) => projectRuntimeTranscriptEvent({
        session: fixture.session, provider: 'codex', runtimeMessageDeltaBridge: fixture.runtimeMessageDeltaBridge,
        normalizedToolTurnChangeTracker: tracker, event: {
          sessionId: 'session-1', emittedAtMs: 10, sequence: ++nextRuntimeEventSequence, ...scope, ...event,
        },
      });
      await expect(project({ kind: 'tool-call', toolCallId: 'call-1', toolName: 'Write', input: { file_path: 'child.ts', content: 'child' } })).resolves.toEqual({ projected: true, kind: 'tool-call' });
      await expect(project({ kind: 'tool-result', toolCallId: 'call-1', output: {} })).resolves.toEqual({ projected: true, kind: 'tool-result' });
      await expect(project({ kind: 'file-edit', editId: 'edit-1', path: 'child.ts', oldContent: '', newContent: 'child' })).resolves.toEqual({ projected: true, kind: 'file-edit' });
      const identity = createAcpToolIdentity({ sessionId: 'session-1', turnId: 'turnId' in scope ? scope.turnId ?? null : null,
        sidechainId: 'sidechainId' in scope ? scope.sidechainId ?? null : null, toolCallId: 'call-1' });
      expect(fixture.durableRows.get(identity.callLocalId)).toMatchObject({ type: 'tool-call', callId: 'call-1', ...('sidechainId' in scope ? { sidechainId: scope.sidechainId } : {}) });
      expect(fixture.durableRows.get(identity.resultLocalId)).toMatchObject({ type: 'tool-result', callId: 'call-1' });
      fixture.runtimeMessageDeltaBridge.appendAssistantDelta({ streamKey: 'foreground', sidechainId: null, foregroundTurnId: 'foreground', deltaText: 'after' });
      await fixture.runtimeMessageDeltaBridge.flushAll({ reason: 'turn-end' });
      expect([...fixture.durableRows.values()].filter(row => row.type === 'message')).toEqual([{ type: 'message', message: 'Before after' }]);
      expect(tracker.hasToolActivity).toBe(false);
      expect(tracker.completeTurn({ sessionId: 'session-1', turnId: 'foreground', agentTurnId: 'native-foreground', sequence: 20, status: 'completed' })).toMatchObject({
        turnId: 'foreground',
        files: [],
      });
    },
  );

  it('keeps foreground change attribution when a child reports its own native turn', async () => {
    const { projectRuntimeTranscriptEvent } = await import('./projectRuntimeTranscriptEvent');
    const fixture = createRuntimeToolProjectionFixture();
    const tracker = new NormalizedToolTurnChangeTracker({ provider: 'codex' });
    tracker.beginTurn({ turnId: 'foreground', agentTurnId: 'native-foreground', sequence: 1 });
    await projectRuntimeTranscriptEvent({
      session: fixture.session, provider: 'codex', normalizedToolTurnChangeTracker: tracker,
      event: canonicalRuntimeEvent({ sessionId: 'session-1', emittedAtMs: 1, kind: 'tool-call',
        turnId: 'origin', agentTurnId: 'native-child', sidechainId: 'child-1', toolCallId: 'child-call', toolName: 'Read', input: {} }),
    });
    tracker.observeFileEdit({ editId: 'foreground-edit', filePath: 'foreground.ts', oldContent: '', newContent: 'foreground' });
    expect(tracker.completeTurn({ sessionId: 'session-1', turnId: 'foreground', sequence: 20, status: 'completed' })).toMatchObject({
      turnId: 'foreground', files: [{ filePath: 'foreground.ts', agentTurnId: 'native-foreground' }],
    });
  });

  it('keeps child deltas separate and open across foreground cancellation', async () => {
    vi.useFakeTimers();
    try {
      const { projectRuntimeTranscriptEvent } = await import('./projectRuntimeTranscriptEvent');
      const fixture = createRuntimeToolProjectionFixture();
      const bridge = createKeyedStreamedTranscriptBridge({ provider: 'codex', initialCheckpointDelayMs: 60_000,
        createSessionForStream: () => fixture.session });
      const project = (event: Record<string, unknown>) => projectRuntimeTranscriptEvent({
        session: fixture.session, provider: 'codex', runtimeMessageDeltaBridge: bridge,
        event: { sessionId: 'session-1', emittedAtMs: 1, sequence: ++nextRuntimeEventSequence, ...event },
      });
      await project({ kind: 'message-delta', turnId: 'turn-1', channel: 'assistant', text: 'Foreground' });
      await project({ kind: 'message-delta', turnId: 'turn-1', sidechainId: 'child-1', channel: 'assistant', text: 'Before ' });
      await project({ kind: 'turn-cancelled', turnId: 'turn-1', cause: 'user' });
      expect([...fixture.durableRows.values()].filter((body) => body.type === 'message')).toEqual([
        { type: 'message', message: 'Foreground' },
      ]);
      await project({ kind: 'message-delta', turnId: 'turn-1', sidechainId: 'child-1', channel: 'assistant', text: 'after' });
      await bridge.flushAll({ reason: 'turn-end' });
      expect([...fixture.durableRows.values()].filter((body) => body.type === 'message')).toEqual([
        { type: 'message', message: 'Foreground' },
        { type: 'message', message: 'Before after', sidechainId: 'child-1' },
      ]);
    } finally { vi.useRealTimers(); }
  });

  it('commits unnamed drafts for the child whose launch settles while other drafts stay open', async () => {
    vi.useFakeTimers();
    try {
      const { projectRuntimeTranscriptEvent } = await import('./projectRuntimeTranscriptEvent');
      const fixture = createRuntimeToolProjectionFixture();
      const bridge = createKeyedStreamedTranscriptBridge({ provider: 'qwen', initialCheckpointDelayMs: 60_000,
        createSessionForStream: () => fixture.session });
      const project = (event: Record<string, unknown>) => projectRuntimeTranscriptEvent({
        session: fixture.session, provider: 'qwen', runtimeMessageDeltaBridge: bridge,
        event: canonicalRuntimeEvent({ sessionId: 'session-1', turnId: 'turn-1', emittedAtMs: 1, ...event }),
      });
      const addText = (text: string, sidechainId?: string) => project({
        kind: 'message-delta', channel: 'assistant', text, ...(sidechainId ? { sidechainId } : {}),
      });
      await addText('Parent');
      await addText('Child', 'child-1');
      await addText('Sibling', 'child-2');
      await project({ kind: 'tool-result', toolCallId: 'launch-1', output: { sidechainId: 'child-1' } });
      expect([...fixture.durableRows.values()].filter(body => body.type === 'message')).toEqual([
        { type: 'message', message: 'Child', sidechainId: 'child-1' },
      ]);
    } finally { vi.useRealTimers(); }
  });

  it('retires only the matching child stream after authoritative text commits durably', async () => {
    vi.useFakeTimers();
    try {
      const { projectRuntimeTranscriptEvent } = await import('./projectRuntimeTranscriptEvent');
      const fixture = createRuntimeToolProjectionFixture();
      const bridge = createKeyedStreamedTranscriptBridge({ provider: 'codex', initialCheckpointDelayMs: 60_000,
        createSessionForStream: () => fixture.session });
      const project = (event: Record<string, unknown>) => projectRuntimeTranscriptEvent({
        session: fixture.session, provider: 'codex', runtimeMessageDeltaBridge: bridge,
        event: { sessionId: 'session-1', sidechainId: 'child-1', emittedAtMs: 1, sequence: ++nextRuntimeEventSequence, ...event },
      });
      await project({ kind: 'message-delta', messageId: 'child-message-1', channel: 'assistant', text: 'Partial' });
      await project({ kind: 'message-delta', messageId: 'child-message-2', channel: 'assistant', text: 'Sibling' });
      await project({ kind: 'transcript-message-committed', messageId: 'child-message-1', role: 'assistant', text: 'Authoritative full text' });
      await bridge.flushAll({ reason: 'turn-end' });
      expect(fixture.durableRows.get('child-message-1')).toEqual({ type: 'message', message: 'Authoritative full text', sidechainId: 'child-1' });
      expect(fixture.durableRows.get('child-message-2')).toEqual({ type: 'message', message: 'Sibling', sidechainId: 'child-1' });
    } finally { vi.useRealTimers(); }
  });

  it.each([undefined, null, ''])(
    'keeps the snapshot title authoritative over user metadata when it is %s',
    async (title) => {
      const { projectRuntimeTranscriptEvent } = await import('./projectRuntimeTranscriptEvent');
      const fixture = createRuntimeToolProjectionFixture();
      const rawInput = {
        toolName: 'Bash',
        params: { command: 'echo user-owned-data' },
        _acp: { title: 'DeferExecuteTool' },
      };

      const progress: Record<string, unknown> = mergedToolProgress({
        toolName: 'other', kind: 'other', title, rawInput,
      });
      if (title === undefined) delete progress.title;
      await projectRuntimeTranscriptEvent({
        session: fixture.session,
        provider: 'codebuddy',
        event: canonicalRuntimeEvent({
          kind: 'tool-progress',
          sessionId: 'session-1',
          emittedAtMs: 101,
          turnId: 'turn-1',
          toolCallId: 'call-1',
          progress,
        }),
      });
      const body = fixture.session.sendAgentMessageEphemeral.mock.calls[0]?.[1];
      if (!body) throw new Error('expected projected tool call');
      const normalized = normalizeToolCallV2({
        source: { protocol: 'acp', agent: { pluginId: 'happier.agent.codebuddy', localId: 'codebuddy' } },
        toolName: String(body.name),
        rawInput: body.input,
      });

      expect(normalized.canonicalToolName).toBe('other');
      expect(normalized.input).toMatchObject({
        toolName: 'Bash',
        params: rawInput.params,
        _acp: { kind: 'other', title: null, rawInput },
      });
    },
  );

  it('projects a fully merged tool-progress snapshot ephemerally without a durable write', async () => {
    const { projectRuntimeTranscriptEvent } = await import('./projectRuntimeTranscriptEvent');
    const fixture = createRuntimeToolProjectionFixture();

    await expect(projectRuntimeTranscriptEvent({
      session: fixture.session,
      provider: 'cursor',
      runtimeMessageDeltaBridge: fixture.runtimeMessageDeltaBridge,
      event: canonicalRuntimeEvent({
        kind: 'tool-progress',
        sessionId: 'session-1',
        emittedAtMs: 101,
        turnId: 'turn-1',
        sidechainId: 'sidechain-1',
        toolCallId: 'call-1',
        progress: mergedToolProgress({ sidechainId: 'sidechain-1' }),
      }),
    })).resolves.toEqual({ projected: true, kind: 'tool-progress' });

    expect(fixture.session.sendAgentMessageEphemeral).toHaveBeenCalledWith(
      'cursor',
      {
        type: 'tool-call',
        callId: 'call-1',
        name: 'Read',
        input: {
          path: 'README.md',
          locations: [{ path: 'README.md', line: 2 }],
          _acp: {
            title: 'Read README',
            kind: 'read',
            status: 'running',
            rawInput: { path: 'README.md' },
            locations: [{ path: 'README.md', line: 2 }],
            content: null,
          },
        },
        id: toolIdentity({ toolCallId: 'call-1', sidechainId: 'sidechain-1' }).callLocalId,
        sidechainId: 'sidechain-1',
      },
      {
        localId: toolIdentity({ toolCallId: 'call-1', sidechainId: 'sidechain-1' }).callLocalId,
        createdAt: 101,
        updatedAt: 101,
        meta: {
          source: 'runtime',
          runtimeEventKind: 'tool-progress',
          runtimeTurnId: 'turn-1',
          runtimeToolSnapshotV1: { v: 1, mode: 'full' },
        },
      },
    );
    expect(fixture.session.enqueueAgentMessageCommitted).not.toHaveBeenCalled();
  });

  it('reports locally rejected progress and retries only when the next full progress snapshot arrives', async () => {
    const { projectRuntimeTranscriptEvent } = await import('./projectRuntimeTranscriptEvent');
    const fixture = createRuntimeToolProjectionFixture([
      { accepted: false, epoch: 1, reason: 'disconnected' },
      { accepted: true, epoch: 2 },
    ]);
    const firstEvent = {
      kind: 'tool-progress',
      sessionId: 'session-1',
      emittedAtMs: 101,
      turnId: 'turn-1',
      toolCallId: 'call-1',
      progress: mergedToolProgress(),
    };

    await expect(projectRuntimeTranscriptEvent({
      session: fixture.session,
      provider: 'cursor',
      event: canonicalRuntimeEvent(firstEvent),
    })).resolves.toEqual({ projected: false, reason: 'ephemeral_not_accepted' });
    expect(fixture.session.sendAgentMessageEphemeral).toHaveBeenCalledTimes(1);

    await expect(projectRuntimeTranscriptEvent({
      session: fixture.session,
      provider: 'cursor',
      event: canonicalRuntimeEvent({
        ...firstEvent,
        emittedAtMs: 102,
        progress: mergedToolProgress({ title: 'Read enriched README', observedAtMs: 102 }),
      }),
    })).resolves.toEqual({ projected: true, kind: 'tool-progress' });
    expect(fixture.session.sendAgentMessageEphemeral).toHaveBeenCalledTimes(2);
    expect(fixture.session.enqueueAgentMessageCommitted).not.toHaveBeenCalled();
  });

  it('does not silently swallow a transcript port that violates the outcome contract by rejecting', async () => {
    const { projectRuntimeTranscriptEvent } = await import('./projectRuntimeTranscriptEvent');
    const fixture = createRuntimeToolProjectionFixture();
    fixture.session.sendAgentMessageEphemeral.mockImplementationOnce(async () => {
      throw new Error('unexpected transcript port rejection');
    });

    await expect(projectRuntimeTranscriptEvent({
      session: fixture.session,
      provider: 'cursor',
      event: canonicalRuntimeEvent({
        kind: 'tool-progress',
        sessionId: 'session-1',
        emittedAtMs: 101,
        turnId: 'turn-1',
        toolCallId: 'call-1',
        progress: mergedToolProgress(),
      }),
    })).rejects.toThrow('unexpected transcript port rejection');
  });

  it('rejects a stable tool fact when the durable queue returns no custody', async () => {
    const { projectRuntimeTranscriptEvent } = await import('./projectRuntimeTranscriptEvent');
    const fixture = createRuntimeToolProjectionFixture();
    fixture.session.enqueueAgentMessageCommitted.mockResolvedValueOnce({
      persisted: false,
      delivered: false,
    });

    await expect(projectRuntimeTranscriptEvent({
      session: fixture.session,
      provider: 'cursor',
      event: canonicalRuntimeEvent({
        kind: 'tool-result',
        sessionId: 'session-1',
        emittedAtMs: 103,
        turnId: 'turn-1',
        toolCallId: 'call-1',
        output: { text: 'required tool result' },
      }),
    })).rejects.toMatchObject({
      code: 'runtime_transcript_required_admission_failed',
      reason: 'durable_custody_rejected',
      eventKind: 'tool-result',
    });
  });

  it('promotes progress to a durable call before its distinct result using emitted bounded identities', async () => {
    const { projectRuntimeTranscriptEvent } = await import('./projectRuntimeTranscriptEvent');
    const fixture = createRuntimeToolProjectionFixture([
      { accepted: true, epoch: 1 },
      { accepted: true, epoch: 1 },
    ]);
    const hostileId = 'vendor-call\nnext\0byte';
    const identity = toolIdentity({ toolCallId: hostileId });
    const callLocalId = identity.callLocalId;
    const resultLocalId = identity.resultLocalId;

    for (const [emittedAtMs, title] of [[101, 'Sparse'], [102, 'Enriched']] as const) {
      await projectRuntimeTranscriptEvent({
        session: fixture.session,
        provider: 'cursor',
        runtimeMessageDeltaBridge: fixture.runtimeMessageDeltaBridge,
        event: canonicalRuntimeEvent({
          kind: 'tool-progress',
          sessionId: 'session-1',
          emittedAtMs,
          turnId: 'turn-1',
          toolCallId: hostileId,
          progress: mergedToolProgress({
            toolCallId: hostileId,
            title,
            observedAtMs: emittedAtMs,
          }),
        }),
      });
    }
    await projectRuntimeTranscriptEvent({
      session: fixture.session,
      provider: 'cursor',
      runtimeMessageDeltaBridge: fixture.runtimeMessageDeltaBridge,
      event: canonicalRuntimeEvent({
        kind: 'tool-call',
        sessionId: 'session-1',
        emittedAtMs: 103,
        turnId: 'turn-1',
        toolCallId: hostileId,
        toolName: 'Read',
        input: { path: 'README.md' },
      }),
    });
    await projectRuntimeTranscriptEvent({
      session: fixture.session,
      provider: 'cursor',
      event: canonicalRuntimeEvent({
        kind: 'tool-result',
        sessionId: 'session-1',
        emittedAtMs: 104,
        turnId: 'turn-1',
        toolCallId: hostileId,
        output: { text: 'done' },
      }),
    });

    expect(fixture.sendOrder).toEqual([
      `ephemeral:${callLocalId}`,
      `ephemeral:${callLocalId}`,
      `durable:${callLocalId}`,
      `durable:${resultLocalId}`,
    ]);
    expect(fixture.durableWrites).toHaveLength(2);
    expect(fixture.durableWrites[0]).toMatchObject({
      localId: callLocalId,
      body: { type: 'tool-call', callId: hostileId, id: callLocalId },
    });
    expect(fixture.durableWrites[1]).toMatchObject({
      localId: resultLocalId,
      body: { type: 'tool-result', callId: hostileId, id: resultLocalId },
    });
    expect(callLocalId).not.toContain(hostileId);
    expect(resultLocalId).not.toContain(hostileId);
  });

  it('keeps a result-less Create Plan terminal durable while progress remains reload-ephemeral only', async () => {
    const { projectRuntimeTranscriptEvent } = await import('./projectRuntimeTranscriptEvent');
    const fixture = createRuntimeToolProjectionFixture();
    const progress = mergedToolProgress({ toolName: 'createPlan', kind: 'other', title: 'Create Plan' });
    const planCallLocalId = toolIdentity({ toolCallId: 'plan-call' }).callLocalId;

    await projectRuntimeTranscriptEvent({
      session: fixture.session,
      provider: 'cursor',
      event: canonicalRuntimeEvent({
        kind: 'tool-progress',
        sessionId: 'session-1',
        emittedAtMs: 101,
        turnId: 'turn-1',
        toolCallId: 'plan-call',
        progress: { ...progress, toolCallId: 'plan-call', localId: 'acp-call-v1:plan' },
      }),
    });
    await projectRuntimeTranscriptEvent({
      session: fixture.session,
      provider: 'cursor',
      runtimeMessageDeltaBridge: fixture.runtimeMessageDeltaBridge,
      event: canonicalRuntimeEvent({
        kind: 'tool-call',
        sessionId: 'session-1',
        emittedAtMs: 102,
        turnId: 'turn-1',
        toolCallId: 'plan-call',
        toolName: 'createPlan',
        input: {},
      }),
    });
    await projectRuntimeTranscriptEvent({
      session: fixture.session,
      provider: 'cursor',
      runtimeMessageDeltaBridge: fixture.runtimeMessageDeltaBridge,
      event: canonicalRuntimeEvent({
        kind: 'turn-complete',
        sessionId: 'session-1',
        emittedAtMs: 103,
        turnId: 'turn-1',
      }),
    });

    expect(fixture.session.sendAgentMessageEphemeral).toHaveBeenCalledTimes(1);
    expect(fixture.durableRows.size).toBe(1);
    expect(fixture.durableRows.get(planCallLocalId)).toMatchObject({
      type: 'tool-call',
      callId: 'plan-call',
    });
    expect([...fixture.durableRows.values()].some((body) => body.type === 'tool-result')).toBe(false);
  });

  it('derives bounded deterministic call and result identities from canonical tool events', async () => {
    const { projectRuntimeTranscriptEvent } = await import('./projectRuntimeTranscriptEvent');
    const fixture = createRuntimeToolProjectionFixture();
    const hostileId = 'generic \ncall\0id';

    await projectRuntimeTranscriptEvent({
      session: fixture.session,
      provider: 'claude',
      runtimeMessageDeltaBridge: fixture.runtimeMessageDeltaBridge,
      event: canonicalRuntimeEvent({
        kind: 'tool-call',
        sessionId: 'session-1',
        emittedAtMs: 101,
        turnId: 'turn-1',
        toolCallId: hostileId,
        toolName: 'Read',
        input: { path: 'README.md' },
      }),
    });
    await projectRuntimeTranscriptEvent({
      session: fixture.session,
      provider: 'claude',
      event: canonicalRuntimeEvent({
        kind: 'tool-result',
        sessionId: 'session-1',
        emittedAtMs: 102,
        turnId: 'turn-1',
        toolCallId: hostileId,
        output: 'done',
      }),
    });

    const [call, result] = fixture.durableWrites;
    expect(call?.localId).toMatch(/^acp-call-v1:/);
    expect(result?.localId).toMatch(/^acp-result-v1:/);
    expect(call?.localId).not.toBe(result?.localId);
    expect(call?.localId).not.toContain(hostileId);
    expect(result?.localId).not.toContain(hostileId);
    expect(call?.body.id).toBe(call?.localId);
    expect(result?.body.id).toBe(result?.localId);
  });

  it('keeps canonical tool revisions at stable durable localIds', async () => {
    const { projectRuntimeTranscriptEvent } = await import('./projectRuntimeTranscriptEvent');
    const fixture = createRuntimeToolProjectionFixture();
    const identity = toolIdentity({ toolCallId: 'call-1' });
    const callLocalId = identity.callLocalId;
    const resultLocalId = identity.resultLocalId;

    const projectCall = async (input: Record<string, unknown>, emittedAtMs: number) => projectRuntimeTranscriptEvent({
      session: fixture.session,
      provider: 'cursor',
      runtimeMessageDeltaBridge: fixture.runtimeMessageDeltaBridge,
      event: canonicalRuntimeEvent({
        kind: 'tool-call',
        sessionId: 'session-1',
        emittedAtMs,
        turnId: 'turn-1',
        toolCallId: 'call-1',
        toolName: 'Read',
        input,
      }),
    });
    const projectResult = async (output: unknown, isError: boolean, emittedAtMs: number) => projectRuntimeTranscriptEvent({
      session: fixture.session,
      provider: 'cursor',
      event: canonicalRuntimeEvent({
        kind: 'tool-result',
        sessionId: 'session-1',
        emittedAtMs,
        turnId: 'turn-1',
        toolCallId: 'call-1',
        output,
        isError,
      }),
    });

    await projectCall({ path: 'README.md', revision: 'initial' }, 101);
    await projectResult({ text: 'partial' }, false, 102);
    await projectCall({ path: 'README.md', revision: 'later' }, 103);
    await projectResult({ text: 'final', exitCode: 1 }, true, 104);

    expect(fixture.sendOrder).toEqual([
      `durable:${callLocalId}`,
      `durable:${resultLocalId}`,
      `durable:${callLocalId}`,
      `durable:${resultLocalId}`,
    ]);
    expect(fixture.durableRows.size).toBe(2);
    expect(fixture.durableRows.get(callLocalId)).toMatchObject({
      type: 'tool-call',
      id: callLocalId,
      input: { path: 'README.md', revision: 'later' },
    });
    expect(fixture.durableRows.get(resultLocalId)).toMatchObject({
      type: 'tool-result',
      id: resultLocalId,
      output: { text: 'final', exitCode: 1 },
      isError: true,
    });
    expect(fixture.session.sendAgentMessageEphemeral).not.toHaveBeenCalled();
  });

  it('uses one call identity across ephemeral promotion so a durable boundary can replace the live card', async () => {
    const { projectRuntimeTranscriptEvent } = await import('./projectRuntimeTranscriptEvent');
    const fixture = createRuntimeToolProjectionFixture();
    const localId = toolIdentity({ toolCallId: 'call-1' }).callLocalId;

    await projectRuntimeTranscriptEvent({
      session: fixture.session,
      provider: 'cursor',
      event: canonicalRuntimeEvent({
        kind: 'tool-progress',
        sessionId: 'session-1',
        emittedAtMs: 101,
        turnId: 'turn-1',
        toolCallId: 'call-1',
        progress: mergedToolProgress({ localId }),
      }),
    });
    await projectRuntimeTranscriptEvent({
      session: fixture.session,
      provider: 'cursor',
      runtimeMessageDeltaBridge: fixture.runtimeMessageDeltaBridge,
      event: canonicalRuntimeEvent({
        kind: 'tool-call',
        sessionId: 'session-1',
        emittedAtMs: 102,
        turnId: 'turn-1',
        toolCallId: 'call-1',
        toolName: 'Read',
        input: { path: 'README.md' },
      }),
    });

    const ephemeralBody = fixture.session.sendAgentMessageEphemeral.mock.calls[0]?.[1];
    const durableBody = fixture.durableRows.get(localId);
    expect(ephemeralBody).toMatchObject({ type: 'tool-call', callId: 'call-1', id: localId });
    expect(durableBody).toMatchObject({ type: 'tool-call', callId: 'call-1', id: localId });
    expect(fixture.durableRows.size).toBe(1);
  });

  it.each([
    { rawInput: {}, expectedArgs: {} },
    { rawInput: { locations: [] }, expectedArgs: { locations: [] } },
  ])('keeps only the MCP server arguments in a live tool row ($rawInput)', async ({ rawInput, expectedArgs }) => {
    const { projectRuntimeTranscriptEvent } = await import('./projectRuntimeTranscriptEvent');
    const fixture = createRuntimeToolProjectionFixture();
    await projectRuntimeTranscriptEvent({
      session: fixture.session,
      provider: 'pi',
      event: canonicalRuntimeEvent({
        kind: 'tool-progress',
        sessionId: 'session-1',
        emittedAtMs: 101,
        turnId: 'turn-1',
        toolCallId: 'call-1',
        progress: {
          toolName: 'mcp__walk18__show_card',
          rawInput,
          content: [{ type: 'text', text: 'Creating the card' }],
        },
      }),
    });

    const body = fixture.session.sendAgentMessageEphemeral.mock.calls[0]?.[1];
    if (!body) throw new Error('expected projected tool call');
    const input = Object.fromEntries(Object.entries(body.input as Record<string, unknown>)
      .filter(([name]) => !name.startsWith('_')));
    expect(input).toEqual(expectedArgs);
  });

  it('encodes cleared canonical progress metadata without retaining stale fields', async () => {
    const { projectRuntimeTranscriptEvent } = await import('./projectRuntimeTranscriptEvent');
    const fixture = createRuntimeToolProjectionFixture();
    const localId = toolIdentity({ toolCallId: 'call-1' }).callLocalId;

    await projectRuntimeTranscriptEvent({
      session: fixture.session,
      provider: 'cursor',
      event: canonicalRuntimeEvent({
        kind: 'tool-progress',
        sessionId: 'session-1',
        emittedAtMs: 101,
        turnId: 'turn-1',
        toolCallId: 'call-1',
        progress: mergedToolProgress({ localId }),
      }),
    });
    const {
      title: _title,
      kind: _kind,
      locations: _locations,
      ...clearedProgress
    } = mergedToolProgress({ localId, status: 'completed', observedAtMs: 102 });
    await projectRuntimeTranscriptEvent({
      session: fixture.session,
      provider: 'cursor',
      event: canonicalRuntimeEvent({
        kind: 'tool-progress',
        sessionId: 'session-1',
        emittedAtMs: 102,
        turnId: 'turn-1',
        toolCallId: 'call-1',
        progress: clearedProgress,
      }),
    });

    const ephemeralBody = fixture.session.sendAgentMessageEphemeral.mock.calls[1]?.[1];
    expect(ephemeralBody).toMatchObject({
      type: 'tool-call',
      id: localId,
      input: {
        _acp: {
          title: null,
          kind: null,
          locations: null,
        },
      },
    });
  });

  it.each([false, true])('settles a restored call once with its own result (session-scoped tool ids=%s)', async (sessionScoped) => {
    const results: unknown[] = [];
    const session: RuntimeTranscriptProjectionSession = {
      sessionId: 'session-1',
      async enqueueAgentMessageCommitted(_provider, body) {
        if (body.type === 'tool-result') results.push(body);
        return { persisted: true, delivered: true };
      },
    };
    if (sessionScoped) useSessionScopedRuntimeToolIds(session);
    const project = createRuntimeTranscriptProjector();
    project.restoreForegroundToolCall(session, {
      turnId: 'turn-1', toolCallId: 'call-1', toolName: 'Bash', createdAtMs: 1,
    });
    for (const event of [
      { kind: 'tool-result', toolCallId: 'call-1', output: { stdout: 'done' }, isError: false, emittedAtMs: 2 },
      { kind: 'turn-complete', emittedAtMs: 3 },
    ]) {
      await project({
        session, provider: 'cursor',
        event: canonicalRuntimeEvent({ sessionId: 'session-1', turnId: 'turn-1', ...event }),
      });
    }
    expect(results).toEqual([expect.objectContaining({ callId: 'call-1', output: expect.objectContaining({ stdout: 'done' }) })]);
  });
});
