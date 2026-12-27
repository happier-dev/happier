import { afterEach, describe, expect, it, vi } from 'vitest';

import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';

import { resetScopedSessionDataKeyCacheForTests } from './resolveScopedSessionDataKey';
import { createServerFetchWithReachabilityProbe } from '@/dev/testkit';

const sessionListByIdFixture = {
  id: 'session-1',
  seq: 1,
  createdAt: 1,
  updatedAt: 1,
  active: false,
  activeAt: 1,
  archivedAt: null,
  metadata: 'metadata',
  metadataVersion: 1,
  agentState: null,
  agentStateVersion: 0,
  pendingCount: 0,
  pendingVersion: 0,
  dataEncryptionKey: 'k1',
} as const;

const sessionRpcSpy = vi.hoisted(() => vi.fn());
const createEphemeralSocketSpy = vi.hoisted(() => vi.fn());
const getCredentialsSpy = vi.hoisted(() => vi.fn());
const createEncryptionSpy = vi.hoisted(() => vi.fn());
const listServerProfilesSpy = vi.hoisted(() => vi.fn());
const getActiveServerSnapshotSpy = vi.hoisted(() => vi.fn());
const getActiveServerAccountScopeSpy = vi.hoisted(() => vi.fn());

function tokenForSub(sub: string): string {
  const payload = globalThis.btoa(JSON.stringify({ sub }))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
  return `e30.${payload}.signature`;
}

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/createEphemeralServerSocketClient', () => ({
  createEphemeralServerSocketClient: (...args: unknown[]) => createEphemeralSocketSpy(...args),
}));

vi.mock('@/sync/api/session/apiSocket', () => ({
  apiSocket: {
    sessionRPC: (...args: unknown[]) => sessionRpcSpy(...args),
  },
}));

vi.mock('@/auth/storage/tokenStorage', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/auth/storage/tokenStorage')>(),
  TokenStorage: {
    getCredentialsForServerUrl: (...args: unknown[]) => getCredentialsSpy(...args),
  },
}));

vi.mock('@/auth/encryption/createEncryptionFromAuthCredentials', () => ({
  createEncryptionFromAuthCredentials: (...args: unknown[]) => createEncryptionSpy(...args),
}));

vi.mock('@/sync/domains/server/serverProfiles', async (importOriginal) => {
  const { createServerProfilesModuleMock } = await import('@/dev/testkit/mocks/serverProfiles');
  return createServerProfilesModuleMock({
    importOriginal,
    overrides: {
      listServerProfiles: (...args: unknown[]) => listServerProfilesSpy(...args),
    },
  });
});

vi.mock('@/sync/domains/server/serverRuntime', () => ({
  getActiveServerSnapshot: (...args: unknown[]) => getActiveServerSnapshotSpy(...args),
}));

vi.mock('@/sync/domains/scope/activeServerAccountScope', () => ({
  getActiveServerAccountScope: () => getActiveServerAccountScopeSpy(),
}));

