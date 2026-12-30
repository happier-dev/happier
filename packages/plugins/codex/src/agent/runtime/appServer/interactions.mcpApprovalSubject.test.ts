import { formatMcpToolWireNameV1 } from '@happier-dev/plugin-sdk/agents/runtime';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { once } from 'node:events';
import { createServer } from 'node:http';

import type { ApiSessionClient } from '@/api/session/sessionClient';
import type { AgentState } from '@/api/types';
import { createProviderEnforcedPermissionHandler } from '@/agent/permissions/providerEnforced/createHandler';
import { createExecutionRunPermissionHandler } from '@/agent/executionRuns/policy/executionRunPermissionDecision';
import { ServerBoundPermissionRpcHandlerManager } from '@/agent/permissions/testkit/serverBoundPermissionRpcHandlerManager';
import { createNativeAgentSessionServices } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionInteractions';
import type { McpToolPolicyContext } from '@/mcp/runtime/resolveMcpToolIdentity';
import { assignMcpWireNames } from '@/mcp/runtime/assignMcpWireNames';
import type { McpServerCatalogSnapshotV1 } from '@happier-dev/protocol/mcp/servers/serverCatalogV1';
import { ResolvedMcpToolIdentityV1Schema } from '@happier-dev/protocol/mcp/servers/tools/mcpToolIdentityV1';
import { McpServerCatalogV1Schema } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { beginActiveMcpServerCatalogRefresh, getActiveAccountSettingsSnapshot,
  getActiveAccountSettingsSnapshotLifetimeToken, resetActiveAccountSettingsSnapshotForTests,
  setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { prepareActiveMcpServerCatalog, refreshActiveMcpServerCatalog,
  refreshActiveMcpServerCatalogAfterChange } from '@/settings/mcp/hydrateMcpServerCatalog';
import { createDeferred } from '@/testkit/async/deferred';

import type { DisposableCodexAppServerClient } from './client.js';
import { createCodexNativeEventFixture } from './client.test-support.js';
import { registerCodexAppServerInteractionHandlers } from './interactions.js';
import { assignInjectedServerKeys } from './config/overrides.js';
import { withCodexNativeAttachFixture } from './runtime.nativeAttach.test-support.js';
import { createNativeAgentSessionPublications } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionPublications';
import { createSessionRuntimeModelsPublisher } from '@/agent/runtime/controls/sessionRuntimeModelsPublisher';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import type { Metadata } from '@/api/types';
import { MetadataSchema } from '@happier-dev/session-core/state';
import { createReducer, reducer } from '@happier-dev/session-core/reducer';
import { normalizeRawMessage } from '@happier-dev/session-core/raw';
import { createCodexAppServerToolEventProjector } from './projection/toolEvents.js';
import { createAcpToolIdentity } from '@/agent/acp/toolCalls/identity';
import { CODEX_PROVIDER_BINDING_ADAPTER_V1 } from '../../providerBinding/adapter.js';
import { composeProviderBindingMaterialization } from '@/providers/spawn/compose';

// Session state and authenticated RPC transport are the system boundaries; all
// interaction normalization, grant storage, and permission decisions stay real.
class ApprovalSession {
  readonly sessionId = 'session-approval-subject';
  readonly rpcHandlerManager = new ServerBoundPermissionRpcHandlerManager(this.sessionId);
  state: AgentState = { requests: {}, completedRequests: {} };

  getAgentStateSnapshot() { return this.state; }
  getMetadataSnapshot() { return null; }
  updateAgentState(update: (state: AgentState) => AgentState) {
    this.state = update(this.state);
    return this.state;
  }
  async getAuthenticatedAccountId() { return 'account-owner'; }
}

function createFixture(options: Readonly<{
  mcpServerKeys?: ReadonlyMap<string, string>;
  getMcpToolContext?: () => McpToolPolicyContext;
  pluginId?: string;
  session?: ApprovalSession;
}> = {}) {
  const session = options.session ?? new ApprovalSession();
  const permissionHandler = createProviderEnforcedPermissionHandler({
    session: session as unknown as ApiSessionClient,
    logPrefix: '[CodexApprovalSubjectTest]',
    // The host has admitted a writable session; tool grants still require approval.
    getWorkspaceWrites: () => 'allow',
    getMcpToolContext: options.getMcpToolContext,
  });
  const controller = new AbortController();
  const services = createNativeAgentSessionServices({
    permissionHandler,
    pluginId: options.pluginId ?? 'happier.codex',
    contributionId: 'codex',
    runtimeId: 'codex/runtime',
    sessionId: session.sessionId,
    occurrenceId: 'codex-occurrence',
    immutableGenerationId: 'codex-generation',
    sourceCustody: { kind: 'managed', immutableGenerationId: 'codex-generation', installSource: 'npm' },
    isCurrent: () => true,
    signal: controller.signal,
  });
  const requests = new Map<string, Parameters<DisposableCodexAppServerClient['registerRequestHandler']>[1]>();
  const notifications = new Map<string, Set<(params: unknown) => void>>();
  const nativeReceipts = createCodexNativeEventFixture();
  const client: DisposableCodexAppServerClient = {
    onNativeEvent: nativeReceipts.onNativeEvent,
    request: vi.fn(async () => ({})),
    notify: vi.fn(async () => {}),
    registerRequestHandler(method, handler) {
      requests.set(method, handler);
      return () => requests.delete(method);
    },
    registerNotificationHandler(method, handler) {
      const handlers = notifications.get(method) ?? new Set();
      handlers.add(handler);
      notifications.set(method, handlers);
      return () => handlers.delete(handler);
    },
    onExit: () => () => {},
    dispose: vi.fn(async () => {}),
  };
  registerCodexAppServerInteractionHandlers({ client, ui: services.interactions, getThreadId: () => 'thread-1',
    mcpServerKeys: options.mcpServerKeys });
  const publish = (method: string, raw: unknown) => {
    nativeReceipts.publish(method, raw);
    for (const handler of notifications.get(method) ?? []) handler(raw);
  };
  return {
    session,
    setPermissionMode: (mode: 'read-only' | 'plan' | 'default') => permissionHandler.setPermissionMode(mode),
    stop: () => controller.abort(),
    publish,
    fileChange(itemId: string, paths: readonly string[] = ['/workspace/a.txt']) {
      publish('item/started', { threadId: 'thread-1', turnId: 'turn-1', item: { id: itemId, type: 'fileChange', status: 'inProgress',
        changes: paths.map(path => ({ path, kind: { type: 'add' }, diff: itemId })) } });
      const handler = requests.get('item/fileChange/requestApproval');
      if (!handler) throw new Error('Missing file change approval handler');
      return Promise.resolve(handler({ threadId: 'thread-1', turnId: 'turn-1', itemId }, { id: `rpc-${itemId}` }));
    },
    command(itemId: string) {
      const handler = requests.get('item/commandExecution/requestApproval');
      if (!handler) throw new Error('Missing command approval handler');
      return Promise.resolve(handler({ threadId: 'thread-1', turnId: 'turn-1', itemId,
        command: '/bin/bash -lc pwd', cwd: '/workspace' }, { id: 'rpc-command' }));
    },
    request(itemId: string, source?: { server: string; tool: string; arguments?: Record<string, unknown> }) {
      if (source) publish('item/started', {
        threadId: 'thread-1', turnId: 'turn-1',
        item: { id: itemId, type: 'mcpToolCall', arguments: {}, ...source },
      });
      const handler = requests.get('item/tool/requestUserInput');
      if (!handler) throw new Error('Missing Codex tool input handler');
      return Promise.resolve(handler({
        threadId: 'thread-1', turnId: 'turn-1', itemId,
        questions: [{
          id: 'mcp_tool_call_approval_1', header: 'Approval', question: 'Allow this MCP tool call?',
          isOther: false, isSecret: false,
          options: [
            { label: 'Approve Once', description: 'Run once' },
            { label: 'Approve this Session', description: 'Run for this session' },
            { label: 'Deny', description: 'Do not run' },
          ],
        }],
      }, { id: `rpc-${itemId}` }));
    },
    async pending() {
      await vi.waitFor(() => expect(Object.keys(session.state.requests ?? {})).toHaveLength(1));
      const entry = Object.entries(session.state.requests ?? {})[0]!;
      return { id: entry[0], request: entry[1] };
    },
    async respond(id: string, decision: 'approved' | 'approved_for_session' | 'denied') {
      const respond = session.rpcHandlerManager.handlers.get('permission');
      if (!respond) throw new Error('Missing authenticated permission RPC handler');
      await respond({ id, approved: decision !== 'denied', decision });
    },
  };
}

const stops: Array<() => void> = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  resetActiveAccountSettingsSnapshotForTests();
});
// The host owns the Session grant. A native Session grant would skip the next
// host lookup and keep running a tool after the catalog turns it Off.
const approvedAnswer = { answers: { mcp_tool_call_approval_1: { answers: ['Approve Once'] } } };
const deniedAnswer = { answers: { mcp_tool_call_approval_1: { answers: ['Deny'] } } };

