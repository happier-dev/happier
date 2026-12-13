import { createAttachedManagedRunFixture } from './startDaemonSessionControlRuntime.accountManagedRun.testkit';
import axios from 'axios';
import { expect, it, vi } from 'vitest';
import { MCP_SERVER_CATALOG_ROWS_ROUTE_V1, McpServerCatalogV1Schema } from '@happier-dev/protocol/mcp/servers/serverRowsV1';

it('prepares the selected requester MCP relay with two custody checks and one catalog read per launch', async () => {
  const fixture = await createAttachedManagedRunFixture({ issuedRequester: true });
  try {
    const requester = fixture.requester;
    const home = vi.mocked(axios.get);
    const readHome = home.getMockImplementation();
    if (!requester || !readHome) throw new Error('Expected the issued requester and Home transport');
    let revision = 1;
    const selected = 'tool_catalog_0';
    const makeCatalog = (revision: number, policy: 'allow_all' | 'ask') => McpServerCatalogV1Schema.parse({ v: 1,
      bindings: [{ id: 'selected', serverId: selected, enabled: true, target: { t: 'allMachines' }, createdAt: 1, updatedAt: 1 }],
      servers: Array.from({ length: 50 }, (_, index) => ({
        id: `tool_catalog_${index}`, name: `tool_catalog_${index}`, transport: 'http',
        remote: { url: 'https://tools.example.test/mcp', headers: {} }, env: {},
        tools: { default: policy, overrides: {} }, createdAt: 1, updatedAt: revision,
      })),
    });
    let catalog = makeCatalog(revision, 'allow_all');
    const catalogReaders: string[] = [];
    home.mockImplementation(async (url: string, config) => {
      const { pathname } = new URL(url);
      if (pathname !== MCP_SERVER_CATALOG_ROWS_ROUTE_V1) return await readHome(url, config);
      catalogReaders.push(String(config?.headers?.Authorization ?? ''));
      return { status: 200, data: { status: 'present', revision, content: { t: 'plain', v: catalog } } };
    });
    const checkCustody = vi.spyOn(fixture.context, 'isCurrent');
    const prepare = async () => await fixture.dispatch({ kind: 'admitted_facts.read', demand: { kind: 'selected_mcp' } });
    const first = await prepare();
    expect(first, JSON.stringify(first)).toMatchObject({ ok: true, result: { kind: 'admitted_facts', facts: {
      kind: 'selected_mcp', mcpToolApprovalSettings: { [selected]: { policy: { default: 'allow_all' } } },
    } } });
    expect(checkCustody).toHaveBeenCalledTimes(2);
    expect(catalogReaders).toEqual([`Bearer ${requester.bootstrap.credentials.token}`]);
    checkCustody.mockClear();

    revision = 2;
    catalog = makeCatalog(revision, 'ask');
    const next = await prepare();
    expect(next, JSON.stringify(next)).toMatchObject({ ok: true, result: { facts: {
      mcpToolApprovalSettings: { [selected]: { policy: { default: 'ask' } } },
    } } });
    expect(checkCustody).toHaveBeenCalledTimes(2);
    expect(catalogReaders).toEqual(Array(2).fill(`Bearer ${requester.bootstrap.credentials.token}`));
  } finally {
    try { await fixture.spawnResourceCleanupByKey.get(fixture.tracked.trackingKey)?.(); }
    finally { await fixture.cleanup(); }
  }
});
