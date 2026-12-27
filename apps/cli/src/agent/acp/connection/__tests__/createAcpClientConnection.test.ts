import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { agent, methods, PROTOCOL_VERSION, RequestError, type ClientContext } from '@agentclientprotocol/sdk/unstable';
import { describe, expect, it } from 'vitest';

import { createAcpClientConnection } from '../createAcpClientConnection';
import { AcpAgentPeer } from '../AcpAgentPeer';
import { defineAcpExtensionNotification, defineAcpExtensionRequest } from '../types';
import { createAcpClientHandlers } from '../../createAcpClientHandlers';
import { createAcpNdJsonStream } from '../../createAcpNdJsonStream';
import { createAcpClientFsMethods } from '../../fs/acpClientFsMethods';
import { createLegacyHandlerContextFixture } from '../../__tests__/legacyToolRuntimeFixture';
import { createAcpTransportHandlerFromDefinition } from '../../runtime/definition/transport';
import { McpServerCatalogV1Schema } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { createPublicAcpPermissionHandler } from '../../runtime/publicSession/createPublicAcpPermissionHandler';
import { createPublicAcpDiagnostic } from '../../runtime/publicSession/diagnostic';
import { ProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/handler';
import { createNativeAgentCurrentSessionUiServices } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionInteractions';
import { ServerBoundPermissionRpcHandlerManager } from '@/agent/permissions/testkit/serverBoundPermissionRpcHandlerManager';
import type { AgentState } from '@/api/types';
import type { ApiSessionClient } from '@/api/session/sessionClient';
import { withTempDir } from '@/testkit/fs/tempDir';

const stringValueParams = {
  parse(value: unknown): { value: string } {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('Expected object params');
    }
    const candidate = (value as Record<string, unknown>).value;
    if (typeof candidate !== 'string') throw new Error('Expected string value');
    return { value: candidate };
  },
};