describe('sessionRpcWithServerScope', () => {
  afterEach(() => {
    sessionRpcSpy.mockReset();
    createEphemeralSocketSpy.mockReset();
    getCredentialsSpy.mockReset();
    createEncryptionSpy.mockReset();
    listServerProfilesSpy.mockReset();
    getActiveServerSnapshotSpy.mockReset();
    getActiveServerAccountScopeSpy.mockReset();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    resetScopedSessionDataKeyCacheForTests();
  });

  it('delegates to apiSocket.sessionRPC when target server is omitted', async () => {
    getActiveServerSnapshotSpy.mockReturnValue({
      serverId: 'server-a',
      serverUrl: 'https://server-a.example.test',
      kind: 'custom',
      generation: 1,
    });
    sessionRpcSpy.mockResolvedValue({ ok: true });

    const { sessionRpcWithServerScope } = await import('./serverScopedSessionRpc');
    const result = await sessionRpcWithServerScope({
      sessionId: 'session-1',
      method: 'method-test',
      payload: { value: 1 },
      timeoutMs: 5000,
    });

    expect(result).toEqual({ ok: true });
    expect(sessionRpcSpy).toHaveBeenCalledWith('session-1', 'method-test', { value: 1 }, { timeoutMs: 5000 });
    expect(createEphemeralSocketSpy).not.toHaveBeenCalled();
  });

  it('preserves an explicit unbounded RPC lifetime for the active server', async () => {
    getActiveServerSnapshotSpy.mockReturnValue({
      serverId: 'server-a',
      serverUrl: 'https://server-a.example.test',
      kind: 'custom',
      generation: 1,
    });
    sessionRpcSpy.mockResolvedValue({ ok: true });

    const { sessionRpcWithServerScope } = await import('./serverScopedSessionRpc');
    await expect(sessionRpcWithServerScope({
      sessionId: 'session-1',
      method: 'method-watch',
      payload: { value: 1 },
      timeoutMs: null,
    })).resolves.toEqual({ ok: true });

    expect(sessionRpcSpy).toHaveBeenCalledWith(
      'session-1',
      'method-watch',
      { value: 1 },
      { timeoutMs: null },
    );
  });

  it('keeps scoped connection setup bounded while preserving an unbounded RPC lifetime', async () => {
    getActiveServerSnapshotSpy.mockReturnValue({
      serverId: 'server-a',
      serverUrl: 'https://server-a.example.test',
      kind: 'custom',
      generation: 1,
    });
    listServerProfilesSpy.mockReturnValue([
      { id: 'server-b', serverUrl: 'https://server-b.example.test', name: 'Server B' },
    ]);
    getCredentialsSpy.mockResolvedValue({ token: tokenForSub('account-b'), secret: 'secret-b' });
    createEncryptionSpy.mockResolvedValue({
      decryptEncryptionKey: vi.fn(async () => null),
      initializeSessions: vi.fn(async () => {}),
      getSessionEncryption: vi.fn(() => null),
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(createServerFetchWithReachabilityProbe(async () => ({
        ok: true,
        json: async () => ({
          session: {
            ...sessionListByIdFixture,
            encryptionMode: 'plain',
            dataEncryptionKey: null,
          },
        }),
      }))),
    );

    const emitWithAck = vi.fn(async () => ({ ok: true, result: { watched: true } }));
    const timeout = vi.fn(() => ({ emitWithAck }));
    const fakeSocket = {
      timeout,
      emitWithAck,
      emit: vi.fn(),
      disconnect: vi.fn(),
    };
    createEphemeralSocketSpy.mockResolvedValueOnce(fakeSocket);

    const { sessionRpcWithServerScope } = await import('./serverScopedSessionRpc');
    await expect(sessionRpcWithServerScope({
      sessionId: 'session-1',
      serverId: 'server-b',
      method: 'method-watch',
      payload: { value: 1 },
      timeoutMs: null,
    })).resolves.toEqual({ watched: true });

    expect(createEphemeralSocketSpy).toHaveBeenCalledWith(expect.objectContaining({
      timeoutMs: 30_000,
    }));
    expect(timeout).not.toHaveBeenCalled();
    expect(emitWithAck).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.CALL, {
      method: 'session-1:method-watch',
      params: { value: 1 },
    });
    expect(fakeSocket.disconnect).toHaveBeenCalledTimes(1);
  });

  it('keeps exact issuance replayable when the active session RPC fails before socket emission', async () => {
    getActiveServerSnapshotSpy.mockReturnValue({
      serverId: 'server-a',
      serverUrl: 'https://server-a.example.test',
      kind: 'custom',
      generation: 1,
    });
    let receivedOptions: { onIssued?: () => void } | undefined;
    sessionRpcSpy.mockImplementationOnce(async (...args: unknown[]) => {
      receivedOptions = args[3] as { onIssued?: () => void } | undefined;
      throw new Error('active encryption failed before emit');
    });
    const onIssued = vi.fn();

    const { sessionRpcWithServerScope } = await import('./serverScopedSessionRpc');
    await expect(sessionRpcWithServerScope({
      sessionId: 'session-1',
      method: 'method-test',
      payload: { value: 1 },
      timeoutMs: 5000,
      onIssued,
    })).rejects.toThrow('active encryption failed before emit');

    expect(receivedOptions?.onIssued).toEqual(expect.any(Function));
    expect(onIssued).not.toHaveBeenCalled();
    expect(createEphemeralSocketSpy).not.toHaveBeenCalled();
  });

  it('dispatches through the original Home once if the active Home changes during exact RPC preparation', async () => {
    const scope = { serverId: 'server-a', accountId: 'account-a' };
    const originalHome = { serverId: 'server-a', serverUrl: 'https://server-a.example.test', generation: 1 };
    getActiveServerSnapshotSpy.mockReturnValue(originalHome);
    getActiveServerAccountScopeSpy.mockReturnValue(scope);
    listServerProfilesSpy.mockReturnValue([{ id: originalHome.serverId, serverUrl: originalHome.serverUrl, name: 'Server A' }]);
    const activeEmission = vi.fn();
    sessionRpcSpy.mockImplementationOnce(async (_sessionId, _method, _payload, options: { onIssued: () => void }) => {
      getActiveServerSnapshotSpy.mockReturnValue({ serverId: 'server-b', serverUrl: 'https://server-b.example.test', generation: 2 });
      getActiveServerAccountScopeSpy.mockReturnValue({ serverId: 'server-b', accountId: 'account-b' });
      options.onIssued();
      return activeEmission();
    });
    const token = tokenForSub(scope.accountId);
    getCredentialsSpy.mockResolvedValue({ token, secret: 'secret-a' });
    createEncryptionSpy.mockResolvedValue({ decryptEncryptionKey: vi.fn(async () => null) });
    vi.stubGlobal('fetch', vi.fn(createServerFetchWithReachabilityProbe(async () => ({
      ok: true,
      json: async () => ({ session: { ...sessionListByIdFixture, encryptionMode: 'plain', dataEncryptionKey: null } }),
    }))));
    const emitWithAck = vi.fn(async () => ({ ok: true, result: { success: true } }));
    createEphemeralSocketSpy.mockResolvedValue({ timeout: () => ({ emitWithAck }), disconnect: vi.fn() });
    const onIssued = vi.fn();

    const { sessionRpcWithServerScope } = await import('./serverScopedSessionRpc');
    await expect(sessionRpcWithServerScope({
      sessionId: 'session-1',
      serverId: scope.serverId,
      method: 'method-test',
      payload: {},
      expectedAccountScope: scope,
      onIssued,
    })).resolves.toEqual({ success: true });

    expect(activeEmission).not.toHaveBeenCalled();
    expect(createEphemeralSocketSpy).toHaveBeenCalledWith(expect.objectContaining({ serverUrl: originalHome.serverUrl, token }));
    expect(emitWithAck).toHaveBeenCalledTimes(1);
    expect(onIssued).toHaveBeenCalledExactlyOnceWith(scope);
  });

  it('refuses an exact Session continuation after credentials change on the same Home', async () => {
    const scope = { serverId: 'server-a', accountId: 'account-a' };
    getActiveServerSnapshotSpy.mockReturnValue({ ...scope, serverUrl: 'https://server-a.example.test', generation: 2 });
    getActiveServerAccountScopeSpy.mockReturnValue({ ...scope, accountId: 'account-b' });
    const onIssued = vi.fn();

    const { sessionRpcWithServerScope } = await import('./serverScopedSessionRpc');
    await expect(sessionRpcWithServerScope({
      sessionId: 'session-1',
      serverId: scope.serverId,
      method: 'method-test',
      payload: {},
      expectedAccountScope: scope,
      onIssued,
    })).rejects.toThrow('Authenticated account does not match the requested session scope');

    expect(sessionRpcSpy).not.toHaveBeenCalled();
    expect(createEphemeralSocketSpy).not.toHaveBeenCalled();
    expect(onIssued).not.toHaveBeenCalled();
  });

  it('does not fall back to scoped transport after an exact active session RPC was emitted', async () => {
    getActiveServerSnapshotSpy.mockReturnValue({
      serverId: 'server-a',
      serverUrl: 'https://server-a.example.test',
      kind: 'custom',
      generation: 1,
    });
    const methodUnavailableError = new Error('RPC method not available');
    Object.assign(methodUnavailableError, { rpcErrorCode: 'RPC_METHOD_NOT_AVAILABLE' });
    sessionRpcSpy.mockImplementationOnce(async (...args: unknown[]) => {
      const options = args[3] as { onIssued?: () => void } | undefined;
      options?.onIssued?.();
      throw methodUnavailableError;
    });
    const onIssued = vi.fn();

    const { sessionRpcWithServerScope } = await import('./serverScopedSessionRpc');
    await expect(sessionRpcWithServerScope({
      sessionId: 'session-1',
      method: 'method-test',
      payload: { value: 2 },
      timeoutMs: 5000,
      onIssued,
    })).rejects.toThrow('RPC method not available');

    expect(onIssued).toHaveBeenCalledTimes(1);
    expect(createEphemeralSocketSpy).not.toHaveBeenCalled();
  });

  it('falls back to a scoped plaintext RPC when active session RPC lacks local encryption context', async () => {
    getActiveServerSnapshotSpy.mockReturnValue({
      serverId: 'server-a',
      serverUrl: 'https://server-a.example.test',
      kind: 'custom',
      generation: 1,
    });
    sessionRpcSpy.mockRejectedValueOnce(new Error('Session encryption not found for session-1'));
    const scopedToken = tokenForSub('account-a');
    getCredentialsSpy.mockResolvedValue({ token: scopedToken, secret: 'secret-a' });

    const initializeSessions = vi.fn(async () => {});
    const getSessionEncryption = vi.fn(() => null);
    createEncryptionSpy.mockResolvedValue({
      decryptEncryptionKey: vi.fn(async () => null),
      initializeSessions,
      getSessionEncryption,
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(createServerFetchWithReachabilityProbe(async () => ({
        ok: true,
        json: async () => ({
          session: {
            ...sessionListByIdFixture,
            encryptionMode: 'plain',
            dataEncryptionKey: null,
          },
        }),
      }))),
    );

    const emitWithAck = vi.fn(async () => ({ ok: true, result: { decodedPlain: true } }));
    const fakeSocket = {
      timeout: vi.fn(() => ({ emitWithAck })),
      emit: vi.fn(),
      disconnect: vi.fn(),
    };
    createEphemeralSocketSpy.mockResolvedValueOnce(fakeSocket);

    const { sessionRpcWithServerScope } = await import('./serverScopedSessionRpc');
    const result = await sessionRpcWithServerScope({
      sessionId: 'session-1',
      method: 'method-test',
      payload: { value: 4 },
      timeoutMs: 5000,
    });

    expect(result).toEqual({ decodedPlain: true });
    expect(sessionRpcSpy).toHaveBeenCalledWith('session-1', 'method-test', { value: 4 }, { timeoutMs: 5000 });
    expect(createEphemeralSocketSpy).toHaveBeenCalledWith(expect.objectContaining({
      serverUrl: 'https://server-a.example.test',
      token: scopedToken,
      timeoutMs: 5000,
    }));
    expect(initializeSessions).not.toHaveBeenCalled();
    expect(getSessionEncryption).not.toHaveBeenCalled();
    expect(emitWithAck).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.CALL, {
      method: 'session-1:method-test',
      params: { value: 4 },
      timeoutMs: 5000,
    });
    expect(fakeSocket.disconnect).toHaveBeenCalledTimes(1);
  });

  it('falls back to a scoped plaintext RPC when active session RPC reports method not available', async () => {
    getActiveServerSnapshotSpy.mockReturnValue({
      serverId: 'server-a',
      serverUrl: 'https://server-a.example.test',
      kind: 'custom',
      generation: 1,
    });
    const methodUnavailableError = new Error('RPC method not available');
    Object.assign(methodUnavailableError, { rpcErrorCode: 'RPC_METHOD_NOT_AVAILABLE' });
    sessionRpcSpy.mockRejectedValueOnce(methodUnavailableError);
    const scopedToken = tokenForSub('account-a');
    getCredentialsSpy.mockResolvedValue({ token: scopedToken, secret: 'secret-a' });

    const initializeSessions = vi.fn(async () => {});
    const getSessionEncryption = vi.fn(() => null);
    createEncryptionSpy.mockResolvedValue({
      decryptEncryptionKey: vi.fn(async () => null),
      initializeSessions,
      getSessionEncryption,
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(createServerFetchWithReachabilityProbe(async () => ({
        ok: true,
        json: async () => ({
          session: {
            ...sessionListByIdFixture,
            encryptionMode: 'plain',
            dataEncryptionKey: null,
          },
        }),
      }))),
    );

    const emitWithAck = vi.fn(async () => ({ ok: true, result: { decodedPlain: true } }));
    const fakeSocket = {
      timeout: vi.fn(() => ({ emitWithAck })),
      emit: vi.fn(),
      disconnect: vi.fn(),
    };
    createEphemeralSocketSpy.mockResolvedValueOnce(fakeSocket);

    const { sessionRpcWithServerScope } = await import('./serverScopedSessionRpc');
    const result = await sessionRpcWithServerScope({
      sessionId: 'session-1',
      method: 'method-test',
      payload: { value: 5 },
      timeoutMs: 5000,
    });

    expect(result).toEqual({ decodedPlain: true });
    expect(sessionRpcSpy).toHaveBeenCalledWith('session-1', 'method-test', { value: 5 }, { timeoutMs: 5000 });
    expect(createEphemeralSocketSpy).toHaveBeenCalledWith(expect.objectContaining({
      serverUrl: 'https://server-a.example.test',
      token: scopedToken,
      timeoutMs: 5000,
    }));
    expect(initializeSessions).not.toHaveBeenCalled();
    expect(getSessionEncryption).not.toHaveBeenCalled();
    expect(emitWithAck).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.CALL, {
      method: 'session-1:method-test',
      params: { value: 5 },
      timeoutMs: 5000,
    });
    expect(fakeSocket.disconnect).toHaveBeenCalledTimes(1);
  });

  it('routes RPC through a scoped socket when target server differs from active server', async () => {
    getActiveServerSnapshotSpy.mockReturnValue({
      serverId: 'server-a',
      serverUrl: 'https://server-a.example.test',
      kind: 'custom',
      generation: 1,
    });
    listServerProfilesSpy.mockReturnValue([{ id: 'server-b', serverUrl: 'https://server-b.example.test', name: 'Server B' }]);
    const scopedToken = tokenForSub('account-b');
    getCredentialsSpy.mockResolvedValue({ token: scopedToken, secret: 'secret-b' });

    const sessionEncryption = {
      encryptRaw: vi.fn(async () => 'encrypted-payload'),
      decryptRaw: vi.fn(async () => ({ decoded: true })),
    };
    const initializeSessions = vi.fn(async () => {});
    createEncryptionSpy.mockResolvedValue({
      decryptEncryptionKey: vi.fn(async () => new Uint8Array([1])),
      initializeSessions,
      getSessionEncryption: vi.fn(() => sessionEncryption),
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(createServerFetchWithReachabilityProbe(async () => ({
        ok: true,
        json: async () => ({ session: sessionListByIdFixture }),
      }))),
    );

    const emitWithAck = vi.fn(async () => ({ ok: true, result: 'encrypted-result' }));
    const fakeSocket = {
      timeout: vi.fn(() => ({ emitWithAck })),
      emit: vi.fn(),
      disconnect: vi.fn(),
    };
    createEphemeralSocketSpy.mockResolvedValueOnce(fakeSocket);

    const { sessionRpcWithServerScope } = await import('./serverScopedSessionRpc');
    const result = await sessionRpcWithServerScope({
      sessionId: 'session-1',
      method: 'method-test',
      payload: { value: 2 },
      serverId: 'server-b',
      timeoutMs: 5000,
    });

    expect(result).toEqual({ decoded: true });
    expect(sessionRpcSpy).not.toHaveBeenCalled();
    expect(createEphemeralSocketSpy).toHaveBeenCalledWith(expect.objectContaining({
      serverUrl: 'https://server-b.example.test',
      token: scopedToken,
      timeoutMs: 5000,
    }));
    expect(initializeSessions).toHaveBeenCalledWith(new Map([['session-1', expect.any(Uint8Array)]]));
    expect(sessionEncryption.encryptRaw).toHaveBeenCalledWith({ value: 2 });
    expect(fakeSocket.timeout).toHaveBeenCalledWith(5000);
    expect(emitWithAck).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.CALL, {
      method: 'session-1:method-test',
      params: 'encrypted-payload',
      timeoutMs: 5000,
    });
    expect(sessionEncryption.decryptRaw).toHaveBeenCalledWith('encrypted-result');
    expect(fakeSocket.disconnect).toHaveBeenCalledTimes(1);
  });

  it('uses an exact same-URL alternate profile context instead of the active socket', async () => {
    getActiveServerSnapshotSpy.mockReturnValue({
      serverId: 'server-a',
      serverUrl: 'https://server-a.example.test/',
      kind: 'custom',
      generation: 1,
    });
    listServerProfilesSpy.mockReturnValue([
      { id: 'server-b', serverUrl: 'https://server-a.example.test', name: 'Server A (alt id)' },
    ]);
    const scopedToken = tokenForSub('account-b');
    getCredentialsSpy.mockResolvedValue({ token: scopedToken, secret: 'secret-b' });

    const initializeSessions = vi.fn(async () => {});
    const sessionEncryption = {
      encryptRaw: vi.fn(async () => 'encrypted-payload-alt'),
      decryptRaw: vi.fn(async () => ({ ok: true, source: 'alternate-profile' })),
    };
    createEncryptionSpy.mockResolvedValue({
      decryptEncryptionKey: vi.fn(async () => new Uint8Array([1])),
      initializeSessions,
      getSessionEncryption: vi.fn(() => sessionEncryption),
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(createServerFetchWithReachabilityProbe(async () => ({
        ok: true,
        json: async () => ({ session: sessionListByIdFixture }),
      }))),
    );

    const emitWithAck = vi.fn(async () => ({ ok: true, result: 'encrypted-result-alt' }));
    const fakeSocket = {
      timeout: vi.fn(() => ({ emitWithAck })),
      emit: vi.fn(),
      disconnect: vi.fn(),
    };
    createEphemeralSocketSpy.mockResolvedValueOnce(fakeSocket);

    const { sessionRpcWithServerScope } = await import('./serverScopedSessionRpc');
    await expect(
      sessionRpcWithServerScope({
        sessionId: 'session-1',
        method: 'method-test',
        payload: { value: 6 },
        serverId: 'server-b',
        timeoutMs: 5000,
      }),
    ).resolves.toEqual({ ok: true, source: 'alternate-profile' });

    expect(sessionRpcSpy).not.toHaveBeenCalled();
    expect(getCredentialsSpy).toHaveBeenCalledWith('https://server-a.example.test', { serverId: 'server-b' });
    expect(createEphemeralSocketSpy).toHaveBeenCalledWith(expect.objectContaining({
      serverUrl: 'https://server-a.example.test',
      token: scopedToken,
      timeoutMs: 5000,
    }));
    expect(fakeSocket.disconnect).toHaveBeenCalledTimes(1);
  });

  it('routes plaintext RPC through a scoped socket when session encryptionMode is plain', async () => {
    getActiveServerSnapshotSpy.mockReturnValue({
      serverId: 'server-a',
      serverUrl: 'https://server-a.example.test',
      kind: 'custom',
      generation: 1,
    });
    listServerProfilesSpy.mockReturnValue([{ id: 'server-b', serverUrl: 'https://server-b.example.test', name: 'Server B' }]);
    const scopedToken = tokenForSub('account-b');
    getCredentialsSpy.mockResolvedValue({ token: scopedToken, secret: 'secret-b' });

    const initializeSessions = vi.fn(async () => {});
    const getSessionEncryption = vi.fn(() => null);
    createEncryptionSpy.mockResolvedValue({
      decryptEncryptionKey: vi.fn(async () => null),
      initializeSessions,
      getSessionEncryption,
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(createServerFetchWithReachabilityProbe(async () => ({
        ok: true,
        json: async () => ({
          session: {
            ...sessionListByIdFixture,
            encryptionMode: 'plain',
            dataEncryptionKey: null,
          },
        }),
      }))),
    );

    const emitWithAck = vi.fn(async () => ({ ok: true, result: { decodedPlain: true } }));
    const fakeSocket = {
      timeout: vi.fn(() => ({ emitWithAck })),
      emit: vi.fn(),
      disconnect: vi.fn(),
    };
    createEphemeralSocketSpy.mockResolvedValueOnce(fakeSocket);
    const onIssued = vi.fn(() => {
      expect(createEphemeralSocketSpy).toHaveBeenCalledTimes(1);
      expect(fakeSocket.timeout).toHaveBeenCalledWith(5000);
      expect(emitWithAck).not.toHaveBeenCalled();
    });

    const { sessionRpcWithServerScope } = await import('./serverScopedSessionRpc');
    const result = await sessionRpcWithServerScope({
      sessionId: 'session-1',
      method: 'method-test',
      payload: { value: 3 },
      serverId: 'server-b',
      timeoutMs: 5000,
      onIssued,
    });

    expect(result).toEqual({ decodedPlain: true });
    expect(sessionRpcSpy).not.toHaveBeenCalled();
    expect(createEphemeralSocketSpy).toHaveBeenCalledWith(expect.objectContaining({
      serverUrl: 'https://server-b.example.test',
      token: scopedToken,
      timeoutMs: 5000,
    }));
    expect(onIssued).toHaveBeenCalledTimes(1);
    expect(initializeSessions).not.toHaveBeenCalled();
    expect(getSessionEncryption).not.toHaveBeenCalled();
    expect(fakeSocket.timeout).toHaveBeenCalledWith(5000);
    expect(emitWithAck).toHaveBeenCalledWith(SOCKET_RPC_EVENTS.CALL, {
      method: 'session-1:method-test',
      params: { value: 3 },
      timeoutMs: 5000,
    });
    expect(fakeSocket.disconnect).toHaveBeenCalledTimes(1);
  });

  it('keeps exact issuance replayable when scoped session encryption fails before socket emission', async () => {
    getActiveServerSnapshotSpy.mockReturnValue({
      serverId: 'server-a',
      serverUrl: 'https://server-a.example.test',
      kind: 'custom',
      generation: 1,
    });
    listServerProfilesSpy.mockReturnValue([{ id: 'server-b', serverUrl: 'https://server-b.example.test', name: 'Server B' }]);
    getCredentialsSpy.mockResolvedValue({ token: tokenForSub('account-b'), secret: 'secret-b' });

    const sessionEncryption = {
      encryptRaw: vi.fn(async () => {
        throw new Error('scoped encryption failed before emit');
      }),
      decryptRaw: vi.fn(),
    };
    createEncryptionSpy.mockResolvedValue({
      decryptEncryptionKey: vi.fn(async () => new Uint8Array([1])),
      initializeSessions: vi.fn(async () => {}),
      getSessionEncryption: vi.fn(() => sessionEncryption),
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(createServerFetchWithReachabilityProbe(async () => ({
        ok: true,
        json: async () => ({ session: sessionListByIdFixture }),
      }))),
    );

    const emitWithAck = vi.fn();
    const fakeSocket = {
      timeout: vi.fn(() => ({ emitWithAck })),
      emit: vi.fn(),
      disconnect: vi.fn(),
    };
    createEphemeralSocketSpy.mockResolvedValueOnce(fakeSocket);
    const onIssued = vi.fn();

    const { sessionRpcWithServerScope } = await import('./serverScopedSessionRpc');
    await expect(sessionRpcWithServerScope({
      sessionId: 'session-1',
      method: 'method-test',
      payload: { value: 8 },
      serverId: 'server-b',
      timeoutMs: 5000,
      onIssued,
    })).rejects.toThrow('scoped encryption failed before emit');

    expect(onIssued).not.toHaveBeenCalled();
    expect(emitWithAck).not.toHaveBeenCalled();
    expect(fakeSocket.disconnect).toHaveBeenCalledTimes(1);
  });

  it('rejects a scoped session RPC when the socket ack never settles before the timeout', async () => {
    vi.useFakeTimers();

    getActiveServerSnapshotSpy.mockReturnValue({
      serverId: 'server-a',
      serverUrl: 'https://server-a.example.test',
      kind: 'custom',
      generation: 1,
    });
    listServerProfilesSpy.mockReturnValue([{ id: 'server-b', serverUrl: 'https://server-b.example.test', name: 'Server B' }]);
    getCredentialsSpy.mockResolvedValue({ token: tokenForSub('account-b'), secret: 'secret-b' });

    createEncryptionSpy.mockResolvedValue({
      decryptEncryptionKey: vi.fn(async () => null),
      initializeSessions: vi.fn(async () => {}),
      getSessionEncryption: vi.fn(() => null),
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(createServerFetchWithReachabilityProbe(async () => ({
        ok: true,
        json: async () => ({
          session: {
            ...sessionListByIdFixture,
            encryptionMode: 'plain',
            dataEncryptionKey: null,
          },
        }),
      }))),
    );

    const emitWithAck = vi.fn(() => new Promise<unknown>(() => {}));
    const fakeSocket = {
      timeout: vi.fn(() => ({ emitWithAck })),
      emit: vi.fn(),
      disconnect: vi.fn(),
    };
    createEphemeralSocketSpy.mockResolvedValueOnce(fakeSocket);

    const { sessionRpcWithServerScope } = await import('./serverScopedSessionRpc');
    const request = sessionRpcWithServerScope({
      sessionId: 'session-1',
      method: 'method-test',
      payload: { value: 7 },
      serverId: 'server-b',
      timeoutMs: 5,
    });
    const expectation = expect(request).rejects.toThrow('operation has timed out');

    await vi.advanceTimersByTimeAsync(6);

    await expectation;
    expect(fakeSocket.disconnect).toHaveBeenCalledTimes(1);
  });
});
