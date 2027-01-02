import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AxiosError, AxiosHeaders } from 'axios';

const {
  fetchChanges,
  publishPluginAccountSettingsWatchInvalidation,
} = vi.hoisted(() => ({
  fetchChanges: vi.fn(),
  publishPluginAccountSettingsWatchInvalidation: vi.fn(),
}));

vi.mock('../changes', () => ({
  fetchChanges,
}));

vi.mock('@/plugins/runtime/context/pluginAccountSettingsChangeBroker', () => ({
  publishPluginAccountSettingsWatchInvalidation,
  readPluginAccountSettingsWatchInvalidations: (changes: readonly unknown[]) => changes.flatMap((change) => {
    if (!change || typeof change !== 'object') return [];
    const entry = change as { kind?: unknown; hint?: unknown };
    if (entry.kind !== 'pluginDomain' || !entry.hint || typeof entry.hint !== 'object') return [];
    const hint = entry.hint as { pluginDomain?: unknown; pluginId?: unknown; revision?: unknown };
    return hint.pluginDomain === 'settings'
      && typeof hint.pluginId === 'string'
      && typeof hint.revision === 'number'
      ? [{ kind: 'record' as const, pluginId: hint.pluginId, revision: hint.revision }]
      : [];
  }),
}));

import {
  accountWakeNeedsHostChangesRead,
  registerAccountWakeConsumer,
  runSessionChangesSyncOnConnect,
} from './sessionChangesSyncOnConnect';
import { buildPromptLibraryPhysicalKeyV1 } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { createAuthenticationHttpStatusError } from '@/api/client/httpStatusError';

function createChangesCursorStore(initialCursor = 3): {
  readChangesCursor: (accountId: string) => Promise<number>;
  writeChangesCursor: (accountId: string, cursor: number) => Promise<void>;
} {
  let cursor = initialCursor;
  return {
    readChangesCursor: vi.fn(async () => cursor),
    writeChangesCursor: vi.fn(async (_accountId, nextCursor) => {
      cursor = nextCursor;
    }),
  };
}

describe('accountWakeNeedsHostChangesRead', () => {
  it('reads for no wake whose kinds this host never consumes, and still reads when a consumed kind rides along', () => {
    const release = registerAccountWakeConsumer('wake-kinds-token', {
      sessionId: 's1', receivesWakes: () => true, sessionPushesCurrent: () => true,
    });
    const wake = (changeKinds: string[], entityIds: string[]) => ({ body: { t: 'account-change', changeKinds, entityIds } });
    try {
      // A daemon's own `daemonState` write and a Machine recipient grant: no Session-client consumer.
      expect(accountWakeNeedsHostChangesRead({ token: 'wake-kinds-token', wake: wake(['machine', 'machineRecipientAccess'], ['m1']) }))
        .toBe(false);
      expect(accountWakeNeedsHostChangesRead({ token: 'wake-kinds-token', wake: wake(['machine', 'account'], ['m1', 'self']) }))
        .toBe(true);
      expect(accountWakeNeedsHostChangesRead({ token: 'wake-kinds-token', wake: wake(['machine', 'session'], ['m1', 's1']) }))
        .toBe(true);
    } finally { release(); }
  });

  it('reads the feed for a wake whose pushed page is malformed, since its rows are the wake\'s whole content', () => {
    const release = registerAccountWakeConsumer('wake-malformed-token', {
      sessionId: 's1', receivesWakes: () => true, sessionPushesCurrent: () => true,
    });
    try {
      // The routing names no consumed kind, but the page (which may carry typed Settings rows) did not parse.
      expect(accountWakeNeedsHostChangesRead({ token: 'wake-malformed-token',
        wake: { body: { t: 'account-change', changeKinds: ['machine'], entityIds: ['m1'], rows: { v: 1, after: 'x' } } } }))
        .toBe(true);
    } finally { release(); }
  });
});