describe('Codex MCP approval subjects through real session grants', () => {
  it('correlates a native command approval with the command transcript identity', async () => {
    const f = createFixture();
    stops.push(f.stop);
    const answer = f.command('exec-native-command');
    const pending = await f.pending();
    expect(pending.id).toBe('exec-native-command');
    const state = createReducer();
    reducer(state, [], f.session.state);
    await f.respond(pending.id, 'approved');
    await expect(answer).resolves.toEqual({ decision: 'accept' });
    expect(f.session.state.completedRequests?.['exec-native-command']).toBeDefined();
    const projector = createCodexAppServerToolEventProjector();
    const command = { id: 'exec-native-command', type: 'commandExecution', command: '/bin/bash -lc pwd' };
    const calls = projector.project({ method: 'item/started', scopeId: 'turn-1', notificationParams: { item: command } });
    const results = projector.project({ method: 'item/completed', scopeId: 'turn-1', notificationParams: {
      item: { ...command, status: 'completed', aggregatedOutput: '/workspace\n', exitCode: 0 },
    } });
    const messages = [...calls, ...results].map((event, index) => {
      const { sidechainId: _sidechainId, ...body } = event;
      const identity = createAcpToolIdentity({ sessionId: f.session.sessionId, turnId: 'turn-1',
        sidechainId: null, toolCallId: event.callId });
      const message = normalizeRawMessage(`native-tool-${index}`, null, Date.now() + index, {
        role: 'agent', content: { type: 'acp', agentId: 'codex',
          data: { ...body, id: event.type === 'tool-call' ? identity.callLocalId : identity.resultLocalId } },
      });
      if (!message) throw new Error('Native tool output must satisfy the transcript consumer');
      return message;
    });
    reducer(state, messages, f.session.state);
    const tools = [...state.messages.values()].filter(message => message.tool);
    expect(tools).toHaveLength(1);
    expect(tools[0]?.tool).toMatchObject({ id: 'exec-native-command', result: expect.objectContaining({ aggregatedOutput: '/workspace\n' }) });
  });

  it('shows the pending approval on an already published script command', async () => {
    const f = createFixture();
    stops.push(f.stop);
    const projector = createCodexAppServerToolEventProjector();
    // Replay the recording's raw Script call, child start, and approval in wire order.
    const scriptId = 'call_Pkc71j9ucbYuZ9MrnYu1Cpxh';
    const commandId = 'exec-2b988c1b-b8ad-421a-8241-20cb2a08d8d5';
    const project = (method: string, item: Record<string, unknown>) => projector.project({
      method, scopeId: 'turn-1', notificationParams: { item },
    });
    const calls = [
      ...project('rawResponseItem/completed', {
        type: 'custom_tool_call', call_id: scriptId, name: 'exec',
        input: 'const r = await tools.exec_command({"cmd":"pwd"});\ntext(r);\n',
      }),
      ...project('item/started', {
        type: 'commandExecution', id: commandId, command: '/bin/bash -lc pwd',
        cwd: '/workspace', status: 'inProgress',
      }),
    ];
    const state = createReducer();
    const messages = calls.map((event, index) => {
      const { sidechainId, ...body } = event;
      const message = normalizeRawMessage(`script-tool-${index}`, null, 1_000 + index, {
        role: 'agent', content: { type: 'acp', agentId: 'codex',
          data: { ...body, id: `script-tool-${index}`, ...(sidechainId ? { sidechainId } : {}) } },
      });
      if (!message) throw new Error('Native tool output must satisfy the transcript consumer');
      return message;
    });
    const first = reducer(state, messages);
    expect(first.messages).toEqual(expect.arrayContaining([expect.objectContaining({
      tool: expect.objectContaining({ id: scriptId }),
      children: [expect.objectContaining({ tool: expect.objectContaining({ id: commandId }) })],
    })]));
    const reply = f.command(commandId);
    const pending = await f.pending();
    expect(pending.id).toBe(commandId);
    const update = reducer(state, [], f.session.state);
    await f.respond(pending.id, 'approved');
    await expect(reply).resolves.toEqual({ decision: 'accept' });
    expect(update.messages).toEqual([expect.objectContaining({
      tool: expect.objectContaining({ id: scriptId }),
      children: [expect.objectContaining({
        tool: expect.objectContaining({ id: commandId, permission: expect.objectContaining({ status: 'pending' }) }),
      })],
    })]);
  });

  it.each(['populated', 'empty', 'malformed'] as const)('publishes the native model list through the real host Session model publisher (%s)', async outcome => {
    let metadata: Metadata = createTestMetadata({ sessionModelsV1: {
      v: 1, agentId: 'codex', currentModelId: 'fixture-model',
      availableModels: [{ id: 'fixture-model', name: 'fixture-model' }], updatedAt: 0,
    } });
    const controller = new AbortController();
    const publications = createNativeAgentSessionPublications({ agentId: 'codex', session: null,
      signal: controller.signal, isCurrent: () => true, supportsInFlightSteer: true });
    const publisher = createSessionRuntimeModelsPublisher({ agentId: 'codex', source: publications.modelsSource,
      session: { getMetadataSnapshot: () => metadata,
        updateMetadataAsCurrentPublisher: updater => { metadata = updater(metadata); },
        on() {}, off() {} } });
    try {
      await withCodexNativeAttachFixture(async ({ openConfiguredSession }) => {
        await openConfiguredSession();
        await publisher.flush();
        const parsed = MetadataSchema.parse(metadata);
        if (outcome === 'malformed') {
          expect(parsed.sessionModelsV1).toMatchObject({ updatedAt: 0,
            availableModels: [{ id: 'fixture-model', name: 'fixture-model' }] });
          return;
        }
        expect(metadata.sessionModelsV1).toMatchObject({ currentModelId: 'fixture-model',
          availableModels: outcome === 'empty' ? [] : [expect.objectContaining({ id: 'fixture-model', name: 'Fixture Model' })] });
        expect(metadata.sessionModelsV1?.updatedAt).toBeGreaterThan(0);
      }, { models: publications.services.models,
        ...(outcome === 'empty' ? { modelListResponse: { data: [], nextCursor: null } }
          : outcome === 'malformed' ? { modelListResponse: { unexpected: [] } } : {}) });
    } finally { publisher.dispose(); publications.dispose(); controller.abort(); }
  });

  it('publishes the model accepted by the native turn rather than a later desired selection', async () => {
    const publications = createNativeAgentSessionPublications({ agentId: 'codex', session: null,
      signal: new AbortController().signal, isCurrent: () => true, supportsInFlightSteer: true });
    const entered = createDeferred<void>();
    const release = createDeferred<void>();
    try {
      await withCodexNativeAttachFixture(async ({ openConfiguredSession, emitNotification }) => {
        const session = await openConfiguredSession();
        const sent = session.send({ inputIds: ['model-observation'], input: { text: 'Use the current model' },
          delivery: { kind: 'newTurn', turnId: 'model-turn' } });
        await entered.promise;
        await session.updateConfiguration({ mode: { value: null, updatedAtMs: 0 },
          permissionIntent: { value: 'read-only', updatedAtMs: 1 }, options: {},
          model: { value: 'next-model', updatedAtMs: 2 } });
        release.resolve();
        await sent;
        expect(publications.modelsSource.read().currentModelId).toBe('fixture-model');
        emitNotification('turn/completed', { threadId: 'fresh-thread', turn: { id: 'provider-turn-1', status: 'completed' } });
      }, { models: publications.services.models,
        beforeTurnStartResponse: async () => { entered.resolve(); await release.promise; } });
    } finally { release.resolve(); publications.dispose(); }
  });
  it('publishes Provider model readback without requesting or replacing the native catalog', async () => {
    const publications = createNativeAgentSessionPublications({ agentId: 'codex', session: null,
      signal: new AbortController().signal, isCurrent: () => true, supportsInFlightSteer: true });
    const connectionId = 'pc_gateway';
    const agentTargetKey = 'agent:happier.agent.codex/codex';
    const model = { id: 'fixture-model', name: 'Gateway model' };
    const materialized = await CODEX_PROVIDER_BINDING_ADAPTER_V1.materialize({ v: 1,
      prepared: CODEX_PROVIDER_BINDING_ADAPTER_V1.prepare({ v: 1, connectionId, agentTargetKey, model }),
      binding: { v: 1, agentTargetKey, selection: { connectionId, model }, contributionKey: 'gateway/provider',
        endpoint: { endpointTemplateId: 'responses', normalizedUrl: 'https://gateway.example/v1',
          protocol: 'openai-responses', publicHeaders: {} }, runtimeCredentialTransport: null, compatibilityFingerprint: 'fixture' },
      credential: { kind: 'none' } });
    const { launchMaterialization: materialization } = await composeProviderBindingMaterialization({
      materialization: materialized, materializationBaseDir: '/tmp/provider-readback-unused' });
    const observed: unknown[] = [];
    const subscription = publications.modelsSource.subscribe(snapshot => observed.push(snapshot));
    try {
      await withCodexNativeAttachFixture(async ({ openConfiguredSession, requests, emitNotification }) => {
        const session = await openConfiguredSession();
        expect(publications.modelsSource.read()).toMatchObject({ models: null, currentModelId: model.id });
        const atOpen = observed.length;
        await session.send({ inputIds: ['provider-readback'], input: { text: 'Reply.' },
          delivery: { kind: 'newTurn', turnId: 'provider-readback-turn' } });
        expect(observed).toHaveLength(atOpen);
        expect(requests.filter(request => request.method === 'model/list')).toHaveLength(0);
        emitNotification('turn/completed', { threadId: 'fresh-thread', turn: { id: 'provider-turn-1', status: 'completed' } });
      }, { models: publications.services.models, providerBinding: { connectionId, model,
        upstream: { protocol: 'openai-responses', normalizedUrl: 'https://gateway.example/v1', credential: 'none' },
        materialization } });
    } finally { subscription.dispose(); publications.dispose(); }
  });
  it.each(['in-flight', 'demanded', 'refresh-failed'] as const)(
    'waits for the real catalog owner after a revision change (%s) before publishing an MCP Ask',
    async phase => {
      const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'mcp-approval-owner' })).toString('base64url')}.signature`, encryption: null };
      let catalog = McpServerCatalogV1Schema.parse({ v: 1, servers: [{
        id: 'catalog-qa', name: 'qa-boot3', title: 'QA server', transport: 'http',
        remote: { url: 'https://fixture.invalid/mcp', headers: {} }, env: {}, createdAt: 1, updatedAt: 1,
        tools: { default: 'ask', overrides: {} },
        toolsSnapshot: { checkedAt: 1, machineId: 'machine', tools: [{ name: 'acknowledge', title: 'Acknowledge', tokens: 1 }] },
      }], bindings: [] });
      let revision = 1;
      const issued = createDeferred<void>();
      const release = createDeferred<void>();
      // Only authenticated Home HTTP is external. Catalog loading/publication,
      // wire naming, native projection and the host permission handler are real.
      const home = createServer(async (request, response) => {
        if (request.headers.authorization !== `Bearer ${credentials.token}`) {
          response.writeHead(401).end(); return;
        }
        const path = new URL(request.url ?? '/', 'http://home').pathname;
        response.setHeader('Content-Type', 'application/json');
        if (path === '/v1/account/entity-rows/mcp') {
          if (revision > 1) {
            issued.resolve(); await release.promise;
            if (phase === 'refresh-failed') { response.writeHead(503).end('{}'); return; }
          }
          response.end(JSON.stringify({ status: 'present', revision, content: { t: 'plain', v: catalog } })); return;
        }
        const data = path === '/v1/account/encryption/currentness' ? { mode: 'plain', version: 1, settingsVersion: 7,
          signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }
          : path === '/v2/account/settings' ? { version: 7, content: { t: 'plain', v: {} } }
          : path === '/v2/account/settings/history' ? { snapshots: [] }
          : path === '/v1/account/entity-rows/profiles/transfer' ? { status: 'absent' } : null;
        if (!data) response.statusCode = 404;
        response.end(JSON.stringify(data ?? {}));
      });
      home.listen(0, '127.0.0.1'); await once(home, 'listening');
      const address = home.address();
      if (!address || typeof address === 'string') throw new Error('Missing fixture Home address');
      try {
        await runWithServerHttpBaseUrl(`http://127.0.0.1:${address.port}`, async () => {
          const scopeKey = resolveAccountSettingsScopeKey(credentials);
          setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), rawSettings: {},
            settingsVersion: 7, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey });
          const lifetimeToken = getActiveAccountSettingsSnapshotLifetimeToken();
          await refreshActiveMcpServerCatalog({ credentials });
          const identities = assignMcpWireNames({ items: catalog.servers.map(server => ({
            name: server.name, serverId: server.id, serverTitle: server.title ?? server.name,
          })) });
          const wireKey = identities.wireNamesByServerId['catalog-qa']!;
          const mcpServerKeys = assignInjectedServerKeys(['happier', ...Object.keys(identities.mcpServerIdentities)]);
          const getMcpToolContext = () => ({
            mcpServerIdentities: identities.mcpServerIdentities,
            catalog: getActiveAccountSettingsSnapshot()?.mcpServerCatalog ?? null,
            prepareCatalog: () => prepareActiveMcpServerCatalog({ credentials, scopeKey, lifetimeToken }),
          });
          const fixture = createFixture({ pluginId: 'external.agent', mcpServerKeys, getMcpToolContext });
          let runRequest: { requestId: string; mcpTool?: unknown } | undefined;
          const run = createExecutionRunPermissionHandler({ backendId: 'external.agent', permissionMode: 'default',
            getMcpToolContext, publishPendingRequest: request => { runRequest = request; } });
          stops.push(fixture.stop);
          revision = 2;
          catalog = { ...catalog, servers: [{ ...catalog.servers[0]!, title: 'Updated QA server',
            remote: { url: 'https://updated-fixture.invalid/mcp', headers: {} }, updatedAt: 2 }] };
          // The owner marks the old revision loading before a native call.
          const refresh = phase === 'demanded' ? undefined
            : refreshActiveMcpServerCatalogAfterChange({ credentials, scopeKey, lifetimeToken });
          if (phase === 'demanded') beginActiveMcpServerCatalogRefresh({ scopeKey, lifetimeToken });
          const result = fixture.request('catalog-revision-change', {
            server: mcpServerKeys.get(wireKey)!, tool: 'acknowledge', arguments: { note: 'fixture' },
          });
          const runResult = run.handleToolCall('run-revision-change', formatMcpToolWireNameV1(wireKey, 'acknowledge'), {});
          // On the broken demanded path the Ask publishes without ever demanding
          // a read. Release also when that public outcome wins, keeping RED finite.
          await Promise.race([issued.promise, fixture.pending()]);
          const prematureRequests = Object.keys(fixture.session.state.requests ?? {}).length;
          const prematureRunRequest = runRequest;
          release.resolve();
          await refresh;
          const pending = await fixture.pending();
          const identity = pending.request.mcpTool;
          await fixture.respond(pending.id, 'denied');
          await expect(result).resolves.toEqual(deniedAnswer);
          await vi.waitFor(() => expect(runRequest).toBeDefined());
          run.respondToPermissionRequest('run-revision-change', false);
          await expect(runResult).resolves.toEqual({ decision: 'denied' });
          if (phase === 'refresh-failed') expect(identity).toBeUndefined();
          else expect(ResolvedMcpToolIdentityV1Schema.parse(identity)).toMatchObject({
            server: wireKey, tool: 'acknowledge', item: { serverId: 'catalog-qa' },
            serverTitle: 'Updated QA server', decision: { approval: 'ask' },
          });
          if (phase === 'refresh-failed') expect(runRequest?.mcpTool).toBeUndefined();
          else expect(ResolvedMcpToolIdentityV1Schema.parse(runRequest?.mcpTool)).toEqual(identity);
          expect(prematureRequests).toBe(0);
          expect(prematureRunRequest).toBeUndefined();
          expect(getActiveAccountSettingsSnapshot()?.mcpServerCatalog).toMatchObject(phase === 'refresh-failed'
            ? { status: 'unavailable', reason: 'unreachable' } : { status: 'ready', revision: 2 });
        });
      } finally {
        release.resolve();
        await new Promise<void>(resolve => home.close(() => resolve()));
      }
    },
  );

  it.each(['loading', 'unavailable', 'missing-server', 'unknown-wire-key'] as const)(
    'asks without a persistent MCP identity when the catalog is %s, then resolves the admitted catalog id after recovery',
    async state => {
      const catalog = McpServerCatalogV1Schema.parse({ v: 1, servers: [{
        id: 'catalog-qa', name: 'qa-boot3', title: 'QA server', transport: 'stdio',
        stdio: { command: 'fixture', args: [] }, env: {}, createdAt: 1, updatedAt: 1,
        tools: { default: 'ask', overrides: {} },
        toolsSnapshot: { checkedAt: 1, machineId: 'machine', tools: [{ name: 'acknowledge', title: 'Acknowledge', tokens: 1 }] },
      }], bindings: [] });
      const ready: McpServerCatalogSnapshotV1 = { status: 'ready', authority: 'active', revision: 1, diagnostics: [], catalog };
      let current: McpServerCatalogSnapshotV1 = state === 'loading' ? { status: 'loading' }
        : state === 'unavailable' ? { status: 'unavailable', reason: 'unreachable' }
          : state === 'missing-server' ? { ...ready, catalog: { ...catalog, servers: [] } } : ready;
      // Consume the same host naming producer as launch: catalog ids are not wire keys.
      const identities = assignMcpWireNames({ items: catalog.servers.map(server => ({
        name: server.name, serverId: server.id, serverTitle: server.title ?? server.name,
      })) });
      const wireKey = identities.wireNamesByServerId['catalog-qa']!;
    const mcpServerKeys = assignInjectedServerKeys(['happier', ...Object.keys(identities.mcpServerIdentities)]);
      let admitted = state !== 'unknown-wire-key';
      const fixture = createFixture({ pluginId: 'external.agent', mcpServerKeys, getMcpToolContext: () => ({
        mcpServerIdentities: admitted ? identities.mcpServerIdentities : {}, catalog: current,
      }) });
      stops.push(fixture.stop);
      const source = { server: mcpServerKeys.get(wireKey)!, tool: 'acknowledge', arguments: { note: 'fixture' } };
      const result = fixture.request('unresolved', source);
      // Stop at either public outcome so an accidental auto-denial fails directly.
      await vi.waitFor(() => expect(Object.keys(fixture.session.state.requests ?? {}).length
        + Object.keys(fixture.session.state.completedRequests ?? {}).length).toBe(1));
      expect(Object.values(fixture.session.state.completedRequests ?? {})).toHaveLength(0);
      const pending = await fixture.pending();
      expect(pending.request.tool).toBe(formatMcpToolWireNameV1(wireKey, 'acknowledge'));
      expect(pending.request.arguments).toEqual(source.arguments);
      expect(pending.request.mcpTool).toBeUndefined();
      await fixture.respond(pending.id, 'denied');
      await expect(result).resolves.toEqual(deniedAnswer);

      current = ready;
      admitted = true;
      const recovered = fixture.request('recovered', source);
      const resolved = await fixture.pending();
      expect(ResolvedMcpToolIdentityV1Schema.parse(resolved.request.mcpTool)).toMatchObject({
        server: wireKey, tool: 'acknowledge', item: { serverId: 'catalog-qa' }, decision: { approval: 'ask' },
      });
      await fixture.respond(resolved.id, 'denied');
      await expect(recovered).resolves.toEqual(deniedAnswer);
    },
  );

  it.each(['happier.codex', 'external.agent'])('offers catalog consent for an injected server through %s host interactions', async pluginId => {
    const identities = assignMcpWireNames({ items: [{ name: 'qa-boot3', serverId: 'catalog-qa', serverTitle: 'QA server' }] });
    const wireKey = identities.wireNamesByServerId['catalog-qa']!;
    const mcpServerKeys = assignInjectedServerKeys(['happier', ...Object.keys(identities.mcpServerIdentities)]);
    const fixture = createFixture({ pluginId, mcpServerKeys, getMcpToolContext: () => ({
      mcpServerIdentities: identities.mcpServerIdentities,
      catalog: { status: 'ready', authority: 'active', revision: 1, diagnostics: [], catalog: McpServerCatalogV1Schema.parse({ v: 1,
        servers: [{ id: 'catalog-qa', name: 'qa-boot3', title: 'QA server', transport: 'stdio',
          stdio: { command: 'fixture', args: [] }, env: {}, createdAt: 1, updatedAt: 1,
          tools: { default: 'ask', overrides: {} }, toolsSnapshot: { checkedAt: 1, machineId: 'machine',
            tools: [{ name: 'acknowledge', title: 'Acknowledge', tokens: 1 }] } }], bindings: [] }) },
    }) });
    stops.push(fixture.stop);
    const operands = { note: 'Confirm the fixture' };
    const result = fixture.request('qa-call', {
      server: mcpServerKeys.get(wireKey)!, tool: 'acknowledge', arguments: operands,
    });
    const pending = await fixture.pending();
    expect(pending.request.tool).toBe(formatMcpToolWireNameV1(wireKey, 'acknowledge'));
    expect(pending.request.arguments).toEqual(operands);
    expect(ResolvedMcpToolIdentityV1Schema.parse(pending.request.mcpTool)).toMatchObject({
      server: wireKey, tool: 'acknowledge', item: { serverId: 'catalog-qa' },
      serverTitle: 'QA server', toolTitle: 'Acknowledge', decision: { approval: 'ask' },
    });
    const offer = pending.request.nativeChoices;
    expect(offer?.choices.find(choice => choice.id === 'mcp_always_allow')).toMatchObject({
      decision: 'approved_for_session', scope: 'localPersistent',
      response: { approved: true, decision: 'approved_for_session' },
      followUp: { actionId: 'mcp.servers.tools.set', input: {
        serverId: 'catalog-qa', tools: { acknowledge: 'allow' },
      } },
    });
    const respond = fixture.session.rpcHandlerManager.handlers.get('permission');
    if (!respond || !offer) throw new Error('Missing offered permission');
    await respond({ id: pending.id, nativeChoice: {
      requirementId: offer.requirementId, choiceId: 'mcp_always_allow',
    } });
    // Catalog consent remains a host grant: the native engine runs this call once.
    await expect(result).resolves.toEqual(approvedAnswer);
  });

  it('asks before calling a personal server named happier beside the allocated bridge', async () => {
    const fixture = createFixture({ mcpServerKeys: assignInjectedServerKeys(['happier'], ['happier']) });
    stops.push(fixture.stop);
    const personal = fixture.request('personal-call', { server: 'happier', tool: 'change_title' });
    const pending = await fixture.pending();
    expect(pending.request.tool).toBe('mcp__codex-happier__change_title');
    await fixture.respond(pending.id, 'denied');
    await expect(personal).resolves.toEqual(deniedAnswer);
    await expect(fixture.request('bridge-call', { server: 'happier_2', tool: 'change_title' })).resolves.toEqual(approvedAnswer);
  });

  it.each([
    ['without servers from Happier', undefined],
    ["on the Agent's own servers beside one from Happier", 'docs'],
  ])('keeps a grant on one server/tool from approving a different tool or server %s', async (_case, managed) => {
    const fixture = createFixture(managed ? {
      mcpServerKeys: assignInjectedServerKeys(['happier', managed]),
      getMcpToolContext: () => ({ catalog: null, mcpServerIdentities: { [managed]: { serverId: 'catalog-docs', serverTitle: 'Docs' } } }),
    } : {});
    stops.push(fixture.stop);
    const first = fixture.request('call-a', { server: 'deployment', tool: 'create' });
    const pendingA = await fixture.pending();
    await fixture.respond(pendingA.id, 'approved_for_session');
    await expect(first).resolves.toEqual(approvedAnswer);

    const second = fixture.request('call-b', { server: 'deployment', tool: 'delete' });
    const pendingB = await fixture.pending();
    expect(pendingB.request.tool).toBe('mcp__deployment__delete');
    await fixture.respond(pendingB.id, 'denied');
    await expect(second).resolves.toEqual(deniedAnswer);

    const third = fixture.request('call-c', { server: 'other', tool: 'create' });
    const pendingC = await fixture.pending();
    expect(pendingC.request.tool).toBe('mcp__other__create');
    await fixture.respond(pendingC.id, 'denied');
    await expect(third).resolves.toEqual(deniedAnswer);

    expect(pendingA.request.tool).toBe('mcp__deployment__create');
    await expect(fixture.request('call-a-again', { server: 'deployment', tool: 'create' })).resolves.toEqual(approvedAnswer);
    expect(Object.keys(fixture.session.state.requests ?? {})).toHaveLength(0);
  });

  it('refuses file changes in Read only and Plan and resumes using the Session answer on exit', async () => {
    const fixture = createFixture();
    stops.push(fixture.stop);
    const first = fixture.fileChange('change-first');
    const pending = await fixture.pending();
    expect(pending.request.tool).toBe('Patch');
    await fixture.respond(pending.id, 'approved_for_session');
    // Codex would run a remembered change without asking Happier, so it only ever hears a single yes.
    await expect(first).resolves.toEqual({ decision: 'accept' });

    for (const mode of ['read-only', 'plan'] as const) {
      fixture.setPermissionMode(mode);
      const refused = fixture.fileChange(`change-${mode}`);
      expect(Object.keys(fixture.session.state.requests ?? {})).toHaveLength(0);
      await expect(refused).resolves.toEqual({ decision: 'decline' });

      fixture.setPermissionMode('default');
      await expect(fixture.fileChange(`change-after-${mode}`)).resolves.toEqual({ decision: 'accept' });
    }
  });

  it('lets a Session answer for file changes cover those files only, also after a restart', async () => {
    const fixture = createFixture();
    stops.push(fixture.stop);
    const first = fixture.fileChange('change-both', ['/workspace/a.txt', '/workspace/b.txt']);
    await fixture.respond((await fixture.pending()).id, 'approved_for_session');
    await expect(first).resolves.toEqual({ decision: 'accept' });
    await expect(fixture.fileChange('change-b', ['/workspace/b.txt'])).resolves.toEqual({ decision: 'accept' });

    const restarted = createFixture({ session: fixture.session });
    stops.push(restarted.stop);
    await expect(restarted.fileChange('change-a')).resolves.toEqual({ decision: 'accept' });
    for (const [itemId, paths] of [
      ['change-other', ['/workspace/a.txt', '/workspace/c.txt']],
      ['change-relative', ['a.txt']],
    ] as const) {
      const change = restarted.fileChange(itemId, paths);
      await restarted.respond((await restarted.pending()).id, 'denied');
      await expect(change).resolves.toEqual({ decision: 'decline' });
    }
  });

  it.each(['default', 'read-only', 'plan'] as const)('applies Session answers to equal pending requests and enforces the current mode (%s)', async mode => {
    const fixture = createFixture();
    stops.push(fixture.stop);
    fixture.setPermissionMode(mode);
    const waiting = () => Object.entries(fixture.session.state.requests ?? {});
    const ask = async <T>(start: () => Promise<T>) => {
      const known = new Set(waiting().map(([id]) => id));
      const result = start();
      await vi.waitFor(() => expect(waiting()).toHaveLength(known.size + 1));
      return { id: waiting().find(([id]) => !known.has(id))![0], result };
    };
    const first = () => fixture.fileChange('change-1');
    const equal = () => fixture.fileChange('change-2');
    const different = () => fixture.fileChange('change-3', ['/workspace/c.txt']);
    const [file, sameFile, otherFile] = mode === 'default'
      ? [await ask(first), await ask(equal), await ask(different)]
      : [];
    if (mode !== 'default') {
      for (const change of [first, equal, different]) {
        const refused = change();
        expect(waiting()).toEqual([]);
        await expect(refused).resolves.toEqual({ decision: 'decline' });
      }
    }
    const tool = await ask(() => fixture.request('call-1', { server: 'deployment', tool: 'create' }));
    const sameTool = await ask(() => fixture.request('call-2', { server: 'deployment', tool: 'create' }));

    if (file && sameFile && otherFile) {
      await fixture.respond(file.id, 'approved_for_session');
      await expect(file.result).resolves.toEqual({ decision: 'accept' });
      await expect(sameFile.result).resolves.toEqual({ decision: 'accept' });
      await fixture.respond(otherFile.id, 'denied');
      await expect(otherFile.result).resolves.toEqual({ decision: 'decline' });
    }
    await fixture.respond(tool.id, 'approved_for_session');
    await expect(tool.result).resolves.toEqual(approvedAnswer);
    if (mode !== 'default') {
      expect(waiting().map(([id]) => id)).toEqual([sameTool.id]);
      await fixture.respond(sameTool.id, 'denied');
    }
    await expect(sameTool.result).resolves.toEqual(mode === 'default' ? approvedAnswer : deniedAnswer);
    expect(waiting()).toEqual([]);
  });

  it('gives approvals without an MCP item a distinct subject for each call', async () => {
    const fixture = createFixture();
    stops.push(fixture.stop);
    const first = fixture.request('unknown-a');
    const pendingA = await fixture.pending();
    await fixture.respond(pendingA.id, 'approved_for_session');
    await expect(first).resolves.toEqual(approvedAnswer);
    const second = fixture.request('unknown-a');
    const pendingB = await fixture.pending();
    expect(pendingB.request.tool).not.toBe(pendingA.request.tool);
    await fixture.respond(pendingB.id, 'denied');
    await expect(second).resolves.toEqual(deniedAnswer);
  });

  it('ignores another thread and forgets completed item identities', async () => {
    const fixture = createFixture();
    stops.push(fixture.stop);
    fixture.publish('item/started', {
      threadId: 'thread-1', turnId: 'turn-1',
      item: { id: 'reused-item', type: 'mcpToolCall', server: 'deployment', tool: 'create' },
    });
    fixture.publish('item/started', {
      threadId: 'other-thread', turnId: 'turn-1',
      item: { id: 'reused-item', type: 'mcpToolCall', server: 'other', tool: 'delete' },
    });
    const first = fixture.request('reused-item');
    const pendingA = await fixture.pending();
    expect(pendingA.request.tool).toBe('mcp__deployment__create');
    await fixture.respond(pendingA.id, 'approved_for_session');
    await expect(first).resolves.toEqual(approvedAnswer);

    fixture.publish('item/completed', {
      threadId: 'thread-1', turnId: 'turn-1', item: { id: 'reused-item', type: 'mcpToolCall' },
    });
    const second = fixture.request('reused-item');
    const pendingB = await fixture.pending();
    expect(pendingB.request.tool).not.toBe(pendingA.request.tool);
    await fixture.respond(pendingB.id, 'denied');
    await expect(second).resolves.toEqual(deniedAnswer);
  });
});
