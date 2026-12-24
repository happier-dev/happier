import { describe, expect, it } from 'vitest';
import { createMcpServerActionExecuteV1 } from '@happier-dev/protocol/mcp/servers/serverActionsV1';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { reachRulesToDraftsV1 } from '@happier-dev/protocol/reach/reachRulesChangeV1';
import type { ReachRulesV1 } from '@happier-dev/protocol/reach/reachRuleV1';
import { MCP_SERVER_CATALOG_ROWS_ROUTE_V1, McpServerCatalogRowMutationV1Schema,
    type McpServerCatalogV1 } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { upsertServerProfileOnly } from '@/sync/domains/server/serverRuntime';
import { setRuntimeFetch, resetRuntimeFetch } from '@/utils/system/runtimeFetch';
import { lendAccountEncryptionObservation } from '@/sync/http/accountEncryptionObservationBinding';
import { retainAccountSettingsRawSnapshot } from '@/sync/engine/settings/accountSettingsRawSnapshot';

installDisconnectedServerSocketBoundary();
const { fetchMcpServerCatalogRowV1, mutateMcpServerCatalogInContext, readMcpServerCatalogInContext } = await import('./apiMcpServerCatalog');

describe('MCP row HTTP inventory boundary', () => {
    it('reads an unsaved MCP catalog and saves its first server without reading Settings', async () => {
        const home = await upsertServerProfileOnly({ serverUrl: 'https://mcp-source-fresh.example.test', name: 'fresh' });
        const accountId = 'mcp-source-fresh';
        const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
        await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: home.id }, { token });
        const catalog: McpServerCatalogV1 = { v: 1, servers: [], bindings: [] };
        const raw = { authored: 'must survive MCP-only admission' };
        const version = 7;
        let row: unknown = { status: 'absent' };
        const mutations: ReturnType<typeof McpServerCatalogRowMutationV1Schema.parse>[] = [];
        let settingsRequests = 0;
        setRuntimeFetch(async (url, init) => {
            const parsed = new URL(String(url));
            expect(parsed.origin).toBe(new URL(home.serverUrl).origin);
            expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${token}`);
            if (parsed.pathname === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (parsed.pathname === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture({ settingsVersion: version }));
            if (parsed.pathname === '/v2/account/settings') return Response.json({ version, content: { t: 'plain', v: raw } });
            if (parsed.pathname === MCP_SERVER_CATALOG_ROWS_ROUTE_V1) {
                if (init?.method === 'POST') {
                    const mutation = McpServerCatalogRowMutationV1Schema.parse(JSON.parse(String(init.body)));
                    mutations.push(mutation);
                    expect(mutation).toMatchObject({ expectedRevision: 'absent', sourceSettingsVersion: version });
                    row = { status: 'present', revision: 0, content: mutation.content };
                    return Response.json({ status: 'updated', revision: 0, cursor: 1 });
                }
                return Response.json(row);
            }
            if (parsed.pathname === '/v1/account/saved-secrets/resources/materials') return Response.json({ resources: [] });
            return Response.json({ error: 'not_found' }, { status: 404 });
        });
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const context = await captureLazyActionAccountContext(home.id);
        const request: typeof context.request = (path, init, options) => {
            if (path === '/v2/account/settings') settingsRequests += 1;
            return context.request(path, init, options);
        };
        try {
            retainAccountSettingsRawSnapshot(context.accountLifetime.scope, version, raw);
            const readContext = { ...context, request: lendAccountEncryptionObservation(request, context.request) };
            const snapshot = await readMcpServerCatalogInContext(readContext);
            expect(snapshot).toMatchObject({ status: 'ready', revision: 'absent', catalog });
            expect(settingsRequests).toBe(0);
            const entry: McpServerCatalogV1['servers'][number] = {
                id: 'first', name: 'first', transport: 'stdio', stdio: { command: 'echo', args: [] },
                env: {}, createdAt: 1, updatedAt: 1,
            };
            expect(await mutateMcpServerCatalogInContext(readContext, { change: { kind: 'server-create', entry, rules: [] },
                capturedSnapshot: snapshot, expectedRevision: 'absent' })).toMatchObject({ status: 'updated', revision: 0 });
            expect(mutations).toEqual([expect.objectContaining({ content: { t: 'plain', v: expect.objectContaining({ servers: [entry] }) } })]);
        } finally { context.dispose(); resetRuntimeFetch(); }
    });

    it('returns previous reach rules only after row acknowledgement and refuses a lost CAS', async () => {
        let revision = 4;
        let catalog: McpServerCatalogV1 = { v: 1,
            servers: [{ id: 'server', name: 'server', transport: 'stdio', stdio: { command: 'echo', args: [] },
                env: {}, createdAt: 1, updatedAt: 1 }],
            bindings: [{ id: 'binding', serverId: 'server', enabled: false, target: { t: 'allMachines' },
                createdAt: 1, updatedAt: 1 }] };
        let raceAtWrite = false;
        const account = await restoreServerAccountForTest({ serverUrl: 'https://mcp-conditional.example.test',
            accountId: 'mcp-conditional', request: async (url, init) => {
                const path = new URL(String(url)).pathname;
                if (path === '/health') return Response.json({});
                if (path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse());
                if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
                if (path === '/v2/account/settings') return Response.json({ version: 7, content: { t: 'plain', v: {} } });
                if (path === '/v2/account/settings/history') return Response.json({ snapshots: [] });
                if (path === '/v1/artifacts') return Response.json([]);
                if (path === MCP_SERVER_CATALOG_ROWS_ROUTE_V1) {
                    if (init?.method !== 'POST') return Response.json({ status: 'present', revision, content: { t: 'plain', v: catalog } });
                    const mutation = McpServerCatalogRowMutationV1Schema.parse(JSON.parse(String(init.body)));
                    if (raceAtWrite) { revision += 1; raceAtWrite = false; }
                    if (mutation.expectedRevision !== revision) return Response.json({ status: 'conflict', revision }, { status: 409 });
                    if (mutation.content?.t !== 'plain') throw new Error('Expected plain catalog');
                    catalog = mutation.content.v;
                    return Response.json({ status: 'updated', revision: ++revision, cursor: revision });
                }
                return Response.json({ error: 'not_found' }, { status: 404 });
            } });
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const owner = await captureLazyActionAccountContext(account.home.id);
        try {
            const execute = createMcpServerActionExecuteV1({ readCatalog: () => readMcpServerCatalogInContext(owner),
                mutate: (change, expectedRevision) => mutateMcpServerCatalogInContext(owner, { change, expectedRevision }),
                machine: async () => { throw new Error('Unexpected Machine effect'); } });
            const context = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } } satisfies ActionExecutorContext;
            const previous: ReachRulesV1 = [{ id: 'binding', target: { t: 'allMachines' }, enabled: false, createdAt: 1, updatedAt: 1 }];
            expect(await execute({ actionId: 'mcp.rules.set', input: { items: [{ serverId: 'server' }],
                change: { kind: 'write', write: { place: { t: 'allMachines' }, state: 'on' } } }, context }))
                .toMatchObject({ ok: true, result: { ok: true, revision: 5, items: [{ serverId: 'server', previous,
                    rules: [{ id: 'binding', enabled: true }] }] } });
            expect(catalog.bindings[0]?.enabled).toBe(true);
            expect(await execute({ actionId: 'mcp.rules.set', input: { items: [{ serverId: 'server' }],
                change: { kind: 'replace', rules: reachRulesToDraftsV1(previous) } }, context }))
                .toMatchObject({ ok: true, result: { ok: true, revision: 6, items: [{ rules: [{ enabled: false }] }] } });
            expect(catalog.bindings[0]?.enabled).toBe(false);
            raceAtWrite = true;
            expect(await execute({ actionId: 'mcp.rules.set', input: { items: [{ serverId: 'server' }],
                change: { kind: 'write', write: { place: { t: 'allMachines' }, state: 'on' } } }, context }))
                .toEqual({ ok: true, result: { ok: false, code: 'conflict' } });
            expect(catalog.bindings[0]?.enabled).toBe(false);
        } finally { owner.dispose(); await account.dispose(); }
    });

    it('preserves canonical Account refusals returned by the row route', async () => {
        const result = await fetchMcpServerCatalogRowV1({
            request: async () => Response.json({ status: 'account-mode-mismatch' }),
        });
        expect(result).toEqual({ status: 'account-mode-mismatch' });
    });

    it('does not accept inventory on a failed request or replace authentication failure with body content', async () => {
        const content = { status: 'present', revision: 1,
            content: { t: 'plain', v: { v: 1, servers: [], bindings: [] } } };
        await expect(fetchMcpServerCatalogRowV1({
            request: async () => Response.json(content, { status: 400 }),
        })).rejects.toMatchObject({ code: 'unreachable' });
        await expect(fetchMcpServerCatalogRowV1({
            request: async () => Response.json({ status: 'account-mode-mismatch' }, { status: 401 }),
        })).rejects.toMatchObject({ code: 'unauthorized' });
    });
});
