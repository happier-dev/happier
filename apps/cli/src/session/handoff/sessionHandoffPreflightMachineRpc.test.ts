import { describe, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { createRpcCallError, RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';

import {
  admitSessionHandoffExistingState,
  createSessionHandoffPreflightMachineRpc,
} from './sessionHandoffPreflightMachineRpc';
import { loadSessionHandoffRemoteMetadata, registerMachineSessionHandoffRpcHandlers } from '@/api/machine/sessionHandoff/handlers';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';

describe('sessionHandoffPreflightMachineRpc (W4-LOCAL-2)', () => {
  const credentials = { token: 'test-token', encryption: null };
  const request = {
    sessionId: 'session-1',
    sourceMachineId: 'source-machine',
    targetMachineId: 'target-machine',
    targetPath: '/repo',
    sourceSessionStorageMode: 'persisted' as const,
  };

  it('runs source capability and target existing-state check in one parallel RTT (2 RPCs)', async () => {
    const calls: Array<{ machineId: string; method: string }> = [];
    let inFlight = 0;
    let peak = 0;
    const rpc = createSessionHandoffPreflightMachineRpc({
      callMachine: async ({ machineId, method }) => {
        calls.push({ machineId, method });
        peak = Math.max(peak, ++inFlight);
        // One network turn: sequential calls would never overlap.
        await new Promise(resolve => setImmediate(resolve));
        inFlight -= 1;
        if (method === RPC_METHODS.DAEMON_SESSION_HANDOFF_CAPABILITY_V3_GET) {
          return { protocolVersion: 3, atomicTargetResume: true, targetCleanup: true, existingState: true };
        }
        return { ok: true };
      },
    });

    await expect(admitSessionHandoffExistingState({ credentials, request, rpc })).resolves.toBeNull();
    expect(calls).toEqual([
      { machineId: 'source-machine', method: RPC_METHODS.DAEMON_SESSION_HANDOFF_CAPABILITY_V3_GET },
      { machineId: 'target-machine', method: RPC_METHODS.DAEMON_SESSION_HANDOFF_EXISTING_STATE_CHECK_V3 },
    ]);
    expect(peak).toBe(2);
  });

  it('preserves source-first refusal precedence when both peers fail or reject', async () => {
    const rpc = createSessionHandoffPreflightMachineRpc({
      callMachine: async ({ machineId }) => {
        if (machineId === 'source-machine') {
          return { ok: false, errorCode: 'source_refusal', error: 'Source refused first' };
        }
        return { ok: false, errorCode: 'target_refusal', error: 'Target refused second' };
      },
    });
    await expect(admitSessionHandoffExistingState({ credentials, request, rpc })).resolves.toMatchObject({
      ok: false,
      errorCode: 'source_refusal',
      error: 'Source refused first',
    });

    const rejectingRpc = createSessionHandoffPreflightMachineRpc({
      callMachine: async ({ machineId }) => {
        if (machineId === 'source-machine') {
          throw createRpcCallError({ error: 'Source forbidden', errorCode: RPC_ERROR_CODES.FORBIDDEN });
        }
        throw createRpcCallError({ error: 'Target unavailable', errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE });
      },
    });
    await expect(admitSessionHandoffExistingState({ credentials, request, rpc: rejectingRpc })).rejects.toMatchObject({
      message: 'Source forbidden',
    });
  });

  it('maps target RPC_METHOD_NOT_FOUND and bare update-required replies to handoff_existing_state_update_required', async () => {
    const notFoundRpc = createSessionHandoffPreflightMachineRpc({
      callMachine: async ({ method }) => {
        if (method === RPC_METHODS.DAEMON_SESSION_HANDOFF_CAPABILITY_V3_GET) {
          return { protocolVersion: 3, atomicTargetResume: true, targetCleanup: true, existingState: true };
        }
        throw createRpcCallError({ error: 'Method not found', errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND });
      },
    });
    await expect(admitSessionHandoffExistingState({ credentials, request, rpc: notFoundRpc })).resolves.toMatchObject({
      ok: false,
      errorCode: 'handoff_existing_state_update_required',
      error: 'Existing session state requires a newer daemon. Turn session data transfer on.',
    });

    const bareUpdateRpc = createSessionHandoffPreflightMachineRpc({
      callMachine: async ({ method }) => {
        if (method === RPC_METHODS.DAEMON_SESSION_HANDOFF_CAPABILITY_V3_GET) {
          return { protocolVersion: 3, atomicTargetResume: true, targetCleanup: true, existingState: true };
        }
        return { ok: false, errorCode: 'handoff_existing_state_update_required' };
      },
    });
    await expect(admitSessionHandoffExistingState({ credentials, request, rpc: bareUpdateRpc })).resolves.toMatchObject({
      ok: false,
      errorCode: 'handoff_existing_state_update_required',
      error: 'Existing session state requires a newer daemon. Turn session data transfer on.',
    });
  });

  it('explains how to retry when the target cannot resume existing native state', async () => {
    const rpc = createSessionHandoffPreflightMachineRpc({
      callMachine: async ({ method }) => method === RPC_METHODS.DAEMON_SESSION_HANDOFF_CAPABILITY_V3_GET
        ? { protocolVersion: 3, atomicTargetResume: true, targetCleanup: true, existingState: true }
        : { ok: false, errorCode: 'existing_session_state_unsupported', error: 'existing_session_state_unsupported' },
    });

    await expect(admitSessionHandoffExistingState({ credentials, request, rpc })).resolves.toMatchObject({
      ok: false,
      errorCode: 'existing_session_state_unsupported',
      error: expect.stringContaining('Transfer session data'),
    });
  });

  it('checks isRequesterSessionLifecycleCurrent once per loadSessionMetadata call (not 3 times)', async () => {
    const isCurrent = vi.fn(async () => true);
    const context = {
      signal: new AbortController().signal,
      requesterSessionBootstrap: {
        credentials,
        serverHttpBaseUrl: 'http://127.0.0.1:1',
        getBoundSessionId: () => 'session-1',
        isCurrent,
        isDisposed: () => false,
        attribution: { accountId: 'bob', machineId: 'target-machine', installationId: 'inst-1', serverId: 'srv-1' },
      },
    } as unknown as Parameters<typeof loadSessionHandoffRemoteMetadata>[1];

    // Direct call should check once (not before + after HTTP fetch).
    await loadSessionHandoffRemoteMetadata('session-1', context);
    expect(isCurrent).toHaveBeenCalledTimes(1);

    // Through registered handoff handler (loadSessionMetadata -> loadRemoteSessionMetadata):
    isCurrent.mockClear();
    const rpcHandlerManager = new RpcHandlerManager({
      scopePrefix: 'target-machine',
      localMachineId: 'target-machine',
      encryptionMode: 'plain',
      authorizeRequest: async () => ({ ok: true }),
      logger: () => {},
    });
    const registeredHandlers = new Map<string, (raw: unknown, ctx?: unknown) => Promise<unknown>>();
    const origRegister = rpcHandlerManager.registerHandler.bind(rpcHandlerManager);
    vi.spyOn(rpcHandlerManager, 'registerHandler').mockImplementation((method, handler) => {
      registeredHandlers.set(method, handler as (raw: unknown, ctx?: unknown) => Promise<unknown>);
      return origRegister(method, handler);
    });
    registerMachineSessionHandoffRpcHandlers({
      rpcHandlerManager,
      admitExistingSessionState: async () => null,
      requesterBootstrapBoundary: {
        serverId: 'srv-1',
        serverHttpBaseUrl: 'http://127.0.0.1:1',
        happyHomeDir: '/tmp',
        getObservedServerIdentityId: () => 'home',
      },
    });
    const handler = registeredHandlers.get(RPC_METHODS.DAEMON_SESSION_HANDOFF_EXISTING_STATE_CHECK_V3);
    expect(handler).toBeDefined();
    await handler!(request, context);
    expect(isCurrent).toHaveBeenCalledTimes(1);
  });
});
