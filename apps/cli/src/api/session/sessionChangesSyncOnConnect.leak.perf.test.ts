import { beforeEach, describe, expect, it, vi } from 'vitest';

const { fetchChanges } = vi.hoisted(() => ({
  fetchChanges: vi.fn(),
}));

vi.mock('../changes', () => ({
  fetchChanges,
}));

vi.mock('@/api/connection/requestSupervision/reportRequestOutcomeToSupervisor', () => ({
  handleRequestAuthenticationFailure: vi.fn(() => false),
}));

vi.mock('@/plugins/runtime/context/pluginAccountSettingsChangeBroker', () => ({
  publishPluginAccountSettingsWatchInvalidation: vi.fn(),
  readPluginAccountSettingsWatchInvalidations: () => [],
}));

import {
  accountWakeNeedsHostChangesRead,
  registerAccountWakeConsumer,
  runSessionChangesSyncOnConnect,
} from './sessionChangesSyncOnConnect';

function pushedSessionWake(after: number, nextCursor: number, entityId: string) {
  return {
    body: {
      t: 'account-change',
      changeKinds: ['session'],
      entityIds: [entityId],
      rows: {
        v: 1,
        after,
        page: {
          nextCursor,
          changes: [
            { cursor: nextCursor, kind: 'session', entityId, changedAt: nextCursor * 100, hint: null },
          ],
        },
      },
    },
  };
}

function pushedAccountWake(after: number, nextCursor: number) {
  return {
    body: {
      t: 'account-change',
      changeKinds: ['account'],
      entityIds: ['self'],
      rows: {
        v: 1,
        after,
        page: {
          nextCursor,
          changes: [
            { cursor: nextCursor, kind: 'account', entityId: 'self', changedAt: nextCursor * 100, hint: { settingsVersion: 2 } },
          ],
        },
      },
    },
  };
}

describe('sessionChangesSyncOnConnect long-running memory & wake-storm contracts', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('drops unapplyable gapped pushed pages instead of retaining them forever and causing a permanent host-wide wake storm', async () => {
    const token = 'gap-storm-token';
    const releaseS1 = registerAccountWakeConsumer(token, {
      sessionId: 's1',
      receivesWakes: () => true,
      sessionPushesCurrent: () => true,
    });
    const releaseS2 = registerAccountWakeConsumer(token, {
      sessionId: 's2',
      receivesWakes: () => true,
      sessionPushesCurrent: () => true,
    });

    try {
      const cursors = new Map<string, number>([['s1', 10], ['s2', 10]]);
      const syncAll = async () => {
        for (const sessionId of ['s1', 's2']) {
          await runSessionChangesSyncOnConnect({
            reason: 'live',
            token,
            sessionId,
            lastObservedMessageSeq: 0,
            getAccountId: async () => 'acct-1',
            readChangesCursor: async () => cursors.get(sessionId)!,
            writeChangesCursor: async (_acct, next) => { cursors.set(sessionId, next); },
            catchUpSessionMessages: async () => {},
            syncSessionSnapshotFromServer: async () => true,
            refreshAccountSettingsForMinimumVersion: async () => {},
            onDebug: vi.fn(),
          });
        }
      };

      // Cursor 11 was skipped (gap): pushed wakes for another session start at after=12.
      for (let i = 0; i < 30; i += 1) {
        const wake = pushedSessionWake(12 + i, 13 + i, 'other-session');
        if (accountWakeNeedsHostChangesRead({ token, wake })) {
          await syncAll();
        }
      }
      expect(fetchChanges).toHaveBeenCalledTimes(0);

      // Cost contract: unrelated non-pushed wakes must NOT wake the host because of stale gapped pages.
      let unrelatedWakesTriggered = 0;
      for (let i = 0; i < 50; i += 1) {
        const machineWake = { body: { t: 'account-change', changeKinds: ['machine'], entityIds: [`m-${i}`] } };
        if (accountWakeNeedsHostChangesRead({ token, wake: machineWake })) {
          unrelatedWakesTriggered += 1;
        }
      }
      expect(unrelatedWakesTriggered).toBe(0);

      // Correctness contract: a subsequent consumed wake still triggers exact HTTP catch-up from cursor 10.
      fetchChanges.mockResolvedValueOnce({
        status: 'ok',
        response: {
          nextCursor: 43,
          changes: [
            { cursor: 43, kind: 'account', entityId: 'self', changedAt: 4300, hint: { settingsVersion: 2 } },
          ],
        },
      });
      const consumedWake = pushedAccountWake(42, 43);
      expect(accountWakeNeedsHostChangesRead({ token, wake: consumedWake })).toBe(true);
      await syncAll();
      expect(fetchChanges).toHaveBeenCalledTimes(1);
      expect(cursors.get('s1')).toBe(43);
      expect(cursors.get('s2')).toBe(43);
    } finally {
      releaseS1();
      releaseS2();
    }
  });

  it('bounds held pushed pages for a non-draining consumer and preserves consumed catch-up recovery', async () => {
    const token = 'non-draining-token';
    const release = registerAccountWakeConsumer(token, {
      sessionId: 's-idle',
      receivesWakes: () => true,
      sessionPushesCurrent: () => true,
    });

    try {
      // Simulate 500 unconsumed pushed wakes arriving while consumer does not drain (e.g. V2 changes disabled / stalled).
      for (let i = 0; i < 500; i += 1) {
        accountWakeNeedsHostChangesRead({ token, wake: pushedSessionWake(i, i + 1, 'other-session') });
      }

      // Once overflowed with only unconsumed wakes, unrelated non-pushed wakes must not keep triggering host reads.
      const unrelatedWake = { body: { t: 'account-change', changeKinds: ['machine'], entityIds: ['m-1'] } };
      expect(accountWakeNeedsHostChangesRead({ token, wake: unrelatedWake })).toBe(false);

      // If a consumed wake arrives while overflowed, it MUST still demand a read and recover via HTTP.
      expect(accountWakeNeedsHostChangesRead({ token, wake: pushedAccountWake(500, 501) })).toBe(true);
      expect(accountWakeNeedsHostChangesRead({ token, wake: unrelatedWake })).toBe(true);

      let cursor = 0;
      fetchChanges.mockResolvedValueOnce({
        status: 'ok',
        response: {
          nextCursor: 501,
          changes: [{ cursor: 501, kind: 'account', entityId: 'self', changedAt: 50_100, hint: { settingsVersion: 3 } }],
        },
      });
      await runSessionChangesSyncOnConnect({
        reason: 'live',
        token,
        sessionId: 's-idle',
        lastObservedMessageSeq: 0,
        getAccountId: async () => 'acct-1',
        readChangesCursor: async () => cursor,
        writeChangesCursor: async (_acct, next) => { cursor = next; },
        catchUpSessionMessages: async () => {},
        syncSessionSnapshotFromServer: async () => true,
        refreshAccountSettingsForMinimumVersion: async () => {},
        onDebug: vi.fn(),
      });
      expect(fetchChanges).toHaveBeenCalledTimes(1);
      expect(cursor).toBe(501);
      expect(accountWakeNeedsHostChangesRead({ token, wake: unrelatedWake })).toBe(false);
    } finally {
      release();
    }
  });
});
