import { once } from 'node:events';
import { createServer } from 'node:http';
import { join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { expect, it, vi } from 'vitest';

import { encodeBase64, encryptLegacy } from '@/api/encryption';
import { reloadConfiguration } from '@/configuration';
import { addServerProfile } from '@/server/serverProfiles';
import { createAccountTokenFixture } from '@/testkit/backends/accountFixtures';
import { createSessionListResponseFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';

import { createExternalMcpServer } from './createExternalMcpServer';

async function callNamedTool(client: Client, name: string, args: Record<string, unknown>): Promise<unknown> {
  const result = await client.callTool({ name, arguments: args });
  const part = Array.isArray(result.content) ? result.content[0] : undefined;
  if (part?.type !== 'text' || typeof part.text !== 'string') throw new Error('Expected MCP JSON text content');
  expect(result.isError, part.text).toBe(false);
  return JSON.parse(part.text);
}

it('advertises and invokes standalone MCP discovery for machines and recent paths', async () => {
  const home = await createTempDir('happier-external-mcp-discovery-');
  const token = createAccountTokenFixture('discovery-account');
  const secret = new Uint8Array(32).fill(5);
  const recentPath = join(home, 'repo');
  const encryptedMetadata = (path: string, machineId: string) => encodeBase64(encryptLegacy({ path, machineId }, secret));
  const sessionRows = createSessionListResponseFixture([
    createSessionRecordFixture({
      id: 'other-machine-session', activeAt: 300,
      metadata: encryptedMetadata(join(home, 'other-repo'), 'offline'),
    }),
    createSessionRecordFixture({
      id: 'recent-session', activeAt: 200,
      metadata: encryptedMetadata(recentPath, 'online'),
    }),
    createSessionRecordFixture({
      id: 'older-session', activeAt: 100,
      metadata: encryptedMetadata(recentPath, 'online'),
    }),
  ]);
  const relay = createServer((request, response) => {
    if (request.headers.authorization !== `Bearer ${token}`) {
      response.writeHead(401).end();
      return;
    }
    const path = request.url?.split('?')[0];
    if (request.method === 'GET' && path === '/v1/machines') {
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify([
        { id: 'online', active: true },
        { id: 'offline', active: false },
        { id: 'revoked', revokedAt: 1 },
        { id: 'replaced', replacedByMachineId: 'online' },
      ]));
    } else if (request.method === 'GET' && path === '/v2/sessions') {
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(sessionRows));
    } else {
      response.writeHead(404).end();
    }
  });
  relay.listen(0, '127.0.0.1');

  try {
    await once(relay, 'listening');
    const address = relay.address();
    if (!address || typeof address === 'string') throw new Error('Expected a TCP relay address');
    vi.stubEnv('HAPPIER_ACTIONS_SETTINGS_V1', undefined);
    vi.stubEnv('HAPPIER_HOME_DIR', home);
    vi.stubEnv('HAPPIER_ACTIVE_SERVER_ID', undefined);
    vi.stubEnv('HAPPIER_SERVER_URL', undefined);
    vi.stubEnv('HAPPIER_PUBLIC_SERVER_URL', undefined);
    vi.stubEnv('HAPPIER_LOCAL_SERVER_URL', undefined);
    vi.stubEnv('HAPPIER_WEBAPP_URL', undefined);
    reloadConfiguration();
    const serverUrl = `http://127.0.0.1:${address.port}`;
    const profile = await addServerProfile({ name: 'Discovery relay', serverUrl, webappUrl: serverUrl, use: true });
    reloadConfiguration();

    const { mcp } = createExternalMcpServer({ credentials: { token, encryption: { type: 'legacy', secret } } });
    const client = new Client({ name: 'standalone-mcp-discovery', version: '1' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    try {
      await mcp.connect(serverTransport);
      await client.connect(clientTransport);
      const { tools } = await client.listTools();
      const names = tools.map(({ name }) => name);
      expect(names).toEqual(expect.arrayContaining(['machines_list', 'paths_list_recent']));
      await expect(callNamedTool(client, 'machines_list', { limit: 3 })).resolves.toMatchObject({
        items: [
          { machineId: 'online', serverId: profile.id, daemonRunning: true },
          { machineId: 'offline', serverId: profile.id, daemonRunning: false },
        ],
      });
      await expect(callNamedTool(client, 'paths_list_recent', { machineId: 'online', limit: 2 })).resolves.toEqual({
        items: [{ value: recentPath, label: recentPath, path: recentPath, machineId: 'online', sessionId: 'recent-session', activeAt: 200 }],
      });
      expect(names.filter((name) => name === 'session_open' || name === 'servers_list')).toEqual([]);
    } finally {
      await client.close();
      await mcp.close();
    }
  } finally {
    await new Promise<void>((resolve, reject) => relay.close((error) => error ? reject(error) : resolve()));
    vi.unstubAllEnvs();
    reloadConfiguration();
    await removeTempDir(home);
  }
});
