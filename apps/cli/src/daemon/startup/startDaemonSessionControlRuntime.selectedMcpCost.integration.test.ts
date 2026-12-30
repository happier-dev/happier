// First: it replaces the daemon control client before anything loads it.
import { codeModeStdioServer, createCodeModePermissionFixture, openCodeModeMcpFixture } from '@/mcp/runtime/codeModeMcp.testkit';
import { createAttachedManagedRunFixture } from './startDaemonSessionControlRuntime.accountManagedRun.testkit';
import axios from 'axios';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startTestMcpHttpServer } from '@/mcp/bridges/remoteMcpBridge.testkit';
import { callSessionMcpTool } from '@/cli/commands/toolsSessionMcp';
import { connectSessionMcpClient } from '@/mcp/runtime/sessionMcpLocalClient';
import { AgentRuntimeDaemonServiceResponseV1Schema } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { expect, it, vi } from 'vitest';
import { acquireRequesterAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentnessObservation';
import { MCP_SERVER_CATALOG_ACCOUNT_KEY_V1, MCP_SERVER_CATALOG_ROWS_ROUTE_V1, McpServerCatalogV1Schema } from '@happier-dev/protocol/mcp/servers/serverRowsV1';

it('prepares the selected requester MCP relay once per launch and defers On-demand registration in the runner', async () => {
  const features = FeaturesResponseSchema.parse({ features: { sessions: { enabled: true,
    codeMode: { enabled: true } } }, capabilities: {} });
  let revision = 1;
  const fixture = await createAttachedManagedRunFixture({
    issuedRequester: true,
    requesterChanges: after => ({
      changes: revision === 2 && after < 1
        ? [{ cursor: 1, kind: 'account', entityId: MCP_SERVER_CATALOG_ACCOUNT_KEY_V1, changedAt: 2 }]
        : [],
      nextCursor: revision - 1,
    }),
    browserStartup: {
      resolveServerFeaturesSnapshot: () => ({ status: 'ready', provenance: 'authenticated', features }),
      getApiMachineForSessions: () => null,
    },
  });
  let releaseObservation: (() => Promise<void>) | undefined;
  try {
    // The test transport builds the runner principal that it passes to dispatch.
    // Publish the corresponding custody on the tracked Session as its registrar does.
    const { pid, processStartTimeMs, processCommandHash } = fixture.context.runner;
    fixture.tracked.runnerProcessIdentity = { pid, processStartTimeMs, processCommandHash };
    fixture.tracked.runnerAgentSourceCustodyV1 = fixture.context.retainedAgent.sourceCustody;
    const requester = fixture.requester;
    const home = vi.mocked(axios.get);
    const readHome = home.getMockImplementation();
    if (!requester || !readHome) throw new Error('Expected the issued requester and Home transport');
    const selected = 'tool_catalog_0';
    const makeCatalog = (revision: number, policy: 'allow_all' | 'ask', loading: 'every_turn' | 'on_demand') =>
      McpServerCatalogV1Schema.parse({ v: 1,
      bindings: [{ id: 'selected', serverId: selected, enabled: true, target: { t: 'allMachines' }, createdAt: 1, updatedAt: 1 }],
      servers: Array.from({ length: 50 }, (_, index) => ({
        id: `tool_catalog_${index}`, name: `tool_catalog_${index}`, transport: 'http',
        remote: { url: 'https://tools.example.test/mcp', headers: {} }, env: {},
        tools: { default: policy, overrides: {}, loading }, createdAt: 1, updatedAt: revision,
      })),
    });
    let catalog = makeCatalog(revision, 'allow_all', 'every_turn');
    const catalogReaders: string[] = [];
    home.mockImplementation(async (url: string, config) => {
      const { pathname } = new URL(url);
      if (pathname !== MCP_SERVER_CATALOG_ROWS_ROUTE_V1) return await readHome(url, config);
      catalogReaders.push(String(config?.headers?.Authorization ?? ''));
      return { status: 200, data: { status: 'present', revision, content: { t: 'plain', v: catalog } } };
    });
    const observation = acquireRequesterAccountEncryptionCurrentness({
      accountId: requester.bootstrap.attribution.accountId, token: requester.bootstrap.credentials.token,
      serverBaseUrl: requester.bootstrap.serverHttpBaseUrl,
    });
    const unsubscribe = observation.subscribeSessionInventory(() => {});
    releaseObservation = async () => { unsubscribe(); await observation.dispose(); };
    await vi.waitFor(() => expect(observation.captureLaunchCatalogRead('mcp')).toBeDefined());
    const checkCustody = vi.spyOn(fixture.context, 'isCurrent');
    const prepare = async () => AgentRuntimeDaemonServiceResponseV1Schema.parse(await fixture.dispatch({
      kind: 'admitted_facts.read', demand: { kind: 'selected_mcp' },
    }));
    const first = await prepare();
    expect(first, JSON.stringify(first)).toMatchObject({ ok: true, result: { kind: 'admitted_facts', facts: {
      kind: 'selected_mcp', mcpServers: { [selected]: expect.any(Object) },
      mcpToolApprovalSettings: { [selected]: { policy: { default: 'allow_all', loading: 'every_turn' } } },
    } } });
    if (!first.ok || first.result.kind !== 'admitted_facts' || first.result.facts.kind !== 'selected_mcp') {
      throw new Error('Expected selected MCP facts from the daemon for the Always control');
    }
    expect(Object.keys(first.result.facts.mcpServers)).toEqual([selected]);
    expect(checkCustody).toHaveBeenCalledTimes(2);
    expect(catalogReaders).toEqual([`Bearer ${requester.bootstrap.credentials.token}`]);
    checkCustody.mockClear();

    const warm = await prepare();
    expect(warm).toMatchObject({ ok: true, result: { facts: {
      mcpToolApprovalSettings: { [selected]: { policy: { default: 'allow_all', loading: 'every_turn' } } },
    } } });
    expect.soft(catalogReaders, 'catalog GETs through the unchanged warm launch').toHaveLength(1);
    checkCustody.mockClear();

    revision = 2;
    catalog = makeCatalog(revision, 'ask', 'on_demand');
    await fixture.hintRequesterAccountChange(1);
    await vi.waitFor(() => expect(requester.bootstrap.readLaunchCatalogRevisions?.().mcp).toBeUndefined());
    await vi.waitFor(() => expect(observation.captureLaunchCatalogRead('mcp')).toBeDefined());
    const next = await prepare();
    expect(next, JSON.stringify(next)).toMatchObject({ ok: true, result: { facts: {
      mcpServers: { [selected]: expect.any(Object) },
      mcpToolApprovalSettings: { [selected]: { policy: { default: 'ask', loading: 'on_demand' } } },
    } } });
    expect(checkCustody).toHaveBeenCalledTimes(2);
    expect.soft(catalogReaders, 'catalog GETs after the Home change').toEqual(Array(2).fill(`Bearer ${requester.bootstrap.credentials.token}`));
    if (!next.ok || next.result.kind !== 'admitted_facts' || next.result.facts.kind !== 'selected_mcp') {
      throw new Error('Expected selected MCP facts from the daemon for the On-demand selection');
    }
    expect(Object.keys(next.result.facts.mcpServers)).toEqual([selected]);

    const assertRunnerStartup = async (
      facts: typeof next.result.facts,
      expectedRelays: string[],
      delivery?: Parameters<typeof openCodeModeMcpFixture>[0]['profile'],
    ) => {
      const runner = await openCodeModeMcpFixture({ servers: [],
        // The daemon enabled Code Mode before the runner had a local snapshot.
        session: { getServerFeaturesSnapshot: () => undefined },
        profile: { admittedManagedMcp: facts, accountCredentials: null, includeHappierMcpServer: false, ...delivery },
      });
      try {
        expect(Object.keys(runner.profile.mcpServers), 'native MCP registrations at runner startup').toEqual(expectedRelays);
        return runner.profile.codeMode;
      } finally {
        await runner.close();
      }
    };
    await assertRunnerStartup(first.result.facts, [selected]);
    expect(await assertRunnerStartup(next.result.facts, [])).toMatchObject({ bootstrap: true, onDemandServers: [selected] });
    expect(await assertRunnerStartup(next.result.facts, [], { unlistedTools: 'deny' }))
      .toEqual({ bootstrap: false, scriptRunner: false });
    expect(await assertRunnerStartup(next.result.facts, [selected], { localTransport: undefined }))
      .toEqual({ bootstrap: false, scriptRunner: false });
    expect(await assertRunnerStartup(next.result.facts, [selected], {
      sessionMetadata: { mcpSelectionV1: { happierToolsEnabled: false } },
    })).toEqual({ bootstrap: false, scriptRunner: false });
    expect(await assertRunnerStartup(next.result.facts, [], { localTransport: undefined, unlistedTools: 'deny' }))
      .toEqual({ bootstrap: false, scriptRunner: false });
    expect(first.result.facts).toMatchObject({ onDemandServers: {} });
    expect(next.result.facts).toMatchObject({ onDemandServers: { [selected]: selected } });
  } finally {
    try { await fixture.spawnResourceCleanupByKey.get(fixture.tracked.trackingKey)?.(); }
    finally {
      try { await releaseObservation?.(); }
      finally { await fixture.cleanup(); }
    }
  }
});

it.runIf(process.platform === 'linux')('searches the tools a requester chose without starting their server, and starts it once for the first use', { timeout: 60_000 }, async () => {
  vi.stubEnv('HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT', '1');
  const root = await mkdtemp(join(tmpdir(), 'happier-requester-search-'));
  const [spawn, calls] = [join(root, 'spawns'), join(root, 'calls')];
  const remote = await startTestMcpHttpServer((_req, res) => {
    res.writeHead(401, { 'WWW-Authenticate': 'Bearer error="invalid_token"' }).end('private vendor response');
    return false;
  });
  const features = FeaturesResponseSchema.parse({ features: { sessions: { enabled: true, codeMode: { enabled: true } } }, capabilities: {} });
  const fixture = await createAttachedManagedRunFixture({ issuedRequester: true, browserStartup: {
    resolveServerFeaturesSnapshot: () => ({ status: 'ready', provenance: 'authenticated', features }), getApiMachineForSessions: () => null } });
  const { permission, getActiveTurnAdmissionWitness } = createCodeModePermissionFixture();
  try {
    fixture.tracked.runnerProcessIdentity = fixture.context.runner;
    fixture.tracked.runnerAgentSourceCustodyV1 = fixture.context.retainedAgent.sourceCustody;
    const turn = getActiveTurnAdmissionWitness()!;
    Object.assign(fixture.tracked, { agentRuntimeDaemonServiceAdmittedTurnId: turn.turnId, agentRuntimeDaemonServiceAdmittedInputId: turn.inputId,
      agentRuntimeDaemonServiceAdmittedUserMessageSeq: turn.userMessageSeq,
      agentRuntimeDaemonServiceAdmittedUserMessageSeqs: [...turn.userMessageSeqs] } satisfies Partial<typeof fixture.tracked>);
    const catalog = McpServerCatalogV1Schema.parse({ v: 1,
      bindings: ['records', 'remote'].map(id => ({ id, serverId: id, enabled: true, target: { t: 'allMachines' }, createdAt: 1, updatedAt: 1 })),
      servers: [{ ...codeModeStdioServer('records', ['count', 'hidden', { name: 'app_only', _meta: { ui: { visibility: ['app'] } } }], { spawn, calls }),
        tools: { default: 'allow_all', overrides: { hidden: 'off' }, loading: 'on_demand' },
        toolsSnapshot: { checkedAt: 1, machineId: 'fixture-machine', tools: [
          { name: 'count', description: 'Counts the rows of a datastore collection.', tokens: 100, visibility: ['model', 'app'] },
          { name: 'hidden', tokens: 100, visibility: ['model', 'app'] },
          { name: 'app_only', tokens: 100, visibility: ['app'] },
        ] } }, {
          id: 'remote', name: 'remote', title: 'Private Records', transport: 'http', remote: { url: remote.url, headers: {} },
          env: {}, createdAt: 1, updatedAt: 1, tools: { default: 'allow_all', overrides: {}, loading: 'on_demand' },
          toolsSnapshot: { checkedAt: 1, machineId: 'fixture-machine', tools: [{ name: 'echo', tokens: 100, visibility: ['model', 'app'] }] },
        }] });
    const home = vi.mocked(axios.get);
    const readHome = home.getMockImplementation()!;
    home.mockImplementation(async (url: string, config) => new URL(url).pathname === MCP_SERVER_CATALOG_ROWS_ROUTE_V1
      ? { status: 200, data: { status: 'present', revision: 1, content: { t: 'plain', v: catalog } } } : await readHome(url, config));
    const prepared = AgentRuntimeDaemonServiceResponseV1Schema.parse(await fixture.dispatch({
      kind: 'admitted_facts.read', demand: { kind: 'selected_mcp' } }));
    if (!prepared.ok || prepared.result.kind !== 'admitted_facts' || prepared.result.facts.kind !== 'selected_mcp') {
      throw new Error(JSON.stringify(prepared));
    }
    const runner = await openCodeModeMcpFixture({ servers: [], session: { getServerFeaturesSnapshot: () => undefined, getActiveTurnAdmissionWitness },
      profile: { admittedManagedMcp: prepared.result.facts, accountCredentials: null, includeHappierMcpServer: false,
        mcpPermissionHandler: permission } });
    const connection = await connectSessionMcpClient(runner.profile.sessionMcpContext!);
    const use = async (name: string, args: Record<string, unknown>) => {
      return (await connection.client.callTool({ name, arguments: args })).structuredContent;
    };
    const call = (toolName: string) => callSessionMcpTool({ source: 'records', toolName, args: {}, sessionContext: runner.profile.sessionMcpContext! });
    try {
      for (const _ of [1, 2]) {
        const found = await use('tools_search', { query: 'datastore collection' }) as { tools: { source: string; tool: string }[] };
        expect(found.tools.filter(({ source }) => source === 'records')).toMatchObject([{ tool: 'count' }]);
      }
      await expect(access(spawn), 'server starts for a search').rejects.toMatchObject({ code: 'ENOENT' });

      expect(await use('tools_describe', { source: 'records', tool: 'count' })).toMatchObject({ inputSchema: { required: ['namespace', 'key'] } });
      for (const count of ['1', '2']) {
        expect(await call('count')).toMatchObject({ ok: true, result: { content: [{ text: count }] } });
      }
      expect(await call('hidden')).toMatchObject({ ok: false });
      expect(await readFile(spawn, 'utf8')).toBe('spawn\n');
      expect(await readFile(calls, 'utf8')).toBe('count\ncount\n');
      const refusal = await callSessionMcpTool({ source: 'remote', toolName: 'echo', args: { text: 'hello' },
        sessionContext: runner.profile.sessionMcpContext! });
      expect(refusal).toMatchObject({ ok: false, errorCode: 'mcp_sign_in_required',
        error: 'Happier is not signed in to Private Records. Sign in to it in Happier under Settings > MCP servers, then try again.' });
    } finally {
      await connection.close();
      await runner.close();
    }
  } finally {
    remote.stop();
    await permission.reset();
    try { await fixture.spawnResourceCleanupByKey.get(fixture.tracked.trackingKey)?.(); }
    finally { await fixture.cleanup(); await rm(root, { recursive: true, force: true }); }
  }
});
