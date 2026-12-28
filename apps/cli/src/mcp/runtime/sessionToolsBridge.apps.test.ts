import { access, appendFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { Client } from "@modelcontextprotocol/client";
import { SessionToolsSearchOutputV1Schema } from '@happier-dev/protocol/actions/specs/sessionTools';
import { readMcpAppToolResultV1 } from '@happier-dev/protocol/mcp/apps/mcpAppSessionV1';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpc/errors';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { normalizeRawMessage } from '@happier-dev/session-core/raw';
import { createReducer, reducer } from '@happier-dev/session-core/reducer';
import type { AgentSessionRuntime, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import { projectRuntimeTranscriptEvent, type RuntimeTranscriptProjectionSession } from '@/agent/runtime/session/transcripts/projectRuntimeTranscriptEvent';
import { createPiMcpToolPolicyContractFixture } from '../../../../../packages/plugins/pi/src/agent/tools/mcpToolPolicy.test-support';
import { AgentStateSchema } from '@happier-dev/session-core/state';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { callSessionMcpToolByTarget } from '@/cli/commands/toolsSessionMcp';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { resolveAgentSessionMcpLaunchConfigs } from '@/agent/runtime/registry/engineRegistry/nativeAgentSession';
import { codeModeStdioServer, createCodeModePermissionFixture, openCodeModeMcpFixture } from './codeModeMcp.testkit';
import { connectSessionMcpClient } from './sessionMcpLocalClient';
import { SESSION_MCP_TOOL_SOURCES_META_KEY, SESSION_MCP_TOOL_SOURCE_META_KEY } from './sessionMcpLocalContext';
import type { McpToolPolicyContext } from './resolveMcpToolIdentity';

afterEach(() => vi.unstubAllEnvs());

describe.runIf(process.platform === 'linux')('Managed Session MCP Apps', () => {
  it('uses the managed model catalog and App result provenance over eager native MCP', () => withTempDir('happier-session-mcp-native-app-', async root => {
    vi.stubEnv('HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT', '1');
    const { permission } = createCodeModePermissionFixture();
    const sessionId = 'code-mode-session';
    const rpc = new RpcHandlerManager({ scopeKind: 'session', scopePrefix: sessionId, encryptionMode: 'plain' });
    const calls = join(root, 'native-source-calls');
    const reads = join(root, 'native-resource-reads');
    const fixture = await openCodeModeMcpFixture({
      featureEnabled: true,
      servers: [{ ...codeModeStdioServer('records', [
        'ordinary',
        { name: 'dashboard', _meta: { ui: { resourceUri: 'ui://records/dashboard' } } },
        { name: 'app_only', _meta: { ui: { visibility: ['app'] } } },
        { name: 'model_only', _meta: { ui: { visibility: ['model'] } } },
      ], { calls, resources: reads }), tools: { default: 'allow_all', overrides: {}, loading: 'every_turn' } }],
      profile: { agentAcceptsUserMcp: true, mcpPermissionHandler: permission },
      session: { rpcHandlerManager: rpc },
    });
    const config = fixture.profile.mcpServers.records;
    const agent = new Client({ name: 'native-agent', version: '1' });
    try {
      expect(config).toBeDefined();
      await agent.connect(new StdioClientTransport({ command: config!.command, args: [...(config!.args ?? [])], env: config!.env }));
      await expect(agent.listResources()).resolves.toMatchObject({
        resources: [{ uri: 'file:///records/schema', name: 'Schema' }],
      });
      await expect(agent.listResourceTemplates()).resolves.toMatchObject({
        resourceTemplates: [{ uriTemplate: 'file:///records/{name}', name: 'Record' }],
      });
      await expect(agent.readResource({ uri: 'file:///records/schema' })).resolves.toMatchObject({
        contents: [{ uri: 'file:///records/schema', text: 'namespace, key' }],
      });
      await expect(agent.readResource({ uri: 'ui://records/dashboard' })).rejects.toMatchObject({ code: -32602 });
      await expect(agent.readResource({ uri: 'file:///records/app' })).rejects.toMatchObject({ code: -32602 });
      expect(await readFile(reads, 'utf8')).toBe('file:///records/schema\nfile:///records/app\n');
      const { tools } = await agent.listTools();
      expect(tools.map(tool => tool.name).sort()).toEqual(['dashboard', 'model_only', 'ordinary']);
      expect(tools.find(tool => tool.name === 'ordinary')?.inputSchema.required).toEqual(['namespace', 'key']);
      await expect(agent.callTool({ name: 'app_only', arguments: {} })).resolves.toMatchObject({ isError: true });
      await expect(access(calls)).rejects.toMatchObject({ code: 'ENOENT' });
      const arguments_ = { namespace: 'main', key: 'first' };
      const ordinary = await agent.callTool({ name: 'ordinary', arguments: arguments_ });
      expect(ordinary).toMatchObject({ content: [{ type: 'text', text: '1' }], structuredContent: { received: arguments_ } });
      expect(readMcpAppToolResultV1(ordinary)).toBeNull();
      const app = readMcpAppToolResultV1(await agent.callTool({ name: 'dashboard', arguments: arguments_ }));
      expect(app).toMatchObject({ appRef: expect.any(String), result: { content: [{ type: 'text', text: '2' }], structuredContent: { received: arguments_ } } });
      await expect(rpc.handleRequest({
        method: `${sessionId}:${SESSION_RPC_METHODS.SESSION_MCP_APP_RESOURCE_READ_V1}`,
        params: { sessionId, appRef: app?.appRef },
        authorization: { kind: 'session.mcpApp', sessionId, accountId: 'contributor' },
        callerAuthority: 'present_user',
      }, undefined, 'authenticated_home_socket')).resolves.toMatchObject({
        ok: true, result: { html: '<!doctype html><p>ordinary:2</p>' },
      });
      expect(await readFile(calls, 'utf8')).toBe('ordinary\ndashboard\n');
    } finally { await agent.close(); await fixture.close(); await permission.reset(); }
  }));

  it('opens and reopens the App from the stored result of an installed Pi tool call', () => withTempDir('happier-pi-mcp-app-', async cwd => {
    vi.stubEnv('HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT', '1');
    const sessionId = 'code-mode-session';
    const rpc = new RpcHandlerManager({ scopeKind: 'session', scopePrefix: sessionId, encryptionMode: 'plain' });
    const native = createPiMcpToolPolicyContractFixture();
    await native.fixtureServer.prepare({ cwd });
    const { permission } = createCodeModePermissionFixture();
    const fixture = await openCodeModeMcpFixture({
      featureEnabled: true,
      servers: [{ ...codeModeStdioServer('records', [
        'ordinary',
        { name: 'dashboard', _meta: { ui: { resourceUri: 'ui://records/dashboard' } } },
      ]), tools: { default: 'allow_all', overrides: {}, loading: 'every_turn' } }],
      profile: { includeHappierMcpServer: false, agentAcceptsUserMcp: true, mcpPermissionHandler: permission },
      session: { rpcHandlerManager: rpc },
    });
    let runtime: AgentSessionRuntime | undefined;
    try {
      runtime = await native.openSession({ kind: 'create', sessionId, cwd, mcpServers: fixture.profile.mcpServers });
      const arguments_ = { namespace: 'main', key: 'first' };
      for (const tool of ['ordinary', 'dashboard']) {
        await expect(native.invokeTool(runtime, { server: 'records', tool, arguments: arguments_, approvalScope: 'once' }))
          .resolves.toMatchObject({ outcome: 'completed' });
      }

      const rowsPath = join(cwd, 'committed-transcript.jsonl');
      let sequence = 0;
      const transcript: RuntimeTranscriptProjectionSession = {
        sessionId,
        async enqueueAgentMessageCommitted(provider, body, options) {
          await appendFile(rowsPath, JSON.stringify({ provider, body, options }) + '\n');
          return { persisted: true, delivered: true, committedSequence: ++sequence };
        },
      };
      for (const event of native.observeLaunch().runtimeEvents as readonly AgentSessionRuntimeEvent[]) {
        if (event.kind === 'tool-call' || event.kind === 'tool-result') {
          await expect(projectRuntimeTranscriptEvent({ session: transcript, provider: 'pi', event }))
            .resolves.toMatchObject({ projected: true });
        }
      }

      for (const expectedHtml of ['<!doctype html><p>ordinary:1</p>', '<!doctype html><p>ordinary:2</p>']) {
        const rows = (await readFile(rowsPath, 'utf8')).trimEnd().split('\n').flatMap((line, index) => {
          const { provider, body, options } = JSON.parse(line);
          const normalized = normalizeRawMessage(options.localId, options.localId, index + 1,
            { role: 'agent', content: { type: 'acp', agentId: provider, data: body }, meta: options.meta }, { seq: index + 1 });
          return normalized ? [normalized] : [];
        });
        const tools = reducer(createReducer(), rows, null).messages.flatMap(message => message.kind === 'tool-call' ? [message.tool] : []);
        const ordinary = tools.find(tool => tool.name === 'mcp__records__ordinary');
        expect(ordinary?.result).toEqual({ content: [{ type: 'text', text: '1' }], details: { structuredContent: { received: arguments_ } } });
        expect(ordinary?.mcpApp).toBeUndefined();
        const app = tools.find(tool => tool.name === 'mcp__records__dashboard')?.mcpApp;
        expect(app).toMatchObject({ appRef: expect.any(String), result: {
          content: [{ type: 'text', text: '2' }], structuredContent: { received: arguments_ },
        } });
        await expect(rpc.handleRequest({
          method: `${sessionId}:${SESSION_RPC_METHODS.SESSION_MCP_APP_RESOURCE_READ_V1}`,
          params: { sessionId, appRef: app?.appRef },
          authorization: { kind: 'session.mcpApp', sessionId, accountId: 'contributor' },
          callerAuthority: 'present_user',
        }, undefined, 'authenticated_home_socket')).resolves.toMatchObject({ ok: true, result: { html: expectedHtml } });
      }
    } finally {
      await runtime?.dispose();
      await fixture.close();
      await permission.reset();
      await native.fixtureServer.dispose();
    }
  }));

  it('parks a single Ask at the eager managed call after native transport delegation', async () => {
    vi.stubEnv('HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT', '1');
    let mcpContext: McpToolPolicyContext | null = null;
    const { permission, permissionSession, permissionRpc } = createCodeModePermissionFixture(() => mcpContext);
    const fixture = await openCodeModeMcpFixture({
      featureEnabled: true,
      servers: [{ ...codeModeStdioServer('records', ['ordinary']),
        tools: { default: 'allow_all', overrides: { ordinary: 'ask' }, loading: 'every_turn' } }],
      profile: { agentAcceptsUserMcp: true, mcpToolControl: { approval: 'host', off: 'hidden' }, mcpPermissionHandler: permission },
    });
    mcpContext = { catalog: fixture.readCatalog(), mcpServerIdentities: fixture.profile.mcpServerIdentities ?? {} };
    expect(mcpContext.catalog?.status).toBe('ready');
    const config = fixture.profile.mcpServers.records!;
    const agent = new Client({ name: 'native-agent-ask', version: '1' });
    const tool = 'mcp__records__ordinary';
    const args = { namespace: 'main', key: 'first' };
    try {
      expect(permission.getImmediateDecision('provider-call', tool, args)).toMatchObject({ decision: 'approved' });
      expect(permissionSession.__getAgentState().requests ?? {}).toEqual({});
      await agent.connect(new StdioClientTransport({ command: config.command, args: [...(config.args ?? [])], env: config.env }));
      expect((await agent.listTools()).tools.map(item => item.name)).toEqual(['ordinary']);
      const call = agent.callTool({ name: 'ordinary', arguments: args });
      void call.catch(() => undefined);
      const [id, request] = await vi.waitFor(() => {
        const pending = Object.entries(AgentStateSchema.parse(permissionSession.__getAgentState()).requests ?? {});
        expect(pending).toHaveLength(1);
        return pending[0]!;
      }, { timeout: 5000 });
      expect(request).toMatchObject({ tool, arguments: args });
      const choices = request.nativeChoices!;
      const approve = choices.choices.find(choice => choice.scope === 'once' && choice.decision === 'approved');
      const decide = permissionRpc.handlers.get('session.permission.respond') ?? permissionRpc.handlers.get('permission');
      await expect(decide!({ id, turnId: request.turnId,
        nativeChoice: { requirementId: choices.requirementId, choiceId: approve?.id } })).resolves.toBeUndefined();
      await expect(call).resolves.toMatchObject({ content: [{ type: 'text', text: '1' }], structuredContent: { received: args } });
    } finally { await agent.close(); await fixture.close(); await permission.reset(); }
  });

  it('keeps an explicitly allowed native tool usable in a restricted Session', async () => {
    vi.stubEnv('HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT', '1');
    const { permission, permissionSession } = createCodeModePermissionFixture();
    const policy = { unlistedTools: 'deny', allowedTools: ['mcp__records__ordinary'] } as const;
    const metadata = createTestMetadata({ ...policy, allowedTools: [...policy.allowedTools] });
    permissionSession.updateMetadata(() => metadata);
    const fixture = await openCodeModeMcpFixture({
      featureEnabled: true,
      servers: [{ ...codeModeStdioServer('records', ['ordinary', 'other']),
        tools: { default: 'allow_all', overrides: {}, loading: 'every_turn' } }],
      profile: { agentAcceptsUserMcp: true, mcpPermissionHandler: permission },
      session: { getMetadataSnapshot: () => metadata },
    });
    const agent = new Client({ name: 'restricted-native-agent', version: '1' });
    try {
      const launch = await resolveAgentSessionMcpLaunchConfigs(fixture.profile.mcpServers, policy, undefined, fixture.profile.resolveMcpToolNaming);
      expect(launch?.records?.enabledTools).toEqual(['ordinary']);
      const config = launch!.records!;
      await agent.connect(new StdioClientTransport({ command: config.command, args: [...(config.args ?? [])], env: config.env }));
      const arguments_ = { namespace: 'main', key: 'first' };
      await expect(agent.callTool({ name: 'ordinary', arguments: arguments_ })).resolves.toMatchObject({
        content: [{ type: 'text', text: '1' }], structuredContent: { received: arguments_ },
      });
      await expect(agent.callTool({ name: 'other', arguments: arguments_ })).resolves.toMatchObject({
        isError: true, structuredContent: { errorCode: 'unlisted_tool_denied' },
      });
    } finally { await agent.close(); await fixture.close(); await permission.reset(); }
  });

  it('withholds the App reference for conflicting resource declarations while retaining the tool result', () => withTempDir('happier-session-mcp-app-resource-', async root => {
    vi.stubEnv('HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT', '1');
    const { permission } = createCodeModePermissionFixture();
    const sessionId = 'code-mode-session';
    const rpc = new RpcHandlerManager({ scopeKind: 'session', scopePrefix: sessionId, encryptionMode: 'plain' });
    const reads = join(root, 'resource-reads');
    const resourceUri = 'ui://records/dashboard';
    const fixture = await openCodeModeMcpFixture({
      featureEnabled: true,
      servers: [{ ...codeModeStdioServer('records', [
        { name: 'conflict', _meta: { ui: { resourceUri }, 'ui/resourceUri': 'ui://records/other' } },
        { name: 'matching', _meta: { ui: { resourceUri }, 'ui/resourceUri': resourceUri } },
        { name: 'current', _meta: { ui: { resourceUri } } },
        { name: 'legacy', _meta: { 'ui/resourceUri': resourceUri } },
      ], { resources: reads }), tools: { default: 'allow_all', overrides: {}, loading: 'on_demand' } }],
      profile: { mcpPermissionHandler: permission, includeHappierMcpServer: false, scriptRunnerEnabled: true },
      session: { rpcHandlerManager: rpc },
    });
    try {
      const call = (toolName: string) => callSessionMcpToolByTarget({
        source: 'records', toolName, args: {}, sessionContext: fixture.profile.sessionMcpContext!,
      }, true);
      const conflict = await call('conflict');
      expect(conflict).toMatchObject({ ok: true, result: { content: [{ type: 'text', text: '1' }] } });
      expect(readMcpAppToolResultV1(conflict)).toBeNull();
      await expect(access(reads)).rejects.toMatchObject({ code: 'ENOENT' });
      for (const [index, name] of ['matching', 'current', 'legacy'].entries()) {
        const app = readMcpAppToolResultV1(await call(name));
        expect(app?.appRef).toEqual(expect.any(String));
        await expect(rpc.handleRequest({
          method: `${sessionId}:${SESSION_RPC_METHODS.SESSION_MCP_APP_RESOURCE_READ_V1}`,
          params: { sessionId, appRef: app?.appRef },
          authorization: { kind: 'session.mcpApp', sessionId, accountId: 'contributor' },
          callerAuthority: 'present_user',
        }, undefined, 'authenticated_home_socket')).resolves.toMatchObject({
          ok: true, result: { html: `<!doctype html><p>conflict:${index + 1}</p>` },
        });
      }
      expect(await readFile(reads, 'utf8')).toBe(`${resourceUri}\n`.repeat(3));
    } finally { await fixture.close(); await permission.reset(); }
  }));

  it('uses a tool item completed through the shell bridge for resource reopen and same-server app calls', () => withTempDir('happier-session-mcp-apps-', async root => {
    vi.stubEnv('HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT', '1');
    const { permission, permissionSession, permissionRpc } = createCodeModePermissionFixture();
    const sessionId = 'code-mode-session';
    const rpc = new RpcHandlerManager({ scopeKind: 'session', scopePrefix: sessionId, encryptionMode: 'plain' });
    const app = { name: 'dashboard', _meta: { ui: { resourceUri: 'ui://shared/dashboard' } } };
    const appOnly = (name: string) => ({ name, _meta: { ui: { visibility: ['app'] } } });
    const askName = 'refresh__now';
    const otherServer = 'records__refresh';
    const recordsLog = join(root, 'records-calls');
    const otherLog = join(root, 'other-calls');
    const fixture = await openCodeModeMcpFixture({
      featureEnabled: true,
      servers: [
        { ...codeModeStdioServer('records', [app, appOnly(askName),
          appOnly('disabled'), appOnly('toggle'),
          { name: 'model_only', _meta: { ui: { visibility: ['model'] } } }], { calls: recordsLog }),
          tools: { default: 'allow_all', overrides: { [askName]: 'ask', disabled: 'off' }, loading: 'on_demand' } },
        { ...codeModeStdioServer(otherServer, ['invoice', appOnly(askName), appOnly('now'), appOnly('charge')], { calls: otherLog }),
          tools: { default: 'allow_all', overrides: {}, loading: 'on_demand' } },
      ],
      profile: { mcpPermissionHandler: permission, includeHappierMcpServer: false, scriptRunnerEnabled: true },
      session: { rpcHandlerManager: rpc },
    });
    const connection = await connectSessionMcpClient(fixture.profile.sessionMcpContext!);
    try {
      const completed = await callSessionMcpToolByTarget({
        source: 'records', toolName: 'dashboard', args: { namespace: 'main', key: 'first' },
        sessionContext: fixture.profile.sessionMcpContext!,
      }, true);
      const stored = readMcpAppToolResultV1(completed);
      expect(stored).toMatchObject({ appRef: expect.any(String), result: { content: [{ type: 'text', text: '1' }],
        structuredContent: { received: { namespace: 'main', key: 'first' } } } });
      const appRef = stored?.appRef;
      const request = async (method: string, arguments_: Record<string, unknown>, target = sessionId,
        requestId?: string) => await rpc.handleRequest({
        method: `${sessionId}:${method}`,
        params: { sessionId, appRef, ...arguments_ },
        authorization: { kind: 'session.mcpApp', sessionId: target, accountId: 'contributor' },
        callerAuthority: 'present_user',
        requestId,
      }, undefined, 'authenticated_home_socket');
      const read = SESSION_RPC_METHODS.SESSION_MCP_APP_RESOURCE_READ_V1;
      const call = SESSION_RPC_METHODS.SESSION_MCP_APP_TOOL_CALL_V1;
      for (let load = 1; load <= 2; load += 1) {
        expect(await request(read, {})).toMatchObject({ ok: true, result: { html: `<!doctype html><p>dashboard:${load}</p>` } });
      }
      expect(await request(call, { toolName: 'charge', arguments: {} })).toMatchObject({ ok: false });
      expect(await request(call, { toolName: askName, arguments: {}, server: otherServer })).toMatchObject({ ok: false });
      expect(await request(call, { toolName: 'model_only', arguments: {} })).toMatchObject({ ok: false });
      expect(await request(call, { toolName: 'disabled', arguments: {} })).toMatchObject({ ok: false, errorCode: 'permission_denied' });
      expect(await request(call, { toolName: askName, arguments: {} }, 'another-session')).toMatchObject({ errorCode: RPC_ERROR_CODES.FORBIDDEN });
      const awaitAsk = () => vi.waitFor(() => {
        const row = Object.entries(AgentStateSchema.parse(permissionSession.__getAgentState()).requests ?? {})
          .find(([, item]) => item.tool === `mcp__records__${askName}`);
        expect(row).toBeDefined();
        return row!;
      }, { timeout: 5000 });
      const callback = request(call, { toolName: askName, arguments: { filter: 'fresh' } });
      const [requestId, pending] = await awaitAsk();
      expect(pending).toMatchObject({ arguments: { filter: 'fresh' }, requesterAccountId: 'contributor' });
      const decide = permissionRpc.handlers.get('session.permission.respond') ?? permissionRpc.handlers.get('permission');
      expect(decide).toBeDefined();
      const offered = pending.nativeChoices;
      const choice = offered?.choices.find(choice => choice.scope === 'once' && choice.decision === 'approved');
      expect(choice).toBeDefined();
      await expect(decide!({ id: requestId, nativeChoice: { requirementId: 'stale-requirement', choiceId: choice?.id } }))
        .resolves.toMatchObject({ ok: false, errorCode: 'permission_response_invalid' });
      expect(await readFile(recordsLog, 'utf8')).toBe('dashboard\n');
      await expect(access(otherLog)).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(decide!({ id: requestId, nativeChoice: { requirementId: offered?.requirementId, choiceId: choice?.id } }))
        .resolves.toBeUndefined();
      expect(await callback).toMatchObject({ ok: true,
        result: { content: [{ type: 'text', text: '2' }], structuredContent: { received: { filter: 'fresh' } } } });
      const denied = request(call, { toolName: askName, arguments: { filter: 'denied' } });
      const [deniedId, deniedPending] = await awaitAsk();
      const denyChoice = deniedPending.nativeChoices?.choices.find(choice => choice.decision === 'denied');
      expect(denyChoice).toBeDefined();
      await expect(decide!({ id: deniedId, nativeChoice: {
        requirementId: deniedPending.nativeChoices?.requirementId, choiceId: denyChoice?.id,
      } })).resolves.toBeUndefined();
      expect(await denied).toMatchObject({ ok: false, errorCode: 'permission_denied' });
      const transportRequestId = 'mcp-app-mount-close';
      const cancelled = request(call, { toolName: askName, arguments: { filter: 'cancelled' } }, sessionId, transportRequestId);
      const [cancelledApproval] = await awaitAsk();
      rpc.cancelTransportRequest(transportRequestId);
      expect(await cancelled).toMatchObject({ ok: false, errorCode: 'cancelled' });
      expect(permissionSession.__getAgentState().completedRequests?.[cancelledApproval]).toMatchObject({ status: 'canceled' });
      expect(await request(call, { toolName: 'toggle', arguments: { state: true } })).toMatchObject({ ok: true,
        result: { content: [{ type: 'text', text: '3' }], structuredContent: { received: { state: true } } } });
      const billing = await connection.client.callTool({
        name: 'tools_call', arguments: { source: otherServer, tool: 'invoice' },
      });
      expect(billing.structuredContent).toMatchObject({ ok: true, result: { content: [{ type: 'text', text: '1' }] } });
      expect(await readFile(recordsLog, 'utf8')).toBe(`dashboard\n${askName}\ntoggle\n`);
      expect(await readFile(otherLog, 'utf8')).toBe('invoice\n');
      await fixture.profile.happierMcpServer.stop();
      expect(await request(read, {})).toMatchObject({ ok: false, errorCode: 'mcp_app_unavailable' });
    } finally { await connection.close(); await fixture.close(); await permission.reset(); }
  }));

  it('keeps app-only tools out of model discovery, describe, and guessed calls', async () => {
    vi.stubEnv('HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT', '1');
    const { permission } = createCodeModePermissionFixture();
    const fixture = await openCodeModeMcpFixture({
      featureEnabled: true,
      servers: [{
        ...codeModeStdioServer('records', [
          'ordinary',
          { name: 'app_only', _meta: { ui: { visibility: ['app'] } } },
          { name: 'model_only', _meta: { ui: { visibility: ['model'] } } },
        ]),
        tools: { default: 'allow_all', overrides: {}, loading: 'on_demand' },
        // An older stored snapshot has names, but does not know App visibility.
        toolsSnapshot: {
          checkedAt: 1, machineId: 'fixture-machine',
          tools: ['ordinary', 'app_only', 'model_only'].map(name => ({ name, tokens: 1 })),
        },
      }],
      profile: { mcpPermissionHandler: permission },
    });
    const connection = await connectSessionMcpClient(fixture.profile.sessionMcpContext!);
    try {
      const invoke = (name: string, args: Record<string, unknown>) => connection.client.callTool({ name, arguments: args });
      const discovered = await invoke('tools_search', { query: 'records' });
      const { tools } = SessionToolsSearchOutputV1Schema.parse(discovered.structuredContent);
      expect(tools.filter(tool => tool.source === 'records').map(tool => tool.tool)).toEqual(['model_only', 'ordinary']);
      const listed = await connection.client.listTools({ _meta: { [SESSION_MCP_TOOL_SOURCES_META_KEY]: true } });
      expect(listed.tools.filter(tool => tool._meta?.[SESSION_MCP_TOOL_SOURCE_META_KEY] === 'records').map(tool => tool.name))
        .toEqual(['ordinary', 'model_only']);
      const described = await invoke('tools_describe', { source: 'records', tool: 'app_only' });
      expect(described).toMatchObject({ isError: true });
      expect((await invoke('tools_describe', { source: 'records', tool: 'model_only' })).structuredContent)
        .toMatchObject({ source: 'records', tool: 'model_only' });
      expect((await invoke('tools_call', { source: 'records', tool: 'ordinary' })).structuredContent)
        .toMatchObject({ ok: true, result: { content: [{ type: 'text', text: '1' }] } });
      expect((await invoke('tools_call', { source: 'records', tool: 'app_only' })).structuredContent)
        .toMatchObject({ ok: false, errorCode: 'permission_denied' });
      const guessed = await connection.client.callTool({
        name: 'app_only',
        arguments: {},
        _meta: { [SESSION_MCP_TOOL_SOURCE_META_KEY]: 'records' },
      });
      expect(guessed.structuredContent).toMatchObject({ ok: false, errorCode: 'permission_denied' });
      expect((await invoke('tools_call', { source: 'records', tool: 'model_only' })).structuredContent)
        .toMatchObject({ ok: true, result: { content: [{ type: 'text', text: '2' }] } });
    } finally { await connection.close(); await fixture.close(); await permission.reset(); }
  });
});
