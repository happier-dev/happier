import { afterEach, describe, expect, it, vi } from 'vitest';
import { MCP_SERVER_CATALOG_ROWS_ROUTE_V1, McpServerCatalogV1Schema,
    type McpServerCatalogV1 } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { installApprovalCommonModuleMocks } from '@/components/approvals/approvalsTestHelpers';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';

const { loadDaemonMergedProjectionInputsMock } = vi.hoisted(() => ({
    loadDaemonMergedProjectionInputsMock: vi.fn(async () => ({
        pluginProjectionV2: {
            v: 2 as const,
            installedPackagesById: {
                'com.example.demo': {
                    pluginId: 'com.example.demo',
                    displayName: 'Demo Plugin',
                    version: '1.0.0',
                    source: { kind: 'bundled' as const },
                    installState: 'installed' as const,
                    enabled: true,
                },
            },
            familiesById: {
                mcp: {
                    entriesById: {
                        'server:com.example.demo/docs': {
                            contributionKind: 'server' as const,
                            pluginId: 'com.example.demo',
                            localId: 'docs',
                            title: 'Demo Docs',
                            kind: 'static' as const,
                            transport: { kind: 'http' as const, url: 'https://docs.example.test/mcp' },
                        },
                    },
                },
            },
        },
    })),
}));

vi.mock('@/agents/backendCatalog/loadDaemonMergedProjectionInputs', () => ({
    loadDaemonMergedProjectionInputs: loadDaemonMergedProjectionInputsMock,
}));
vi.mock('@/sync/ops/actions/mcpServerAdministrationTarget', () => ({
    resolveMcpServerAdministrationMachineId: vi.fn(async () => 'machine-1'),
}));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
    machineRpcWithServerScope: vi.fn(async () => { throw new Error('unused'); }),
}));
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

installApprovalCommonModuleMocks();
installDisconnectedServerSocketBoundary(socket => {
    socket.connect = vi.fn(() => {
        socket.connected = true;
        for (const listener of socket.listeners('connect')) listener();
        return socket;
    });
});
await loadSyncSingletonForTests();

const { resetMcpServerCatalogEngineForTests } = await import('@/sync/engine/settings/mcpServerCatalogEngine');
const { resetMcpServerCatalogSnapshotsForTests } = await import('@/sync/store/settings/mcpServerCatalogSnapshot');

let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | null = null;
afterEach(async () => {
    loadDaemonMergedProjectionInputsMock.mockClear();
    resetMcpServerCatalogEngineForTests();
    resetMcpServerCatalogSnapshotsForTests();
    await connection?.dispose();
    connection = null;
});

describe('UI MCP Action & API cost contracts (CM2-S3, CM2-S4)', () => {
    it('memoizes admittedCatalog and pluginItems per UI Action invocation (GET 2->1, Daemon projection 2->1)', async () => {
        const accountId = 'mcp-ui-cost-account';
        let catalogGets = 0;
        let catalogPosts = 0;
        let revision = 3;
        let currentCatalog: McpServerCatalogV1 = { v: 1, servers: [], bindings: [] };

        connection = await restoreServerAccountForTest({
            serverUrl: 'https://mcp-ui-cost.test',
            serverIdentityId: 'srv_mcp_ui_cost',
            accountId,
            credentials: { token: createAccountTokenForTests(accountId, { currentAccount: true }) },
            configureSocket: configureConnectedServerSocketBoundary,
            request: async (rawUrl, init) => {
                const path = new URL(String(rawUrl)).pathname;
                if (path === '/health') return Response.json({});
                if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
                if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
                if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture({ settingsVersion: 7 }));
                if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 7 });
                if (path === MCP_SERVER_CATALOG_ROWS_ROUTE_V1) {
                    if (init?.method === 'POST') {
                        catalogPosts += 1;
                        const body = JSON.parse(String(init.body)) as { content: { t: 'plain'; v: McpServerCatalogV1 } };
                        currentCatalog = body.content.v;
                        revision += 1;
                        return Response.json({ status: 'updated', revision, cursor: revision });
                    }
                    catalogGets += 1;
                    return Response.json({ status: 'present', revision, content: { t: 'plain', v: currentCatalog } });
                }
                return Response.json({ error: 'not_found' }, { status: 404 });
            },
        });

        const { captureLazyActionAccountContext } = await import('./actionAccountContext');
        const { createUiMcpServerActionExecuteV1 } = await import('./mcpServerActionDeps');
        const account = await captureLazyActionAccountContext(connection.home.id);
        try {
            const result = await createUiMcpServerActionExecuteV1(account)({
                actionId: 'mcp.rules.set',
                input: {
                    items: [{ serverId: 'plugin:com.example.demo/docs' }],
                    change: { kind: 'write', write: { place: { t: 'allMachines' }, state: 'on' } },
                },
                context: { serverId: connection.home.id, surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } },
            });
            expect(result).toMatchObject({ ok: true, result: { ok: true, revision: 4 } });
            expect(catalogPosts).toBe(1);
            // Memoized per invocation: 1 GET /v1/account/entity-rows/mcp (was 2) and 1 Daemon projection load (was 2).
            expect(catalogGets).toBe(1);
            expect(loadDaemonMergedProjectionInputsMock).toHaveBeenCalledTimes(1);
        } finally {
            account.dispose();
        }
    });

    it('drops redundant pre-seal and post-ACK McpServerCatalogV1Schema.parse calls in writeMcpServerCatalogInContext (3->1)', async () => {
        const accountId = 'mcp-ui-parse-account';
        const catalog: McpServerCatalogV1 = {
            v: 1,
            servers: [{
                id: 'srv-1',
                name: 'srv_1',
                transport: 'stdio',
                stdio: { command: 'echo', args: [] },
                env: {},
                createdAt: 1,
                updatedAt: 1,
            }],
            bindings: [],
        };

        connection = await restoreServerAccountForTest({
            serverUrl: 'https://mcp-ui-parse.test',
            serverIdentityId: 'srv_mcp_ui_parse',
            accountId,
            credentials: { token: createAccountTokenForTests(accountId, { currentAccount: true }) },
            configureSocket: configureConnectedServerSocketBoundary,
            request: async (rawUrl, init) => {
                const path = new URL(String(rawUrl)).pathname;
                if (path === '/health') return Response.json({});
                if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
                if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
                if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture({ settingsVersion: 7 }));
                if (path === MCP_SERVER_CATALOG_ROWS_ROUTE_V1 && init?.method === 'POST') {
                    return Response.json({ status: 'updated', revision: 5, cursor: 5 });
                }
                return Response.json({ error: 'not_found' }, { status: 404 });
            },
        });

        const { captureLazyActionAccountContext } = await import('./actionAccountContext');
        const { writeMcpServerCatalogInContext } = await import('@/sync/api/account/apiMcpServerCatalog');
        const account = await captureLazyActionAccountContext(connection.home.id);
        const parseSpy = vi.spyOn(McpServerCatalogV1Schema, 'parse');
        try {
            const res = await writeMcpServerCatalogInContext(account, { catalog, expectedRevision: 4 });
            expect(res).toMatchObject({ status: 'updated', revision: 5 });
            // Only sealMcpServerCatalogContentV1 parses the catalog (1 time, down from 3).
            expect(parseSpy).toHaveBeenCalledTimes(1);
            // Verify scope still registered cleanly.
            expect(resolveServerProfileScopeIdForIdentifier(connection.home.id)).toBeTruthy();
        } finally {
            parseSpy.mockRestore();
            account.dispose();
        }
    });
});
