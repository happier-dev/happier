import { describe, expect, it, vi } from 'vitest';

import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { createSessionCheckpointActionDeps } from '@happier-dev/session-core/state';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import {
  SessionCheckpointResultV1Schema,
  SessionRestoreResultV1Schema,
} from '@happier-dev/protocol/sessions/control/checkpoints/v1';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import type { RpcHandlerRegistrar } from '@/api/rpc/types';
import { assembleExternalMcpServer } from '@/mcp/createExternalPatMcpServer';
import { createMcpActionSettingsProvider } from '@/mcp/server/createMcpActionEnablementCore';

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

  it('says the runner is not ready until its runtime is bound, and names the operation an Agent does not support', async () => {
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
    const refusedOperations = ['rewind this conversation', 'create a checkpoint', 'restore a checkpoint'];
    const refusals = await ask();
    for (const [index, refusal] of refusals.entries()) {
      expect(refusal).toMatchObject({
        ok: false,
        errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
        [index === 0 ? 'errorMessage' : 'error']: `This Agent cannot ${refusedOperations[index]}.`,
      });
      expect(refusal).not.toHaveProperty('failureCause');
    }
  });
  it('reports the bound Agent refusal to an external MCP client', async () => {
    const sessionId = 'session-1';
    const rpc = new RpcHandlerManager({ scopePrefix: sessionId, encryptionMode: 'plain', logger: () => {} });
    registerSessionRollbackRpcHandler(rpc, () => ({ runtimeBound: true }));
    // In-memory transport joins the external Action process with the Session runner.
    const callSession = (method: string, params: unknown) => rpc.handleRequest({ method: `${sessionId}:${method}`, params });
    const settings = normalizeActionsSettingsV1({ v: 1,
      approvalWaivedSurfaces: { 'session.checkpoint': ['mcp'], 'session.rollback': ['mcp'] } });
    const executor = createActionExecutor({
      ...createSessionCheckpointActionDeps(({ method, payload }) => callSession(method, payload)),
      sessionRollback: async ({ target, mode }) => callSession(SESSION_RPC_METHODS.SESSION_ROLLBACK, {
        v: 1, target: target ?? { type: 'latest_turn' }, ...(mode ? { mode } : {}),
      }),
      readActionsSettings: () => settings,
    });
    const { mcp } = assembleExternalMcpServer({
      credentials: { token: 'test-credential', encryption: null, credentialProvenance: 'stored_session' },
      actionsSettingsProvider: createMcpActionSettingsProvider(),
      usesApiToken: false,
      executor,
      getDefaultSessionAddress: () => ({ serverId: 'home', sessionId }),
    });
    const client = new Client({ name: 'checkpoint-client-test', version: '1' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await mcp.connect(serverTransport);
    try {
      await client.connect(clientTransport);
      const operations = [
        { actionId: 'session.checkpoint', input: { sessionId, v: 1, scopes: ['conversation'] }, operation: 'create a checkpoint' },
        { actionId: 'session.rollback', input: { sessionId, target: { type: 'latest_turn' } }, operation: 'rewind this conversation' },
      ];
      for (const { actionId, input, operation } of operations) {
        const response = await client.callTool({ name: 'action_execute', arguments: { actionId, input } });
        expect(response.isError).toBe(true);
        expect(JSON.stringify(response.content)).toContain(RPC_ERROR_CODES.METHOD_NOT_AVAILABLE);
        expect(JSON.stringify(response.content)).toContain(`This Agent cannot ${operation}.`);
      }
    } finally {
      await client.close();
      await mcp.close();
    }
  });

});
