import { afterEach, describe, expect, it, vi } from 'vitest';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { getActiveAccountSettingsSnapshot, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createServer } from 'node:http';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import { createEphemeralTlsServerFixture } from '../../../../../packages/tests/src/testkit/tls/ephemeralTlsServerFixture.mjs';
import { codeModeStdioServer, createCodeModePermissionFixture, openCodeModeMcpFixture } from './codeModeMcp.testkit';
import { handleToolsCommand } from '@/cli/commands/tools';
import { createCodeModeBroker } from '@/codeMode/runCodeModeBroker';
import { captureStdoutJsonOutput } from '@/testkit/logger/captureOutput';
import { callSessionMcpTool, callSessionToolOperation, connectSessionToolScript, listSessionMcpTools } from '@/cli/commands/toolsSessionMcp';
import { SESSION_MCP_CONTEXT_FILE_ENV } from './sessionMcpLocalContext';
import { prepareHostMcpStdioTransport } from './supervisedStdioTransport';
import { connectSessionMcpClient } from './sessionMcpLocalClient';
import { SESSION_MCP_CODE_MODE_CAPABILITY, SESSION_MCP_TOOL_SOURCES_META_KEY, SESSION_MCP_TOOL_SOURCE_META_KEY } from './sessionMcpLocalContext';
import { respondToLocalInventoryProbe, startBridgeRequestAuth, startTestMcpHttpServer } from '../bridges/remoteMcpBridge.testkit';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const bootstrapNames = ['tools_call', 'tools_describe', 'tools_search'];
const server = {
  ...codeModeStdioServer('records', ['count', 'hidden']),
  tools: { default: 'ask' as const, overrides: { hidden: 'off' as const }, loading: 'on_demand' as const },
};

