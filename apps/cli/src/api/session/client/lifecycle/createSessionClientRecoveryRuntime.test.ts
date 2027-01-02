import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { encryptSessionPayload, type SessionStoredContentCryptoContext } from '@/session/transport/encryption/sessionEncryptionContext';
import { fetchSessionSnapshotUpdateFromServer } from '../../snapshotSync';
import { HttpStatusError } from '@/api/client/httpStatusError';
import type { Update } from '@/api/types';
import { readHostedSessionScope, runAddedHostedSession, runInHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { createSessionClientRecoveryRuntime } from './createSessionClientRecoveryRuntime';

const axiosGetMock = vi.hoisted(() => vi.fn());

vi.mock('axios', async (importOriginal) => {
  const actual = await importOriginal<typeof import('axios')>();
  return {
    ...actual,
    default: {
      ...actual.default,
      get: axiosGetMock,
      isAxiosError: actual.default.isAxiosError,
    },
    get: axiosGetMock,
    isAxiosError: actual.isAxiosError,
  };
});

describe('createSessionClientRecoveryRuntime startup catch-up ownership', () => {
  it('keeps each Session changes opt-in when reconnect runs outside its scope', async () => {
    vi.stubEnv('HAPPY_ENABLE_V2_CHANGES', '0');
    const runtimes = await Promise.all(['1', '0'].map(value => runInHostedSessionScope({ environment: {
      NODE_ENV: 'test',
      HAPPY_ENABLE_V2_CHANGES: value,
    } }, async () => {
      await Promise.resolve();
      return createRuntime();
    })));
    axiosGetMock.mockImplementation(async (url: string) => ({ status: 200, data:
      new URL(url).pathname === '/v1/account/profile' ? { id: 'account-1' } : { changes: [], nextCursor: 0 },
    }));
    await Promise.all(runtimes.map(runtime => runtime.syncChangesOnConnect({ reason: 'reconnect' })));
    expect(axiosGetMock.mock.calls.filter(([url]) => new URL(String(url)).pathname === '/v2/changes')).toHaveLength(1);
  });
  beforeEach(() => {
    vi.useFakeTimers();
    axiosGetMock.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  function createRuntime(params: Readonly<{
    lastObservedSeq?: number;
    handleUpdate?: (update: Update) => void;
    accountChangesEnabled?: boolean;
    crypto?: SessionStoredContentCryptoContext;
    syncSnapshot?: Parameters<typeof createSessionClientRecoveryRuntime>[0]['syncSessionSnapshotFromServer'];
    authenticatedAccountId?: string;
    reconcilePendingExecutionRunTarget?: (runId: string) => Promise<void>;
  }> = {}) {
    return createSessionClientRecoveryRuntime({
      ...(params.crypto ?? { mode: 'plain', ctx: null }),
      token: 'token',
      ...(params.authenticatedAccountId ? { authenticatedAccountId: params.authenticatedAccountId } : {}),
      sessionId: 's1',
      accountChangesEnabled: params.accountChangesEnabled ?? true,
      getClosed: () => false,
      getSessionConnectionSupervisor: () => null,
      getLastObservedMessageSeq: () => params.lastObservedSeq ?? 0,
      handleUpdate: params.handleUpdate ?? (() => {}),
      syncSessionSnapshotFromServer: params.syncSnapshot ?? (async () => true),
      applyPendingQueueState: () => {},
      reconcilePendingExecutionRunTarget: params.reconcilePendingExecutionRunTarget,
    });
  }

  it('keeps recovering changes on reconnect with the host Account while Profile is rate limited', async () => {
    vi.stubEnv('HAPPY_ENABLE_V2_CHANGES', '1');
    axiosGetMock.mockImplementation(async (url: string) => {
      if (new URL(url).pathname === '/v2/changes') return { status: 200, data: { changes: [], nextCursor: 0 } };
      throw new HttpStatusError(429, 'rate limited');
    });
    const runtime = await runInHostedSessionScope({
      environment: { NODE_ENV: 'test', HAPPY_ENABLE_V2_CHANGES: '1' },
    }, async () => {
      readHostedSessionScope()!.readAdmittedInstalledAccountId = token => token === 'token' ? 'account-1' : undefined;
      return createRuntime();
    });

    await runtime.syncChangesOnConnect({ reason: 'connect' });
    await runtime.syncChangesOnConnect({ reason: 'reconnect' });

    expect(axiosGetMock.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual(['/v2/changes', '/v2/changes']);
  });

  it('uses the admitted Account for changes recovery without reading Profile', async () => {
    vi.stubEnv('HAPPY_ENABLE_V2_CHANGES', '1');
    const routes: string[] = [];
    axiosGetMock.mockImplementation(async (url: string) => {
      const path = new URL(url).pathname;
      routes.push(path);
      return { status: 200, data: path === '/v1/account/profile'
        ? { id: 'account-1' }
        : { changes: [], nextCursor: 0 } };
    });
    const runtime = createRuntime({ authenticatedAccountId: 'account-1' });

    await runtime.syncChangesOnConnect({ reason: 'connect' });
    await expect(runtime.getAccountId()).resolves.toBe('account-1');
    expect(routes).toEqual(['/v2/changes']);
  });

  it('continues a newborn Session from the daemon checkpoint only for its admitted Home and Account', async () => {
    vi.stubEnv('HAPPY_ENABLE_V2_CHANGES', '1');
    const origin = 'http://home.example.test';
    const after: Array<string | null> = [];
    axiosGetMock.mockImplementation(async (url: string) => {
      after.push(new URL(url).searchParams.get('after'));
      return { status: 200, data: { changes: [], nextCursor: 350 } };
    });
    const checkpoint = { accountId: 'account-1', sessionId: 's1', serverHttpBaseUrl: origin, after: 349 };
    for (const [serverHttpBaseUrl, accountId, sessionId] of [
      [origin, 'account-1', 's1'],
      ['http://other-home.example.test', 'account-1', 's1'],
      [origin, 'account-2', 's1'],
      [origin, 'account-1', 'other-session'],
    ] as const) {
      await runAddedHostedSession({ environment: { HAPPY_ENABLE_V2_CHANGES: '1' }, workingDirectory: '/workspace', end: () => {},
        accountChangesCheckpoint: checkpoint }, () => createSessionClientRecoveryRuntime({
        mode: 'plain', ctx: null, token: 'token', sessionId, serverUrl: serverHttpBaseUrl,
        authenticatedAccountId: accountId, getClosed: () => false, getSessionConnectionSupervisor: () => null,
        getLastObservedMessageSeq: () => 0, handleUpdate: () => {}, syncSessionSnapshotFromServer: async () => true,
        applyPendingQueueState: () => {},
      }).syncChangesOnConnect({ reason: 'connect' }));
    }
    expect(after).toEqual(['349', '0', '0', '0']);
  });

  it.each([
    { name: 'ordinary Session rows', hint: { workflowOriginUnchangedSinceCursor: 349 }, workflowWake: false },
    { name: 'delivery before first connect', hint: { kind: 'workflow-run-delivery' }, workflowWake: true },
    { name: 'a Home without the Workflow hint', hint: {}, workflowWake: true },
  ])('replays $name from the authenticated pre-birth checkpoint', async ({ hint, workflowWake }) => {
    const origin = 'http://home.example.test';
    const invalidateFollow = vi.fn<(workflowOriginMayHaveChanged?: boolean) => void>();
    axiosGetMock.mockResolvedValue({
      status: 200,
      data: { changes: [{ cursor: 350, kind: 'session', entityId: 's1', changedAt: 1, hint }], nextCursor: 350 },
    });
    await runAddedHostedSession({ environment: { HAPPY_ENABLE_V2_CHANGES: '1' }, workingDirectory: '/workspace', end: () => {},
      accountChangesCheckpoint: { accountId: 'account-1', sessionId: 's1', serverHttpBaseUrl: origin, after: 349 },
    }, async () => {
      const runtime = createSessionClientRecoveryRuntime({
        mode: 'plain', ctx: null, token: 'token', sessionId: 's1', serverUrl: origin,
        authenticatedAccountId: 'account-1', getClosed: () => false, getSessionConnectionSupervisor: () => null,
        getLastObservedMessageSeq: () => 0, handleUpdate: () => {}, syncSessionSnapshotFromServer: async () => true,
        applyPendingQueueState: () => {}, onSessionFollowInvalidated: invalidateFollow,
      });
      await expect(runtime.syncChangesOnConnect({ reason: 'connect' })).resolves.toBe(false);
      expect(invalidateFollow.mock.calls.map(([workflowOriginMayHaveChanged]) => workflowOriginMayHaveChanged !== false))
        .toEqual([workflowWake]);
    });
  });

  it('uses the reset cursor after Home refuses a pre-birth checkpoint from an older feed', async () => {
    const origin = 'http://home.example.test';
    const after: Array<string | null> = [];
    axiosGetMock.mockImplementation(async (url: string) => {
      after.push(new URL(url).searchParams.get('after'));
      return after.length === 1
        ? { status: 410, data: { error: 'cursor-gone', currentCursor: 5 } }
        : { status: 200, data: { changes: [], nextCursor: 6 } };
    });
    const invalidateFollow = vi.fn<(workflowOriginMayHaveChanged?: boolean) => void>();
    await runAddedHostedSession({ environment: { HAPPY_ENABLE_V2_CHANGES: '1' }, workingDirectory: '/workspace', end: () => {},
      accountChangesCheckpoint: { accountId: 'account-1', sessionId: 's1', serverHttpBaseUrl: origin, after: 349 },
    }, async () => {
      const runtime = createSessionClientRecoveryRuntime({
        mode: 'plain', ctx: null, token: 'token', sessionId: 's1', serverUrl: origin,
        authenticatedAccountId: 'account-1', getClosed: () => false, getSessionConnectionSupervisor: () => null,
        getLastObservedMessageSeq: () => 0, handleUpdate: () => {}, syncSessionSnapshotFromServer: async () => true,
        applyPendingQueueState: () => {}, onSessionFollowInvalidated: invalidateFollow,
      });
      await runtime.syncChangesOnConnect({ reason: 'connect' });
      expect(invalidateFollow.mock.calls).toEqual([[]]);
      await runtime.syncChangesOnConnect({ reason: 'live' });
    });
    expect(after).toEqual(['349', '5']);
  });

  it('propagates terminal authentication failure without scheduling a startup retry', async () => {
    axiosGetMock.mockRejectedValue(new HttpStatusError(401, 'expired token'));
    const runtime = createRuntime();

    await expect(runtime.catchUpSessionMessages({ afterSeq: 0 })).rejects.toBeInstanceOf(HttpStatusError);
    await vi.advanceTimersByTimeAsync(10 * 60_000);

    expect(axiosGetMock).toHaveBeenCalledTimes(1);
  });

  it('leaves failure recovery to the next explicit catch-up instead of a timer', async () => {
    axiosGetMock
      .mockRejectedValueOnce(new Error('temporary server failure'))
      .mockResolvedValueOnce({ data: { messages: [] } });
    const runtime = createRuntime({ lastObservedSeq: 101 });

    await expect(runtime.catchUpSessionMessages({ afterSeq: 4 })).rejects.toBeInstanceOf(Error);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(axiosGetMock).toHaveBeenCalledTimes(1);
    await runtime.catchUpSessionMessages({ afterSeq: 4 });

    expect(axiosGetMock).toHaveBeenCalledTimes(2);
    expect(axiosGetMock.mock.calls.map(([url]) => new URL(String(url)).searchParams.get('afterSeq'))).toEqual(['4', '4']);
  });

  it('rejects a corrupt transcript page without applying its valid neighbors or advancing recovery', async () => {
    axiosGetMock
      .mockResolvedValueOnce({
        status: 200,
        data: {
          messages: [
            { id: 'm5', seq: 5, createdAt: 5, content: { t: 'plain', v: { role: 'user', content: 'before' } } },
            { id: 'm6', seq: 6, createdAt: 6, content: { t: 'future', value: 'unreadable' } },
            { id: 'm7', seq: 7, createdAt: 7, content: { t: 'plain', v: { role: 'user', content: 'after' } } },
          ],
          nextAfterSeq: 7,
        },
      })
      .mockResolvedValueOnce({ data: { messages: [] } });
    const handleUpdate = vi.fn();
    const runtime = createRuntime({ handleUpdate });

    await expect(runtime.catchUpSessionMessages({ afterSeq: 4 })).rejects.toBeInstanceOf(Error);
    await runtime.catchUpSessionMessages({ afterSeq: 4 });

    expect(handleUpdate).not.toHaveBeenCalled();
    expect(axiosGetMock.mock.calls.map(([url]) => new URL(String(url)).searchParams.get('afterSeq'))).toEqual(['4', '4']);
  });

  it('reconciles changes once per connect or reconnect and never from elapsed time', async () => {
    axiosGetMock.mockImplementation(async (url: string) => {
      if (new URL(url).pathname === '/v1/account/profile') {
        return { status: 200, data: { id: 'account-1' } };
      }
      if (new URL(url).pathname === '/v2/changes') {
        return { status: 200, data: { changes: [], nextCursor: 0 } };
      }
      throw new Error(`Unexpected GET ${url}`);
    });
    const runtime = createRuntime();

    await runtime.syncChangesOnConnect({ reason: 'connect' });
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    await runtime.syncChangesOnConnect({ reason: 'reconnect' });
    await vi.advanceTimersByTimeAsync(10 * 60_000);

    expect(axiosGetMock.mock.calls.filter(([url]) => new URL(String(url)).pathname === '/v2/changes')).toHaveLength(2);
  });

  it('routes durable Pending recipient projection into exact Execution Run reconciliation', async () => {
    axiosGetMock.mockImplementation(async (url: string) => {
      if (new URL(url).pathname === '/v1/account/profile') {
        return { status: 200, data: { id: 'account-1' } };
      }
      if (new URL(url).pathname === '/v2/changes') {
        return {
          status: 200,
          data: {
            changes: [{
              cursor: 1,
              kind: 'session',
              entityId: 's1',
              changedAt: 1,
              hint: {
                pendingCount: 1,
                pendingVersion: 2,
                pendingExecutionRunIds: ['run-offline'],
              },
            }],
            nextCursor: 1,
          },
        };
      }
      throw new Error(`Unexpected GET ${url}`);
    });
    const reconcilePendingExecutionRunTarget = vi.fn(async () => {});
    const runtime = createRuntime({ reconcilePendingExecutionRunTarget });

    await runtime.syncChangesOnConnect({ reason: 'connect' });

    expect(reconcilePendingExecutionRunTarget).toHaveBeenCalledWith('run-offline');
  });

  it('recovers only the admitted Session on an encrypted guest reconnect', async () => {
    vi.stubEnv('HAPPY_ENABLE_V2_CHANGES', '1');
    const crypto = { mode: 'e2ee', ctx: { encryptionKey: new Uint8Array(32), encryptionVariant: 'dataKey' } } as const;
    const content = { t: 'encrypted', c: encryptSessionPayload({ ctx: crypto.ctx,
      payload: { role: 'user', content: { type: 'text', text: 'Continue' } },
    }) };
    axiosGetMock.mockImplementation(async (url: string) => {
      if (new URL(url).pathname === '/v1/sessions/s1/messages') {
        return { status: 200, data: { messages: [{ id: 'm18', seq: 18, createdAt: 18, content }] } };
      }
      if (new URL(url).pathname === '/v2/sessions/s1') {
        return { status: 200, data: { session: {
          id: 's1', seq: 18, createdAt: 1, updatedAt: 18, active: true, activeAt: 18, encryptionMode: 'e2ee',
          metadata: encryptSessionPayload({ ctx: crypto.ctx, payload: {} }), metadataVersion: 1,
          agentState: null, agentStateVersion: 1, dataEncryptionKey: null, share: { accessLevel: 'edit', canApprovePermissions: false },
        } } };
      }
      return { status: 403, data: {} };
    });
    const updates: Update[] = [];
    const syncSnapshot = vi.fn<Parameters<typeof createSessionClientRecoveryRuntime>[0]['syncSessionSnapshotFromServer']>(async ({ reason }) => Boolean(await fetchSessionSnapshotUpdateFromServer({
      ...crypto, token: 'token', sessionId: 's1', reason, metadataAuthority: 'shared_editor',
      accountEncryptionCurrentness: null, currentMetadataVersion: -1, currentAgentStateVersion: -1,
    })));
    const runtime = createRuntime({ crypto, accountChangesEnabled: false, lastObservedSeq: 17, syncSnapshot,
      handleUpdate: update => updates.push(update) });

    await runtime.syncChangesOnConnect({ reason: 'reconnect' });

    expect(axiosGetMock.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual([
      '/v1/sessions/s1/messages', '/v2/sessions/s1',
    ]);
    expect(axiosGetMock.mock.calls.map(([, opts]) => opts.headers.Authorization)).toEqual(['Bearer token', 'Bearer token']);
    expect(new URL(String(axiosGetMock.mock.calls[0][0])).searchParams.get('afterSeq')).toBe('17');
    await expect(syncSnapshot.mock.results[0]?.value).resolves.toBe(true);
    expect(updates).toEqual([expect.objectContaining({ body: expect.objectContaining({
      sid: 's1', message: expect.objectContaining({ id: 'm18', content }),
    }) })]);
  });
});
