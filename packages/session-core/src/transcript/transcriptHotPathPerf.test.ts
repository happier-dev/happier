import { describe, expect, it, onTestFinished, vi } from 'vitest';
import type { SessionMessagePageActivityV1, SessionMessageV1 } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';

import {
  readAssistantTurnOutcomeAfterCurrentUserTurn,
  scanAssistantTurnAfterCurrentUserTurn,
} from './assistantTurnOutcome.js';
import { readSessionTranscriptTurnActivity } from './sessionTurnActivity.js';
import { waitForIdleObservation, type IdleSocketObserver } from './waitForSessionIdle.js';

function makePlainMessage(params: Readonly<{
  id: string;
  seq: number;
  sidechainId?: string | null;
  v: unknown;
}>): SessionMessageV1 {
  return {
    id: params.id,
    seq: params.seq,
    localId: null,
    sidechainId: params.sidechainId ?? null,
    createdAt: params.seq,
    updatedAt: params.seq,
    content: { t: 'plain', v: params.v },
  };
}

const EMPTY_ACTIVITY: SessionMessagePageActivityV1 = {
  pendingCount: 0,
  pendingBlockedCount: 0,
  pendingBlockedNoEffectCount: 0,
  pendingPermissionRequestCount: 0,
  pendingUserActionRequestCount: 0,
  latestTurnStatus: null,
};

async function flushMicrotasks(ticks = 10): Promise<void> {
  for (let tick = 0; tick < ticks; tick += 1) {
    await Promise.resolve();
  }
}

