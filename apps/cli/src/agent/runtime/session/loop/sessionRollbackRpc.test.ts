import { describe, expect, it, vi } from 'vitest';

import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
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
  it.each([undefined, true])('routes host checkpoint code rollback with includeUnattributedChanges=%s', async (includeUnattributedChanges) => {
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
      ...(includeUnattributedChanges === undefined ? {} : { includeUnattributedChanges }),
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

  it('says the runner is not ready until its runtime is bound, and then says that the Agent cannot rewind', async () => {
    const rpc = new RpcHandlerManager({ scopePrefix: 'session-1', encryptionMode: 'plain', logger: () => {} });
    let runtimeBound = false;
    registerSessionRollbackRpcHandler(rpc, () => ({ checkpointCodeRollback: vi.fn(), runtimeBound }));
    const ask = () => rpc.handleRequest({ method: `session-1:${SESSION_RPC_METHODS.SESSION_ROLLBACK}`,
      params: { v: 1, target: { type: 'latest_turn' } } });

    expect(await ask()).toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE, effectAttempted: false,
      failureCause: { phase: 'rpc.session_runner', errorCode: 'session_runner_unavailable' } });
    runtimeBound = true;
    const refusal = await ask();
    expect(refusal).toMatchObject({ ok: false, errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE,
      errorMessage: 'This Agent cannot rewind this conversation.' });
    expect(refusal).not.toHaveProperty('failureCause');
  });
  it('reports the bound Agent refusal to an external MCP client', async () => {
    const sessionId = 'session-1';
    const rpc = new RpcHandlerManager({ scopePrefix: sessionId, encryptionMode: 'plain', logger: () => {} });
    registerSessionRollbackRpcHandler(rpc, () => ({ runtimeBound: true }));
    // In-memory transport joins the external Action process with the Session runner.
    const callSession = (method: string, params: unknown) => rpc.handleRequest({ method: `${sessionId}:${method}`, params });
    const settings = normalizeActionsSettingsV1({ v: 1,
      approvalWaivedSurfaces: { 'session.rollback': ['mcp'] } });
    const executor = createActionExecutor({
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
    const client = new Client({ name: 'rewind-client-test', version: '1' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await mcp.connect(serverTransport);
    try {
      await client.connect(clientTransport);
      const response = await client.callTool({ name: 'action_execute',
        arguments: { actionId: 'session.rollback', input: { sessionId, target: { type: 'latest_turn' } } } });
      expect(response.isError).toBe(true);
      expect(JSON.stringify(response.content)).toContain(RPC_ERROR_CODES.METHOD_NOT_AVAILABLE);
      expect(JSON.stringify(response.content)).toContain('This Agent cannot rewind this conversation.');
    } finally {
      await client.close();
      await mcp.close();
    }
  });

});
