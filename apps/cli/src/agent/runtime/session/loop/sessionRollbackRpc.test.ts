import { describe, expect, it, vi } from 'vitest';

import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import {
  SessionCheckpointResultV1Schema,
  SessionRestoreResultV1Schema,
} from '@happier-dev/protocol/sessions/control/checkpoints/v1';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import type { RpcHandlerRegistrar } from '@/api/rpc/types';

import {
  registerSessionRollbackRpcHandler,
  resolveSessionRollbackRuntimeFacet,
} from './sessionRollbackRpc';

function createRegistrar() {
  const handlers = new Map<string, (input: unknown) => Promise<unknown>>();
  const registrar: RpcHandlerRegistrar = {
    registerHandler: <TRequest, TResponse>(
      method: string,
      handler: (data: TRequest) => TResponse | Promise<TResponse>,
    ) => {
      handlers.set(method, async (input: unknown) => handler(input as TRequest));
    },
  };
  return {
    handlers,
    registrar,
  };
}

describe('registerSessionRollbackRpcHandler', () => {
  it('routes host checkpoint code rollback without requiring an Agent conversation rollback facet', async () => {
    const { handlers, registrar } = createRegistrar();
    const checkpointCodeRollback = vi.fn(async () => ({
      status: 'applied' as const,
      changedPaths: [],
      skippedPaths: [],
      receipts: [],
      diagnostics: [],
    }));
    expect(resolveSessionRollbackRuntimeFacet({ checkpointCodeRollback })).toBeNull();
    registerSessionRollbackRpcHandler(registrar, () => ({ checkpointCodeRollback }));

    const request = {
      v: 1,
      sessionId: 'session-1',
      turnId: 'turn-1',
      cwd: '/repo',
      codeMode: 'code_only_without_stash',
      backupMode: 'happier_checkpoint_only',
      expectedStartRef: 'refs/happier/checkpoints/session-1/turn-start/turn-1',
      expectedFinalRef: 'refs/happier/checkpoints/session-1/turn-final/turn-1',
      codeOnlyTranscriptDivergenceConfirmed: true,
    };

    await expect(
      handlers.get(SESSION_RPC_METHODS.SESSION_CHECKPOINT_CODE_ROLLBACK)?.(request),
    ).resolves.toMatchObject({ status: 'applied' });
    expect(checkpointCodeRollback).toHaveBeenCalledWith(request);
    await expect(
      handlers.get(SESSION_RPC_METHODS.SESSION_ROLLBACK)?.({ v: 1, target: { type: 'latest_turn' } }),
    ).resolves.toMatchObject({
      ok: false,
      errorCode: 'RPC_METHOD_NOT_AVAILABLE',
    });
  });

  it('routes product checkpoint and restore RPCs through the active runtime facet', async () => {
    const rpc = new RpcHandlerManager({ scopePrefix: 'session-1', encryptionMode: 'plain', logger: () => {} });
    const sessionCheckpoint = vi.fn(async () => ({
      ok: true as const,
      status: 'succeeded' as const,
      source: 'happier_scm' as const,
      receipts: [],
    }));
    const sessionRestore = vi.fn(async () => ({
      ok: true as const,
      status: 'succeeded' as const,
      source: 'happier_scm' as const,
      restoredScopes: ['workspace' as const],
      receipts: [],
    }));

    let active = true;
    registerSessionRollbackRpcHandler(rpc, () => active ? {
      rollbackConversation: vi.fn(async () => ({ ok: true as const, target: { type: 'latest_turn' as const } })),
      sessionCheckpoint,
      sessionRestore,
    } : null);

    const checkpointRequest = {
      v: 1,
      sessionId: 'session-1',
      scopes: ['workspace'],
      candidate: {
        source: 'happier_scm',
      },
    };
    const restoreRequest = {
      v: 1,
      sessionId: 'session-1',
      scopes: ['workspace'],
      candidate: {
        source: 'happier_scm',
        checkpointRef: 'refs/happier/checkpoints/scope/turn-final/turn-1',
      },
      confirmation: { sourceChoiceConfirmed: true },
    };

    const checkpointCall = { method: `session-1:${SESSION_RPC_METHODS.SESSION_CHECKPOINT}`, params: checkpointRequest };
    const restoreCall = { method: `session-1:${SESSION_RPC_METHODS.SESSION_RESTORE}`, params: restoreRequest };
    expect(SessionCheckpointResultV1Schema.parse(await rpc.handleRequest(checkpointCall))).toMatchObject({ ok: true });
    expect(SessionRestoreResultV1Schema.parse(await rpc.handleRequest(restoreCall))).toMatchObject({ ok: true });
    expect(sessionCheckpoint).toHaveBeenCalledWith({ ...checkpointRequest, timing: 'idle' });
    expect(sessionRestore).toHaveBeenCalledWith(restoreRequest);

    active = false;
    const refusals = await Promise.all([rpc.handleRequest(checkpointCall), rpc.handleRequest(restoreCall)]);
    expect(refusals.map(result => ActionExecuteFailureSchema.parse(result).errorCode))
      .toEqual([RPC_ERROR_CODES.METHOD_NOT_AVAILABLE, RPC_ERROR_CODES.METHOD_NOT_AVAILABLE]);
  });

  it('says the runner is not ready until its runtime is bound, and keeps an Agent without rewind bare', async () => {
    const rpc = new RpcHandlerManager({ scopePrefix: 'session-1', encryptionMode: 'plain', logger: () => {} });
    const checkpointCodeRollback = vi.fn();
    let runtimeBound = false;
    registerSessionRollbackRpcHandler(rpc, () => ({ checkpointCodeRollback, runtimeBound }));
    const candidate = { source: 'happier_scm', checkpointRef: 'refs/happier/checkpoints/scope/turn-final/turn-1' };
    const request = { v: 1, sessionId: 'session-1', scopes: ['workspace'] };
    const ask = async () => await Promise.all(([
      [SESSION_RPC_METHODS.SESSION_ROLLBACK, { v: 1, target: { type: 'latest_turn' } }],
      [SESSION_RPC_METHODS.SESSION_CHECKPOINT, { ...request, candidate: { source: 'happier_scm' } }],
      [SESSION_RPC_METHODS.SESSION_RESTORE, { ...request, candidate, confirmation: { sourceChoiceConfirmed: true } }],
    ] as const).map(([method, params]) => rpc.handleRequest({ method: `session-1:${method}`, params })));

    for (const refusal of await ask()) {
      expect(refusal).toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE, effectAttempted: false,
        failureCause: { phase: 'rpc.session_runner', errorCode: 'session_runner_unavailable' } });
    }
    runtimeBound = true;
    for (const refusal of await ask()) {
      expect(refusal).toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE });
      expect(refusal).not.toHaveProperty('failureCause');
    }
  });
});