describe('createAcpClientConnection', () => {
  it('reports local filesystem errors on the ACP wire', async () => {
    await withTempDir('happier-acp-wire-fs-', async (root) => {
      const cwd = join(root, 'project');
      const existing = join(cwd, 'existing.txt');
      const missing = join(cwd, 'new.txt');
      const directory = join(cwd, 'directory');
      const outside = join(root, 'outside.txt');
      await mkdir(directory, { recursive: true });
      await writeFile(existing, 'Existing content');
      await writeFile(outside, 'Outside the project');

      const requests = new TransformStream<Uint8Array>();
      const replies = new TransformStream<Uint8Array>();
      const connection = createAcpClientConnection({
        name: 'local-fs-client',
        transport: createAcpNdJsonStream(replies.writable, requests.readable),
        handlers: {
          ...createAcpClientFsMethods({ cwd }),
          requestPermission: async () => ({ outcome: { outcome: 'cancelled' } }),
          sessionUpdate() {},
        },
      });
      const writer = requests.writable.getWriter();
      const reader = replies.readable.getReader();
      const encoder = new TextEncoder();
      const decoder = new TextDecoder();
      let id = 0;
      const request = async (method: string, params: { path: string; content?: string }): Promise<unknown> => {
        await writer.write(encoder.encode(`${JSON.stringify({
          jsonrpc: '2.0', id: ++id, method, params: { sessionId: 'native-session', ...params },
        })}\n`));
        const reply = await reader.read();
        expect(reply.done).toBe(false);
        return JSON.parse(decoder.decode(reply.value));
      };

      try {
        await expect(request('fs/read_text_file', { path: existing })).resolves.toEqual({
          jsonrpc: '2.0', id: 1, result: { content: 'Existing content' },
        });
        await expect.soft(request('fs/read_text_file', { path: missing })).resolves.toMatchObject({
          id: 2, error: { code: -32002, data: { uri: missing } },
        });
        await expect.soft(request('fs/read_text_file', { path: outside })).resolves.toMatchObject({
          id: 3, error: { code: 403, message: expect.stringContaining('Permission denied for readTextFile'), data: { path: outside } },
        });
        await expect.soft(request('fs/write_text_file', { path: outside, content: 'Denied write' })).resolves.toMatchObject({
          id: 4, error: { code: 403, message: expect.stringContaining('Permission denied for writeTextFile'), data: { path: outside } },
        });
        await expect.soft(request('fs/write_text_file', { path: directory, content: 'Cannot replace a directory' })).resolves.toMatchObject({
          id: 5, error: { code: -32603, message: expect.stringMatching(/EISDIR|EPERM|EACCES/), data: { path: directory, errno: expect.any(String) } },
        });
      } finally {
        connection.close();
        await connection.closed;
      }
    });
  });

  it.each(['allow_once', 'reject_always'] as const)('cancels native permission options when no approval owner is available (%s)', async (kind) => {
    const handlerContext = createLegacyHandlerContextFixture();
    const handlers = createAcpClientHandlers({
      onSessionUpdate() {}, transport: handlerContext.transport, emit() {},
      createHandlerContext: () => handlerContext,
      getToolNameContext: () => ({ recentPromptHadChangeTitle: false, toolCallCountSincePrompt: 0 }),
      getActiveSessionId: () => 'missing-owner',
      capturePermissionRequest: () => ({ scope: 'turn', isCurrent: () => true, cancel: async () => undefined }),
      emitPermissionResponse: async () => undefined, clearTrackedToolCall() {},
      incrementToolCallCountSincePrompt() {}, toolCalls: handlerContext.toolCalls,
      lastSelectedPermissionOptionIdByToolCallId: new Map(),
    });
    const testAgent = agent({ name: 'missing-permission-owner-agent' })
      .onRequest('test/native-no-owner', (params) => params, async (context) => {
        return await context.client.request(methods.client.session.requestPermission, {
          sessionId: 'missing-owner',
          toolCall: { toolCallId: 'native-tool', title: 'Native operation', kind: 'other' },
          options: [{ optionId: 'opaque:option', name: 'Native operation', kind }],
        });
      });
    const connection = createAcpClientConnection({ name: 'missing-permission-owner-client', transport: testAgent, handlers });
    try {
      await expect(connection.peer.requestExtension('test/native-no-owner', {}))
        .resolves.toEqual({ outcome: { outcome: 'cancelled' } });
    } finally {
      connection.close();
      await connection.closed;
    }
  });

  it.each([
    { kind: 'allow_once', relationship: 'owner', catalog: false },
    { kind: 'allow_always', relationship: 'owner', catalog: false },
    { kind: 'allow_always', relationship: 'sharedApprover', catalog: false },
    { kind: 'allow_always', relationship: null, catalog: false },
    { kind: 'empty', relationship: 'owner', catalog: false },
    { kind: 'allow_always', relationship: 'owner', catalog: true },
    { kind: 'allow_always', relationship: 'sharedApprover', catalog: true },
    { kind: 'allow_always', relationship: null, catalog: true },
    { kind: 'allow_always', relationship: 'owner', catalog: true, answer: 'native' },
    { kind: 'allow_always', relationship: 'sharedApprover', catalog: true, answer: 'native' },
    { kind: 'allow_always', relationship: 'owner', catalog: true, answer: 'no-once' },
    { kind: 'allow_always', relationship: 'owner', catalog: true, answer: 'no-safe-options' },
    { kind: 'allow_always', relationship: 'owner', catalog: true, answer: 'catalog-collision' },
    { kind: 'allow_always', relationship: 'owner', catalog: true, answer: 'native-collision' },
  ] as const)('handles native permission offers through the approval owner ($kind, $relationship, catalog=$catalog, answer=$answer)', async (row) => {
    const { kind, relationship, catalog } = row;
    const nativeSession = 'answer' in row && (row.answer === 'native' || row.answer === 'native-collision');
    const collision = 'answer' in row && (row.answer === 'catalog-collision' || row.answer === 'native-collision');
    const nativePersistentOptionId = collision ? 'mcp_always_allow' : 'opaque:second';
    const noSafeOptions = 'answer' in row && row.answer === 'no-safe-options';
    const noOnce = noSafeOptions || 'answer' in row && row.answer === 'no-once';
    const mcpCatalog = McpServerCatalogV1Schema.parse({ v: 1, bindings: [], servers: [{
      id: 'catalog-tools', name: 'tools', title: 'Tools', transport: 'http', env: {},
      remote: { url: 'https://example.invalid/mcp', headers: {} }, createdAt: 1, updatedAt: 1,
    }] });
    // Session persistence and authenticated RPC are external boundaries; approval owners stay real.
    const session = {
      sessionId: 'native-acp-choice',
      rpcHandlerManager: new ServerBoundPermissionRpcHandlerManager('native-acp-choice'),
      state: { requests: {}, completedRequests: {} } as AgentState,
      getAgentStateSnapshot() { return this.state; },
      getMetadataSnapshot() { return null; },
      updateAgentState(update: (state: AgentState) => AgentState) {
        this.state = update(this.state);
        return this.state;
      },
    };
    const hostPermissionHandler = new ProviderEnforcedPermissionHandler(
      session as unknown as ApiSessionClient,
      {
        logPrefix: '[ACP native choice test]', getWorkspaceWrites: () => 'allow',
        getMcpToolContext: () => catalog ? {
          catalog: { status: 'ready', authority: 'active', revision: 1, diagnostics: [], catalog: mcpCatalog },
          mcpServerIdentities: { tools: { serverId: 'catalog-tools', serverTitle: 'Tools' } },
        } : null,
      },
    );
    const lifetime = new AbortController();
    const currentSession = createNativeAgentCurrentSessionUiServices({
      permissionHandler: hostPermissionHandler,
      pluginId: 'happier.agent.test', contributionId: 'test', runtimeId: 'test',
      sessionId: session.sessionId, occurrenceId: 'native-occurrence',
      isCurrent: () => true, signal: lifetime.signal,
    });
    const permissionHandler = createPublicAcpPermissionHandler({
      interactions: currentSession.interactions, signal: lifetime.signal,
      resolveRequestId: (toolCallId) => `turn-1:${toolCallId}`,
      resolveTurnId: () => 'turn-1',
      resolveCausalPermissionAuthority: () => ({
        kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default',
      }),
    });
    const handlerContext = createLegacyHandlerContextFixture(catalog ? {
      transport: createAcpTransportHandlerFromDefinition({
        backendId: 'test', mcpServerKeys: new Set(['tools']), mcpToolPolicyServerKeys: new Set(['tools']),
      }),
    } : undefined);
    const handlers = createAcpClientHandlers({
      onSessionUpdate() {}, transport: handlerContext.transport, emit() {}, permissionHandler,
      createHandlerContext: () => handlerContext,
      getToolNameContext: () => ({ recentPromptHadChangeTitle: false, toolCallCountSincePrompt: 0 }),
      getActiveSessionId: () => session.sessionId,
      capturePermissionRequest: () => ({ scope: 'turn', isCurrent: () => true, cancel: async () => undefined }),
      emitPermissionResponse: async () => undefined, clearTrackedToolCall() {},
      incrementToolCallCountSincePrompt() {}, toolCalls: handlerContext.toolCalls,
      lastSelectedPermissionOptionIdByToolCallId: new Map(),
    });
    const testAgent = agent({ name: 'native-permission-agent' })
      .onRequest('test/native-permission', (params) => params, async (context) => {
        const response = context.client.request(methods.client.session.requestPermission, {
          sessionId: session.sessionId,
          toolCall: { toolCallId: 'native-tool', title: catalog ? 'mcp__tools__mutate' : 'Native operation', kind: 'other' },
          options: kind === 'empty' ? [] : [
            ...(noOnce ? [] : [{ optionId: 'opaque:first', name: 'First operation', kind: 'allow_once' as const }]),
            { optionId: nativePersistentOptionId, name: 'Second operation', kind },
            ...(noSafeOptions ? [] : [{ optionId: 'opaque:deny', name: 'Decline operation', kind: 'reject_once' as const }]),
          ],
        });
        try {
          if (kind === 'empty' || noSafeOptions) {
            let returned = false;
            void response.then(() => { returned = true; }, () => { returned = true; });
            await expect.poll(() => returned || Object.keys(session.state.requests ?? {}).length > 0).toBe(true);
            expect(session.state.requests ?? {}).toEqual({});
            expect(session.state.completedRequests ?? {}).toEqual({});
            await expect(response).resolves.toEqual({ outcome: { outcome: 'cancelled' } });
            return {};
          }
          await expect.poll(() => Object.keys(session.state.requests ?? {}).length).toBe(1);
          const [id] = Object.keys(session.state.requests ?? {});
          const pending = session.state.requests?.[id];
          if (nativeSession) expect(pending?.nativeChoices?.choices.find(choice => choice.id === nativePersistentOptionId))
            .toMatchObject({ decision: 'approved_for_session', scope: 'session',
              response: { approved: true, decision: 'approved_for_session' } });
          const catalogChoice = pending?.nativeChoices?.choices.find(choice => choice.followUp?.actionId === 'mcp.servers.tools.set');
          const choiceIds = pending?.nativeChoices?.choices.map(choice => choice.id) ?? [];
          expect(new Set(choiceIds).size).toBe(choiceIds.length);
          expect(pending?.nativeChoices?.choices.map((choice) => choice.id)).toEqual(noOnce ? ['opaque:deny'] : [
            'opaque:first', nativePersistentOptionId, 'opaque:deny', ...(catalog ? [catalogChoice?.id] : []),
          ]);
          if (catalog && !noOnce) {
            expect(pending?.tool).toBe('mcp__tools__mutate');
            expect(catalogChoice).toMatchObject({
              id: expect.any(String), scope: 'localPersistent', decision: 'approved',
              response: { approved: true, decision: 'approved' },
              followUp: { actionId: 'mcp.servers.tools.set', input: { serverId: 'catalog-tools', tools: { mutate: 'allow' } } },
            });
          }
          const nativeChoice = { requirementId: pending!.nativeChoices!.requirementId,
            choiceId: noOnce ? 'opaque:deny' : catalog && !nativeSession ? catalogChoice!.id : nativePersistentOptionId };
          const answer = { id, turnId: pending?.turnId, nativeChoice };
          const respond = session.rpcHandlerManager.handlers.get('session.permission.respond')!;
          if (kind === 'allow_always' && relationship !== 'owner' && !nativeSession) {
            const result = await respond(answer, relationship ? {
              signal: lifetime.signal,
              authorization: {
                kind: 'session.permission.respond', sessionId: session.sessionId,
                actor: { kind: 'accountUser', accountId: 'shared-account', relationship },
              },
            } : { signal: lifetime.signal });
            expect(result).toMatchObject({
              ok: false,
              errorCode: relationship ? 'permission_response_invalid' : 'permission_actor_unattributable',
            });
            expect(session.state.requests?.[id]?.nativeChoices).toEqual(pending?.nativeChoices);
            expect(session.state.completedRequests?.[id]).toBeUndefined();
          }
          await expect(respond(answer, nativeSession && relationship === 'sharedApprover' ? {
            signal: lifetime.signal,
            authorization: {
              kind: 'session.permission.respond', sessionId: session.sessionId,
              actor: { kind: 'accountUser', accountId: 'shared-account', relationship },
            },
          } : undefined)).resolves.toBeUndefined();
          await expect(response).resolves.toEqual({ outcome: { outcome: 'selected',
            optionId: noOnce ? 'opaque:deny' : catalog ? 'opaque:first' : 'opaque:second' } });
          expect(session.state.completedRequests?.[id]?.nativeChoice).toEqual(nativeChoice);
          expect(Object.keys(session.state.requests ?? {})).toHaveLength(0);
          return {};
        } finally {
          await permissionHandler.abortPendingRequestsAndFlush?.('test cleanup');
          await response.catch(() => undefined);
        }
      });
    const connection = createAcpClientConnection({ name: 'native-permission-client', transport: testAgent, handlers });
    try {
      await expect(connection.peer.requestExtension('test/native-permission', {})).resolves.toEqual({});
    } finally {
      lifetime.abort();
      connection.close();
      await connection.closed;
    }
  });

  it('preserves the standard tool name through SDK notification decoding', async () => {
    // fx 0.0.14 raw frame, 2026-10-27: E-fx-live-probe.md §3.
    const update = { sessionUpdate: 'tool_call', toolCallId: '<T1>', name: 'write_file',
      title: 'file_mutation', kind: 'edit', status: 'pending',
      rawInput: { path: 'probe-ok.txt', content: 'ok' } };
    const received: unknown[] = [];
    const testAgent = agent({ name: 'standard-tool-name-agent' })
      .onRequest(methods.agent.session.new, async context => {
        await context.client.notify('session/update', {
          sessionId: 'session-1', update: { ...update, toolCallId: undefined },
        });
        await context.client.notify('session/update', { sessionId: 'session-1', update });
        return { sessionId: 'session-1' };
      });
    const connection = createAcpClientConnection({
      name: 'standard-tool-name-client', transport: testAgent,
      handlers: {
        requestPermission: () => ({ outcome: { outcome: 'cancelled' } }),
        sessionUpdate: notification => { received.push(notification.update); },
      },
    });
    try {
      await connection.peer.newSession({ cwd: '/workspace', mcpServers: [] });
      expect(received).toMatchObject([update]);
    } finally {
      connection.close();
      await connection.closed;
    }
  });
  it('withdraws cancellation and returns explicit decline without cancelling the active turn', async () => {
    let resolvePresented!: () => void;
    const presented = new Promise<void>((resolve) => { resolvePresented = resolve; });
    // The Session state/RPC transport is external; all permission and interaction owners stay real.
    const session = {
      sessionId: 'elicitation-cancellation',
      rpcHandlerManager: new ServerBoundPermissionRpcHandlerManager('elicitation-cancellation'),
      state: { requests: {}, completedRequests: {} } as AgentState,
      getAgentStateSnapshot() { return this.state; },
      getMetadataSnapshot() { return null; },
      updateAgentState(update: (state: AgentState) => AgentState) {
        this.state = update(this.state);
        if (Object.keys(this.state.requests ?? {}).length > 0) resolvePresented();
        return this.state;
      },
      async updateAgentStateRequestSettlement(update: (state: AgentState) => AgentState) {
        this.state = update(this.state);
      },
    };
    const hostPermissionHandler = new ProviderEnforcedPermissionHandler(
      session as unknown as ApiSessionClient,
      { logPrefix: '[ACP cancellation test]', getWorkspaceWrites: () => 'allow' },
    );
    const lifetime = new AbortController();
    const currentSession = createNativeAgentCurrentSessionUiServices({
      permissionHandler: hostPermissionHandler,
      pluginId: 'happier.agent.test', contributionId: 'test', runtimeId: 'test',
      sessionId: session.sessionId, occurrenceId: 'occurrence-1',
      isCurrent: () => true, signal: lifetime.signal,
    });
    const permissionHandler = createPublicAcpPermissionHandler({
      interactions: currentSession.interactions,
      signal: lifetime.signal,
      resolveRequestId: (toolCallId) => `turn-1:${toolCallId}`,
      resolveTurnId: () => 'turn-1',
      resolveCausalPermissionAuthority: () => ({
        kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default',
      }),
    });
    const handlerContext = createLegacyHandlerContextFixture();
    const handlers = createAcpClientHandlers({
      onSessionUpdate() {}, transport: handlerContext.transport, emit() {},
      permissionHandler, createHandlerContext: () => handlerContext,
      getToolNameContext: () => ({ recentPromptHadChangeTitle: false, toolCallCountSincePrompt: 0 }),
      getActiveSessionId: () => session.sessionId,
      capturePermissionRequest: () => ({
        scope: 'turn', isCurrent: () => true,
        cancel: async () => { throw new Error('Individual cancellation must preserve the turn'); },
      }),
      emitPermissionResponse: async () => undefined, clearTrackedToolCall() {},
      incrementToolCallCountSincePrompt() {}, toolCalls: handlerContext.toolCalls,
      lastSelectedPermissionOptionIdByToolCallId: new Map(),
    });
    const testAgent = agent({ name: 'elicitation-cancellation-agent' })
      .onRequest('test/elicit', (params) => params, async (context) => {
        const cancellation = new AbortController();
        const response = context.client.request(methods.client.elicitation.create, {
          mode: 'form', sessionId: session.sessionId, message: 'Continue?',
          requestedSchema: { type: 'object', properties: {} },
        }, { cancellationSignal: cancellation.signal });
        try {
          await presented;
          cancellation.abort();
          await expect.poll(() => Object.keys(session.state.requests ?? {}), {
            message: 'Cancelled ACP elicitation must leave the pending set',
          }).toEqual([]);
          await expect(response).resolves.toEqual({ action: 'cancel' });
          expect(lifetime.signal.aborted).toBe(false);

          for (const choice of ['decline', 'confirm'] as const) {
            const nextResponse = context.client.request(methods.client.elicitation.create, {
              mode: 'form', sessionId: session.sessionId, message: 'Try again?',
              requestedSchema: { type: 'object', properties: {} },
            });
            await expect.poll(() => Object.keys(session.state.requests ?? {}).length, {
              message: `ACP elicitation ${choice} must become pending`,
            }).toBe(1);
            const [id] = Object.keys(session.state.requests ?? {});
            const respond = session.rpcHandlerManager.handlers.get('session.user_action.answer');
            expect(respond).toBeDefined();
            expect(await respond?.({
              id, turnId: session.state.requests?.[id]?.turnId,
              approved: true, answers: { confirmation: [choice] },
            }, {
              signal: lifetime.signal,
              authorization: {
                kind: 'session.permission.respond', sessionId: session.sessionId,
                actor: { kind: 'accountUser', accountId: 'account-owner', relationship: 'owner' },
              },
            })).toBeUndefined();
            await expect(nextResponse).resolves.toEqual(choice === 'confirm'
              ? { action: 'accept', content: {} }
              : { action: 'decline' });
            expect(lifetime.signal.aborted).toBe(false);
            expect(Object.keys(session.state.requests ?? {})).toHaveLength(0);
          }
          return {};
        } finally {
          await permissionHandler.abortPendingRequestsAndFlush?.('test cleanup');
          await response.catch(() => undefined);
        }
      });
    const connection = createAcpClientConnection({
      name: 'elicitation-cancellation-client', transport: testAgent, handlers,
    });
    try {
      await expect(connection.peer.requestExtension('test/elicit', {})).resolves.toEqual({});
    } finally {
      lifetime.abort();
      connection.close();
      await connection.closed;
    }
  });

  it('preserves non-extensible SDK transport errors without a provider classifier', async () => {
    const failure = Object.preventExtensions(new Error('SDK transport unavailable'));
    const context = { request: async () => { throw failure; } } satisfies Pick<ClientContext, 'request'>;
    // SDK boundary fixture: this operation uses only request; unrelated SDK session builders are absent.
    const peer = new AcpAgentPeer(context as unknown as ClientContext, new AbortController().signal);
    await expect(peer.loadSession({ sessionId: 'missing', cwd: '/tmp', mcpServers: [] })).rejects.toBe(failure);
    expect(failure).not.toHaveProperty('authenticationSetupFailure');
  });

  it('keeps the usage limit carried by an ACP prompt error', () => {
    const error = new RequestError(-32000, 'You have reached your usage limit.', { statusCode: 429 });
    const peer = new AcpAgentPeer({} as unknown as ClientContext, new AbortController().signal);
    expect(createPublicAcpDiagnostic('acp_turn_failed', error.message, peer.normalizeRequestError(error, 'prompt')))
      .toMatchObject({ details: { source: 'usage_limit', requestErrorCode: -32000 } });
  });

  it.each(['Authentication required', 'Authentication required: Please run /login'])(
    'offers the sign-in when a message is refused with the protocol\'s own words (%s)', message => {
      const peer = new AcpAgentPeer({} as unknown as ClientContext, new AbortController().signal);
      expect(createPublicAcpDiagnostic('acp_turn_failed', message,
        peer.normalizeRequestError(new RequestError(-32000, message), 'prompt'))).toMatchObject({ details: { source: 'auth_error' } });
    });

  it.each(['loadSession', 'resumeSession'] as const)('preserves a CodeBuddy writer refusal on %s', async method => {
    // CodeBuddy's writer-occupied reply from the ACP runtime audit.
    const message = 'Session writer occupied';
    const context = { request: async () => { throw new RequestError(-32000, message, { reason: 'writer_occupied' }); } };
    const peer = new AcpAgentPeer(context as unknown as ClientContext, new AbortController().signal);
    const error: unknown = await peer[method]({ sessionId: 's', cwd: '/tmp', mcpServers: [] }).catch(failure => failure);
    expect(createPublicAcpDiagnostic('acp_start_failed', message, error)).toMatchObject({
      message, details: { source: 'agent_session_error', requestErrorCode: -32000 },
    });
  });

  it('keeps the protocol sign-in refusal on opening a session', async () => {
    // Recorded reply of a signed-out Grok 1.0.70.
    const message = 'Authentication required';
    const context = { request: async () => { throw new RequestError(-32000, message, 'no auth method id provided'); } };
    const peer = new AcpAgentPeer(context as unknown as ClientContext, new AbortController().signal);
    const error: unknown = await peer.newSession({ cwd: '/tmp', mcpServers: [] }).catch(failure => failure);
    expect(createPublicAcpDiagnostic('acp_start_failed', message, error)).toMatchObject({
      details: { source: 'auth_error', failureCause: { failureReason: 'authentication_required' } },
    });
  });

  it('leaves the same code alone when the Agent refuses one of its settings', async () => {
    const context = { request: async () => { throw new RequestError(-32000, 'effort rejected'); } };
    const peer = new AcpAgentPeer(context as unknown as ClientContext, new AbortController().signal);
    const error: unknown = await peer.setSessionConfigOption({ sessionId: 's', configId: 'effort', value: 'max' }).catch(failure => failure);
    expect(createPublicAcpDiagnostic('acp_configuration_update_failed', 'effort rejected', error)).toMatchObject({ details: { source: 'agent_session_error' } });
  });

  it('uses one public app connection for standard requests and notifications', async () => {
    const updates: string[] = [];
    const testAgent = agent({ name: 'connection-test-agent' })
      .onRequest(methods.agent.initialize, () => ({
        protocolVersion: PROTOCOL_VERSION,
        agentCapabilities: {},
        authMethods: [],
      }))
      .onRequest(methods.agent.session.new, async (context) => {
        await context.client.notify(methods.client.session.update, {
          sessionId: 'session-1',
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'ready' },
          },
        });
        return { sessionId: 'session-1' };
      })
      .onRequest(methods.agent.session.fork, (context) => ({
        sessionId: `${context.params.sessionId}-fork`,
      }));

    const connection = createAcpClientConnection({
      name: 'connection-test-client',
      transport: testAgent,
      handlers: {
        requestPermission: () => ({ outcome: { outcome: 'cancelled' } }),
        sessionUpdate: (notification) => {
          if (
            notification.update.sessionUpdate === 'agent_message_chunk'
            && notification.update.content.type === 'text'
          ) {
            updates.push(notification.update.content.text);
          }
        },
      },
    });

    try {
      await expect(connection.peer.initialize({
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: {},
      })).resolves.toMatchObject({ protocolVersion: PROTOCOL_VERSION });
      await expect(connection.peer.newSession({ cwd: '/workspace', mcpServers: [] }))
        .resolves.toEqual({ sessionId: 'session-1' });
      await expect(connection.peer.forkSession({
        sessionId: 'session-1',
        cwd: '/workspace',
        mcpServers: [],
      })).resolves.toEqual({ sessionId: 'session-1-fork' });
      expect(updates).toEqual(['ready']);
    } finally {
      connection.close();
      await connection.closed;
    }
  });

  it('registers bounded custom request and notification descriptors by direction', async () => {
    const observed: string[] = [];
    const testAgent = agent({ name: 'extension-test-agent' })
      .onRequest(methods.agent.session.prompt, async (context) => {
        const response = await context.client.request<{ echoed: string }>(
          'example/dual',
          { value: 'request' },
        );
        await context.client.notify('example/dual', { value: 'notification' });
        return { stopReason: 'end_turn', _meta: response };
      });

    const connection = createAcpClientConnection({
      name: 'extension-test-client',
      transport: testAgent,
      handlers: {
        requestPermission: () => ({ outcome: { outcome: 'cancelled' } }),
        sessionUpdate: () => {},
      },
      extensions: [
        defineAcpExtensionRequest({
          method: 'example/dual',
          params: stringValueParams,
          handler: (params) => ({ echoed: params.value }),
        }),
        defineAcpExtensionNotification({
          method: 'example/dual',
          params: stringValueParams,
          handler: (params) => { observed.push(params.value); },
        }),
      ],
    });

    try {
      await expect(connection.peer.prompt({
        sessionId: 'session-1',
        prompt: [{ type: 'text', text: 'go' }],
      })).resolves.toMatchObject({ _meta: { echoed: 'request' } });
      expect(observed).toEqual(['notification']);
    } finally {
      connection.close();
      await connection.closed;
    }
  });

  it('maps invalid custom params to JSON-RPC invalid params without invoking the handler', async () => {
    let calls = 0;
    const testAgent = agent({ name: 'invalid-params-agent' })
      .onRequest(methods.agent.session.prompt, async (context) => {
        try {
          await context.client.request('example/strict', { value: 42 });
          return { stopReason: 'end_turn', _meta: { code: 0 } };
        } catch (error) {
          return {
            stopReason: 'end_turn',
            _meta: { code: error instanceof RequestError ? error.code : null },
          };
        }
      });
    const connection = createAcpClientConnection({
      name: 'invalid-params-client',
      transport: testAgent,
      handlers: {
        requestPermission: () => ({ outcome: { outcome: 'cancelled' } }),
        sessionUpdate: () => {},
      },
      extensions: [defineAcpExtensionRequest({
        method: 'example/strict',
        params: stringValueParams,
        handler: () => { calls += 1; return {}; },
      })],
    });

    try {
      await expect(connection.peer.prompt({
        sessionId: 'session-1',
        prompt: [{ type: 'text', text: 'go' }],
      })).resolves.toMatchObject({ _meta: { code: -32602 } });
      expect(calls).toBe(0);
    } finally {
      connection.close();
      await connection.closed;
    }
  });

  it('closes deterministically and rejects requests after close', async () => {
    const connection = createAcpClientConnection({
      name: 'close-test-client',
      transport: agent({ name: 'close-test-agent' }),
      handlers: {
        requestPermission: () => ({ outcome: { outcome: 'cancelled' } }),
        sessionUpdate: () => {},
      },
    });

    connection.close();
    await connection.closed;
    await expect(connection.peer.requestExtension('example/after-close', {}))
      .rejects.toThrow(/connection is closed/i);
  });

  it('cancels an outgoing extension request from the caller signal', async () => {
    const testAgent = agent({ name: 'caller-cancel-agent' })
      .onRequest('example/wait', stringValueParams, async (context) => {
        await new Promise<void>((_resolve, reject) => {
          const rejectCancelled = (): void => reject(context.signal.reason);
          if (context.signal.aborted) rejectCancelled();
          else context.signal.addEventListener('abort', rejectCancelled, { once: true });
        });
        return { unreachable: true };
      });
    const connection = createAcpClientConnection({
      name: 'caller-cancel-client',
      transport: testAgent,
      handlers: {
        requestPermission: () => ({ outcome: { outcome: 'cancelled' } }),
        sessionUpdate: () => {},
      },
    });
    const caller = new AbortController();

    try {
      const request = connection.peer.requestExtension('example/wait', { value: 'caller' }, {
        signal: caller.signal,
      });
      caller.abort();
      await expect(request).rejects.toMatchObject({ name: 'AbortError' });
    } finally {
      connection.close();
      await connection.closed;
    }
  });

  it('rejects an in-flight extension request when the connection closes', async () => {
    let resolveRequestStarted: (() => void) | null = null;
    const requestStarted = new Promise<void>((resolve) => {
      resolveRequestStarted = resolve;
    });
    const testAgent = agent({ name: 'connection-close-agent' })
      .onRequest('example/wait', stringValueParams, async (context) => {
        resolveRequestStarted?.();
        await new Promise<void>((_resolve, reject) => {
          const rejectCancelled = (): void => reject(context.signal.reason);
          if (context.signal.aborted) rejectCancelled();
          else context.signal.addEventListener('abort', rejectCancelled, { once: true });
        });
        return { unreachable: true };
      });
    const connection = createAcpClientConnection({
      name: 'connection-close-client',
      transport: testAgent,
      handlers: {
        requestPermission: () => ({ outcome: { outcome: 'cancelled' } }),
        sessionUpdate: () => {},
      },
    });

    const request = connection.peer.requestExtension('example/wait', { value: 'close' });
    await requestStarted;
    connection.close();

    await expect(request).rejects.toBeDefined();
    await connection.closed;
  });

  it('bounds an outgoing extension request with a timeout without closing the connection', async () => {
    const testAgent = agent({ name: 'timeout-agent' })
      .onRequest('example/wait', stringValueParams, async (context) => {
        await new Promise<void>((_resolve, reject) => {
          const rejectCancelled = (): void => reject(context.signal.reason);
          if (context.signal.aborted) rejectCancelled();
          else context.signal.addEventListener('abort', rejectCancelled, { once: true });
        });
        return { unreachable: true };
      })
      .onRequest('example/ping', stringValueParams, (context) => ({ echoed: context.params.value }));
    const connection = createAcpClientConnection({
      name: 'timeout-client',
      transport: testAgent,
      handlers: {
        requestPermission: () => ({ outcome: { outcome: 'cancelled' } }),
        sessionUpdate: () => {},
      },
    });

    try {
      await expect(connection.peer.requestExtension('example/wait', { value: 'timeout' }, {
        timeoutMs: 10,
      })).rejects.toThrow(/timed out after 10ms/i);
      await expect(connection.peer.requestExtension('example/ping', { value: 'still-open' }))
        .resolves.toEqual({ echoed: 'still-open' });
    } finally {
      connection.close();
      await connection.closed;
    }
  });

  it('rejects duplicate extension registrations before connecting', () => {
    const duplicate = defineAcpExtensionNotification({
      method: 'example/duplicate',
      params: stringValueParams,
      handler: () => {},
    });

    expect(() => createAcpClientConnection({
      name: 'duplicate-client',
      transport: agent({ name: 'duplicate-agent' }),
      handlers: {
        requestPermission: () => ({ outcome: { outcome: 'cancelled' } }),
        sessionUpdate: () => {},
      },
      extensions: [duplicate, duplicate],
    })).toThrow(/duplicate ACP extension notification registration/i);
  });

  it('preserves bounded upstream diagnostic details on standard request failures', async () => {
    const connection = createAcpClientConnection({
      name: 'diagnostic-client',
      transport: agent({ name: 'diagnostic-agent' }).onRequest('session/load', async () => {
        throw RequestError.internalError({ details: 'No previous sessions found for this project.' });
      }),
      handlers: {
        requestPermission: () => ({ outcome: { outcome: 'cancelled' } }),
        sessionUpdate: () => {},
      },
    });

    try {
      await expect(connection.peer.loadSession({
        sessionId: 'missing',
        cwd: '/tmp',
        mcpServers: [],
      })).rejects.toThrow(/No previous sessions found for this project/);
    } finally {
      connection.close();
      await connection.closed;
    }
  });

  it('redacts secrets and discards arbitrary upstream diagnostic data fields', async () => {
    const connection = createAcpClientConnection({
      name: 'redaction-client',
      transport: agent({ name: 'redaction-agent' }).onRequest('session/load', async () => {
        throw RequestError.internalError({
          details: 'Upstream rejected the request: token=provider-secret-value',
          service: 'session token=service-secret-value',
          errorName: 'APIError Authorization: Bearer metadata-secret-value',
          token: 'provider-secret-value',
          nested: { authorization: 'Bearer nested-secret-value', repeated: 'x'.repeat(100_000) },
        });
      }),
      handlers: {
        requestPermission: () => ({ outcome: { outcome: 'cancelled' } }),
        sessionUpdate: () => {},
      },
    });

    try {
      const failure = await connection.peer.loadSession({
        sessionId: 'missing',
        cwd: '/tmp',
        mcpServers: [],
      }).catch((error: unknown) => error) as Error & { code?: number; data?: unknown };
      const serialized = JSON.stringify(failure.data);

      expect(failure.message).toContain('Upstream rejected the request');
      expect(failure.message).toContain('[REDACTED]');
      expect(failure.message).not.toContain('provider-secret-value');
      expect(failure.message).toContain('service=session');
      expect(failure.message).toContain('errorName=APIError');
      expect(JSON.stringify({ message: failure.message, data: failure.data }))
        .not.toMatch(/service-secret-value|metadata-secret-value/);
      expect(serialized).not.toContain('provider-secret-value');
      expect(serialized).not.toContain('nested-secret-value');
      expect(failure.data).toMatchObject({ details: expect.stringContaining('[REDACTED]') });
      expect(failure.code).toBe(-32603);
      expect(serialized.length).toBeLessThan(20_000);
    } finally {
      connection.close();
      await connection.closed;
    }
  });
});
