import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { MCP_SERVER_CATALOG_ROWS_ROUTE_V1, type McpServerCatalogV1 } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { getActiveAccountSettingsSnapshot, resetActiveAccountSettingsSnapshotForTests,
  setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { createAccountEncryptionCurrentnessObservation } from '@happier-dev/sync-client';
import { registerConnectedAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentnessObservation';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { PluginMcpServerContributionV1Schema } from '@happier-dev/protocol/plugins/contributions/mcp';
import { mcpPluginItemIdV1 } from '@happier-dev/protocol/mcp/servers/settingsV1';
import { seedPluginMcpServerDefaults } from '@/mcp/runtime/seedPluginMcpServerDefaults';
import { createCliMcpServerStore, createCliMcpServerStoreForOperation } from './mcpServerStore';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); resetActiveAccountSettingsSnapshotForTests(); });

function seedAccount(raw: Readonly<Record<string, unknown>> = { mcpServersStrictMode: true }) {
  const credentials = {
    token: `e30.${Buffer.from(JSON.stringify({ sub: 'mcp-cost-account' })).toString('base64url')}.signature`,
    encryption: null,
  };
  setActiveAccountSettingsSnapshot({
    source: 'network',
    settings: accountSettingsParse(raw),
    rawSettings: raw,
    settingsVersion: 7,
    loadedAtMs: 1,
    settingsSecretsReadKeys: [],
    scopeKey: resolveAccountSettingsScopeKey(credentials),
  });
  return credentials;
}

function makeCatalog(revision: number, title?: string): McpServerCatalogV1 {
  return {
    v: 1,
    servers: [{
      id: 'server-1',
      name: 'server_1',
      ...(title ? { title } : {}),
      transport: 'stdio',
      stdio: { command: 'echo', args: [`rev-${revision}`] },
      env: {},
      createdAt: 1,
      updatedAt: revision,
    }],
    bindings: [],
  };
}

