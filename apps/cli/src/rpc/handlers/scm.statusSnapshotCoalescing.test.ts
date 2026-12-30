import { afterEach, describe, expect, it, vi } from 'vitest';

import type { RpcHandler, RpcHandlerRegistrar } from '@/api/rpc/types';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { createNonRepositorySnapshot } from '@/scm/runtime';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { runWithScmAccountScope, runWithScmRequesterCredentials } from '@/scm/accountScope';
import { registerScmHandlers } from './scm';

function statusResponse(projectKey: string) {
  return { success: true, snapshot: createNonRepositorySnapshot({ projectKey, fetchedAt: 1_000 }) };
}

const { runScmRouteMock } = vi.hoisted(() => ({
  runScmRouteMock: vi.fn(),
}));

vi.mock('@/scm/rpc/dispatch', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/scm/rpc/dispatch')>(),
  runScmRoute: (...args: unknown[]) => runScmRouteMock(...args),
}));

describe('registerScmHandlers status snapshot coalescing', () => {
  afterEach(() => {
    delete process.env.HAPPIER_SCM_STATUS_SNAPSHOT_CACHE_TTL_MS;
    runScmRouteMock.mockReset();
    vi.restoreAllMocks();
  });

  it('keeps an unshared preflight bound to the central RPC lifetime', async () => {
    process.env.HAPPIER_SCM_STATUS_SNAPSHOT_CACHE_TTL_MS = '0';
    const handlers = new Map<string, RpcHandler>();
    const registrar: RpcHandlerRegistrar = {
      registerHandler(method, handler) {
        handlers.set(method, handler);
      },
    };
    registerScmHandlers(registrar, '/workspace');
    const handler = handlers.get(RPC_METHODS.SCM_STATUS_SNAPSHOT);
    if (!handler) throw new Error('SCM status handler was not registered');
    const controller = new AbortController();
    runScmRouteMock.mockResolvedValue({ success: true });

    await handler({ cwd: '.', mayWrite: [] }, { signal: controller.signal });

    expect(runScmRouteMock).toHaveBeenCalledWith(expect.objectContaining({
      signal: controller.signal,
    }));
  });

  it('shares one in-flight status snapshot for identical requests and refreshes after completion when cache is disabled', async () => {
    process.env.HAPPIER_SCM_STATUS_SNAPSHOT_CACHE_TTL_MS = '0';
    const handlers = new Map<string, RpcHandler>();
    const registrar: RpcHandlerRegistrar = {
      registerHandler(method, handler) {
        handlers.set(method, handler);
      },
    };
    registerScmHandlers(registrar, '/workspace');
    const handler = handlers.get(RPC_METHODS.SCM_STATUS_SNAPSHOT);
    expect(handler).toBeTypeOf('function');
    if (!handler) throw new Error('SCM status handler was not registered');

    const firstResponse = statusResponse('first');
    const pendingResolvers: Array<(response: unknown) => void> = [];
    runScmRouteMock.mockImplementation(
      () => new Promise((resolve) => {
        pendingResolvers.push(resolve);
      }),
    );

    const first = handler({ cwd: '.', includeWorktreeStatus: true });
    const second = handler({ cwd: '.', includeWorktreeStatus: true });
    try {
      await vi.waitFor(() => expect(runScmRouteMock).toHaveBeenCalled());
      expect(runScmRouteMock).toHaveBeenCalledTimes(1);
    } finally {
      for (const resolve of pendingResolvers) {
        resolve(firstResponse);
      }
    }
    await expect(Promise.all([first, second])).resolves.toEqual([firstResponse, firstResponse]);

    const secondResponse = statusResponse('second');
    runScmRouteMock.mockReset();
    runScmRouteMock.mockResolvedValueOnce(secondResponse);
    await expect(handler({ cwd: '.', includeWorktreeStatus: true })).resolves.toBe(secondResponse);
    expect(runScmRouteMock).toHaveBeenCalledTimes(1);
  });

  it('returns cached status snapshots inside the configured cache window', async () => {
    process.env.HAPPIER_SCM_STATUS_SNAPSHOT_CACHE_TTL_MS = '1000';
    vi.spyOn(Date, 'now').mockReturnValue(1_000);
    const handlers = new Map<string, RpcHandler>();
    const registrar: RpcHandlerRegistrar = {
      registerHandler(method, handler) {
        handlers.set(method, handler);
      },
    };
    registerScmHandlers(registrar, '/workspace');
    const handler = handlers.get(RPC_METHODS.SCM_STATUS_SNAPSHOT);
    expect(handler).toBeTypeOf('function');
    if (!handler) throw new Error('SCM status handler was not registered');

    const firstResponse = statusResponse('first');
    const secondResponse = statusResponse('second');
    runScmRouteMock
      .mockResolvedValueOnce(firstResponse)
      .mockResolvedValueOnce(secondResponse);

    await expect(handler({ cwd: '.', includeWorktreeStatus: true })).resolves.toBe(firstResponse);
    await expect(handler({ cwd: '.', includeWorktreeStatus: true })).resolves.toBe(firstResponse);
    expect(runScmRouteMock).toHaveBeenCalledTimes(1);
  });

  it('does not reuse stale in-flight status snapshots after mutating RPCs', async () => {
    process.env.HAPPIER_SCM_STATUS_SNAPSHOT_CACHE_TTL_MS = '1000';
    vi.spyOn(Date, 'now').mockReturnValue(1_000);
    const handlers = new Map<string, RpcHandler>();
    const registrar: RpcHandlerRegistrar = {
      registerHandler(method, handler) {
        handlers.set(method, handler);
      },
    };
    registerScmHandlers(registrar, '/workspace');
    const statusHandler = handlers.get(RPC_METHODS.SCM_STATUS_SNAPSHOT);
    const discardHandler = handlers.get(RPC_METHODS.SCM_CHANGE_DISCARD);
    expect(statusHandler).toBeTypeOf('function');
    expect(discardHandler).toBeTypeOf('function');
    if (!statusHandler || !discardHandler) {
      throw new Error('Expected SCM status and discard handlers to be registered');
    }

    const staleResponse = statusResponse('stale');
    const freshResponse = statusResponse('fresh');
    const firstStatusResolvers: Array<(response: unknown) => void> = [];
    let statusCallCount = 0;
    runScmRouteMock.mockImplementation(({ request }: { request?: Record<string, unknown> }) => {
      if (request?.includeWorktreeStatus === true) {
        statusCallCount += 1;
        if (statusCallCount === 1) {
          return new Promise((resolve) => {
            firstStatusResolvers.push(resolve);
          });
        }
        return Promise.resolve(freshResponse);
      }
      return Promise.resolve({ success: true });
    });

    const pendingStatus = statusHandler({ cwd: '.', includeWorktreeStatus: true });
    await vi.waitFor(() => expect(statusCallCount).toBe(1));
    await expect(discardHandler({ cwd: '.', entries: [{ path: 'file.txt', kind: 'modified' }] })).resolves.toMatchObject({ success: true });
    const resolveFirstStatus = firstStatusResolvers.at(0);
    if (!resolveFirstStatus) {
      throw new Error('Expected first status snapshot to be pending');
    }
    resolveFirstStatus(staleResponse);
    await expect(pendingStatus).resolves.toBe(staleResponse);

    await expect(statusHandler({ cwd: '.', includeWorktreeStatus: true })).resolves.toBe(freshResponse);
    expect(statusCallCount).toBe(2);
  });

  it.each(['account scope', 'bound requester'] as const)('does not serve cached status snapshots across distinct accounts using %s', async scope => {
    process.env.HAPPIER_SCM_STATUS_SNAPSHOT_CACHE_TTL_MS = '60000';
    const handlers = new Map<string, RpcHandler>();
    const registrar: RpcHandlerRegistrar = {
      registerHandler(method, handler) {
        handlers.set(method, handler);
      },
    };
    registerScmHandlers(registrar, '/workspace');
    const handler = handlers.get(RPC_METHODS.SCM_STATUS_SNAPSHOT);
    if (!handler) throw new Error('SCM status handler was not registered');

    const responseA = statusResponse('project-a');
    const responseB = statusResponse('project-b');
    runScmRouteMock
      .mockResolvedValueOnce(responseA)
      .mockResolvedValueOnce(responseB);

    const readStatus = (accountId: string) => {
      const read = () => handler({ cwd: '.' });
      if (scope === 'account scope') return runWithScmAccountScope(accountId, read);
      const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({
        v: 1, token: 'admitted', binding: {
          accountId, custodianAccountId: 'installed', actionId: 'scm.status.snapshot', requestId: accountId,
          admittedMachineRole: 'use', authentication: { kind: 'account', tokenEpoch: 0 }, accountEncryptionMode: 'plain',
          serverIdentityId: 'home', machineId: 'machine', installationId: 'installation',
          requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'machine' },
        },
      });
      const credentials = { token: 'requester', encryption: null };
      const serverHttpBaseUrl = 'https://home.example.test';
      const isCurrent = async () => true;
      return runWithScmRequesterCredentials({
        signal: new AbortController().signal,
        account: { authorization, credentials, serverHttpBaseUrl, isCurrent,
          accountEncryptionCurrentness: createAccountEncryptionCurrentnessFixture(),
          accountSettingsContext: null,
          savedSecretOperationContext: createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl, isCurrent, snapshot: null }),
          resolveEncryption: async () => null,
          refreshAccountSettings: async () => true,
          subscribeEnvironmentAccess: () => () => {},
          retain: () => async () => {},
          dispose: async () => {},
        },
      }, read);
    };
    const resultA = await readStatus('account-a');
    expect(await readStatus('account-a')).toBe(responseA);
    const resultB = await readStatus('account-b');

    expect(resultA).toBe(responseA);
    expect(resultB).toBe(responseB);
    expect(runScmRouteMock).toHaveBeenCalledTimes(2);
  });
});
