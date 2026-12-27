import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpc';

import { log } from '@/log';

import { createRpcCallError, interpretRpcResult } from '@/sync/runtime/rpcErrors';
import { apiSocket } from '@/sync/api/session/apiSocket';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { createEphemeralServerSocketClient } from '@/sync/runtime/orchestration/serverScopedRpc/createEphemeralServerSocketClient';
import { resolveScopedSessionCryptoContext } from '@/sync/runtime/orchestration/serverScopedRpc/resolveScopedSessionDataKey';
import { resolveServerScopedSessionContext } from '@/sync/runtime/orchestration/serverScopedRpc/resolveServerScopedSessionContext';
import type { ResolvedServerSessionRpcContext } from '@/sync/runtime/orchestration/serverScopedRpc/resolveServerScopedSessionContext';
import { areServerAccountScopesEqual, createServerAccountScope, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { readRpcErrorCode } from '@happier-dev/protocol/rpcErrors';
import { raceSocketIoAckTimeout } from '@/sync/runtime/socketIoAckTimeout';

import type { SocketRpcResult } from './serverScopedRpcTypes';

function normalizeId(raw: unknown): string {
  return String(raw ?? '').trim();
}

function shouldRetryWithScopedSessionContext(error: unknown): boolean {
  if (readRpcErrorCode(error) === RPC_ERROR_CODES.METHOD_NOT_AVAILABLE) {
    return true;
  }
  const message = error instanceof Error ? error.message : String(error ?? '');
  return /session encryption not found/i.test(message);
}

async function callScopedSessionRpc<R, A>(params: Readonly<{
  sessionId: string;
  method: string;
  payload: A;
  context: Extract<ResolvedServerSessionRpcContext, { scope: 'scoped' }>;
  operationTimeoutMs: number | null;
  onIssued?: () => void;
  networkMode?: 'background-task';
  signal?: AbortSignal;
}>): Promise<R> {
  const assertActive = () => {
    if (params.signal?.aborted) throw new Error('Scoped RPC aborted');
  };
  assertActive();
  const cryptoContext = await resolveScopedSessionCryptoContext({
    serverId: params.context.targetServerId,
    serverUrl: params.context.targetServerUrl,
    token: params.context.token,
    sessionId: params.sessionId,
    timeoutMs: params.context.timeoutMs,
    networkMode: params.networkMode,
    decryptEncryptionKey: (value) => params.context.encryption.decryptEncryptionKey(value),
  });

    assertActive();
    const socket = await createEphemeralServerSocketClient({
        serverUrl: params.context.targetServerUrl,
        token: params.context.token,
        timeoutMs: params.context.timeoutMs,
        networkMode: params.networkMode,
        signal: params.signal,
    });
    try {
        // A connection may complete in the same turn as cancellation. Never
        // prepare/emit with a late socket; finally releases it immediately.
        assertActive();
        if (cryptoContext.encryptionMode === 'plain') {
            const socketEmission = params.operationTimeoutMs === null
                ? socket
                : socket.timeout(params.operationTimeoutMs);
            params.onIssued?.();
            const result = (await raceSocketIoAckTimeout(
                socketEmission.emitWithAck(SOCKET_RPC_EVENTS.CALL, {
                    method: `${params.sessionId}:${params.method}`,
                    params: params.payload,
                    ...(params.operationTimeoutMs === null ? {} : { timeoutMs: params.operationTimeoutMs }),
                }) as Promise<SocketRpcResult>,
                params.operationTimeoutMs ?? undefined,
            )) as SocketRpcResult;

      if (result.ok) return interpretRpcResult(result.result) as R;

      throw createRpcCallError({
        error: typeof result.error === 'string' ? result.error : 'RPC call failed',
        errorCode: typeof result.errorCode === 'string' ? result.errorCode : undefined,
      });
    }

    if (cryptoContext.encryptionMode !== 'e2ee') {
      throw createRpcCallError({
        error: 'Unable to resolve session encryption for scoped RPC',
        errorCode: 'scoped_session_encryption_unavailable',
      });
    }

    await params.context.encryption.initializeSessions(new Map([[params.sessionId, cryptoContext.sessionDataKey]]));
    const sessionEncryption = params.context.encryption.getSessionEncryption(params.sessionId);
    if (!sessionEncryption) {
      throw createRpcCallError({
        error: `Session encryption not found for ${params.sessionId}`,
        errorCode: 'session_encryption_not_found',
      });
    }

    const encryptedPayload = await sessionEncryption.encryptRaw(params.payload);
    const socketEmission = params.operationTimeoutMs === null
      ? socket
      : socket.timeout(params.operationTimeoutMs);
    assertActive();
    params.onIssued?.();
    const result = (await raceSocketIoAckTimeout(
      socketEmission.emitWithAck(SOCKET_RPC_EVENTS.CALL, {
        method: `${params.sessionId}:${params.method}`,
        params: encryptedPayload,
        ...(params.operationTimeoutMs === null ? {} : { timeoutMs: params.operationTimeoutMs }),
      }) as Promise<SocketRpcResult>,
      params.operationTimeoutMs ?? undefined,
    )) as SocketRpcResult;

    if (result.ok) {
      return interpretRpcResult(await sessionEncryption.decryptRaw(result.result)) as R;
    }

    throw createRpcCallError({
      error: typeof result.error === 'string' ? result.error : 'RPC call failed',
      errorCode: typeof result.errorCode === 'string' ? result.errorCode : undefined,
    });
  } finally {
    socket.disconnect();
  }
}

function assertSessionRpcAccountScope(
  scope: ServerAccountScope | null,
  expected: ServerAccountScope | null,
): void {
  if (!scope || (expected && !areServerAccountScopesEqual(scope, expected))) {
    throw new Error('Authenticated account does not match the requested session scope');
  }
}

export async function sessionRpcWithServerScope<R, A>(params: Readonly<{
  sessionId: string;
  serverId?: string | null;
  method: string;
  payload: A;
  timeoutMs?: number | null;
  /** Pass null to bind a new operation to the account that issues it. */
  expectedAccountScope?: ServerAccountScope | null;
  onIssued?: (scope: ServerAccountScope | null) => void;
}>): Promise<R> {
  const sessionId = normalizeId(params.sessionId);
  const bindAccount = params.expectedAccountScope !== undefined;
  let expectedScope = params.expectedAccountScope ?? null;
  const resolution = {
    serverId: expectedScope?.serverId ?? params.serverId ?? (params.onIssued ? getActiveServerSnapshot().serverId : undefined),
    ...(typeof params.timeoutMs === 'number' ? { timeoutMs: params.timeoutMs } : {}),
  };
  let context = await resolveServerScopedSessionContext(resolution);
  const operationTimeoutMs = params.timeoutMs === null ? null : context.timeoutMs;
  let exactIssuanceAttempted = false;
  const onIssued = (scope: ServerAccountScope | null) => {
    exactIssuanceAttempted = true;
    params.onIssued?.(scope);
  };

  if (context.scope === 'active') {
    const activeContext = context;
    if (!bindAccount || activeContext.accountScope) {
      if (expectedScope) assertSessionRpcAccountScope(activeContext.accountScope, expectedScope);
      let scopeChangedBeforeEmission = false;
      const beforeEmission = params.onIssued || bindAccount ? () => {
        if (!activeContext.isCurrent()) {
          scopeChangedBeforeEmission = true;
          throw new Error('Active session scope changed before RPC emission');
        }
        onIssued(activeContext.accountScope);
      } : undefined;
      try {
        return await apiSocket.sessionRPC<R, A>(sessionId, params.method, params.payload, {
          timeoutMs: operationTimeoutMs,
          ...(beforeEmission ? { onIssued: beforeEmission } : {}),
        });
      } catch (error) {
        if (exactIssuanceAttempted || (!scopeChangedBeforeEmission && !shouldRetryWithScopedSessionContext(error))) throw error;
        if (beforeEmission) expectedScope ??= activeContext.accountScope;
        if (scopeChangedBeforeEmission) {
          log.log('[serverScopedSessionRpc] Active scope changed before dispatch. Retrying through scoped session RPC.');
        }
      }
    }
    context = await resolveServerScopedSessionContext({ ...resolution, preferScoped: true });
    if (context.scope !== 'scoped') throw new Error('Requested session scope did not resolve to scoped credentials');
  }

  const accountScope = createServerAccountScope(context.targetServerId, context.targetAccountId);
  if (bindAccount || expectedScope) assertSessionRpcAccountScope(accountScope, expectedScope);
  return await callScopedSessionRpc({
    sessionId,
    method: params.method,
    payload: params.payload,
    context,
    operationTimeoutMs,
    onIssued: params.onIssued ? () => onIssued(accountScope) : undefined,
  });
}

export async function sessionRpcWithServerAccountScope<R, A>(params: Readonly<{
  sessionId: string;
  scope: ServerAccountScope;
  method: string;
  payload: A;
  timeoutMs?: number;
  onIssued?: () => void;
  networkMode?: 'background-task';
  signal?: AbortSignal;
}>): Promise<R> {
  const context = await resolveServerScopedSessionContext({
    serverId: params.scope.serverId,
    timeoutMs: params.timeoutMs,
    preferScoped: true,
  });
  if (context.scope !== 'scoped') {
    throw new Error('Requested session scope did not resolve to scoped credentials');
  }
  const resolvedScope = createServerAccountScope(context.targetServerId, context.targetAccountId);
  assertSessionRpcAccountScope(resolvedScope, params.scope);
  return await callScopedSessionRpc({
    sessionId: normalizeId(params.sessionId),
    method: params.method,
    payload: params.payload,
    context,
    operationTimeoutMs: context.timeoutMs,
    onIssued: params.onIssued,
    networkMode: params.networkMode,
    signal: params.signal,
  });
}
