import { createAttachedManagedRunFixture } from './startDaemonSessionControlRuntime.accountManagedRun.testkit';
import { readFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { MCP_SERVER_CATALOG_ROWS_ROUTE_V1, McpServerCatalogV1Schema } from '@happier-dev/protocol/mcp/servers/serverRowsV1';

const notices = vi.hoisted(() => [] as unknown[]);
// The Session host's local socket is the process boundary; capture what the person is shown.
vi.mock('@/session/transport/rpc/localSessionRpcChannel', async importOriginal => ({
  ...await importOriginal<typeof import('@/session/transport/rpc/localSessionRpcChannel')>(),
  publishLocalSessionCapabilityNotice: async (input: { notice: unknown }) => { notices.push(input.notice); },
}));
afterEach(() => { vi.unstubAllEnvs(); notices.length = 0; });

const MACHINE_ONLY = 'HAPPIER_TEST_MACHINE_ONLY';
const MACHINE_VALUE = 'synthetic-machine-value';
// A server that records the environment it was really started with, then answers MCP.
const CHILD = `const fs = require('node:fs');
fs.writeFileSync(process.argv[2], JSON.stringify(process.env));
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  const result = method === 'initialize' ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'child', version: '1' } } : { tools: [] };
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
});`;

it.each([
  { requester: 'the Machine custodian', requesterAccountId: 'account', custodian: true },
  // The guest case needs a requester Home identity in the shared testkit's custody (follow-up packet).
])('gives an MCP definition of $requester only the Machine environment that person may read', async ({ requesterAccountId, custodian }) => {
  vi.stubEnv(MACHINE_ONLY, MACHINE_VALUE);
  vi.stubEnv('HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT', '1');
  const directory = await mkdtemp(join(tmpdir(), 'happier-requester-mcp-env-'));
  const requests: { url: string; headers: Record<string, unknown> }[] = [];
  const remote = createServer((request, response) => {
    requests.push({ url: request.url ?? '', headers: { ...request.headers } });
    response.writeHead(400).end();
  });
  await new Promise<void>(resolve => remote.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(remote.address() as AddressInfo).port}`;
  const childPath = join(directory, 'child.cjs');
  await writeFile(childPath, CHILD);
  const reference = { t: 'literal' as const, v: `\${${MACHINE_ONLY}}` };
  const own = { t: 'literal' as const, v: 'requester-own-value' };
  const stdio = (id: string, env: Record<string, unknown>) => ({ id, name: id, transport: 'stdio', env,
    stdio: { command: process.execPath, args: [childPath, join(directory, `${id}.json`)] }, createdAt: 1, updatedAt: 1 });
  const http = (id: string, value: Record<string, unknown>) => ({ id, name: id, transport: 'http', env: {},
    remote: { url: `${origin}/${id}`, headers: {}, ...value }, createdAt: 1, updatedAt: 1 });
  const servers = [stdio('child_own', { OWN: own }), stdio('child_ref', { COPIED: reference }),
    http('remote_own', { headers: { 'X-Own': own } }), http('remote_header', { headers: { 'X-Copied': reference } }),
    http('remote_url', { urlTemplate: { t: 'template', template: `${origin}/remote_url/{key}`, vars: { key: reference } } })];
  const catalog = McpServerCatalogV1Schema.parse({ v: 1, servers, bindings: servers.map(server => ({ id: `binding_${server.id}`,
    serverId: server.id, enabled: true, target: { t: 'allMachines' }, createdAt: 1, updatedAt: 1 })) });
  // The Machine's current execution origin is the one its requester was admitted on.
  let admitted: Awaited<ReturnType<typeof createAttachedManagedRunFixture>>['requester'] = null;
  const fixture = await createAttachedManagedRunFixture({ issuedRequester: true, requesterAccountId,
    requesterSettings: { mcpServersStrictMode: false }, browserStartup: {
      // The Machine owner turned Agent isolation off: requesters' work runs in this daemon.
      agentIsolation: { read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) },
      resolveCurrentMachineExecutionOriginContext: async () => admitted ? { machineId: admitted.bootstrap.attribution.machineId,
        serverIdentityId: admitted.bootstrap.homeServerIdentityId! } : null,
    } });
  admitted = fixture.requester;
  // This runner is the Session's admitted runner process, as the daemon recorded it.
  fixture.tracked.runnerAgentSourceCustodyV1 = fixture.context.retainedAgent.sourceCustody;
  fixture.tracked.runnerProcessIdentity = fixture.context.runner;
  try {
    expect(fixture.requester?.bootstrap.allowNativeAccountCredentials).toBe(custodian);
    const home = vi.mocked(axios.get);
    const readHome = home.getMockImplementation()!;
    const attribution = fixture.requester!.bootstrap.attribution;
    home.mockImplementation(async (url: string, config) => {
      const path = new URL(url).pathname;
      if (path === MCP_SERVER_CATALOG_ROWS_ROUTE_V1) return { status: 200, data: { status: 'present', revision: 1, content: { t: 'plain', v: catalog } } };
      // Home's published Machine row: the account custodian lends it to this requester with Use.
      if (path === `/v1/machines/${attribution.machineId}`) return { status: 200, data: { machine: { id: attribution.machineId,
        installationId: attribution.installationId, metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0,
        storageMode: 'plain', kind: 'persistent', keyBasis: { dataEncryptionKey: null, metadataVersion: 0, daemonStateVersion: 0 },
        access: { custodian: { accountId: 'account', displayName: 'Owner' }, role: custodian ? 'manage' : 'use',
          resourceMode: 'plain', accessState: 'ready' } } } };
      return await readHome(url, config);
    });
    // Control: this runner already holds the admitted requester and Home binding.
    expect(await fixture.dispatch({ kind: 'admitted_facts.read', demand: { kind: 'session_home' } }))
      .toMatchObject({ ok: true, result: { kind: 'admitted_facts' } });
    const prepared = await fixture.dispatch({ kind: 'admitted_facts.read', demand: { kind: 'selected_mcp' } });
    if (!prepared.ok || prepared.result.kind !== 'admitted_facts' || prepared.result.facts.kind !== 'selected_mcp') {
      throw new Error(JSON.stringify(prepared));
    }
    const relays = prepared.result.facts.mcpServers;
    const open = async (id: string) => {
      const relay = relays[id];
      if (!relay) return false;
      const client = new Client({ name: 'requester-agent', version: '1' });
      try {
        await client.connect(new StdioClientTransport({ command: relay.command, args: [...(relay.args ?? [])], env: relay.env }));
        await client.listTools();
      } catch { /* The loopback remote refuses every request after recording it. */ } finally { await client.close(); }
      return true;
    };
    const childEnvironment = async (id: string) => JSON.parse(await readFile(join(directory, `${id}.json`), 'utf8')) as Record<string, string>;

    // The requester's own values always arrive, and the command still resolves and starts.
    expect(await open('child_own')).toBe(true);
    const started = await childEnvironment('child_own');
    expect(started).toMatchObject({ OWN: own.v, PATH: expect.any(String) });
    expect(started[MACHINE_ONLY]).toBe(custodian ? MACHINE_VALUE : undefined);
    expect(await open('remote_own')).toBe(true);
    expect(requests.find(request => request.url.startsWith('/remote_own'))?.headers['x-own']).toBe(own.v);

    const opened = await Promise.all(['child_ref', 'remote_header', 'remote_url'].map(open));
    if (custodian) {
      expect(opened).toEqual([true, true, true]);
      expect((await childEnvironment('child_ref')).COPIED).toBe(MACHINE_VALUE);
      expect(requests.find(request => request.url.startsWith('/remote_header'))?.headers['x-copied']).toBe(MACHINE_VALUE);
      expect(requests.some(request => request.url.startsWith(`/remote_url/${MACHINE_VALUE}`))).toBe(true);
      expect(notices).toEqual([]);
    } else {
      // Left out with a notice that names the server and the field, never started with an empty value.
      expect(opened).toEqual([false, false, false]);
      expect(notices).toEqual([expect.objectContaining({ items: expect.arrayContaining([
        expect.objectContaining({ itemId: 'child_ref', code: 'missing_value_ref', detail: 'env:COPIED' }),
        expect.objectContaining({ itemId: 'remote_header', code: 'missing_value_ref', detail: 'header:X-Copied' }),
        expect.objectContaining({ itemId: 'remote_url', code: 'missing_value_ref', detail: 'url' }),
      ]) })]);
      expect(JSON.stringify([prepared, requests, notices, started])).not.toContain(MACHINE_VALUE);
    }
  } finally {
    try { await fixture.spawnResourceCleanupByKey.get(fixture.tracked.trackingKey)?.(); }
    finally {
      await fixture.cleanup();
      await new Promise(resolve => remote.close(resolve));
      await rm(directory, { recursive: true, force: true });
    }
  }
});
