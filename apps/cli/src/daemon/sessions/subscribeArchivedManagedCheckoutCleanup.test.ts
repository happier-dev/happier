import { describe, expect, it, vi } from 'vitest';

import { createArchivedManagedCheckoutExitRetry, subscribeArchivedManagedCheckoutCleanup } from './subscribeArchivedManagedCheckoutCleanup';
import { readManagedCheckoutAccountUse } from './readManagedCheckoutAccountUse';

describe('archived managed checkout cleanup', () => {
  it('uses one complete Account inventory for several archived checkouts in one reconnect pass', async () => {
    const accountSessions = 10_000;
    const pageSize = 50;
    let pageRequests = 0;
    let sessionRows = 0;
    let privateReads = 0;
    const cleanup = async (sessionId: string, pass?: Parameters<typeof readManagedCheckoutAccountUse>[0]['pass']) => {
      expect(await readManagedCheckoutAccountUse({ sessionId, machineId: 'controller', managedId: sessionId,
        scopeKey: 'same-home-account-token', pass,
        readManagedId: async () => { privateReads += 1; return 'another-sandbox'; },
        fetchPage: async cursor => {
          pageRequests += 1;
          const start = cursor ? Number(cursor) : 0;
          const count = Math.min(pageSize, accountSessions - start);
          sessionRows += count;
          return { sessions: Array.from({ length: count }, (_, index) => ({
            id: `session-${start + index}`, computerMachineBinding: {
              machineId: (start + index) % 100 === 0 ? 'controller' : 'another-controller',
            },
          })), hasNext: start + count < accountSessions,
            nextCursor: start + count < accountSessions ? String(start + count) : null };
        },
      })).toBe(false);
    };
    const stop = subscribeArchivedManagedCheckoutCleanup({
      onSessionArchivedStateChange: () => () => {},
      listRetainedSessionIds: async () => ['checkout-a', 'checkout-b', 'checkout-c'],
      listRequesterSessionIds: async () => [], cleanup,
    });
    expect(await stop.reconcile()).toEqual({ failedSessionIds: [] });
    expect({ pageRequests, sessionRows, privateReads }).toEqual({ pageRequests: 200, sessionRows: 10_000, privateReads: 100 });
    expect(await stop.reconcile()).toEqual({ failedSessionIds: [] });
    expect({ pageRequests, sessionRows, privateReads }).toEqual({ pageRequests: 400, sessionRows: 20_000, privateReads: 200 });
  });

  it('uses the archive wake and reconciles missed archived Sessions from retained directory records', async () => {
    let archived: ((change: { sessionId: string; archived: boolean }) => void | Promise<void>) | undefined;
    const cleanup = vi.fn(async (_sessionId: string) => {});
    const stop = subscribeArchivedManagedCheckoutCleanup({
      onSessionArchivedStateChange: listener => { archived = listener; return () => { archived = undefined; }; },
      listRetainedSessionIds: async () => ['clean', 'dirty'],
      listRequesterSessionIds: async () => [],
      cleanup,
    });
    await archived?.({ sessionId: 'clean', archived: true });
    await archived?.({ sessionId: 'unrelated', archived: false });
    await stop.reconcile();
    expect(cleanup.mock.calls.map(call => call[0])).toEqual(['clean', 'clean', 'dirty']);
    stop.dispose();
    expect(archived).toBeUndefined();
  });

  it('reconciles a native managed checkout without a managed directory record from retained requester custody', async () => {
    const cleanup = vi.fn(async (_sessionId: string) => {});
    const stop = subscribeArchivedManagedCheckoutCleanup({
      onSessionArchivedStateChange: () => () => {},
      listRetainedSessionIds: async () => [],
      listRequesterSessionIds: async () => ['native-checkout'],
      cleanup,
    });
    await stop.reconcile();
    expect(cleanup.mock.calls.map(call => call[0])).toEqual(['native-checkout']);
  });

  it('continues past an unavailable target so another archived checkout can retire', async () => {
    const cleanup = vi.fn(async (sessionId: string) => {
      if (sessionId === 'offline') throw new Error('target_offline');
    });
    const stop = subscribeArchivedManagedCheckoutCleanup({
      onSessionArchivedStateChange: () => () => {},
      listRetainedSessionIds: async () => ['offline', 'clean'],
      listRequesterSessionIds: async () => [],
      cleanup,
    });
    expect(await stop.reconcile()).toEqual({ failedSessionIds: ['offline'] });
    expect(cleanup.mock.calls.map(call => call[0])).toEqual(['offline', 'clean']);
  });

  it('still reconciles retained directories when requester custody inventory is unavailable', async () => {
    const cleanup = vi.fn(async (_sessionId: string) => {});
    const stop = subscribeArchivedManagedCheckoutCleanup({
      onSessionArchivedStateChange: () => () => {},
      listRetainedSessionIds: async () => ['retained-directory'],
      listRequesterSessionIds: async () => null,
      cleanup,
    });
    await stop.reconcile();
    expect(cleanup.mock.calls.map(call => call[0])).toEqual(['retained-directory']);
  });

  it('does not delay the Account change cursor while a target is offline', async () => {
    let archived: ((change: { sessionId: string; archived: boolean }) => void | Promise<void>) | undefined;
    let release!: () => void;
    const cleanupPending = new Promise<void>(resolve => { release = resolve; });
    const stop = subscribeArchivedManagedCheckoutCleanup({
      onSessionArchivedStateChange: listener => { archived = listener; return () => {}; },
      listRetainedSessionIds: async () => [], listRequesterSessionIds: async () => [],
      cleanup: async () => { await cleanupPending; },
    });
    expect(archived?.({ sessionId: 'offline', archived: true })).toBeUndefined();
    release();
    stop.dispose();
  });

  it('retries an archived checkout when another Session on its sandbox exits', async () => {
    let otherSessionActive = true;
    const retired: string[] = [];
    const retry = createArchivedManagedCheckoutExitRetry(async sessionId => {
      if (otherSessionActive) retry.defer(sessionId);
      else retired.push(sessionId);
    });
    retry.defer('archived');
    await retry.onSessionExit();
    expect(retired).toEqual([]);
    otherSessionActive = false;
    await retry.onSessionExit();
    expect(retired).toEqual(['archived']);
  });
});
