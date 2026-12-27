import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { captureStdoutJsonOutput } from '@/testkit/logger/captureOutput';
import { configuration } from '@/configuration';
import { createSocketTransportAdapter } from '@happier-dev/sync-client';
import { SESSION_MESSAGE_USER_ATTENTION_IMPACT } from '@happier-dev/protocol/sessions/messages/transcriptRawRecordV1';
import { createDeferred } from '@/testkit/async/deferred';
import axios from 'axios';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';

let observationSocket: EventEmitter;
vi.mock('@/api/session/sockets', () => ({
  createSessionScopedSocketConnection: () => {
    const socket = Object.assign(new EventEmitter(), {
      connected: false, connect: () => {}, disconnect: () => {}, close: () => {},
    });
    observationSocket = socket;
    return { socket, transport: createSocketTransportAdapter(socket) };
  },
}));

import { waitForSessionInputResult } from './sendSessionMessage';
import { projectSessionMessageReplyOutcome } from './sessionMessageReply';

const sessionId = 'c' + 'a'.repeat(24);
const session = { serverId: 'result-home', sessionId };
const inputMessageRef = { kind: 'session', session, messageId: 'input-row' } as const;
const resultMessageRef = (row: number) => ({ kind: 'session', session, messageId: `row-${row}` } as const);