describe('CLI mcpServerStore cost contracts (CM2-S6)', () => {
  it('writes defaults for a candidate declaration before it enters the installed catalog', async () => {
    const credentials = seedAccount();
    const pluginId = 'acme.unpublished.defaults';
    const serverId = mcpPluginItemIdV1({ pluginId, localId: 'tools' });
    vi.spyOn(axios, 'get').mockImplementation(async input => {
      const path = new URL(String(input)).pathname;
      if (path === '/v1/account/encryption/currentness') {
        return { status: 200, data: { mode: 'plain', version: 1, settingsVersion: 7,
          signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      }
      if (path === MCP_SERVER_CATALOG_ROWS_ROUTE_V1) {
        return { status: 200, data: { status: 'present', revision: 3, content: { t: 'plain', v: makeCatalog(3) } } };
      }
      throw new Error(`Unexpected GET: ${path}`);
    });
    vi.spyOn(axios, 'post').mockImplementation(async (_input, body: unknown) => {
      expect(body).toMatchObject({ expectedRevision: 3, content: { t: 'plain', v: {
        bindings: [{ serverId, enabled: true }],
      } } });
      return { status: 200, data: { status: 'updated', revision: 4, cursor: 4 } };
    });

    await seedPluginMcpServerDefaults({
      store: createCliMcpServerStore({ credentials }),
      declarations: [{
        pluginId,
        provenance: 'external',
        source: { kind: 'path' },
        definition: PluginMcpServerContributionV1Schema.parse({ id: 'tools', title: 'Tools', kind: 'dynamic' }),
      }],
    });
    expect(getActiveAccountSettingsSnapshot()?.mcpServerCatalog).toMatchObject({
      revision: 4,
      catalog: { bindings: [{ serverId, enabled: true }] },
    });
  });

  it('uses connected currentness for the legacy source read and checks fresh authority before initializing the catalog', async () => {
    const serverBaseUrl = 'https://mcp-catalog-source.test';
    const accountId = 'mcp-cost-account';
    await runWithServerHttpBaseUrl(serverBaseUrl, async () => {
      const credentials = seedAccount();
      const currentness = { mode: 'plain', version: 1, settingsVersion: 7,
        signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } as const;
      const held = createAccountEncryptionCurrentnessObservation({ accountId,
        accountE2eeCustody: () => 'absent',
        readFresh: async () => { throw new Error('The peer supplies this observation'); },
        unavailable: () => new Error('No currentness observation'),
      });
      held.connected({ refresh: false });
      held.receiveWitness(currentness);
      const release = registerConnectedAccountEncryptionCurrentness({ accountId, token: credentials.token, serverBaseUrl }, held, { pushOnly: true });
      const requests: string[] = [];
      try {
        vi.spyOn(axios, 'get').mockImplementation(async input => {
          const path = new URL(String(input)).pathname;
          requests.push(`GET ${path}`);
          if (path === '/v1/account/encryption/currentness') return { status: 200, data: currentness };
          if (path === MCP_SERVER_CATALOG_ROWS_ROUTE_V1) return { status: 200, data: { status: 'absent' } };
          if (path === '/v2/account/settings') return { status: 200,
            data: { version: 7, content: { t: 'plain', v: { mcpServersStrictMode: true } } } };
          throw new Error(`Unexpected GET: ${path}`);
        });
        vi.spyOn(axios, 'post').mockImplementation(async (input, body: unknown) => {
          const path = new URL(String(input)).pathname;
          requests.push(`POST ${path}`);
          expect(path).toBe(MCP_SERVER_CATALOG_ROWS_ROUTE_V1);
          expect(body).toMatchObject({ expectedRevision: 'absent', sourceSettingsVersion: 7,
            content: { t: 'plain', v: { v: 1, servers: [], bindings: [] } } });
          return { status: 200, data: { status: 'updated', revision: 1, cursor: 9 } };
        });
        await expect(createCliMcpServerStore({ credentials }).readCatalogForOperation())
          .resolves.toMatchObject({ status: 'ready', authority: 'active', revision: 1 });
        expect(requests).toEqual([
          `GET ${MCP_SERVER_CATALOG_ROWS_ROUTE_V1}`, 'GET /v2/account/settings',
          'GET /v1/account/encryption/currentness', `POST ${MCP_SERVER_CATALOG_ROWS_ROUTE_V1}`,
        ]);
      } finally {
        release();
        held.dispose();
      }
    });
  });

  it('skips redundant 3rd readStorageContext in readCatalogForOperation when onReadyBeforeCleanup already verified mode', async () => {
    const credentials = seedAccount();
    let currentnessGets = 0;
    let catalogGets = 0;

    vi.spyOn(axios, 'get').mockImplementation(async input => {
      const path = new URL(String(input)).pathname;
      if (path === '/v1/account/encryption/currentness') {
        currentnessGets += 1;
        return {
          status: 200,
          data: { mode: 'plain', version: 1, settingsVersion: 7, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 },
        };
      }
      if (path === MCP_SERVER_CATALOG_ROWS_ROUTE_V1) {
        catalogGets += 1;
        return { status: 200, data: { status: 'present', revision: 3, content: { t: 'plain', v: makeCatalog(3) } } };
      }
      throw new Error(`Unexpected GET: ${path}`);
    });

    const store = createCliMcpServerStore({ credentials });
    const snapshot = await store.readCatalogForOperation();
    expect(snapshot).toMatchObject({ status: 'ready', revision: 3, authority: 'active' });
    expect(catalogGets).toBe(1);
    // 2 currentness reads (initial + onReadyBeforeCleanup), not 3.
    expect(currentnessGets).toBe(2);
  });

  it('publishes acknowledged snapshot directly after mutate with 0 post-write GETs in createCliMcpServerStore', async () => {
    const credentials = seedAccount();
    let catalogGets = 0;
    let catalogPosts = 0;
    let rowCatalog = makeCatalog(4);

    vi.spyOn(axios, 'get').mockImplementation(async input => {
      const path = new URL(String(input)).pathname;
      if (path === '/v1/account/encryption/currentness') {
        return {
          status: 200,
          data: { mode: 'plain', version: 1, settingsVersion: 7, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 },
        };
      }
      if (path === MCP_SERVER_CATALOG_ROWS_ROUTE_V1) {
        catalogGets += 1;
        return { status: 200, data: { status: 'present', revision: 4, content: { t: 'plain', v: rowCatalog } } };
      }
      throw new Error(`Unexpected GET: ${path}`);
    });
    vi.spyOn(axios, 'post').mockImplementation(async (input, body: unknown) => {
      const path = new URL(String(input)).pathname;
      if (path !== MCP_SERVER_CATALOG_ROWS_ROUTE_V1) throw new Error(`Unexpected POST: ${path}`);
      catalogPosts += 1;
      const payload = body as { content: { t: 'plain'; v: McpServerCatalogV1 } };
      rowCatalog = payload.content.v;
      return { status: 200, data: { status: 'updated', revision: 5, cursor: 5 } };
    });

    const store = createCliMcpServerStore({ credentials });
    const admitted = await store.readCatalogForOperation();
    expect(admitted.status).toBe('ready');
    const getsBeforeMutate = catalogGets;

    const updatedServer = { ...makeCatalog(4).servers[0]!, title: 'Direct Publish' };
    const receipt = await store.mutate({ kind: 'server-update', entry: updatedServer }, 4, admitted);
    expect(receipt).toMatchObject({ status: 'updated', revision: 5 });
    expect(catalogPosts).toBe(1);
    // 0 post-write GET /v1/account/entity-rows/mcp (was 1).
    expect(catalogGets - getsBeforeMutate).toBe(0);
    expect(getActiveAccountSettingsSnapshot()?.mcpServerCatalog).toMatchObject({
      status: 'ready',
      revision: 5,
      authority: 'active',
      catalog: { servers: [expect.objectContaining({ id: 'server-1', title: 'Direct Publish' })] },
    });
  });

  it('publishes acknowledged snapshot directly after mutate with 0 post-write GETs in createCliMcpServerStoreForOperation', async () => {
    const credentials = seedAccount();
    let catalogGets = 0;
    const operationContext = createInvocationSavedSecretOperationContextV1({
      credentials,
      serverHttpBaseUrl: 'https://mcp-op-cost.example.test',
      snapshot: getActiveAccountSettingsSnapshot()!,
      isCurrent: async () => true,
    });

    vi.spyOn(axios, 'get').mockImplementation(async input => {
      const path = new URL(String(input)).pathname;
      if (path === '/v1/account/encryption/currentness') {
        return {
          status: 200,
          data: { mode: 'plain', version: 1, settingsVersion: 7, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 },
        };
      }
      if (path === MCP_SERVER_CATALOG_ROWS_ROUTE_V1) {
        catalogGets += 1;
        return { status: 200, data: { status: 'present', revision: 6, content: { t: 'plain', v: makeCatalog(6) } } };
      }
      throw new Error(`Unexpected GET: ${path}`);
    });
    vi.spyOn(axios, 'post').mockImplementation(async input => {
      const path = new URL(String(input)).pathname;
      if (path !== MCP_SERVER_CATALOG_ROWS_ROUTE_V1) throw new Error(`Unexpected POST: ${path}`);
      return { status: 200, data: { status: 'updated', revision: 7, cursor: 7 } };
    });

    const store = createCliMcpServerStoreForOperation({ operationContext });
    const admitted = await store.readCatalogForOperation();
    const getsBeforeMutate = catalogGets;

    const updatedServer = { ...makeCatalog(6).servers[0]!, title: 'Op Direct Publish' };
    const receipt = await store.mutate({ kind: 'server-update', entry: updatedServer }, 6, admitted);
    expect(receipt).toMatchObject({ status: 'updated', revision: 7 });
    // 0 post-write GET /v1/account/entity-rows/mcp (was 1).
    expect(catalogGets - getsBeforeMutate).toBe(0);
    expect(operationContext.readSnapshot()?.mcpServerCatalog).toMatchObject({
      status: 'ready',
      revision: 7,
      authority: 'active',
      catalog: { servers: [expect.objectContaining({ id: 'server-1', title: 'Op Direct Publish' })] },
    });
  });
});