describe('session-core transcript hot-path performance & boundary contracts', () => {
  it('waitForIdleObservation preserves canonical envelope parsing for target frames, safely ignores malformed/foreign/spoofed frames, and skips opening envelope-scoped sidechain messages', async () => {
    const sessionId = 'target-session';
    const testAbort = new AbortController();
    onTestFinished(() => testAbort.abort());
    const subscribed = Promise.withResolvers<Parameters<IdleSocketObserver>[0]>();
    const openAgentState = vi.fn((value: string) => JSON.parse(value));
    const openMessage = vi.fn((content: unknown) => (
      content && typeof content === 'object' && 'v' in content
        ? (content as { v: unknown }).v
        : null
    ));

    const waiting = waitForIdleObservation({
      sessionId,
      timeoutMs: 5_000,
      signal: testAbort.signal,
      initialTurnActivity: { pendingUserTurns: 0, activeTaskInFlight: true, turnInFlight: true },
      initialAgentState: { requests: {} },
      observe: (handlers) => {
        subscribed.resolve(handlers);
        return { dispose: async () => {} };
      },
      readSnapshot: async () => null,
      openAgentState,
      openMessage,
    });
    let settled = false;
    void waiting.then(() => { settled = true; }, () => { settled = true; });

    const socket = await subscribed.promise;

    // 1. Malformed outer frames (null, primitives, arrays, missing/non-object body) must not crash or trigger idle.
    const malformedOuterFrames: readonly unknown[] = [
      null,
      undefined,
      'raw-string-frame',
      42,
      [],
      {},
      { body: null },
      { body: [] },
      { body: 'not-an-object' },
      { body: {} },
      { body: { t: null } },
      { body: { t: 123 } },
    ];
    for (const frame of malformedOuterFrames) {
      await socket.onUpdate(frame);
    }
    expect(settled).toBe(false);
    expect(openMessage).toHaveBeenCalledTimes(0);
    expect(openAgentState).toHaveBeenCalledTimes(0);

    // 2. Unrelated, spoofed body.t, and foreign-session frames must bypass the shared update reader.
    let unrelatedSchemaReads = 0;
    const unrelatedFrames: readonly unknown[] = [
      {
        id: 'machine-update',
        get seq() { unrelatedSchemaReads += 1; return 1; },
        createdAt: 1,
        body: { t: 'update-machine', machineId: 'machine-1' },
      },
      {
        id: 'new-session-same-id',
        get seq() { unrelatedSchemaReads += 1; return 2; },
        createdAt: 2,
        body: { t: 'new-session', id: sessionId },
      },
      {
        id: 'message-updated-same-id',
        get seq() { unrelatedSchemaReads += 1; return 3; },
        createdAt: 3,
        body: {
          t: 'message-updated',
          sid: sessionId,
          delivery: 'full',
          message: makePlainMessage({
            id: 'upd-1',
            seq: 3,
            v: { role: 'agent', content: { type: 'event', data: { type: 'task_complete' } } },
          }),
        },
      },
      {
        id: 'spoofed-type',
        get seq() { unrelatedSchemaReads += 1; return 4; },
        createdAt: 4,
        body: { t: 'task_complete', sid: sessionId },
      },
      {
        id: 'spoofed-proto-type',
        get seq() { unrelatedSchemaReads += 1; return 5; },
        createdAt: 5,
        body: { t: '__proto__', sid: sessionId },
      },
      {
        id: 'foreign-new-message',
        get seq() { unrelatedSchemaReads += 1; return 6; },
        createdAt: 6,
        body: {
          t: 'new-message',
          sid: 'other-session',
          delivery: 'full',
          message: makePlainMessage({
            id: 'other-complete',
            seq: 6,
            v: { role: 'agent', content: { type: 'event', data: { type: 'task_complete' } } },
          }),
        },
      },
      {
        id: 'foreign-update-session',
        get seq() { unrelatedSchemaReads += 1; return 7; },
        createdAt: 7,
        body: {
          t: 'update-session',
          id: 'other-session',
          latestTurnStatus: 'completed',
          agentState: { value: '{"requests":{}}', version: 1 },
        },
      },
      {
        id: 'foreign-pending-sid',
        get seq() { unrelatedSchemaReads += 1; return 8; },
        createdAt: 8,
        body: { t: 'pending-changed', sid: 'other-session', pendingVersion: 1, pendingCount: 0 },
      },
      {
        id: 'foreign-pending-sessionId',
        get seq() { unrelatedSchemaReads += 1; return 9; },
        createdAt: 9,
        body: { t: 'pending-changed', sessionId: 'other-session', pendingVersion: 1, pendingCount: 0 },
      },
    ];
    for (const frame of unrelatedFrames) {
      await socket.onUpdate(frame);
    }
    expect(unrelatedSchemaReads).toBe(0);
    expect(settled).toBe(false);
    expect(openMessage).toHaveBeenCalledTimes(0);
    expect(openAgentState).toHaveBeenCalledTimes(0);

    // 3. Malformed target-session frames must still reach the shared update reader and be rejected cleanly.
    let targetMalformedSchemaReads = 0;
    const malformedTargetFrames: readonly unknown[] = [
      {
        id: 'bad-target-delivery',
        get seq() { targetMalformedSchemaReads += 1; return 10; },
        createdAt: 10,
        body: {
          t: 'new-message',
          sid: sessionId,
          delivery: 'spoofed-delivery',
          message: makePlainMessage({
            id: 'bad-delivery-msg',
            seq: 10,
            v: { role: 'agent', content: { type: 'event', data: { type: 'task_complete' } } },
          }),
        },
      },
      {
        id: 'bad-target-null-message',
        get seq() { targetMalformedSchemaReads += 1; return 11; },
        createdAt: 11,
        body: { t: 'new-message', sid: sessionId, delivery: 'full', message: null },
      },
      {
        id: 'bad-target-negative-seq',
        get seq() { targetMalformedSchemaReads += 1; return -5; },
        createdAt: 12,
        body: {
          t: 'new-message',
          sid: sessionId,
          delivery: 'full',
          message: makePlainMessage({
            id: 'neg-seq-msg',
            seq: 12,
            v: { role: 'agent', content: { type: 'event', data: { type: 'task_complete' } } },
          }),
        },
      },
      {
        id: 'bad-target-update-session',
        get seq() { targetMalformedSchemaReads += 1; return 1.5; },
        createdAt: 13,
        body: {
          t: 'update-session',
          id: sessionId,
          latestTurnStatus: 'completed',
          agentState: { value: '{"requests":{}}', version: 1 },
        },
      },
      {
        id: 'bad-target-pending-changed',
        get seq() { targetMalformedSchemaReads += 1; return 14; },
        createdAt: 14,
        body: { t: 'pending-changed', sid: sessionId, pendingCount: 0 },
      },
    ];
    for (const frame of malformedTargetFrames) {
      await socket.onUpdate(frame);
    }
    // Malformed candidate frames fail both the canonical parse and the answer projection.
    expect(targetMalformedSchemaReads).toBe(malformedTargetFrames.length * 2);
    expect(settled).toBe(false);
    expect(openMessage).toHaveBeenCalledTimes(0);
    expect(openAgentState).toHaveBeenCalledTimes(0);

    // 4. Valid target-session envelope-scoped sidechain frames skip openMessage and never trigger false idle.
    for (let i = 0; i < 5; i += 1) {
      await socket.onUpdate({
        id: `target-sidechain-${i}`,
        seq: 200 + i,
        createdAt: 200 + i,
        body: {
          t: 'new-message',
          sid: sessionId,
          delivery: 'full',
          message: makePlainMessage({
            id: `sidechain-msg-${i}`,
            seq: 200 + i,
            sidechainId: 'subagent-1',
            v: { role: 'agent', content: { type: 'event', data: { type: 'task_complete' } } },
          }),
        },
      });
    }
    expect(settled).toBe(false);
    expect(openMessage).toHaveBeenCalledTimes(0);

    // 5. Legacy metadata-only sidechain frames (envelope sidechainId: null) still open and still refuse false idle.
    await socket.onUpdate({
      id: 'target-legacy-sidechain',
      seq: 250,
      createdAt: 250,
      body: {
        t: 'new-message',
        sid: sessionId,
        delivery: 'full',
        message: makePlainMessage({
          id: 'legacy-sidechain-msg',
          seq: 250,
          sidechainId: null,
          v: {
            role: 'agent',
            content: { type: 'event', data: { type: 'task_complete' } },
            meta: { sidechainId: 'legacy-child' },
          },
        }),
      },
    });
    expect(settled).toBe(false);
    expect(openMessage).toHaveBeenCalledTimes(1);

    // 6. Valid target-session main task_complete settles idle with exact expected open counts.
    await socket.onUpdate({
      id: 'target-main-complete',
      seq: 300,
      createdAt: 300,
      body: {
        t: 'new-message',
        sid: sessionId,
        delivery: 'full',
        message: makePlainMessage({
          id: 'main-complete',
          seq: 300,
          sidechainId: null,
          v: { role: 'agent', content: { type: 'event', data: { type: 'task_complete' } } },
        }),
      },
    });

    const outcome = await waiting;
    expect(outcome.idle).toBe(true);
    expect(openMessage).toHaveBeenCalledTimes(2);
    expect(openAgentState).toHaveBeenCalledTimes(0);
  });

  it('waitForIdleObservation preserves canonical hint-delivery rejection on target frames even with envelope sidechainId', async () => {
    const sessionId = 'target-hint-session';
    const testAbort = new AbortController();
    onTestFinished(() => testAbort.abort());
    const subscribed = Promise.withResolvers<Parameters<IdleSocketObserver>[0]>();
    const openMessage = vi.fn(() => null);

    const waiting = waitForIdleObservation({
      sessionId,
      timeoutMs: 5_000,
      signal: testAbort.signal,
      initialTurnActivity: { pendingUserTurns: 0, activeTaskInFlight: true, turnInFlight: true },
      initialAgentState: { requests: {} },
      observe: (handlers) => {
        subscribed.resolve(handlers);
        return { dispose: async () => {} };
      },
      readSnapshot: async () => null,
      openAgentState: JSON.parse,
      openMessage,
    });

    const socket = await subscribed.promise;
    await socket.onUpdate({
      id: 'target-hint-msg',
      seq: 5,
      createdAt: 5,
      body: {
        t: 'new-message',
        sid: sessionId,
        delivery: 'hint',
        message: {
          id: 'hint-1',
          seq: 5,
          localId: null,
          sidechainId: 'subagent-1',
          attentionImpact: { affectsUnread: true, affectsMeaningfulActivity: true },
          createdAt: 5,
          updatedAt: 5,
        },
      },
    });

    await expect(waiting).rejects.toThrow('Session idle observation requires full message delivery');
    expect(openMessage).not.toHaveBeenCalled();
  });

  it('readSessionTranscriptTurnActivity preserves chronological order under reverse-order concurrent opens, skips envelope sidechains, enforces cancellation, and propagates open errors', async () => {
    // Order-sensitive sequence: chronological reduction ends with activeTaskInFlight=true (m-7),
    // whereas reverse-order application would erroneously end with activeTaskInFlight=false (m-1/m-5).
    const initialMessages: SessionMessageV1[] = [
      makePlainMessage({ id: 'm-1', seq: 1, v: { role: 'agent', content: { type: 'event', data: { type: 'task_complete' } } } }),
      makePlainMessage({ id: 'sc-2', seq: 2, sidechainId: 'sub-1', v: { role: 'agent', content: { type: 'event', data: { type: 'task_complete' } } } }),
      makePlainMessage({ id: 'm-3', seq: 3, v: { role: 'agent', content: { type: 'event', data: { type: 'task_started' } } } }),
      makePlainMessage({ id: 'sc-4', seq: 4, sidechainId: 'sub-1', v: { role: 'agent', content: { type: 'text', text: 'sidechain reply' } } }),
      makePlainMessage({ id: 'm-5', seq: 5, v: { role: 'agent', content: { type: 'event', data: { type: 'task_complete' } } } }),
      makePlainMessage({ id: 'sc-6', seq: 6, sidechainId: 'sub-1', v: { role: 'agent', content: { type: 'text', text: 'sidechain reply 2' } } }),
      makePlainMessage({ id: 'm-7', seq: 7, v: { role: 'agent', content: { type: 'event', data: { type: 'task_started' } } } }),
    ];

    // Baseline serial reduction.
    const serialActivity = await readSessionTranscriptTurnActivity({
      readPage: async () => ({
        messages: initialMessages,
        hasMore: false,
        nextBeforeSeq: null,
        activity: EMPTY_ACTIVITY,
      }),
      openRow: (row) => (row.content.t === 'plain' ? row.content.v : null),
      assertReadActive: () => {},
      maxPageSize: 20,
    });
    expect(serialActivity).toEqual({
      pendingUserTurns: 0,
      activeTaskInFlight: true,
      turnInFlight: true,
      pendingInputCount: 0,
    });

    // Out-of-order concurrent opens: hold all opens via deferreds and resolve in strict reverse seq order.
    const deferreds = new Map<string, { seq: number; value: unknown; resolver: ReturnType<typeof Promise.withResolvers<unknown>> }>();
    let inFlight = 0;
    let maxInFlight = 0;
    const openedIds: string[] = [];
    const resolvedOrder: string[] = [];
    let finished = false;

    const activityPromise = readSessionTranscriptTurnActivity({
      readPage: async () => ({
        messages: initialMessages,
        hasMore: false,
        nextBeforeSeq: null,
        activity: EMPTY_ACTIVITY,
      }),
      openRow: (row) => {
        openedIds.push(row.id);
        inFlight += 1;
        if (inFlight > maxInFlight) maxInFlight = inFlight;
        const resolver = Promise.withResolvers<unknown>();
        deferreds.set(row.id, {
          seq: row.seq,
          value: row.content.t === 'plain' ? row.content.v : null,
          resolver,
        });
        return resolver.promise.then((value) => {
          inFlight -= 1;
          resolvedOrder.push(row.id);
          return value;
        });
      },
      assertReadActive: () => {},
      maxPageSize: 20,
    }).finally(() => {
      finished = true;
    });

    await flushMicrotasks();
    const concurrentAtOnce = deferreds.size;
    let guard = 0;
    while ((!finished || deferreds.size > 0) && guard < 200) {
      guard += 1;
      const pending = [...deferreds.entries()].sort((a, b) => b[1].seq - a[1].seq);
      if (pending.length === 0) {
        await Promise.resolve();
        continue;
      }
      const [id, entry] = pending[0]!;
      deferreds.delete(id);
      entry.resolver.resolve(entry.value);
      await flushMicrotasks(5);
    }

    const concurrentActivity = await activityPromise;
    expect(concurrentActivity).toEqual(serialActivity);
    expect(openedIds).toEqual(['m-1', 'm-3', 'm-5', 'm-7']);
    expect(concurrentAtOnce).toBe(4);
    expect(maxInFlight).toBeGreaterThanOrEqual(4);
    expect(resolvedOrder).toEqual(['m-7', 'm-5', 'm-3', 'm-1']);

    // Backward pagination walk must also skip envelope-scoped sidechain rows without opening them.
    const openedBackwardIds: string[] = [];
    const backwardActivity = await readSessionTranscriptTurnActivity({
      readPage: async ({ beforeSeq }) => {
        if (beforeSeq === undefined) {
          return {
            messages: [
              makePlainMessage({ id: 'tail-sc-1', seq: 11, sidechainId: 'sub-2', v: { role: 'agent', content: { type: 'text', text: 'sub' } } }),
              makePlainMessage({ id: 'tail-main-1', seq: 12, v: { role: 'agent', content: { type: 'acp', agentId: 'codex', data: { type: 'thinking', text: 'tool' } } } }),
            ],
            hasMore: true,
            nextBeforeSeq: 11,
            activity: EMPTY_ACTIVITY,
          };
        }
        return {
          messages: [
            makePlainMessage({ id: 'older-main-complete', seq: 8, v: { role: 'agent', content: { type: 'event', data: { type: 'task_complete' } } } }),
            makePlainMessage({ id: 'older-sc-1', seq: 9, sidechainId: 'sub-2', v: { role: 'agent', content: { type: 'text', text: 'sub' } } }),
            makePlainMessage({ id: 'older-sc-2', seq: 10, sidechainId: 'sub-2', v: { role: 'agent', content: { type: 'text', text: 'sub' } } }),
          ],
          hasMore: false,
          nextBeforeSeq: null,
        };
      },
      openRow: async (row) => {
        openedBackwardIds.push(row.id);
        return row.content.t === 'plain' ? row.content.v : null;
      },
      assertReadActive: () => {},
      maxPageSize: 20,
    });
    expect(backwardActivity.turnInFlight).toBe(false);
    expect(openedBackwardIds).toEqual(['tail-main-1', 'older-main-complete']);

    // Mid-flight cancellation via assertReadActive prevents applying rows or fetching backward pages.
    let cancelled = false;
    let cancelReadPages = 0;
    await expect(readSessionTranscriptTurnActivity({
      readPage: async () => {
        cancelReadPages += 1;
        return {
          messages: [
            makePlainMessage({ id: 'c-1', seq: 1, v: { role: 'agent', content: { type: 'acp', agentId: 'codex', data: { type: 'thinking', text: 't1' } } } }),
            makePlainMessage({ id: 'c-2', seq: 2, v: { role: 'agent', content: { type: 'acp', agentId: 'codex', data: { type: 'thinking', text: 't2' } } } }),
          ],
          hasMore: true,
          nextBeforeSeq: 1,
          activity: EMPTY_ACTIVITY,
        };
      },
      openRow: async (row) => {
        cancelled = true;
        await Promise.resolve();
        return row.content.t === 'plain' ? row.content.v : null;
      },
      assertReadActive: () => {
        if (cancelled) throw new Error('read_cancelled');
      },
      maxPageSize: 20,
    })).rejects.toThrow('read_cancelled');
    expect(cancelReadPages).toBe(1);

    // Rejected openRow (both async rejection and synchronous throw alongside pending sibling) propagates cleanly.
    await expect(readSessionTranscriptTurnActivity({
      readPage: async () => ({
        messages: initialMessages,
        hasMore: false,
        nextBeforeSeq: null,
        activity: EMPTY_ACTIVITY,
      }),
      openRow: async (row) => {
        await Promise.resolve();
        if (row.id === 'm-5') throw new Error('crypto_open_row_failed');
        return row.content.t === 'plain' ? row.content.v : null;
      },
      assertReadActive: () => {},
      maxPageSize: 20,
    })).rejects.toThrow('crypto_open_row_failed');

    await expect(readSessionTranscriptTurnActivity({
      readPage: async () => ({
        messages: initialMessages,
        hasMore: false,
        nextBeforeSeq: null,
        activity: EMPTY_ACTIVITY,
      }),
      openRow: (row) => {
        if (row.id === 'm-5') throw new Error('sync_open_row_failed');
        return Promise.resolve(row.content.t === 'plain' ? row.content.v : null);
      },
      assertReadActive: () => {},
      maxPageSize: 20,
    })).rejects.toThrow('sync_open_row_failed');
  });

  it('scanAssistantTurnAfterCurrentUserTurn preserves deterministic chronological order under reverse-order concurrent opens, enforces mid-flight AbortSignal cancellation, and propagates open errors', async () => {
    // Order-sensitive committed assistant messages in a completed host turn:
    // chronological reduction must select m-8 ('Final chronological answer'), not m-5 ('Draft 1').
    const rows = [
      { seq: 1, id: 'u-1', localId: 'input-1', sidechainId: null, content: { t: 'plain' as const, v: { role: 'user', content: { type: 'text', text: 'hi' } } } },
      { seq: 2, id: 'sc-2', sidechainId: 'sub-1', content: { t: 'plain' as const, v: { role: 'agent', content: { type: 'text', text: 'sub 2' } } } },
      { seq: 3, id: 'sc-3', sidechainId: 'sub-1', content: { t: 'plain' as const, v: { role: 'agent', content: { type: 'text', text: 'sub 3' } } } },
      { seq: 4, id: 'sc-4', sidechainId: 'sub-1', content: { t: 'plain' as const, v: { role: 'agent', content: { type: 'text', text: 'sub 4' } } } },
      {
        seq: 5, id: 'm-5', sidechainId: null,
        content: { t: 'plain' as const, v: { role: 'agent', content: { type: 'acp', agentId: 'codex', data: { type: 'text', text: 'Draft 1' } }, meta: { runtimeTurnId: 'turn-1', runtimeEventKind: 'transcript-message-committed' } } },
      },
      {
        seq: 6, id: 'm-6', sidechainId: null,
        content: { t: 'plain' as const, v: { role: 'agent', content: { type: 'acp', agentId: 'codex', data: { type: 'text', text: 'Draft 2' } }, meta: { runtimeTurnId: 'turn-1', runtimeEventKind: 'transcript-message-committed' } } },
      },
      {
        seq: 7, id: 'm-7', sidechainId: null,
        content: { t: 'plain' as const, v: { role: 'agent', content: { type: 'acp', agentId: 'codex', data: { type: 'text', text: 'Draft 3' } }, meta: { runtimeTurnId: 'turn-1', runtimeEventKind: 'transcript-message-committed' } } },
      },
      {
        seq: 8, id: 'm-8', sidechainId: null,
        content: { t: 'plain' as const, v: { role: 'agent', content: { type: 'acp', agentId: 'codex', data: { type: 'text', text: 'Final chronological answer' } }, meta: { runtimeTurnId: 'turn-1', runtimeEventKind: 'transcript-message-committed' } } },
      },
    ];

    const hostTurn = {
      turnId: 'turn-1',
      status: 'completed' as const,
      startedAt: 1,
      updatedAt: 8,
      transcriptAnchors: {
        startUserMessageSeq: 1,
        endSeqInclusive: 8,
      },
    };

    const serialScan = await scanAssistantTurnAfterCurrentUserTurn({
      localId: 'input-1',
      materializedSeq: 1,
      turn: hostTurn,
      transcript: {
        readPage: async ({ afterSeq }) => rows.filter((row) => row.seq > afterSeq),
        openContent: (content) => (content.t === 'plain' ? content.v : null),
      },
    });
    expect(serialScan).toEqual({
      failure: null,
      sawCompletion: true,
      finalAssistantText: 'Final chronological answer',
      finalAssistantMessageId: 'm-8',
    });

    // Reverse-order concurrent opens via deferreds.
    const contentToRow = new Map<unknown, { id: string; seq: number }>(
      rows.map((row) => [row.content, { id: row.id, seq: row.seq }]),
    );
    const deferreds = new Map<string, { seq: number; value: unknown; resolver: ReturnType<typeof Promise.withResolvers<unknown>> }>();
    let inFlight = 0;
    let maxInFlight = 0;
    let openCount = 0;
    const resolvedOrder: string[] = [];
    let finished = false;

    const scanPromise = scanAssistantTurnAfterCurrentUserTurn({
      localId: 'input-1',
      materializedSeq: 1,
      turn: hostTurn,
      transcript: {
        readPage: async ({ afterSeq }) => rows.filter((row) => row.seq > afterSeq),
        openContent: (content) => {
          const info = contentToRow.get(content)!;
          openCount += 1;
          inFlight += 1;
          if (inFlight > maxInFlight) maxInFlight = inFlight;
          const resolver = Promise.withResolvers<unknown>();
          deferreds.set(info.id, {
            seq: info.seq,
            value: content.t === 'plain' ? content.v : null,
            resolver,
          });
          return resolver.promise.then((value) => {
            inFlight -= 1;
            resolvedOrder.push(info.id);
            return value;
          });
        },
      },
    }).finally(() => {
      finished = true;
    });

    await flushMicrotasks();
    const concurrentAtOnce = deferreds.size;
    let guard = 0;
    while ((!finished || deferreds.size > 0) && guard < 200) {
      guard += 1;
      const pending = [...deferreds.entries()].sort((a, b) => b[1].seq - a[1].seq);
      if (pending.length === 0) {
        await Promise.resolve();
        continue;
      }
      const [id, entry] = pending[0]!;
      deferreds.delete(id);
      entry.resolver.resolve(entry.value);
      await flushMicrotasks(5);
    }

    const concurrentScan = await scanPromise;
    expect(concurrentScan).toEqual(serialScan);
    expect(openCount).toBe(4);
    expect(concurrentAtOnce).toBe(4);
    expect(maxInFlight).toBeGreaterThanOrEqual(4);
    expect(resolvedOrder).toEqual(['m-8', 'm-7', 'm-6', 'm-5']);

    // Mid-flight AbortSignal cancellation while concurrent openContent calls are still pending.
    const abortController = new AbortController();
    const abortReason = new Error('scan_aborted_mid_flight');
    const firstOpenStarted = Promise.withResolvers<void>();
    const pendingOpens: Array<ReturnType<typeof Promise.withResolvers<unknown>>> = [];
    let releasedAfterCheck = false;
    let settledBeforeRelease = false;
    let caughtAbortError: unknown;

    const abortedScanPromise = scanAssistantTurnAfterCurrentUserTurn({
      localId: 'input-1',
      materializedSeq: 1,
      signal: abortController.signal,
      turn: hostTurn,
      transcript: {
        readPage: async ({ afterSeq }) => rows.filter((row) => row.seq > afterSeq),
        openContent: (content) => {
          firstOpenStarted.resolve();
          if (releasedAfterCheck) return content.t === 'plain' ? content.v : null;
          const d = Promise.withResolvers<unknown>();
          pendingOpens.push(d);
          return d.promise;
        },
      },
    });
    void abortedScanPromise.then(
      () => { settledBeforeRelease = true; },
      (error) => { settledBeforeRelease = true; caughtAbortError = error; },
    );

    await firstOpenStarted.promise;
    abortController.abort(abortReason);
    await flushMicrotasks();
    const settledOnAbort = settledBeforeRelease;
    const errorOnAbort = caughtAbortError;

    // Clean up pending deferreds so RED runs never hang even without abort wiring.
    releasedAfterCheck = true;
    for (const d of pendingOpens) d.resolve(null);
    await abortedScanPromise.catch(() => undefined);

    expect(settledOnAbort).toBe(true);
    expect(errorOnAbort).toBe(abortReason);

    // Rejected openContent (async rejection and synchronous throw) propagates cleanly.
    await expect(scanAssistantTurnAfterCurrentUserTurn({
      localId: 'input-1',
      materializedSeq: 1,
      turn: hostTurn,
      transcript: {
        readPage: async ({ afterSeq }) => rows.filter((row) => row.seq > afterSeq),
        openContent: async (content) => {
          await Promise.resolve();
          if (contentToRow.get(content)?.id === 'm-6') throw new Error('crypto_open_content_failed');
          return content.t === 'plain' ? content.v : null;
        },
      },
    })).rejects.toThrow('crypto_open_content_failed');

    await expect(scanAssistantTurnAfterCurrentUserTurn({
      localId: 'input-1',
      materializedSeq: 1,
      turn: hostTurn,
      transcript: {
        readPage: async ({ afterSeq }) => rows.filter((row) => row.seq > afterSeq),
        openContent: (content) => {
          if (contentToRow.get(content)?.id === 'm-6') throw new Error('sync_open_content_failed');
          return Promise.resolve(content.t === 'plain' ? content.v : null);
        },
      },
    })).rejects.toThrow('sync_open_content_failed');
  });

  it('readAssistantTurnOutcomeAfterCurrentUserTurn overlaps readTurns with opening materializedContent and honors mid-flight AbortSignal cancellation', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const enter = async () => {
      inFlight += 1;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      await Promise.resolve();
      inFlight -= 1;
    };

    const outcome = await readAssistantTurnOutcomeAfterCurrentUserTurn({
      localId: 'u-1',
      materializedSeq: 1,
      materializedContent: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'hello' } } },
      readTurns: async () => {
        await enter();
        return {
          turns: [{
            turnId: 'turn-1',
            status: 'completed',
            startedAt: 1,
            updatedAt: 2,
            transcriptAnchors: {
              startUserMessageSeq: 1,
              userMessageSeqs: [1],
              endSeqInclusive: 2,
              finalAssistantMessageSeq: 2,
            },
          }],
        };
      },
      transcript: {
        readPage: async ({ afterSeq }) => (afterSeq < 2 ? [{
          seq: 2,
          id: 'a-2',
          sidechainId: null,
          content: { t: 'plain' as const, v: { role: 'agent', content: { type: 'acp', agentId: 'codex', data: { type: 'text', text: 'Done' } } } },
        }] : []),
        openContent: async (content) => {
          await enter();
          return content.t === 'plain' ? content.v : null;
        },
      },
    });

    expect(outcome).toEqual({
      kind: 'completed',
      finalAssistantText: 'Done',
      finalAssistantMessageId: 'a-2',
    });
    expect(maxInFlight).toBeGreaterThanOrEqual(2);

    // Mid-flight AbortSignal cancellation while readTurns & openContent are concurrently pending.
    const controller = new AbortController();
    const abortReason = new Error('outcome_read_aborted');
    const readTurnsStarted = Promise.withResolvers<void>();
    const turnsDeferred = Promise.withResolvers<null>();
    const contentDeferred = Promise.withResolvers<unknown>();
    let settledBeforeRelease = false;
    let caughtError: unknown;

    const abortedOutcome = readAssistantTurnOutcomeAfterCurrentUserTurn({
      localId: 'u-1',
      materializedSeq: 1,
      signal: controller.signal,
      materializedContent: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'hello' } } },
      readTurns: () => {
        readTurnsStarted.resolve();
        return turnsDeferred.promise;
      },
      transcript: {
        readPage: async () => [],
        openContent: () => contentDeferred.promise,
      },
    });
    void abortedOutcome.then(
      () => { settledBeforeRelease = true; },
      (error) => { settledBeforeRelease = true; caughtError = error; },
    );

    await readTurnsStarted.promise;
    controller.abort(abortReason);
    await flushMicrotasks();
    const settledOnAbort = settledBeforeRelease;
    const errorOnAbort = caughtError;

    // Release deferreds so RED runs never hang.
    turnsDeferred.resolve(null);
    contentDeferred.resolve({ role: 'user', content: { type: 'text', text: 'hello' } });
    await abortedOutcome.catch(() => undefined);

    expect(settledOnAbort).toBe(true);
    expect(errorOnAbort).toBe(abortReason);
  });
});
