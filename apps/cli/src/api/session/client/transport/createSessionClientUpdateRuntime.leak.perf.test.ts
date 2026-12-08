import { describe, expect, it, vi } from 'vitest';

import type { Update } from '../../../types';
import { createSessionClientUpdateRuntime } from './createSessionClientUpdateRuntime';

function createRuntime(
  overrides: Partial<Omit<
    Parameters<typeof createSessionClientUpdateRuntime>[0],
    'mode' | 'ctx'
  >> = {},
) {
  return createSessionClientUpdateRuntime({
    getServerIdentityId: () => 'home',
    sessionId: 'session-1',
    getMetadata: () => null,
    setMetadata: vi.fn(),
    getMetadataVersion: () => 0,
    setMetadataVersion: vi.fn(),
    getAgentState: () => null,
    setAgentState: vi.fn(),
    getAgentStateVersion: () => 0,
    setAgentStateVersion: vi.fn(),
    applyPendingQueueState: vi.fn(() => false),
    emit: vi.fn(),
    markAgentQueueEchoSuppressedLocalId: vi.fn(),
    initialLastObservedMessageSeq: 0,
    ...overrides,
    mode: 'plain',
    ctx: null,
  });
}

function userMessageUpdate(index: number): Update {
  return {
    id: `upd-${index}`,
    seq: index,
    createdAt: 1_000 + index,
    body: {
      t: 'new-message',
      delivery: 'full' as const,
      sid: 'session-1',
      message: {
        id: `msg-${index}`,
        seq: index,
        localId: `local-${index}`,
        createdAt: 1_000 + index,
        updatedAt: 1_000 + index,
        messageRole: 'user',
        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: `hello ${index}` } } },
      },
    },
  } as Update;
}

describe('createSessionClientUpdateRuntime long-running retention bounds', () => {
  it('bounds receivedMessageIds retention while still deduplicating recent redeliveries', () => {
    const emit = vi.fn();
    const runtime = createRuntime({ emit });

    const total = 5_000;
    for (let i = 1; i <= total; i += 1) {
      runtime.handleUpdate(userMessageUpdate(i), { source: 'session-scoped' });
    }
    expect(emit.mock.calls.filter(([event]) => event === 'user-message')).toHaveLength(total);

    // Recent redelivery stays deduplicated.
    runtime.handleUpdate(userMessageUpdate(total), { source: 'session-scoped' });
    expect(emit.mock.calls.filter(([event]) => event === 'user-message')).toHaveLength(total);

    // Ancient message outside the bounded dedup window has been evicted rather than retained forever.
    runtime.handleUpdate(userMessageUpdate(1), { source: 'session-scoped' });
    expect(emit.mock.calls.filter(([event]) => event === 'user-message')).toHaveLength(total + 1);
  });

  it('bounds latestExecutionRunPendingWakeVersion retention while preserving stale-replay suppression via the monotonic floor', () => {
    const onPendingChangedDrainTrigger = vi.fn();
    const runtime = createRuntime({
      getPendingQueueState: () => ({ known: true, pendingCount: 1, pendingBlockedCount: 0, pendingVersion: 1 }),
      onPendingChangedDrainTrigger,
    });

    const totalRuns = 2_000;
    for (let i = 1; i <= totalRuns; i += 1) {
      runtime.handleUpdate({
        id: `pending-${i}`,
        seq: i,
        createdAt: 1_000 + i,
        body: {
          t: 'pending-changed',
          sid: 'session-1',
          pendingCount: 1,
          pendingBlockedCount: 0,
          pendingVersion: i,
          recipient: { kind: 'execution_run', runId: `run-${i}` },
        },
      } as Update, { source: 'session-scoped' });
    }
    expect(onPendingChangedDrainTrigger).toHaveBeenCalledTimes(totalRuns);

    // Bounded retention proof: an evicted run's old version (1) is STILL suppressed by the monotonic floor.
    runtime.handleUpdate({
      id: 'stale-replay',
      seq: totalRuns + 1,
      createdAt: 9_999,
      body: {
        t: 'pending-changed',
        sid: 'session-1',
        pendingCount: 1,
        pendingBlockedCount: 0,
        pendingVersion: 1,
        recipient: { kind: 'execution_run', runId: 'run-1' },
      },
    } as Update, { source: 'session-scoped' });
    expect(onPendingChangedDrainTrigger).toHaveBeenCalledTimes(totalRuns);

    // And a never-before-seen run carrying a version <= the evicted floor is also fenced by the monotonic floor
    // (this directly proves eviction advanced the floor instead of retaining all 2,000 entries forever).
    runtime.handleUpdate({
      id: 'stale-below-floor',
      seq: totalRuns + 2,
      createdAt: 10_000,
      body: {
        t: 'pending-changed',
        sid: 'session-1',
        pendingCount: 1,
        pendingBlockedCount: 0,
        pendingVersion: 1,
        recipient: { kind: 'execution_run', runId: 'run-never-seen' },
      },
    } as Update, { source: 'session-scoped' });
    expect(onPendingChangedDrainTrigger).toHaveBeenCalledTimes(totalRuns);

    // A genuinely new pendingVersion for the evicted run still triggers normally.
    runtime.handleUpdate({
      id: 'fresh-wake',
      seq: totalRuns + 3,
      createdAt: 10_001,
      body: {
        t: 'pending-changed',
        sid: 'session-1',
        pendingCount: 1,
        pendingBlockedCount: 0,
        pendingVersion: totalRuns + 1,
        recipient: { kind: 'execution_run', runId: 'run-1' },
      },
    } as Update, { source: 'session-scoped' });
    expect(onPendingChangedDrainTrigger).toHaveBeenCalledTimes(totalRuns + 1);
  });
});