describe('runSessionChangesSyncOnConnect', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('recovers unavailable launch catalogs on the first connection even with no Account changes', async () => {
    fetchChanges.mockResolvedValueOnce({ status: 'ok', response: { nextCursor: 4, changes: [] } });
    const refreshDemandedAccountCatalogs = vi.fn<NonNullable<Parameters<typeof runSessionChangesSyncOnConnect>[0]['refreshDemandedAccountCatalogs']>>(async () => {});
    const launch = { readUnavailableLaunchCatalogs: () => ['mcpServers', 'promptLibrary'] as const };
    await runSessionChangesSyncOnConnect({
      ...launch, reason: 'connect', token: 'token-1', sessionId: 's1', lastObservedMessageSeq: 0,
      getAccountId: async () => 'account-1', readChangesCursor: async () => 4, writeChangesCursor: async () => {},
      catchUpSessionMessages: async () => {}, syncSessionSnapshotFromServer: async () => true,
      refreshDemandedAccountCatalogs, onDebug: vi.fn(),
    });
    expect(refreshDemandedAccountCatalogs).toHaveBeenCalledOnce();
    expect(refreshDemandedAccountCatalogs.mock.calls[0]?.[0]).toEqual(expect.arrayContaining([...launch.readUnavailableLaunchCatalogs()]));
  });

  it('reads one changes page for concurrent Session clients of one Account wake and applies it to each', async () => {
    fetchChanges.mockResolvedValue({ status: 'ok', response: { nextCursor: 4, changes: [
      { cursor: 4, kind: 'session', entityId: 's2', changedAt: 100, hint: { kind: 'workflow-run-delivery', runId: 'run-1', revision: 2 } },
    ] } });
    const contexts: string[] = [];
    const cursors: string[] = [];
    // A session host's Sessions share one Account update connection: one wake reaches all of them.
    await Promise.all(['s1', 's2', 's3'].map(sessionId => runSessionChangesSyncOnConnect({
      reason: 'live', token: 'token-1', sessionId, lastObservedMessageSeq: 0,
      getAccountId: async () => 'account-1', readChangesCursor: async () => 3,
      writeChangesCursor: async () => { cursors.push(sessionId); },
      catchUpSessionMessages: async () => {}, syncSessionSnapshotFromServer: async () => true,
      onSessionFollowInvalidated: () => { contexts.push(sessionId); }, onDebug: vi.fn(),
    })));
    expect(fetchChanges).toHaveBeenCalledTimes(1);
    expect(contexts).toEqual(['s2']);
    expect(cursors.sort()).toEqual(['s1', 's2', 's3']);
    // A later wake reads again: only an in-flight read is shared.
    await runSessionChangesSyncOnConnect({
      reason: 'live', token: 'token-1', sessionId: 's1', lastObservedMessageSeq: 0,
      getAccountId: async () => 'account-1', readChangesCursor: async () => 4,
      writeChangesCursor: async () => {}, catchUpSessionMessages: async () => {}, syncSessionSnapshotFromServer: async () => true,
      onDebug: vi.fn(),
    });
    expect(fetchChanges).toHaveBeenCalledTimes(2);
  });

  it.each(['s1', 'another-session'])('wakes context only for its own durable Session changes (%s)', async entityId => {
    fetchChanges.mockResolvedValueOnce({ status: 'ok', response: { nextCursor: 4, changes: [
      { cursor: 4, kind: 'session', entityId, changedAt: 100, hint: { kind: 'workflow-run-delivery', runId: 'run-1', revision: 2 } },
    ] } });
    const events: string[] = [];
    await runSessionChangesSyncOnConnect({
      reason: 'live', token: 'token-1', sessionId: 's1', lastObservedMessageSeq: 0,
      getAccountId: async () => 'account-1', readChangesCursor: async () => 3,
      writeChangesCursor: async () => { events.push('cursor'); },
      catchUpSessionMessages: async () => {}, syncSessionSnapshotFromServer: async () => true,
      onSessionFollowInvalidated: () => { events.push('context'); }, onDebug: vi.fn(),
    });
    expect(events).toEqual(entityId === 's1' ? ['context', 'cursor'] : ['cursor']);
  });

  it.each([
    { label: 'caught up to the Workflow proof', after: 3, reason: 'live', hint: { workflowOriginUnchangedSinceCursor: 3 }, workflow: false },
    { label: 'unobserved Workflow publication', after: 2, reason: 'live', hint: { workflowOriginUnchangedSinceCursor: 3 }, workflow: true },
    { label: 'older Home', after: 3, reason: 'live', hint: { lastMessageSeq: 1 }, workflow: true },
    { label: 'reconnect', after: 3, reason: 'reconnect', hint: { workflowOriginUnchangedSinceCursor: 3 }, workflow: true },
  ] as const)('preserves Follow while routing Workflow delivery wake on $label', async ({ after, hint, reason, workflow }) => {
    fetchChanges.mockResolvedValueOnce({ status: 'ok', response: { nextCursor: 4, changes: [
      { cursor: 4, kind: 'session', entityId: 's1', changedAt: 100, hint },
    ] } });
    const onSessionFollowInvalidated = vi.fn();
    await runSessionChangesSyncOnConnect({
      reason, token: 'token-1', sessionId: 's1', lastObservedMessageSeq: 0,
      getAccountId: async () => 'account-1', ...createChangesCursorStore(after),
      catchUpSessionMessages: async () => {}, syncSessionSnapshotFromServer: async () => true,
      onSessionFollowInvalidated, onDebug: vi.fn(),
    });
    expect(onSessionFollowInvalidated).toHaveBeenCalledTimes(1);
    if (workflow) expect(onSessionFollowInvalidated).toHaveBeenCalledWith();
    else expect(onSessionFollowInvalidated).toHaveBeenCalledWith(false);
  });

  it.each([
    { name: 'pruned cursor', result: { status: 'cursor-gone', currentCursor: 5 } },
    { name: 'unavailable changes route', result: { status: 'error', error: { status: 404 } } },
    { name: 'full changes page', result: { status: 'ok', response: { nextCursor: 203,
      changes: Array.from({ length: 200 }, (_, i) => ({ cursor: i + 4, kind: 'session', entityId: `other-${i}`, changedAt: 1 })) } } },
  ])('retains context recovery when the changed Session cannot be determined ($name)', async ({ result }) => {
    fetchChanges.mockResolvedValueOnce(result);
    let wakes = 0;
    await runSessionChangesSyncOnConnect({
      reason: 'live', token: 'token-1', sessionId: 's1', lastObservedMessageSeq: 0,
      getAccountId: async () => 'account-1', ...createChangesCursorStore(),
      catchUpSessionMessages: async () => {}, syncSessionSnapshotFromServer: async () => true,
      onSessionFollowInvalidated: () => { wakes++; }, onDebug: vi.fn(),
    });
    expect(wakes).toBe(1);
  });

  it('routes a changed Prompt Library row only to its demanded catalog before accepting the cursor', async () => {
    const events: unknown[] = [];
    fetchChanges.mockResolvedValueOnce({ status: 'ok', response: { nextCursor: 4, changes: [
      { cursor: 4, kind: 'account', entityId: buildPromptLibraryPhysicalKeyV1('skill-rules'), changedAt: 100 },
    ] } });
    await runSessionChangesSyncOnConnect({
      reason: 'live', token: 'token-1', sessionId: 's1', lastObservedMessageSeq: 0,
      getAccountId: async () => 'account-1', readChangesCursor: async () => 3,
      writeChangesCursor: async (_accountId, cursor) => { events.push(cursor); },
      catchUpSessionMessages: async () => {}, syncSessionSnapshotFromServer: async () => true,
      refreshDemandedAccountCatalogs: async (...args: unknown[]) => { events.push(...args); }, onDebug: vi.fn(),
    });
    expect(events).toEqual([['promptLibrary'], 4]);
  });

  it.each([{ reason: 'live', full: true }, { reason: 'connect', full: false }] as const)(
    'keeps a $reason page of Session rows from refreshing unrelated Account catalogs', async ({ reason, full }) => {
    const refresh = vi.fn(async () => {});
    fetchChanges.mockResolvedValueOnce({ status: 'ok', response: { nextCursor: 4, full, changes: [
      { cursor: 4, kind: 'session', entityId: 'other-session', changedAt: 100 },
    ] } });
    await runSessionChangesSyncOnConnect({
      reason, token: 'token-1', sessionId: 's1', lastObservedMessageSeq: 0,
      getAccountId: async () => 'account-1', readChangesCursor: async () => 3,
      writeChangesCursor: async () => {},
      catchUpSessionMessages: async () => {}, syncSessionSnapshotFromServer: async () => true,
      refreshDemandedAccountCatalogs: refresh, onDebug: vi.fn(),
    });
    expect(refresh).not.toHaveBeenCalled();
  });

  it('re-observes a changed skill-rules row before acknowledging the Account recovery cursor', async () => {
    const events: unknown[] = [];
    fetchChanges.mockResolvedValueOnce({ status: 'ok', response: { nextCursor: 4, changes: [
      { cursor: 4, kind: 'account', entityId: buildPromptLibraryPhysicalKeyV1('skill-rules'), changedAt: 100 },
    ] } });
    await runSessionChangesSyncOnConnect({
      reason: 'connect', token: 'token-1', sessionId: 's1', lastObservedMessageSeq: 0,
      getAccountId: async () => 'account-1', readChangesCursor: async () => 3,
      writeChangesCursor: async () => { events.push('cursor'); },
      catchUpSessionMessages: async () => {}, syncSessionSnapshotFromServer: async () => true,
      refreshDemandedAccountCatalogs: async catalogs => { events.push(catalogs); }, onDebug: vi.fn(),
    });
    expect(events).toEqual([['promptLibrary'], 'cursor']);
  });

  it('refreshes the highest self-account settings version before publishing Pending and advancing the cursor', async () => {
    const events: string[] = [];
    fetchChanges.mockResolvedValueOnce({
      status: 'ok',
      response: {
        nextCursor: 8,
        changes: [
          { cursor: 4, kind: 'account', entityId: 'self', changedAt: 100, hint: { settingsVersion: 5 } },
          { cursor: 5, kind: 'account', entityId: 'self', changedAt: 101, hint: { settingsVersion: 7 } },
          { cursor: 6, kind: 'session', entityId: 's1', changedAt: 102, hint: { pendingCount: 1, pendingVersion: 3 } },
        ],
      },
    });

    await runSessionChangesSyncOnConnect({
      reason: 'reconnect',
      token: 'token-1',
      sessionId: 's1',
      lastObservedMessageSeq: 0,
      getAccountId: async () => 'account-1',
      readChangesCursor: async () => 3,
      writeChangesCursor: async (_accountId, cursor) => { events.push(`cursor:${cursor}`); },
      catchUpSessionMessages: async () => {},
      syncSessionSnapshotFromServer: async () => true,
      refreshAccountSettingsForMinimumVersion: async (version) => { events.push(`settings:${version}`); },
      applyPendingQueueState: () => { events.push('pending'); },
      onDebug: vi.fn(),
    });

    expect(events).toEqual(['settings:7', 'pending', 'cursor:8']);
  });

  it('does not publish Pending or advance the cursor when required settings convergence fails', async () => {
    const changesCursor = createChangesCursorStore();
    const applyPendingQueueState = vi.fn();
    fetchChanges.mockResolvedValueOnce({
      status: 'ok',
      response: {
        nextCursor: 8,
        changes: [
          { cursor: 4, kind: 'account', entityId: 'self', changedAt: 100, hint: { settingsVersion: 5 } },
          { cursor: 5, kind: 'session', entityId: 's1', changedAt: 101, hint: { pendingCount: 1, pendingVersion: 3 } },
        ],
      },
    });

    await expect(runSessionChangesSyncOnConnect({
      reason: 'reconnect',
      token: 'token-1',
      sessionId: 's1',
      lastObservedMessageSeq: 0,
      getAccountId: async () => 'account-1',
      ...changesCursor,
      catchUpSessionMessages: async () => {},
      syncSessionSnapshotFromServer: async () => true,
      refreshAccountSettingsForMinimumVersion: async () => { throw new Error('settings unavailable'); },
      applyPendingQueueState,
      onDebug: vi.fn(),
    })).rejects.toThrow('settings unavailable');

    expect(applyPendingQueueState).not.toHaveBeenCalled();
    expect(changesCursor.writeChangesCursor).not.toHaveBeenCalled();
  });

  it('notifies only the exact Account plugin Settings record watcher from the shared changes feed', async () => {
    fetchChanges.mockResolvedValueOnce({
      status: 'ok',
      response: {
        nextCursor: 8,
        changes: [
          {
            cursor: 4,
            kind: 'pluginDomain',
            entityId: 'pluginDomain/example.tasks/settings',
            changedAt: 100,
            hint: {
              pluginDomain: 'settings',
              pluginId: 'example.tasks',
              scope: 'account',
              revision: 5,
            },
          },
          {
            cursor: 5,
            kind: 'pluginDomain',
            entityId: 'pluginDomain/example.tasks/data-kv',
            changedAt: 101,
            hint: {
              pluginDomain: 'dataKv',
              pluginId: 'example.tasks',
              full: true,
            },
          },
        ],
      },
    });

    await runSessionChangesSyncOnConnect({
      reason: 'connect',
      token: 'token-1',
      sessionId: 's1',
      lastObservedMessageSeq: 0,
      getAccountId: async () => 'account-1',
      ...createChangesCursorStore(),
      catchUpSessionMessages: vi.fn(),
      syncSessionSnapshotFromServer: vi.fn(async () => true),
      onDebug: vi.fn(),
    });

    expect(publishPluginAccountSettingsWatchInvalidation).toHaveBeenCalledTimes(1);
    expect(publishPluginAccountSettingsWatchInvalidation).toHaveBeenCalledWith({
      kind: 'record',
      pluginId: 'example.tasks',
      revision: 5,
    });
  });

  it('force-refreshes settings on reconnect when no settings hint survived', async () => {
    const events: string[] = [];
    fetchChanges.mockResolvedValueOnce({ status: 'ok', response: { changes: [], nextCursor: 8 } });

    await runSessionChangesSyncOnConnect({
      reason: 'reconnect',
      token: 'token-1',
      sessionId: 's1',
      lastObservedMessageSeq: 0,
      getAccountId: async () => 'account-1',
      readChangesCursor: async () => 3,
      writeChangesCursor: async (_accountId, cursor) => { events.push(`cursor:${cursor}`); },
      catchUpSessionMessages: async () => {},
      syncSessionSnapshotFromServer: async () => true,
      refreshAccountSettingsForMinimumVersion: async (version) => { events.push(`settings:${version ?? 'force'}`); },
      onDebug: vi.fn(),
    });

    expect(events).toEqual(['settings:force', 'cursor:8']);
  });

  it('force-refreshes settings before Pending and cursor work for a full changes page', async () => {
    const events: string[] = [];
    const changes = [
      ...Array.from({ length: 199 }, (_, index) => ({
        cursor: index + 1,
        kind: 'machine',
        entityId: `machine-${index}`,
        changedAt: index + 1,
        hint: null,
      })),
      { cursor: 200, kind: 'session', entityId: 's1', changedAt: 200, hint: { pendingCount: 1, pendingVersion: 2 } },
    ];
    fetchChanges.mockResolvedValueOnce({ status: 'ok', response: { changes, nextCursor: 200 } });

    await runSessionChangesSyncOnConnect({
      reason: 'connect',
      token: 'token-1',
      sessionId: 's1',
      lastObservedMessageSeq: 0,
      getAccountId: async () => 'account-1',
      readChangesCursor: async () => 0,
      writeChangesCursor: async (_accountId, cursor) => { events.push(`cursor:${cursor}`); },
      catchUpSessionMessages: async () => {},
      syncSessionSnapshotFromServer: async () => {
        events.push('snapshot');
        return true;
      },
      refreshAccountSettingsForMinimumVersion: async (version) => { events.push(`settings:${version ?? 'force'}`); },
      applyPendingQueueState: () => { events.push('pending'); },
      onDebug: vi.fn(),
    });

    expect(events).toEqual(['settings:force', 'pending', 'snapshot', 'cursor:200']);
  });

  it.each([false, true])('reads through a full Account page before acknowledging the gap (own tail: %s)', async (ownTail) => {
    fetchChanges.mockResolvedValueOnce({ status: 'ok', response: { changes: [], nextCursor: 203, full: true } })
      .mockResolvedValueOnce({ status: 'ok', response: { nextCursor: 204, full: false, changes: [
        { cursor: 204, kind: 'session', entityId: ownTail ? 's1' : 'other', changedAt: 204 },
      ] } });
    const cursor = createChangesCursorStore();
    const snapshot = vi.fn(async (request: { observeTranscriptSeq?: (seq: number) => void }) => {
      request.observeTranscriptSeq?.(11);
      return true;
    });
    const messages = vi.fn(async () => {});
    await runSessionChangesSyncOnConnect({
      reason: 'reconnect', token: 'token-1', sessionId: 's1', lastObservedMessageSeq: 11,
      getAccountId: async () => 'account-1', ...cursor,
      catchUpSessionMessages: messages, syncSessionSnapshotFromServer: snapshot, onDebug: vi.fn(),
    });
    expect(fetchChanges.mock.calls.map(([request]) => request.after)).toEqual([3, 203]);
    expect(snapshot).toHaveBeenCalledTimes(ownTail ? 1 : 0);
    expect(messages).not.toHaveBeenCalled();
    expect(cursor.writeChangesCursor).toHaveBeenCalledExactlyOnceWith('account-1', 204);
  });

  it.each([11, 13, undefined])('uses an exact reconnect detail to recover a coalesced append (detail sequence: %s)', async (seq) => {
    fetchChanges.mockResolvedValueOnce({ status: 'ok', response: { nextCursor: 6, changes: [
      { cursor: 4, kind: 'account', entityId: 'self', changedAt: 4, hint: { settingsVersion: 7 } },
      { cursor: 5, kind: 'session', entityId: 's1', changedAt: 5,
        hint: { pendingCount: 1, pendingVersion: 3, pendingExecutionRunIds: ['offline-run'] } },
    ] } });
    const events: string[] = [];
    const replayed: number[] = [];
    await runSessionChangesSyncOnConnect({
      reason: 'reconnect', token: 'token-1', sessionId: 's1', lastObservedMessageSeq: 11,
      getAccountId: async () => 'account-1', readChangesCursor: async () => 3,
      writeChangesCursor: async () => { events.push('cursor'); },
      refreshAccountSettingsForMinimumVersion: async version => { events.push(`settings:${version}`); },
      applyPendingQueueState: state => { events.push(`pending:${state.pendingVersion}`); },
      reconcilePendingExecutionRunTarget: runId => { events.push(`run:${runId}`); },
      syncSessionSnapshotFromServer: async (request: { observeTranscriptSeq?: (seq: number) => void }) => {
        events.push('detail');
        if (seq !== undefined) request.observeTranscriptSeq?.(seq);
        return true;
      },
      catchUpSessionMessages: async ({ afterSeq }) => {
        events.push('transcript');
        replayed.push(...[11, 12, 13].filter(messageSeq => messageSeq > afterSeq));
      },
      onDebug: vi.fn(),
    });
    expect(events).toEqual(['settings:7', 'pending:3', 'run:offline-run', 'detail',
      ...(seq === 11 ? [] : ['transcript']), 'cursor']);
    expect(replayed).toEqual(seq === 11 ? [] : [12, 13]);
  });

  it('resumes the same gap under the renewed sign-in after the continuation refused the old one', async () => {
    const refusal = createAuthenticationHttpStatusError(401, 'Sign-in expired');
    const pending = { cursor: 204, kind: 'session' as const, entityId: 's1', changedAt: 204,
      hint: { pendingCount: 1, pendingVersion: 4 } };
    fetchChanges.mockImplementation(async ({ token, after }: { token: string; after: number }) => {
      if (after === 3) return { status: 'ok', response: { changes: [], nextCursor: 203, full: true } };
      return token === 'expired' ? { status: 'error', error: refusal }
        : { status: 'ok', response: { changes: [pending], nextCursor: 204 } };
    });
    const cursor = createChangesCursorStore();
    const applyPendingQueueState = vi.fn();
    const catchUpSessionMessages = vi.fn(async () => {});
    const syncSessionSnapshotFromServer = vi.fn(async ({ observeTranscriptSeq }: { observeTranscriptSeq?: (seq: number) => void }) => {
      observeTranscriptSeq?.(11);
      return true;
    });
    const reconnect = (token: string) => runSessionChangesSyncOnConnect({
      reason: 'reconnect', token, sessionId: 's1', lastObservedMessageSeq: 11,
      getAccountId: async () => 'account-1', ...cursor,
      catchUpSessionMessages, syncSessionSnapshotFromServer, applyPendingQueueState, onDebug: vi.fn(),
    });

    await expect(reconnect('expired')).rejects.toBe(refusal);
    expect(applyPendingQueueState).not.toHaveBeenCalled();
    expect(syncSessionSnapshotFromServer).not.toHaveBeenCalled();
    expect(await cursor.readChangesCursor('account-1')).toBe(3);

    await reconnect('renewed');

    expect(fetchChanges.mock.calls.map(([request]) => [request.token, request.after])).toEqual([
      ['expired', 3], ['expired', 203], ['renewed', 3], ['renewed', 203],
    ]);
    expect(applyPendingQueueState).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ pendingVersion: 4 }));
    expect(syncSessionSnapshotFromServer).toHaveBeenCalledOnce();
    expect(catchUpSessionMessages).not.toHaveBeenCalled();
    expect(await cursor.readChangesCursor('account-1')).toBe(204);
  });

  it.each([false, true])('catches up before propagating a reconnect snapshot error (append hint: %s)', async (appendHint) => {
    const snapshotError = new Error('metadata_privacy_upgrade_required');
    fetchChanges.mockResolvedValueOnce({ status: 'ok', response: { nextCursor: 4, changes: [
      { kind: 'session', entityId: 's1', cursor: 4, changedAt: 4,
        hint: appendHint ? { lastMessageSeq: 13 } : { pendingCount: 1, pendingVersion: 3 } },
    ] } });
    const cursor = createChangesCursorStore();
    const events: string[] = [];
    const catchUpSessionMessages = vi.fn(async () => { events.push('messages'); });
    await expect(runSessionChangesSyncOnConnect({
      reason: 'reconnect', token: 'token-1', sessionId: 's1', lastObservedMessageSeq: 11,
      getAccountId: async () => 'account-1', ...cursor, catchUpSessionMessages,
      syncSessionSnapshotFromServer: async ({ observeTranscriptSeq }) => {
        events.push('detail');
        observeTranscriptSeq?.(13);
        throw snapshotError;
      },
      onDebug: vi.fn(),
    })).rejects.toBe(snapshotError);

    expect(catchUpSessionMessages).toHaveBeenCalledExactlyOnceWith({ afterSeq: 11 });
    expect(events).toEqual(appendHint ? ['messages', 'detail'] : ['detail', 'messages']);
    expect(await cursor.readChangesCursor('account-1')).toBe(3);
    expect(cursor.writeChangesCursor).not.toHaveBeenCalled();
  });

  it.each([true, undefined])('retains the reconnect cursor until catalog recovery succeeds (full: %s)', async (full) => {
    const changesCursor = createChangesCursorStore(3);
    const changes = Array.from({ length: full ? 1 : 200 }, (_, index) => ({
      cursor: index + 4,
      kind: 'session',
      entityId: `session-${index}`,
      changedAt: index + 4,
      hint: null,
    }));
    fetchChanges.mockImplementation(async ({ after }) => ({ status: 'ok', response: after === 3
      ? { changes, nextCursor: 203, ...(full ? { full } : {}) }
      : { changes: [], nextCursor: 203, full: false },
    }));
    const refreshDemandedAccountCatalogs = vi.fn(async () => {});
    refreshDemandedAccountCatalogs
      .mockRejectedValueOnce(new Error('Catalog unavailable'))
      .mockRejectedValueOnce(new Error('Catalog unavailable'));
    const catchUpSessionMessages = vi.fn(async () => {});
    const syncSessionSnapshotFromServer = vi.fn(async () => true);
    const params = {
      reason: 'reconnect' as const,
      token: 'token-1',
      sessionId: 's1',
      lastObservedMessageSeq: 11,
      getAccountId: async () => 'account-1',
      ...changesCursor,
      catchUpSessionMessages,
      syncSessionSnapshotFromServer,
      refreshDemandedAccountCatalogs,
      onDebug: vi.fn(),
    };

    for (const attempt of [1, 2]) {
      await runSessionChangesSyncOnConnect(params);
      expect(catchUpSessionMessages).not.toHaveBeenCalled();
      expect(syncSessionSnapshotFromServer).not.toHaveBeenCalled();
      expect(refreshDemandedAccountCatalogs).toHaveBeenCalledTimes(attempt);
      expect(fetchChanges).toHaveBeenCalledTimes(attempt * 2);
      expect(await changesCursor.readChangesCursor('account-1')).toBe(3);
    }

    await runSessionChangesSyncOnConnect(params);
    expect(fetchChanges.mock.calls.map(([request]) => request.after)).toEqual([3, 203, 3, 203, 3, 203]);
    expect(changesCursor.writeChangesCursor).toHaveBeenCalledTimes(1);
    expect(await changesCursor.readChangesCursor('account-1')).toBe(203);
  });

  it('force-refreshes settings for cursor-gone reconnect and advances only after transcript and snapshot convergence', async () => {
    const events: string[] = [];
    fetchChanges.mockResolvedValueOnce({ status: 'cursor-gone', currentCursor: 12 });

    await runSessionChangesSyncOnConnect({
      reason: 'reconnect',
      token: 'token-1',
      sessionId: 's1',
      lastObservedMessageSeq: 11,
      getAccountId: async () => 'account-1',
      readChangesCursor: async () => 3,
      writeChangesCursor: async (_accountId, cursor) => { events.push(`cursor:${cursor}`); },
      catchUpSessionMessages: async () => { events.push('transcript'); },
      syncSessionSnapshotFromServer: async () => {
        events.push('snapshot');
        return false;
      },
      refreshAccountSettingsForMinimumVersion: async (version) => { events.push(`settings:${version ?? 'force'}`); },
      applyPendingQueueState: vi.fn(),
      onDebug: vi.fn(),
    });

    expect(events).toEqual(['transcript', 'settings:force', 'snapshot']);
  });

  it('uses snapshot-only convergence without advancing the cursor when the changes route is unsupported', async () => {
    const changesCursor = createChangesCursorStore();
    const catchUpSessionMessages = vi.fn(async () => {});
    const syncSessionSnapshotFromServer = vi.fn(async () => true);
    const refreshAccountSettingsForMinimumVersion = vi.fn(async () => {});
    fetchChanges.mockResolvedValueOnce({ status: 'error', error: new Error('404') });

    await runSessionChangesSyncOnConnect({
      reason: 'reconnect',
      token: 'token-1',
      sessionId: 's1',
      lastObservedMessageSeq: 11,
      getAccountId: async () => 'account-1',
      ...changesCursor,
      catchUpSessionMessages,
      syncSessionSnapshotFromServer,
      refreshAccountSettingsForMinimumVersion,
      applyPendingQueueState: vi.fn(),
      onDebug: vi.fn(),
    });

    expect(refreshAccountSettingsForMinimumVersion).toHaveBeenCalledWith(null);
    expect(catchUpSessionMessages).toHaveBeenCalledTimes(1);
    expect(syncSessionSnapshotFromServer).toHaveBeenCalledTimes(1);
    expect(changesCursor.writeChangesCursor).not.toHaveBeenCalled();
  });

  it('applies pending queue hints from relevant session changes', async () => {
    const changesCursor = createChangesCursorStore();
    const applyPendingQueueState = vi.fn();
    fetchChanges.mockResolvedValueOnce({
      status: 'ok',
      response: {
        nextCursor: 8,
        changes: [
          {
            cursor: 4,
            kind: 'session',
            entityId: 's1',
            changedAt: 123,
            hint: { pendingCount: 0, pendingVersion: 7 },
          },
        ],
      },
    });

    await runSessionChangesSyncOnConnect({
      reason: 'connect',
      token: 'token-1',
      sessionId: 's1',
      lastObservedMessageSeq: 0,
      getAccountId: async () => 'account-1',
      ...changesCursor,
      catchUpSessionMessages: vi.fn(),
      syncSessionSnapshotFromServer: vi.fn(),
      applyPendingQueueState,
      onDebug: vi.fn(),
    });

    expect(applyPendingQueueState).toHaveBeenCalledWith({
      known: true,
      pendingCount: 0,
      pendingBlockedCount: 0,
      pendingVersion: 7,
    });
    expect(changesCursor.writeChangesCursor).toHaveBeenCalledWith('account-1', 8);
  });

  it('names every Execution Run with waiting messages once, without waiting for them', async () => {
    const events: string[] = [];
    fetchChanges.mockResolvedValueOnce({
      status: 'ok',
      response: {
        nextCursor: 8,
        changes: [
          {
            cursor: 4,
            kind: 'session',
            entityId: 's1',
            changedAt: 123,
            hint: {
              pendingCount: 3,
              pendingVersion: 7,
              pendingExecutionRunIds: ['run-a', 'run-b', 'run-a'],
            },
          },
        ],
      },
    });

    await runSessionChangesSyncOnConnect({
      reason: 'connect',
      token: 'token-1',
      sessionId: 's1',
      lastObservedMessageSeq: 0,
      getAccountId: async () => 'account-1',
      readChangesCursor: async () => 3,
      writeChangesCursor: async (_accountId, cursor) => { events.push(`cursor:${cursor}`); },
      catchUpSessionMessages: vi.fn(),
      syncSessionSnapshotFromServer: vi.fn(async () => true),
      applyPendingQueueState: () => { events.push('pending'); },
      // Reopening a Run needs the started Session, which must not wait for that Run here.
      reconcilePendingExecutionRunTarget: runId => {
        events.push(`target:${runId}`);
        return new Promise<void>(() => {});
      },
      onDebug: vi.fn(),
    });

    expect(events).toEqual(['pending', 'target:run-a', 'target:run-b', 'cursor:8']);
  });

  it('recovers exact Pending targets when a later ordinary Session hint replaced the Pending counters', async () => {
    const events: string[] = [];
    fetchChanges.mockResolvedValueOnce({
      status: 'ok',
      response: {
        nextCursor: 8,
        changes: [{
          cursor: 4,
          kind: 'session',
          entityId: 's1',
          changedAt: 123,
          hint: { lastMessageSeq: 0, pendingExecutionRunIds: ['run-offline'] },
        }],
      },
    });

    await runSessionChangesSyncOnConnect({
      reason: 'connect',
      token: 'token-1',
      sessionId: 's1',
      lastObservedMessageSeq: 0,
      getAccountId: async () => 'account-1',
      readChangesCursor: async () => 3,
      writeChangesCursor: async (_accountId, cursor) => { events.push(`cursor:${cursor}`); },
      catchUpSessionMessages: vi.fn(),
      syncSessionSnapshotFromServer: vi.fn(async () => true),
      applyPendingQueueState: () => { events.push('pending'); },
      reconcilePendingExecutionRunTarget: async (runId) => { events.push(`target:${runId}`); },
      onDebug: vi.fn(),
    });

    expect(events).toEqual(['target:run-offline', 'cursor:8']);
  });

  it.each([true, false])('reads one snapshot after transcript catch-up for a reconnect with a share change (success: %s)', async (snapshotSucceeded) => {
    fetchChanges.mockResolvedValueOnce({ status: 'ok', response: { nextCursor: 6, changes: [
      { cursor: 4, kind: 'share', entityId: 's1', changedAt: 123 },
    ] } });
    const changesCursor = createChangesCursorStore();
    const events: string[] = [];
    const catchUpSessionMessages = vi.fn(async () => { events.push('transcript'); });
    const syncSessionSnapshotFromServer = vi.fn(async () => {
      events.push('snapshot');
      return snapshotSucceeded;
    });

    await runSessionChangesSyncOnConnect({
      reason: 'reconnect', token: 'token-1', sessionId: 's1', lastObservedMessageSeq: 9,
      getAccountId: async () => 'account-1', ...changesCursor,
      catchUpSessionMessages, syncSessionSnapshotFromServer, onDebug: vi.fn(),
    });

    expect(catchUpSessionMessages).toHaveBeenCalledWith({ afterSeq: 9 });
    expect(syncSessionSnapshotFromServer).toHaveBeenCalledWith({ reason: 'reconnect', observeTranscriptSeq: expect.any(Function) });
    expect(await changesCursor.readChangesCursor('account-1')).toBe(snapshotSucceeded ? 6 : 3);
    expect(events).toEqual(['transcript', 'snapshot']);
  });

  it('does not advance the changes cursor when reconnect transcript catch-up fails', async () => {
    const changesCursor = createChangesCursorStore();
    const syncSessionSnapshotFromServer = vi.fn();
    const catchUpSessionMessages = vi.fn(async () => {
      throw new Error('transcript unavailable');
    });
    fetchChanges.mockResolvedValueOnce({
      status: 'ok',
      response: {
        nextCursor: 6,
        changes: [
          {
            cursor: 4,
            kind: 'session',
            entityId: 's1',
            changedAt: 123,
            hint: { lastMessageSeq: 10 },
          },
        ],
      },
    });

    await runSessionChangesSyncOnConnect({
      reason: 'reconnect',
      token: 'token-1',
      sessionId: 's1',
      lastObservedMessageSeq: 9,
      getAccountId: async () => 'account-1',
      ...changesCursor,
      catchUpSessionMessages,
      syncSessionSnapshotFromServer: vi.fn(async () => true),
      applyPendingQueueState: vi.fn(),
      onDebug: vi.fn(),
    });

    expect(catchUpSessionMessages).toHaveBeenCalledWith({
      afterSeq: 9,
    });
    expect(changesCursor.writeChangesCursor).not.toHaveBeenCalled();
  });

  it('uses the exact reconnect cursor for fallback catch-up requests', async () => {
    const changesCursor = createChangesCursorStore();
    const catchUpSessionMessages = vi.fn();
    fetchChanges.mockResolvedValueOnce({
      status: 'cursor-gone',
      currentCursor: 12,
    });

    await runSessionChangesSyncOnConnect({
      reason: 'reconnect',
      token: 'token-1',
      sessionId: 's1',
      lastObservedMessageSeq: 11,
      getAccountId: async () => 'account-1',
      ...changesCursor,
      catchUpSessionMessages,
      syncSessionSnapshotFromServer: vi.fn(),
      applyPendingQueueState: vi.fn(),
      onDebug: vi.fn(),
    });

    expect(catchUpSessionMessages).toHaveBeenCalledWith({
      afterSeq: 11,
    });
  });

  it('does not let one live session advance another live session past its pending hint', async () => {
    const firstSessionCursor = createChangesCursorStore(0);
    const secondSessionCursor = createChangesCursorStore(0);
    fetchChanges.mockImplementation(async ({ after }: { after: number }) => ({
      status: 'ok',
      response: {
        changes: after < 9
          ? [
              {
                cursor: 9,
                kind: 'session',
                entityId: 's2',
                changedAt: 900,
                hint: { pendingCount: 1, pendingVersion: 4 },
              },
            ]
          : [],
        nextCursor: 9,
      },
    }));

    await runSessionChangesSyncOnConnect({
      reason: 'connect',
      token: 'token-1',
      sessionId: 's1',
      lastObservedMessageSeq: 0,
      getAccountId: async () => 'account-1',
      ...firstSessionCursor,
      catchUpSessionMessages: vi.fn(),
      syncSessionSnapshotFromServer: vi.fn(),
      applyPendingQueueState: vi.fn(),
      onDebug: vi.fn(),
    });

    const applyPendingQueueStateForSecondSession = vi.fn();
    await runSessionChangesSyncOnConnect({
      reason: 'connect',
      token: 'token-1',
      sessionId: 's2',
      lastObservedMessageSeq: 0,
      getAccountId: async () => 'account-1',
      ...secondSessionCursor,
      catchUpSessionMessages: vi.fn(),
      syncSessionSnapshotFromServer: vi.fn(),
      applyPendingQueueState: applyPendingQueueStateForSecondSession,
      onDebug: vi.fn(),
    });

    expect(applyPendingQueueStateForSecondSession).toHaveBeenCalledWith({
      known: true,
      pendingCount: 1,
      pendingBlockedCount: 0,
      pendingVersion: 4,
    });
  });

  it('redacts reconnect catch-up diagnostics', async () => {
    const onDebug = vi.fn();
    fetchChanges.mockResolvedValueOnce({
      status: 'cursor-gone',
      currentCursor: 8,
    });

    await runSessionChangesSyncOnConnect({
      reason: 'reconnect',
      token: 'token-1',
      sessionId: 's1',
      lastObservedMessageSeq: 0,
      getAccountId: async () => 'account-1',
      ...createChangesCursorStore(),
      catchUpSessionMessages: async () => {
        throw new AxiosError('Request failed with Authorization: Bearer MESSAGE_SECRET', 'ERR_BAD_RESPONSE', {
          method: 'get',
          url: 'https://api.example.test/v1/sessions/s1/messages?token=QUERY_SECRET',
          headers: new AxiosHeaders({ Authorization: 'Bearer HEADER_SECRET' }),
          data: { access_token: 'BODY_SECRET' },
        });
      },
      syncSessionSnapshotFromServer: vi.fn(),
      applyPendingQueueState: vi.fn(),
      onDebug,
    });

    const payload = JSON.stringify(onDebug.mock.calls.at(-1)?.[1]);
    expect(payload).toContain('https://api.example.test/v1/sessions/s1/messages');
    expect(payload).not.toContain('MESSAGE_SECRET');
    expect(payload).not.toContain('QUERY_SECRET');
    expect(payload).not.toContain('HEADER_SECRET');
    expect(payload).not.toContain('BODY_SECRET');
    expect(payload).not.toContain('"headers"');
    expect(payload).not.toContain('"data"');
  });
});