describe('waitForSessionInputResult', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function rawLifecycle(type: string) {
    return {
      role: 'agent',
      content: {
        type: 'acp',
        data: { type, id: 'turn-1' },
      },
    };
  }

  function rawAssistantText(text: string) {
    return {
      role: 'agent',
      content: {
        type: 'acp',
        agentId: 'codex',
        data: { type: 'text', text },
      },
    };
  }

  function rawTurnUsage(params: Readonly<{
    input: number;
    output: number;
    reportedUsd: number;
    scope?: 'turn_delta' | 'session_cumulative';
  }>) {
    return {
      role: 'agent',
      content: {
        type: 'acp',
        agentId: 'codex',
        data: {
          type: 'token_count',
          scope: params.scope ?? 'turn_delta',
          source: 'provider_result',
          tokens: {
            input: params.input,
            output: params.output,
          },
          cost: {
            reportedUsd: params.reportedUsd,
            estimatedUsd: 0,
            currency: 'USD',
            costSource: 'provider_reported',
          },
        },
      },
    };
  }

  function rawClaudeOutput(params: Readonly<{
    content: readonly unknown[];
    stopReason?: string;
  }>) {
    return {
      role: 'agent',
      content: {
        type: 'output',
        data: {
          type: 'assistant',
          message: {
            role: 'assistant',
            content: params.content,
            ...(params.stopReason ? { stop_reason: params.stopReason } : {}),
          },
        },
      },
    };
  }

  async function arrange(params: Readonly<{
    rowsAfterInput: () => readonly unknown[];
    beforeReadInput?: () => Promise<void>;
  }>) {
    const inputRow = {
      id: 'input-row',
      localId: 'automation:run:run-1',
      seq: 7,
      createdAt: 100,
      updatedAt: 100,
      content: {
        t: 'plain' as const,
        v: { role: 'user', content: { type: 'text', text: 'Please respond' } },
      },
    };
    const rows = () => [
      inputRow,
      ...params.rowsAfterInput().map((value, index) => ({
        id: `row-${index + 1}`,
        localId: null,
        seq: 8 + index,
        createdAt: 101 + index,
        updatedAt: 101 + index,
        content: { t: 'plain' as const, v: value },
      })),
    ];
    // Only HTTP and Socket.IO are substituted; resolution, crypto admission,
    // transcript parsing, exact result selection and references stay real.
    const httpGet = vi.spyOn(axios, 'get').mockImplementation(async url => {
      if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
        mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
        recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' },
      } };
      if (url.endsWith(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session:
        createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain', active: true, metadata: '{}' }) } };
      if (url.includes('/messages/by-local-id/')) {
        await params.beforeReadInput?.();
        return { status: 200, data: { message: inputRow } };
      }
      // These retained inputs predate the Turn ledger. A current empty ledger
      // would authoritatively mean that this input has not begun a turn yet.
      if (new URL(url).pathname.endsWith('/turns')) return { status: 404, data: { error: 'Not found' } };
      if (url.includes('/messages?')) {
        const query = new URL(url).searchParams;
        if (query.get('scope') !== 'main') return { status: 400, data: {} };
        const messageId = query.get('messageId');
        return { status: 200, data: { hasMore: false,
          messages: messageId === null ? rows() : rows().filter(row => row.id === messageId) } };
      }
      throw new Error(`Unexpected result HTTP read: ${url}`);
    });
    const httpPost = vi.spyOn(axios, 'post').mockRejectedValue(new Error('Result observation cannot dispatch input'));

    const wait = (timeoutMs = 1_000) =>
      waitForSessionInputResult({
        credentials: {
          token: 'token',
          encryption: null,
        },
        serverId: session.serverId,
        idOrPrefix: sessionId,
        localId: inputRow.localId,
        timeoutMs,
      });
    const waitWithObservation = (
      observation:
        | Readonly<{ kind: 'no_deadline' }>
        | Readonly<{ kind: 'absolute_deadline'; deadlineMs: number }>,
      signal?: AbortSignal,
    ) => waitForSessionInputResult({
      credentials: {
        token: 'token',
        encryption: null,
      },
      serverId: session.serverId,
      idOrPrefix: sessionId,
      localId: inputRow.localId,
      observation,
      ...(signal ? { signal } : {}),
    });

    return {
      wait,
      waitWithObservation,
      inputRow,
      httpGet,
      httpPost,
    };
  }

  it('observes without an authored deadline instead of normalizing omission to one millisecond', async () => {
    let releaseInput!: () => void;
    const inputHeld = new Promise<void>(resolve => { releaseInput = resolve; });
    let markReadStarted!: () => void;
    const readStarted = new Promise<void>(resolve => { markReadStarted = resolve; });
    const { waitWithObservation, httpGet } = await arrange({
      rowsAfterInput: () => [rawAssistantText('completed without a workflow deadline'), rawLifecycle('task_complete')],
      beforeReadInput: async () => { markReadStarted(); await inputHeld; },
    });
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });
    let settled = false;
    const pending = waitWithObservation({ kind: 'no_deadline' }).then(result => { settled = true; return result; });
    try {
      await readStarted;
      // Cross the specific former one-millisecond cutoff while the HTTP read is held.
      await vi.advanceTimersByTimeAsync(2);
      expect(settled).toBe(false);
    } finally {
      releaseInput();
      await pending;
    }
    await expect(pending).resolves.toEqual({
      ok: true,
      sessionId,
      localId: 'automation:run:run-1',
      inputMessageRef,
      result: { kind: 'final_text', text: 'completed without a workflow deadline', messageRef: resultMessageRef(1) },
    });
    expect(httpGet).toHaveBeenCalledWith(expect.stringContaining('/messages/by-local-id/automation%3Arun%3Arun-1'),
      expect.objectContaining({ timeout: expect.any(Number) }));
  });

  it('reports cancelled observation through the incumbent cancellation signal without claiming pending input evidence', async () => {
    const cancellation = new AbortController();
    cancellation.abort();
    const { waitWithObservation, httpGet } = await arrange({
      rowsAfterInput: () => [],
    });

    await expect(waitWithObservation({ kind: 'no_deadline' }, cancellation.signal)).resolves.toEqual({
      ok: false,
      code: 'cancelled',
    });
    expect(httpGet.mock.calls.some(([url]) => url.includes('/messages/by-local-id/'))).toBe(false);
  });

  it('uses the authored absolute deadline without restarting it at observation time', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(10_000);
    try {
      const { waitWithObservation, httpGet } = await arrange({
        rowsAfterInput: () => [rawAssistantText('completed under the original deadline'), rawLifecycle('task_complete')],
      });

      await expect(waitWithObservation({ kind: 'absolute_deadline', deadlineMs: 10_125 })).resolves.toEqual(
        expect.objectContaining({
          ok: true,
          result: { kind: 'final_text', text: 'completed under the original deadline', messageRef: resultMessageRef(1) },
        }),
      );
      expect(httpGet).toHaveBeenCalledWith(expect.stringContaining('/messages/by-local-id/automation%3Arun%3Arun-1'),
        expect.objectContaining({ timeout: 125 }));
    } finally {
      now.mockRestore();
    }
  });

  it('returns the exact input turn’s final assistant text under the caller-provided UTF-8 ceiling', async () => {
    const { wait } = await arrange({
      rowsAfterInput: () => [
        rawAssistantText('intermediate status'),
        rawClaudeOutput({
          content: [{ type: 'text', text: 'exact final answer' }],
          stopReason: 'end_turn',
        }),
      ],
    });

    await expect(wait()).resolves.toEqual({
      ok: true,
      sessionId,
      localId: 'automation:run:run-1',
      inputMessageRef,
      result: { kind: 'final_text', text: 'exact final answer', messageRef: resultMessageRef(2) },
    });
  });

  it.each(['none', 'unavailable', 'unfulfilled', 'answer'] as const)('rejoins original reply custody %s without upgrading old inputs or inventing answers', async status => {
    const { httpGet } = await arrange({ rowsAfterInput: () => [rawAssistantText('exact answer'), rawLifecycle('task_complete')] });
    const previousGet = httpGet.getMockImplementation()!;
    const outcome = { kind: 'answer' as const, result: { sessionId, messageId: 'row-1' } };
    httpGet.mockImplementation(async (url, config) => url.endsWith('/reply') ? { status: 200, data:
      status === 'none' || status === 'unavailable' ? { v: 1, status } : { v: 1, status: 'available',
        progress: { v: 1, mode: 'wait', disposition: 'observing', acceptedTurnId: 'turn-1', ...(status === 'answer' ? { outcome } : {}) } },
    } : previousGet(url, config));
    const observed = await waitForSessionInputResult({ credentials: { token: 'token', encryption: null }, serverId: session.serverId,
      idOrPrefix: sessionId, localId: 'automation:run:run-1', observeReply: true,
      ...(status === 'answer' ? { scope: 'user' as const } : {}),
      observation: { kind: 'absolute_deadline', deadlineMs: Date.now() } });
    if (status === 'unfulfilled') {
      expect(observed).toEqual({ ok: false, code: 'session_reply_timeout' });
      return;
    }
    expect(observed).toMatchObject({ ok: true, result: status === 'none' || status === 'answer'
      ? { kind: 'final_text', text: 'exact answer', messageRef: resultMessageRef(1) } : { kind: 'pending' } });
    if (status === 'none') {
      expect(observed).toMatchObject({ replyObservation: 'no_obligation' });
      expect(observed).not.toHaveProperty('replyOutcome');
    }
    if (status === 'answer') expect(observed).toMatchObject({ replyOutcome: outcome });
  });

  it('rechecks delivery on the exact input hint and ignores other messages', async () => {
    const { httpGet, inputRow, waitWithObservation } = await arrange({
      rowsAfterInput: () => [rawAssistantText('answer'), rawLifecycle('task_complete')],
    });
    const read = httpGet.getMockImplementation()!;
    const firstInputRead = createDeferred<void>();
    let reads = 0;
    let materialized = false;
    httpGet.mockImplementation(async (url, config) => {
      if (!url.includes('/messages/by-local-id/')) return read(url, config);
      reads += 1;
      firstInputRead.resolve();
      if (materialized) return read(url, config);
      return { status: 404, data: { error: 'not_found' } };
    });
    const pushInputHint = (localId: string, sequence: number) => observationSocket.emit('update', {
      id: `input-observation-${sequence}`, seq: sequence, createdAt: sequence,
      body: { t: 'new-message', sid: sessionId, delivery: 'hint', message: {
        id: `message-${sequence}`, localId, seq: sequence, createdAt: sequence, updatedAt: sequence,
        attentionImpact: SESSION_MESSAGE_USER_ATTENTION_IMPACT,
      } },
    });
    const cancellation = new AbortController();
    const waiting = waitWithObservation({ kind: 'absolute_deadline', deadlineMs: Date.now() + 1_000 }, cancellation.signal);
    try {
      await firstInputRead.promise;
      await new Promise<void>(resolve => setImmediate(resolve));
      pushInputHint('unrelated-input', 10);
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(reads).toBe(1);
      materialized = true;
      pushInputHint(inputRow.localId, 11);
      await expect(waiting).resolves.toMatchObject({
        ok: true, inputMessageRef, result: { kind: 'final_text', text: 'answer' },
      });
    } finally {
      cancellation.abort();
      await waiting;
    }
  });

  it('rejoins original reply custody after native Workflow completion', async () => {
    const localId = 'automation:run:run-1';
    const { httpGet } = await arrange({ rowsAfterInput: () => [rawAssistantText('answer')] });
    const previousGet = httpGet.getMockImplementation()!;
    const outcome = { kind: 'answer' as const, result: { sessionId, messageId: 'row-1' } };
    let committed = false;
    let replyReads = 0;
    const completionRead = createDeferred<void>();
    httpGet.mockImplementation(async (url, config) => {
      if (url.endsWith('/reply')) {
        if (++replyReads === 2) completionRead.resolve();
        return { status: 200, data: { v: 1, status: 'available', progress: {
          v: 1, mode: 'wait', disposition: 'observing', acceptedTurnId: 'turn-1',
          ...(committed ? { outcome } : {}),
        } } };
      }
      if (new URL(url).pathname.endsWith('/turns')) return { status: 200, data: { v: 1, sessionId, updatedAt: 102, turns: [{
        turnId: 'turn-1', status: 'completed', startedAt: 100, updatedAt: 102, initiator: 'workflow', workDepth: 1,
        transcriptAnchors: { startUserMessageSeq: 7, userMessageSeqs: [7], finalAssistantMessageSeq: 8, endSeqInclusive: 8 },
      }] } };
      return previousGet(url, config);
    });
    const waiting = waitForSessionInputResult({ credentials: { token: 'token', encryption: null },
      serverId: session.serverId, idOrPrefix: sessionId, localId, observeReply: true,
      observation: { kind: 'absolute_deadline', deadlineMs: Date.now() + 1000 } });
    await completionRead.promise;
    committed = true;
    observationSocket.emit('ephemeral', { type: 'session-message-reply-pending-v1', v: 1, sessionId, requestLocalId: localId });
    const observed = await waiting;
    expect(observed.ok && observed.result.kind).toBe('final_text');
    expect(observed.ok && observed.replyOutcome).toEqual(outcome);
  });

  it('returns the fulfilled exact Run reply from its own sidechain', async () => {
    const { httpGet, inputRow } = await arrange({ rowsAfterInput: () => [] });
    const previousGet = httpGet.getMockImplementation()!;
    const outcome = { kind: 'answer' as const, result: { sessionId, messageId: 'run-answer' } };
    httpGet.mockImplementation(async (url, config) => {
      if (url.endsWith('/reply')) return { status: 200, data: { v: 1, status: 'available', progress: {
        v: 1, mode: 'wait', disposition: 'observing', acceptedTurnId: 'run-turn', outcome,
      } } };
      if (url.includes('/messages/by-local-id/')) {
        return { status: 200, data: { message: { ...inputRow, sidechainId: 'run-sidechain' } } };
      }
      if (url.includes('/messages?') && new URL(url).searchParams.get('sidechainId') === 'run-sidechain') {
        return { status: 200, data: { hasMore: false, messages: [{
          id: 'run-answer', localId: 'native-answer', seq: 8, createdAt: 101, updatedAt: 101, sidechainId: 'run-sidechain',
          content: { t: 'plain', v: rawAssistantText('Exact answer') },
        }] } };
      }
      return previousGet(url, config);
    });
    const observed = await waitForSessionInputResult({ credentials: { token: 'token', encryption: null },
      serverId: session.serverId, idOrPrefix: sessionId, localId: 'automation:run:run-1', observeReply: true,
      observation: { kind: 'snapshot', atMs: Date.now() } });
    expect(observed.ok && observed.result.kind).toBe('final_text');
    expect(observed.ok && observed.replyOutcome).toEqual(outcome);
  });

  it('returns a typed refusal for the accepted Run Ask with no Home outcome', async () => {
    const { httpGet, inputRow } = await arrange({ rowsAfterInput: () => [] });
    const previousGet = httpGet.getMockImplementation()!;
    const localId = 'automation:run:run-1';
    httpGet.mockImplementation(async (url, config) => {
      if (url.endsWith('/reply')) return { status: 200, data: { v: 1, status: 'available', progress: {
        v: 1, mode: 'wait', disposition: 'observing', acceptedTurnId: 'run-turn',
      } } };
      if (url.includes('/messages/by-local-id/')) {
        const message = inputRow;
        return { status: 200, data: { message: url.endsWith(encodeURIComponent('run-turn:task_complete'))
          ? { ...message, id: 'run-terminal', seq: 8, messageRole: 'event', localId: 'run-turn:task_complete', sidechainId: 'run-sidechain',
            content: { t: 'plain', v: { ...rawLifecycle('task_complete'), meta: {
              happierExecutionRunInputTurnV1: { turnId: 'run-turn', inputIds: [localId], state: 'completed' },
              happierExecutionRunReplyRefusalsV1: { [localId]: { v: 1, ok: false, error: 'conflict' } },
            } } } }
          : { ...message, sidechainId: 'run-sidechain' } } };
      }
      return previousGet(url, config);
    });
    const observed = await waitForSessionInputResult({ credentials: { token: 'token', encryption: null },
      serverId: session.serverId, idOrPrefix: sessionId, localId, observeReply: true,
      observation: { kind: 'snapshot', atMs: Date.now() } });
    expect(observed).toEqual({ ok: false, code: 'conflict' });
  });

  it('ends a waiting Run Ask once when Home links the answer after the ended Run refused it', async () => {
    const { httpGet, inputRow } = await arrange({ rowsAfterInput: () => [] });
    const previousGet = httpGet.getMockImplementation()!;
    const localId = 'automation:run:run-1';
    const outcome = { kind: 'answer' as const, result: { sessionId, messageId: 'run-answer' } };
    let linked = false;
    let replyReads = 0;
    httpGet.mockImplementation(async (url, config) => {
      if (url.endsWith('/reply')) {
        replyReads += 1;
        return { status: 200, data: { v: 1, status: 'available', progress: {
          v: 1, mode: 'wait', disposition: 'observing', acceptedTurnId: 'run-turn', ...(linked ? { outcome } : {}),
        } } };
      }
      if (url.includes('/messages/by-local-id/')) {
        return { status: 200, data: { message: url.endsWith(encodeURIComponent('run-turn:task_complete'))
          ? { ...inputRow, id: 'run-terminal', seq: 9, messageRole: 'event', localId: 'run-turn:task_complete', sidechainId: 'run-sidechain',
            content: { t: 'plain', v: { ...rawLifecycle('task_complete'), meta: {
              happierExecutionRunInputTurnV1: { turnId: 'run-turn', inputIds: [localId], state: 'completed' },
              happierExecutionRunReplyRefusalsV1: { [localId]: { v: 1, ok: false, error: 'unavailable' } },
            } } } }
          : { ...inputRow, sidechainId: 'run-sidechain' } } };
      }
      if (url.includes('/messages?') && new URL(url).searchParams.get('sidechainId') === 'run-sidechain') {
        return { status: 200, data: { hasMore: false, messages: [{
          id: 'run-answer', localId: 'native-answer', seq: 8, createdAt: 101, updatedAt: 101, sidechainId: 'run-sidechain',
          content: { t: 'plain', v: rawAssistantText('Exact answer') },
        }] } };
      }
      return previousGet(url, config);
    });
    const ask = () => waitForSessionInputResult({ credentials: { token: 'token', encryption: null },
      serverId: session.serverId, idOrPrefix: sessionId, localId, observeReply: true,
      observation: { kind: 'absolute_deadline', deadlineMs: Date.now() + 1000 } });

    expect(await ask()).toEqual({ ok: false, code: 'unavailable' });
    linked = true;
    const readsAtEnd = replyReads;
    observationSocket.emit('ephemeral', { type: 'session-message-reply-pending-v1', v: 1, sessionId, requestLocalId: localId });
    await new Promise(resolve => { setImmediate(resolve); });
    expect(replyReads).toBe(readsAtEnd);

    // A sender that looks only after Home linked the answer gets the answer, not the refusal.
    expect(await ask()).toMatchObject({ ok: true, replyOutcome: outcome, result: { kind: 'final_text', text: 'Exact answer' } });
  });

  it('returns owner-reported turn usage with the exact completed input', async () => {
    const { wait } = await arrange({
      rowsAfterInput: () => [
        rawTurnUsage({ input: 9_000, output: 4_000, reportedUsd: 8, scope: 'session_cumulative' }),
        rawTurnUsage({ input: 120, output: 30, reportedUsd: 0.04 }),
        rawTurnUsage({ input: 5, output: 7, reportedUsd: 0.01 }),
        rawAssistantText('usage-bearing answer'),
        rawLifecycle('task_complete'),
      ],
    });

    await expect(wait()).resolves.toEqual({
      ok: true,
      sessionId,
      localId: 'automation:run:run-1',
      inputMessageRef,
      result: {
        kind: 'final_text',
        text: 'usage-bearing answer',
        messageRef: resultMessageRef(4),
        usage: { inputTokens: 125, outputTokens: 37, costUsd: 0.05 },
      },
    });
  });

  it.each(['row-1', 'missing'] as const)('resolves only the stopped partial row for inline and late replies (%s)', async messageId => {
    const { httpGet } = await arrange({ rowsAfterInput: () => [rawAssistantText('Stopped partial'),
      rawLifecycle('turn_cancelled'), rawAssistantText('Unrelated later answer')] });
    const previousGet = httpGet.getMockImplementation()!;
    const outcome = { kind: 'cancelled' as const, result: { sessionId, messageId } };
    httpGet.mockImplementation(async (url, config) => url.endsWith('/reply') ? { status: 200, data: {
      v: 1, status: 'available', progress: { v: 1, mode: 'wait', disposition: 'observing', acceptedTurnId: 'turn-1', outcome },
    } } : previousGet(url, config));
    const observed = await waitForSessionInputResult({ credentials: { token: 'token', encryption: null },
      serverId: session.serverId, idOrPrefix: sessionId, localId: 'automation:run:run-1', observeReply: true,
      observation: { kind: 'absolute_deadline', deadlineMs: Date.now() } });
    expect(observed).toMatchObject({ ok: true, replyOutcome: outcome, result: messageId === 'missing' ? { kind: 'pending' } : {
      kind: 'cancelled', partialText: 'Stopped partial', messageRef: resultMessageRef(1),
    } });
    expect(await projectSessionMessageReplyOutcome({ credentials: { token: 'token', encryption: null },
      serverId: session.serverId, sessionId, localId: 'automation:run:run-1', outcome })).toEqual(messageId === 'missing' ? null : {
      message: 'Stopped partial', sourceMessageRef: resultMessageRef(1),
    });
  });

  it('stops at the correlated turn completion and excludes later unrelated activity', async () => {
    const { wait } = await arrange({
      rowsAfterInput: () => [
        rawAssistantText('answer for this input'),
        rawLifecycle('task_complete'),
        { role: 'user', content: { type: 'text', text: 'unrelated later prompt' } },
        rawAssistantText('unrelated later answer'),
        rawLifecycle('turn_failed'),
      ],
    });

    await expect(wait()).resolves.toEqual({
      ok: true,
      sessionId,
      localId: 'automation:run:run-1',
      inputMessageRef,
      result: { kind: 'final_text', text: 'answer for this input', messageRef: resultMessageRef(1) },
    });
  });

  it('continues the Agent-thread result scan across a realtime Voice user row', async () => {
    const { wait } = await arrange({
      rowsAfterInput: () => [
        rawAssistantText('intermediate coding progress'),
        {
          role: 'user',
          content: { type: 'text', text: 'spoken sentence' },
          meta: {
            happier: {
              conversationTurnOriginV1: {
                v: 1,
                channel: 'realtime_conversation',
                modality: 'voice',
              },
            },
          },
        },
        rawClaudeOutput({
          content: [{ type: 'text', text: 'exact coding result' }],
          stopReason: 'end_turn',
        }),
      ],
    });

    await expect(wait()).resolves.toEqual({
      ok: true,
      sessionId,
      localId: 'automation:run:run-1',
      inputMessageRef,
      result: { kind: 'final_text', text: 'exact coding result', messageRef: resultMessageRef(3) },
    });
  });

  it('rejoins an already materialized input without dispatching a second prompt', async () => {
    const { wait, httpPost } = await arrange({
      rowsAfterInput: () => [
        rawAssistantText('durable final answer'),
        rawLifecycle('task_complete'),
      ],
    });

    await expect(wait()).resolves.toEqual(expect.objectContaining({
      ok: true,
      inputMessageRef,
      result: { kind: 'final_text', text: 'durable final answer', messageRef: resultMessageRef(1) },
    }));
    await expect(wait()).resolves.toEqual(expect.objectContaining({
      ok: true,
      inputMessageRef,
      result: { kind: 'final_text', text: 'durable final answer', messageRef: resultMessageRef(1) },
    }));

    expect(httpPost).not.toHaveBeenCalled();
  });

  it('reports pending at its wait budget, then returns the same input’s later completion', async () => {
    let completed = false;
    const { wait } = await arrange({
      rowsAfterInput: () => completed
        ? [rawAssistantText('completed after rejoin'), rawLifecycle('task_complete')]
        : [],
    });

    await expect(wait(1)).resolves.toEqual({
      ok: true,
      sessionId,
      localId: 'automation:run:run-1',
      inputMessageRef,
      result: { kind: 'pending' },
    });

    completed = true;

    await expect(wait()).resolves.toEqual({
      ok: true,
      sessionId,
      localId: 'automation:run:run-1',
      inputMessageRef,
      result: { kind: 'final_text', text: 'completed after rejoin', messageRef: resultMessageRef(1) },
    });
  });

  it('wakes for the exact failed Turn without spending an unlinked startup failure', async () => {
    const { httpGet, inputRow, waitWithObservation } = await arrange({ rowsAfterInput: () => [] });
    const read = httpGet.getMockImplementation()!;
    const firstTurnRead = createDeferred<void>();
    const unrelatedTurnRead = createDeferred<void>();
    const runtimeIssueV1 = {
      v: 1, scope: 'primary_session', status: 'failed', code: 'agent_session_error', source: 'agent_session_error',
      occurredAt: 103, sanitizedPreview: 'The current provider Turn failed',
    } as const;
    let reads = 0;
    let failed = false;
    httpGet.mockImplementation(async (url, config) => {
      if (!new URL(url).pathname.endsWith('/turns')) return read(url, config);
      reads += 1;
      if (reads === 1) firstTurnRead.resolve();
      if (reads === 2) unrelatedTurnRead.resolve();
      return { status: 200, data: { v: 1, sessionId, updatedAt: failed ? 103 : 102, turns: [
        { turnId: 'startup-turn', status: 'failed', startedAt: 97, updatedAt: 98, terminalAt: 98 },
        { turnId: 'current-turn', status: failed ? 'failed' : 'in_progress', startedAt: 101, updatedAt: failed ? 103 : 101,
          ...(failed ? { terminalAt: 103, lastRuntimeIssue: runtimeIssueV1 } : {}),
          transcriptAnchors: { startUserMessageSeq: inputRow.seq, userMessageSeqs: [inputRow.seq], startSeqInclusive: inputRow.seq },
        },
      ] } };
    });
    const publishFailure = (turnId: string, seq: number) => observationSocket.emit('update', {
      id: `turn-observation-${seq}`, seq, createdAt: seq,
      body: { t: 'update-session', id: sessionId, latestTurnId: turnId, latestTurnStatus: 'failed', latestTurnStatusObservedAt: seq },
    });
    const cancellation = new AbortController();
    const waiting = waitWithObservation({ kind: 'absolute_deadline', deadlineMs: Date.now() + 1_000 }, cancellation.signal);
    const settled = waiting.then(() => 'settled' as const);
    try {
      await expect(Promise.race([firstTurnRead.promise, settled])).resolves.toBeUndefined();
      publishFailure('startup-turn', 102);
      await expect(Promise.race([unrelatedTurnRead.promise, settled])).resolves.toBeUndefined();
      failed = true;
      publishFailure('current-turn', 103);
      await expect(waiting).resolves.toMatchObject({
        ok: true, inputMessageRef, result: { kind: 'failed', runtimeIssueV1 },
      });
    } finally {
      cancellation.abort();
      await waiting;
    }
  });

  it.each([
    ['failed', rawLifecycle('turn_failed'), { kind: 'failed', message: 'Current turn failed' }],
    ['cancelled', rawLifecycle('turn_cancelled'), { kind: 'cancelled', message: 'Current turn cancelled' }],
  ] as const)('preserves an exact turn %s terminal disposition', async (_label, row, result) => {
    const { wait } = await arrange({ rowsAfterInput: () => [row] });

    await expect(wait()).resolves.toEqual({
      ok: true,
      sessionId,
      localId: 'automation:run:run-1',
      inputMessageRef,
      result,
    });
  });

  it.each([
    ['fails', rawLifecycle('turn_failed'), { kind: 'failed', message: 'Current turn failed' }],
    ['is cancelled', rawLifecycle('turn_cancelled'), { kind: 'cancelled', message: 'Current turn cancelled' }],
  ] as const)('preserves usage incurred before the exact input %s', async (_label, terminal, expected) => {
    const { wait } = await arrange({
      rowsAfterInput: () => [
        rawTurnUsage({ input: 8, output: 3, reportedUsd: 0.02 }),
        terminal,
      ],
    });

    await expect(wait()).resolves.toEqual({
      ok: true,
      sessionId,
      localId: 'automation:run:run-1',
      inputMessageRef,
      result: {
        ...expected,
        usage: { inputTokens: 8, outputTokens: 3, costUsd: 0.02 },
      },
    });
  });

  it('returns an explicit terminal no-result disposition when completion has no assistant text', async () => {
    const { wait } = await arrange({ rowsAfterInput: () => [rawLifecycle('task_complete')] });

    await expect(wait()).resolves.toEqual({
      ok: true,
      sessionId,
      localId: 'automation:run:run-1',
      inputMessageRef,
      result: { kind: 'terminal_no_result', reason: 'missing_final_assistant_text' },
    });
  });

  it('carries the typed runtime cause of a retained transcript failure, not arbitrary transcript fields', async () => {
    const runtimeIssueV1 = {
      v: 1, scope: 'primary_session', status: 'failed', code: 'usage_limit_reached', source: 'usage_limit',
      occurredAt: 101, agentId: 'codex', sanitizedPreview: 'Usage limit reached',
      failureCause: { phase: 'turn', failureReason: 'usage_limit', retryable: false },
    } as const;
    const { wait } = await arrange({ rowsAfterInput: () => [{
      role: 'agent',
      content: { type: 'acp', agentId: 'codex', data: { type: 'message', message: 'Codex turn failed: Usage limit reached' } },
      meta: { source: 'runtime', runtimeIssueCode: runtimeIssueV1.code, runtimeIssueSource: runtimeIssueV1.source,
        runtimeIssueV1: { ...runtimeIssueV1, nativeProviderText: 'raw provider body' } },
    }] });

    await expect(wait()).resolves.toEqual({
      ok: true,
      sessionId,
      localId: 'automation:run:run-1',
      inputMessageRef,
      result: { kind: 'failed', message: 'Current turn failed: Codex turn failed: Usage limit reached', runtimeIssueV1 },
    });
  });

  it.each(['failed', 'completed', 'pending'] as const)('reports a %s original Turn through session create --wait', async state => {
    const runtimeIssueV1 = {
      v: 1, scope: 'primary_session', status: 'failed', code: 'metadata_privacy_upgrade_required',
      source: 'agent_session_error', occurredAt: 101, agentId: 'codex',
    } as const;
    const { inputRow } = await arrange({ rowsAfterInput: () => state === 'pending' ? [] : state === 'completed'
      ? [rawAssistantText('committed reply'), rawLifecycle('task_complete')]
      : [{
          role: 'agent',
          content: { type: 'acp', agentId: 'codex', data: { type: 'message', message: 'Codex turn failed: Owner session metadata is unavailable' } },
          meta: { source: 'runtime', runtimeIssueCode: runtimeIssueV1.code, runtimeIssueSource: runtimeIssueV1.source, runtimeIssueV1 },
        }, rawLifecycle('turn_failed')] });
    const actionRequests: string[] = [];
    const server = createServer(async (request, response) => {
      const actionId = request.url?.split('/').at(-1);
      actionRequests.push(actionId ?? '');
      let body = '';
      for await (const chunk of request) body += String(chunk);
      const { requestId } = JSON.parse(body) as { requestId?: string };
      // A failed Turn leaves the Session idle too, so both executions have this same idle result.
      const result = actionId === 'session.spawn_new' ? SessionSpawnNewActionResultV1Schema.parse({
        type: 'success', sessionId, disposition: 'created',
        executionTarget: { serverId: configuration.activeServerId, machineId: 'machine-a' },
        organizationPlacement: { sectionId: null, tagIds: [] },
        initialInput: { status: 'accepted', localId: inputRow.localId },
      }) : { ok: true, sessionId, idle: true, observedAt: 102 };
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ v: 1, actionId, requestId, execution: { ok: true, result } }));
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected Action endpoint');
    const url = `http://127.0.0.1:${address.port}`;
    const previousExitCode = process.exitCode;
    try {
      process.exitCode = undefined;
      await withConfiguredDaemonTestHome({ prefix: 'start-turn-result-',
        env: { HAPPIER_SERVER_URL: url, HAPPIER_WEBAPP_URL: url } }, async () => {
        const { cmdSessionCreate } = await import('@/cli/commands/session/create');
        const output = captureStdoutJsonOutput();
        try {
          const argv = ['create', '--machine-id', 'machine-a', '--path', '/tmp', '--prompt', 'Please respond', '--wait', '--timeout', '1'];
          const deps = { readCredentialsFn: async () => ({ token: 'hap_v1_11111111-1111-4111-8111-111111111111_' + 'A'.repeat(43),
            encryption: null, credentialProvenance: 'api_token' as const }) };
          await cmdSessionCreate([...argv, '--json'], deps);
          if (state === 'failed') {
            expect.soft(output.json()).toMatchObject({ ok: false, kind: 'session_create', error: {
              code: 'session_input_turn_failed', sessionId, details: { runtimeIssueV1 },
            } });
            expect(process.exitCode).toBe(1);
          } else if (state === 'pending') {
            expect.soft(output.json()).toMatchObject({ ok: false, kind: 'session_create', error: {
              code: 'timeout', sessionId, message: expect.stringMatching(/still waiting for.*reply/i),
            } });
            await expect(cmdSessionCreate(argv, deps)).rejects.toMatchObject({
              code: 'timeout', sessionId, message: expect.stringMatching(new RegExp('still waiting for.*reply.*' + sessionId, 'i')),
            });
          } else {
            expect(output.json()).toMatchObject({ ok: true, kind: 'session_create', data: { session: { id: sessionId } } });
            expect(process.exitCode).toBe(0);
          }
          expect(actionRequests).not.toContain('session.message.send');
        } finally { output.restore(); }
      });
    } finally {
      process.exitCode = previousExitCode;
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });

  it('returns the canonical final text without inventing a consumer-specific ceiling', async () => {
    const text = 'é'.repeat((512 * 1024) + 1);
    const { wait } = await arrange({
      rowsAfterInput: () => [
        rawClaudeOutput({
          content: [{ type: 'text', text }],
          stopReason: 'end_turn',
        }),
      ],
    });

    await expect(wait()).resolves.toEqual({
      ok: true,
      sessionId,
      localId: 'automation:run:run-1',
      inputMessageRef,
      result: { kind: 'final_text', text, messageRef: resultMessageRef(1) },
    });
  });
});
