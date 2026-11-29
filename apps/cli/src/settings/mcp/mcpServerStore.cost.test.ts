import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { MCP_SERVER_CATALOG_ROWS_ROUTE_V1, type McpServerCatalogV1 } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { getActiveAccountSettingsSnapshot, resetActiveAccountSettingsSnapshotForTests,
  setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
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