describe.runIf(process.platform === 'linux')('Session tool bootstrap over the Unix socket', () => {
  it.each([undefined, false, true])('fails closed for the feature bit %s and keeps empty Sessions at zero bootstrap tools', async featureEnabled => {
    vi.stubEnv('HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT', '1');
    const fixture = await openCodeModeMcpFixture({ featureEnabled, servers: [{ ...server,
      tools: { ...server.tools, loading: 'every_turn' },
    }] });
    const connection = await connectSessionMcpClient(fixture.profile.sessionMcpContext!);
    try {
      expect(fixture.profile.mcpServers).toHaveProperty('records');
      expect(connection.client.getServerCapabilities()?.experimental?.[SESSION_MCP_CODE_MODE_CAPABILITY]).toBeUndefined();
      expect((await connection.client.listTools()).tools.map(tool => tool.name)
        .filter(name => bootstrapNames.includes(name))).toEqual([]);
    } finally { await connection.close(); await fixture.close(); }
    if (featureEnabled !== true) {
      const lazy = await openCodeModeMcpFixture({ featureEnabled, servers: [server] });
      try { expect(lazy.profile.mcpServers).toHaveProperty('records'); }
      finally { await lazy.close(); }
    }
  });

  it('discovers only exposed custom tools and rejects hidden or unapproved calls over the same Session connection', async () => {
    vi.stubEnv('HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT', '1');
    const fixture = await openCodeModeMcpFixture({ featureEnabled: true, servers: [server] });
    const connection = await connectSessionMcpClient(fixture.profile.sessionMcpContext!);
    try {
      expect(fixture.profile.mcpServers).not.toHaveProperty('records');
      const codeMode = connection.client.getServerCapabilities()?.experimental?.[SESSION_MCP_CODE_MODE_CAPABILITY];
      expect(codeMode).toEqual({ scriptRunner: true });
      expect(fixture.profile.codeMode?.scriptRunner).toBe(true);
      expect((await connection.client.listTools()).tools.map(tool => tool.name)
        .filter(name => bootstrapNames.includes(name)).sort()).toEqual(bootstrapNames);
      const invoke = (name: string, args: Record<string, unknown>) =>
        connection.client.callTool({ name, arguments: args });
      const found = await invoke('tools_search', { query: 'records' });
      expect(found.structuredContent, JSON.stringify(found)).toMatchObject({
        tools: expect.arrayContaining([expect.objectContaining({ source: 'records', tool: 'count' })]),
      });
      const byAlias = await invoke('tools_search', { query: 'session_title_set' });
      expect(byAlias.structuredContent, JSON.stringify(byAlias)).toMatchObject({
        tools: expect.arrayContaining([expect.objectContaining({ source: 'happier', tool: 'session.title.set' })]),
      });
      expect((await invoke('tools_search', { query: 'hidden' })).structuredContent).not.toMatchObject({
        tools: expect.arrayContaining([expect.objectContaining({ source: 'records', tool: 'hidden' })]),
      });
      expect((await invoke('tools_describe', { source: 'records', tool: 'count' })).structuredContent).toMatchObject({
        inputSchema: { required: ['namespace', 'key'] }, signature: expect.stringContaining('namespace'),
      });
      expect((await invoke('tools_call', { source: 'records', tool: 'hidden' })).structuredContent)
        .toMatchObject({ ok: false, errorCode: 'permission_denied' });
      expect((await invoke('tools_call', { source: 'records', tool: 'count' })).structuredContent)
        .toMatchObject({ ok: false, errorCode: 'approval_required' });
    } finally { await connection.close(); await fixture.close(); }
  });

  it('uses the current Account policy for search, describe and call without restarting the Session', async () => {
    vi.stubEnv('HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT', '1');
    const { permission, getActiveTurnAdmissionWitness } = createCodeModePermissionFixture();
    const entry = {
      ...server,
      tools: { default: 'allow_all' as const, overrides: { hidden: 'off' as const }, loading: 'on_demand' as const },
    };
    const fixture = await openCodeModeMcpFixture({ featureEnabled: true, servers: [entry],
      profile: { mcpPermissionHandler: permission },
      session: { getActiveTurnAdmissionWitness },
    });
    const connection = await connectSessionMcpClient(fixture.profile.sessionMcpContext!);
    const tool = { source: 'records', tool: 'hidden' };
    const search = () => connection.client.callTool({ name: 'tools_search', arguments: { query: 'hidden' } });
    const describeTool = () => connection.client.callTool({ name: 'tools_describe', arguments: tool });
    const call = () => connection.client.callTool({ name: 'tools_call', arguments: tool });
    try {
      expect((await search()).structuredContent).not.toMatchObject({ tools: [expect.objectContaining(tool)] });
      expect((await call()).structuredContent).toMatchObject({ ok: false, errorCode: 'permission_denied' });
      runWithServerHttpBaseUrl('https://code-mode.example.test', () => {
        const snapshot = getActiveAccountSettingsSnapshot();
        const catalog = snapshot?.mcpServerCatalog;
        if (!snapshot || catalog?.status !== 'ready') throw new Error('Expected the active test catalog');
        setActiveAccountSettingsSnapshot({ ...snapshot, settingsVersion: 2, mcpServerCatalog: {
          ...catalog, revision: 2, catalog: { ...catalog.catalog, servers: [{
            ...entry, tools: { ...entry.tools, overrides: { hidden: 'allow' } }, updatedAt: 2,
          }] },
        } });
      });
      const searched = await search();
      const described = await describeTool().catch((error: unknown) => error);
      const called = await call();
      expect({ searched: searched.structuredContent, described, called: called.structuredContent }).toMatchObject({
        searched: { tools: expect.arrayContaining([expect.objectContaining(tool)]) },
        described: { structuredContent: { inputSchema: { required: ['namespace', 'key'] } } },
        called: { ok: true, result: { content: [{ type: 'text', text: '1' }] } },
      });
    } finally { await connection.close(); await fixture.close(); }
  });

  it('keeps deferred tools out of both discovery paths for a confined Session', async () => {
    vi.stubEnv('HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT', '1');
    const fixture = await openCodeModeMcpFixture({ featureEnabled: true, servers: [server],
      profile: { unlistedTools: 'deny', scriptRunnerEnabled: true },
    });
    const connection = await connectSessionMcpClient(fixture.profile.sessionMcpContext!);
    try {
      expect(fixture.profile.mcpServers).not.toHaveProperty('records');
      const listed = await connection.client.listTools({ _meta: { [SESSION_MCP_TOOL_SOURCES_META_KEY]: true } });
      expect(listed.tools.some(tool => bootstrapNames.includes(tool.name)
        || tool._meta?.[SESSION_MCP_TOOL_SOURCE_META_KEY] === 'records')).toBe(false);
    } finally { await connection.close(); await fixture.close(); }
  });

  it('derives unlistedTools confinement from Session metadata even without explicit profile flag and separates inner approval ids', async () => {
    vi.stubEnv('HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT', '1');
    const confined = await openCodeModeMcpFixture({ featureEnabled: true, servers: [server],
      profile: { scriptRunnerEnabled: true },
      session: { getMetadataSnapshot: () => ({ unlistedTools: 'deny' }) as never },
    });
    const confinedConn = await connectSessionMcpClient(confined.profile.sessionMcpContext!);
    try {
      expect(confined.profile.codeMode).toEqual({ bootstrap: false, scriptRunner: false });
      const listed = await confinedConn.client.listTools({ _meta: { [SESSION_MCP_TOOL_SOURCES_META_KEY]: true } });
      expect(listed.tools.some(tool => bootstrapNames.includes(tool.name)
        || tool._meta?.[SESSION_MCP_TOOL_SOURCE_META_KEY] === 'records')).toBe(false);
    } finally { await confinedConn.close(); await confined.close(); }

    const handleToolCall = vi.fn(async () => ({ decision: 'approved' as const }));
    const approved = await openCodeModeMcpFixture({ featureEnabled: true, servers: [server],
      profile: { mcpPermissionHandler: { handleToolCall } as never },
    });
    const approvedConn = await connectSessionMcpClient(approved.profile.sessionMcpContext!);
    try {
      const outcome = await approvedConn.client.callTool({
        name: 'tools_call',
        arguments: { source: 'records', tool: 'count', args: { namespace: 'ns', key: 'k' } },
        _meta: { 'happier/tool-call-id': 'outer-call-1' },
      });
      expect(outcome.structuredContent).toMatchObject({ ok: true });
      expect(handleToolCall).toHaveBeenCalledTimes(1);
      const [innerRequestId, wireName] = handleToolCall.mock.calls[0] as unknown as [string, string];
      expect(wireName).toBe('mcp__records__count');
      expect(innerRequestId).not.toBe('outer-call-1');
      expect(innerRequestId).toContain('outer-call-1:');
    } finally { await approvedConn.close(); await approved.close(); }
  });

  it('uses snapshot discovery without a spawn, then retains one process across five calls without rereading Home', async () => {
    vi.stubEnv('HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT', '1');
    const root = await mkdtemp(join(tmpdir(), 'happier-session-code-mode-'));
    const spawnLog = join(root, 'spawns');
    const readExecutionSource = vi.fn(async () => ({ kind: 'local_user' as const }));
    const enqueue = vi.fn(async (_event: unknown) => ({ persisted: true, delivered: true }));
    const network = vi.spyOn(globalThis, 'fetch');
    const { permission, getActiveTurnAdmissionWitness } = createCodeModePermissionFixture();
    const fixture = await openCodeModeMcpFixture({ featureEnabled: true,
      servers: [{
        ...codeModeStdioServer('records', ['count', 'hidden'], { spawn: spawnLog }),
        tools: { default: 'allow_all', overrides: { hidden: 'off' }, loading: 'on_demand' },
        toolsSnapshot: { checkedAt: 1, machineId: 'fixture-machine', tools: [
          { name: 'count', tokens: 100, visibility: ['model', 'app'] },
          { name: 'hidden', tokens: 100, visibility: ['model', 'app'] },
        ] },
      }],
      profile: { readExecutionSource, mcpPermissionHandler: permission },
      session: { getActiveTurnAdmissionWitness, enqueueSessionEventCommitted: enqueue },
    });
    const connection = await connectSessionMcpClient(fixture.profile.sessionMcpContext!);
    try {
      const found = await connection.client.callTool({ name: 'tools_search', arguments: { query: 'records', limit: 1 } });
      expect(found.structuredContent, JSON.stringify(found)).toMatchObject({ tools: [expect.objectContaining({ source: 'records', tool: 'count' })] });
      await expect(access(spawnLog)).rejects.toMatchObject({ code: 'ENOENT' });
      for (let count = 1; count <= 5; count++) {
        const called = await connection.client.callTool({ name: 'tools_call', arguments: { source: 'records', tool: 'count' } });
        expect(called.structuredContent).toMatchObject({ ok: true, result: { content: [{ type: 'text', text: String(count) }] } });
      }
      expect(await readFile(spawnLog, 'utf8')).toBe('spawn\n');
      expect(readExecutionSource).toHaveBeenCalledTimes(1);
      expect(network.mock.calls.filter(([target]) => String(target).includes('code-mode.example.test'))).toHaveLength(0);
      expect(enqueue.mock.calls.filter(([event]) => (event as { type?: string }).type === 'mcp-binding-usage'))
        .toHaveLength(5);
    } finally {
      await connection.close();
      await fixture.close();
      await permission.reset();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('prepares an isolated On-demand launcher and starts it only on first use', async () => {
    vi.stubEnv('HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT', '1');
    const root = await mkdtemp(join(tmpdir(), 'happier-isolated-on-demand-'));
    const runtimeHome = join(root, 'member');
    const spawnLog = join(root, 'spawns');
    const { permission, getActiveTurnAdmissionWitness } = createCodeModePermissionFixture();
    try {
      const fixture = await openCodeModeMcpFixture({ featureEnabled: true,
        servers: [{
          ...codeModeStdioServer('records', ['count'], { spawn: spawnLog }),
          env: { FIXTURE_VALUE: { t: 'literal', v: 'member-value' } },
          tools: { default: 'allow_all', overrides: {}, loading: 'on_demand' },
          toolsSnapshot: { checkedAt: 1, machineId: 'fixture-machine', tools: [{ name: 'count', tokens: 100, visibility: ['model', 'app'] }] },
        }],
        session: { getActiveTurnAdmissionWitness },
        profile: { mcpPermissionHandler: permission, admittedStdio: {
          target: { runtimeHome }, environment: {},
          // Substitute the OS launch boundary. Its launcher can only see the projected member files.
          async prepareTransport({ config, selectedMaterials, signal }) {
            const configFile = config.env?.HAPPIER_MCP_STDIO_LAUNCHER_CONFIG_FILE;
            const material = selectedMaterials.find(file => join(runtimeHome, file.relativePath) === configFile);
            if (!material || !configFile) throw new Error('Launcher is outside the member runtime');
            await mkdir(join(runtimeHome, 'files'), { recursive: true });
            await writeFile(configFile, Buffer.from(material.contentBase64, 'base64'), { mode: 0o600 });
            return await prepareHostMcpStdioTransport({ ...config, environment: config.env ?? {}, signal });
          },
        } },
      });
      try {
        const { client, close } = await connectSessionMcpClient(fixture.profile.sessionMcpContext!);
        try {
          const use = async (name: string, args: Record<string, unknown>) =>
            (await client.callTool({ name, arguments: args })).structuredContent;
          expect(await use('tools_search', { query: 'count' })).toMatchObject({ tools: expect.arrayContaining([expect.objectContaining({ source: 'records', tool: 'count' })]) });
          await expect(access(spawnLog)).rejects.toMatchObject({ code: 'ENOENT' });
          expect(await use('tools_describe', { source: 'records', tool: 'count' })).toMatchObject({ inputSchema: { type: 'object' } });
          for (const text of ['1', '2']) {
            expect(await use('tools_call', { source: 'records', tool: 'count' }))
              .toMatchObject({ ok: true, result: { content: [{ text }] } });
          }
          expect(await readFile(spawnLog, 'utf8')).toBe('spawn\n');
        } finally { await close(); }
      } finally { await fixture.close(); }
    } finally { await permission.reset(); await rm(root, { recursive: true, force: true }); }
  });

  it('limits Agent shell search and gives scripts and plain lists the full inventory', async () => {
    const names = Array.from({ length: 30 }, (_, index) => `orchard_fixture_${index}`);
    const fixture = await openCodeModeMcpFixture({ featureEnabled: true, servers: [{
      ...codeModeStdioServer('records', names),
      tools: { default: 'allow_all', overrides: {}, loading: 'on_demand' },
      toolsSnapshot: { checkedAt: 1, machineId: 'fixture-machine', tools: names.map(name => ({
        name, tokens: 100, visibility: ['model', 'app'],
      })) },
    }] });
    const root = await mkdtemp(join(tmpdir(), 'happier-shell-search-'));
    try {
      // The test process uses the Session's holder context outside the Agent tree.
      const contextFile = join(root, 'context.json');
      await writeFile(contextFile, JSON.stringify(fixture.profile.sessionMcpContext), { mode: 0o600 });
      vi.stubEnv(SESSION_MCP_CONTEXT_FILE_ENV, contextFile);
      const signal = new AbortController().signal;
      const script = await connectSessionToolScript(signal);
      if (!script.ok) throw new Error(JSON.stringify(script));
      try {
        expect(script.supported).toBe(true);
        const input = { query: 'orchard_fixture' };
        // `happier tools run` hands the script this broker, never the connection itself.
        const full = await createCodeModeBroker({ connection: script, signal }).tools.search(input);
        expect(full).toMatchObject({ tools: names.map(() => expect.objectContaining({ source: 'records' })) });
        const list = await listSessionMcpTools(signal);
        expect(list).toMatchObject({ ok: true, sources: { records: names.map(() => expect.any(Object)) } });
        const matches = (count: number) => ({
          tools: Array.from({ length: count }, () => expect.objectContaining({ source: 'records' })), more: names.length - count,
        });
        expect(await callSessionMcpTool({ source: 'happier', toolName: 'tools_search', args: input, signal }))
          .toMatchObject({ ok: true, result: matches(20) });
        const shell = async (...flags: string[]) => {
          const output = captureStdoutJsonOutput();
          const exitCode = process.exitCode;
          try {
            await handleToolsCommand(['search', input.query, '--agent-bridge', '--json', ...flags], undefined, signal);
            return output.json();
          } finally {
            process.exitCode = exitCode;
            output.restore();
          }
        };
        expect(await shell()).toMatchObject({ ok: true, data: matches(20) });
        expect(await shell('--limit', '25')).toMatchObject({ ok: true, data: matches(25) });
        expect(await shell('--limit', 'all')).toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });
      } finally { await script.close(); }
    } finally { await fixture.close(); await rm(root, { recursive: true, force: true }); }
  });

  it.each([
    { who: 'the owner', tool: 'read', asks: false },
    { who: 'the owner', tool: 'write', asks: true },
    { who: 'the owner', tool: 'unmarked', asks: true },
    { who: 'the owner', tool: 'read', chosen: 'ask', asks: true },
    { who: 'another person', tool: 'read', asks: true },
    { who: 'an Embed visitor', tool: 'read', asks: true },
    { who: 'another person', tool: 'read', chosen: 'allow_read_only', asks: false },
  ] as const)('$tool for $who with $chosen chosen asks: $asks', async ({ who, tool, asks, ...choice }) => {
    vi.stubEnv('HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT', '1');
    const { permission, permissionSession, getActiveTurnAdmissionWitness } = createCodeModePermissionFixture();
    const persona = { serverId: 'code-mode-home', sessionId: 'code-mode-session' };
    const added = codeModeStdioServer('records', [
      { name: 'read', annotations: { readOnlyHint: true } }, { name: 'write', annotations: { readOnlyHint: false } }, 'unmarked']);
    const fixture = await openCodeModeMcpFixture({ featureEnabled: true,
      servers: [{ ...added, tools: { ...('chosen' in choice ? { default: choice.chosen } : {}), overrides: {}, loading: 'on_demand' } }],
      profile: { mcpPermissionHandler: permission },
      session: { ownAccountId: 'owner', getActiveTurnAdmissionWitness: () => ({ ...getActiveTurnAdmissionWitness()!,
        actionRequestAttributionV1: { requestRef: 'input-1', persona, origin: null,
          requester: who === 'an Embed visitor' ? null
            : { serverId: 'code-mode-home', accountId: who === 'the owner' ? 'owner' : 'guest' },
          ...(who === 'an Embed visitor' ? { fromAnotherPerson: true as const } : {}) } }) },
    });
    const connection = await connectSessionMcpClient(fixture.profile.sessionMcpContext!);
    try {
      const called = connection.client.callTool({ name: 'tools_call', arguments: { source: 'records', tool } });
      const asked = vi.waitFor(() => {
        expect(Object.values(permissionSession.__getAgentState().requests ?? {})).toMatchObject([{ mcpTool: { tool } }]);
        return 'asked';
      }, { timeout: 20_000 });
      const first = await Promise.race([called.then(result => result.structuredContent), asked]);
      if (asks) expect(first).toBe('asked');
      else expect(first).toMatchObject({ ok: true });
      asked.catch(() => undefined);
      await permission.reset();
      await called;
    } finally {
      await connection.close();
      await fixture.close();
    }
  });

  it('leases and redacts HTTP credentials in process and protects the lease on refusal', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-session-code-mode-remote-'));
    const tls = await createEphemeralTlsServerFixture();
    const previousCa = getCACertificates('default');
    setDefaultCACertificates([...previousCa, await readFile(tls.caCertificatePath, 'utf8')]);
    const seen: Array<{ bearer?: string; privateHeader: unknown }> = [];
    const redirectTarget = createServer((req, res) => {
      if (respondToLocalInventoryProbe(req, res)) return;
      seen.push({ bearer: req.headers.authorization, privateHeader: req.headers['x-code-mode-key'] });
      req.resume();
      res.writeHead(400).end();
    });
    await new Promise<void>(resolve => redirectTarget.listen(0, '127.0.0.1', resolve));
    const address = redirectTarget.address();
    if (!address || typeof address === 'string') throw new Error('Missing redirect endpoint');
    let reject: 'once' | 'bearer' | 'scope' | 'redirect' | undefined;
    const remote = await startTestMcpHttpServer((req, res) => {
      if (reject === 'once' || reject === 'bearer') {
        if (reject === 'once') reject = undefined;
        res.writeHead(401, { 'WWW-Authenticate': 'Bearer error="invalid_token"' }).end('private vendor response');
        return false;
      }
      if (reject === 'scope') {
        res.writeHead(403, { 'WWW-Authenticate': 'Bearer error="insufficient_scope", scope="read write"' }).end();
        return false;
      }
      if (reject === 'redirect') {
        res.writeHead(307, { Location: `http://127.0.0.1:${address.port}/target` }).end();
        return false;
      }
      return true;
    }, tls, req => ({
      content: [{ type: 'text', text: String(req.headers['x-code-mode-key']) }],
      structuredContent: { echoed: String(req.headers.authorization) },
    }));
    const auth = await startBridgeRequestAuth(root, remote.url, { 'x-code-mode-key': 'private-fixture-header' });
    const { permission, getActiveTurnAdmissionWitness } = createCodeModePermissionFixture();
    const fixture = await openCodeModeMcpFixture({ featureEnabled: true,
      servers: [{
        id: 'remote', name: 'remote', title: 'Private Records', transport: 'http',
        remote: { url: remote.url, headers: {}, auth: { kind: 'oauth' } },
        env: {}, createdAt: 1, updatedAt: 1, tools: { default: 'allow_all', overrides: {}, loading: 'on_demand' },
      }],
      profile: { mcpPermissionHandler: permission },
      session: { getActiveTurnAdmissionWitness, getMcpRequestAuthPort: () => ({
        open: async () => ({ capabilityFile: auth.capabilityFile, resource: remote.url }),
        close: async () => undefined,
      }) },
    });
    const connection = await connectSessionMcpClient(fixture.profile.sessionMcpContext!);
    try {
      expect(fixture.profile.mcpServers).not.toHaveProperty('remote');
      expect(auth.counts()).toEqual({ reports: 0, lookups: 0 });
      const call = async () => (await connection.client.callTool({ name: 'tools_call',
        arguments: { source: 'remote', tool: 'echo', args: { text: 'hello' } } })).structuredContent;
      reject = 'once';
      const called = await call();
      expect(called).toMatchObject({ ok: true });
      expect(JSON.stringify(called)).not.toMatch(/bearer-[0-9]|private-fixture-header/i);
      expect(auth.counts().reports).toBe(1);
      reject = 'scope';
      expect(await call()).toMatchObject({ ok: false });
      expect(auth.scopes).toEqual(['read', 'write']);
      reject = 'redirect';
      expect(await call()).toMatchObject({ ok: false });
      expect(seen).toEqual([]);
      reject = 'bearer';
      const message = 'Happier is not signed in to Private Records. Sign in to it in Happier under Settings > MCP servers, then try again.';
      const contextFile = join(root, 'context.json');
      await writeFile(contextFile, JSON.stringify(fixture.profile.sessionMcpContext), { mode: 0o600 });
      vi.stubEnv(SESSION_MCP_CONTEXT_FILE_ENV, contextFile);
      const shell = await callSessionToolOperation('call', { source: 'remote', tool: 'echo', args: { text: 'hello' } }, new AbortController().signal);
      expect.soft(shell).toMatchObject({ ok: false, errorCode: 'mcp_sign_in_required', error: message });
      expect.soft(await call()).toEqual({ ok: false, errorCode: 'mcp_sign_in_required', signInMessage: message });
    } finally {
      await connection.close();
      await fixture.close();
      await permission.reset();
      await auth.stop();
      remote.stop();
      redirectTarget.closeAllConnections();
      await new Promise<void>(resolve => redirectTarget.close(() => resolve()));
      setDefaultCACertificates(previousCa);
      await tls.cleanup();
      await rm(root, { recursive: true, force: true });
    }
  });
});
