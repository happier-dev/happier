import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockSessionRpcWithPreferredSessionScope } = vi.hoisted(() => ({
  mockSessionRpcWithPreferredSessionScope: vi.fn(),
}));

vi.mock('../../runtime/orchestration/serverScopedRpc/sessionRpcWithPreferredSessionScope', () => ({
  sessionRpcWithPreferredSessionScope: (...args: unknown[]) => mockSessionRpcWithPreferredSessionScope(...args),
}));

// ops.ts imports ./sync, which pulls in Expo-native modules in node/vitest.
// sessionAbort doesn't use sync, so we provide a lightweight mock.
vi.mock('../../sync', () => ({
  sync: {
    encryption: {
      getSessionEncryption: () => null,
      getMachineEncryption: () => null,
    },
  },
}));

import { sessionAbort } from '../../ops';
import { RpcError } from '@happier-dev/protocol/rpcErrors';
import type { Session } from '@/sync/domains/state/storageTypes';
import { storage } from '@/sync/domains/state/storage';

const initialStorageState = storage.getState();

function buildSession(sessionId: string): Session {
  return {
    id: sessionId,
    seq: 1,
    createdAt: 1,
    updatedAt: 1,
    active: true,
    activeAt: 1,
    metadata: null,
    metadataVersion: 0,
    agentState: null,
    agentStateVersion: 0,
    thinking: true,
    thinkingAt: 1,
    presence: 'online',
  };
}

describe('sessionAbort', () => {
  beforeEach(() => {
    storage.setState(initialStorageState, true);
    mockSessionRpcWithPreferredSessionScope.mockReset();
  });

  it('clears local thinking markers after a successful abort', async () => {
    const sessionId = 'sid_clear_markers';
    storage.getState().applySessions([buildSession(sessionId)]);
    storage.getState().markSessionOptimisticThinking(sessionId);

    const before = storage.getState().sessions[sessionId];
    expect(before).toBeDefined();
    expect(before?.thinking).toBe(true);
    expect(before?.optimisticThinkingAt ?? null).not.toBeNull();

    mockSessionRpcWithPreferredSessionScope.mockResolvedValue(undefined);

    await sessionAbort(sessionId);

    const after = storage.getState().sessions[sessionId];
    expect(after?.thinking).toBe(false);
    expect(after?.optimisticThinkingAt ?? null).toBeNull();
  });

  it.each([
    { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:session.turn.cancel' },
    { errorCode: 'cursor_cloud_target_unavailable', error: 'The Cloud Agent could not be found.' },
  ])('returns $errorCode and leaves Cloud thinking state untouched', async (refusal) => {
    const sessionId = `cloud-turn-${refusal.errorCode}`;
    storage.getState().applySessions([{ ...buildSession(sessionId), metadata: {
      path: '/private/controller', host: 'controller',
      runtimeDescriptorV1: { v: 1, agentId: 'codex', agent: { backendMode: 'appServer', appServerTransport: 'cloud' } },
    } }]);
    storage.getState().markSessionOptimisticThinking(sessionId);
    mockSessionRpcWithPreferredSessionScope.mockResolvedValue(refusal);
    await expect(sessionAbort(sessionId)).resolves.toEqual(refusal);
    expect(mockSessionRpcWithPreferredSessionScope).toHaveBeenCalledWith(expect.objectContaining({
      sessionId, method: 'abort',
    }));
    expect(storage.getState().sessions[sessionId]?.optimisticThinkingAt).not.toBeNull();
  });

  it('reports unavailable encryption and still recovers local thinking state', async () => {
    const sessionId = 'sid-encryption-missing';
    storage.getState().applySessions([buildSession(sessionId)]);
    storage.getState().markSessionOptimisticThinking(sessionId);

    mockSessionRpcWithPreferredSessionScope.mockRejectedValue(
      new RpcError('Unable to resolve session encryption for scoped RPC', 'scoped_session_encryption_unavailable'),
    );

    await expect(sessionAbort(sessionId)).resolves.toMatchObject({
      ok: false,
      errorCode: 'scoped_session_encryption_unavailable',
    });

    const after = storage.getState().sessions[sessionId];
    expect(after?.thinking).toBe(false);
    expect(after?.optimisticThinkingAt ?? null).toBeNull();
  });

  it('does not treat legacy message-only errors as method-not-available', async () => {
    mockSessionRpcWithPreferredSessionScope.mockRejectedValue(new Error('RPC method not available'));

    await expect(sessionAbort('sid-2')).rejects.toThrow('RPC method not available');
  });

  it('rethrows non-RPC-method-unavailable failures', async () => {
    mockSessionRpcWithPreferredSessionScope.mockRejectedValue(new Error('boom'));

    await expect(sessionAbort('sid-3')).rejects.toThrow('boom');
  });
});
