import * as React from 'react';
import { expect, it, vi } from 'vitest';
import { SessionReadBatchRequestV1Schema } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';
import { createPlainSessionWithDisplayRecordFixture } from '@/dev/testkit/fixtures/sessionDisplayFixtures';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { expectHomePageReadCosts } from '@/dev/testkit/harness/expectHomePageReadCosts';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createSessionMetadataHttpBoundary } from '@/dev/testkit/harness/sessionMetadataHttpBoundary';
import { createSessionReadBatchHttpBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import type { CompactAppDestination } from '@/components/appShell/destinations/compactAppDestinationCatalog';

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storage');

it('budgets full Session parts for the Cold Home web viewport and a warm return', async () => {
    const { sync } = await import('@/sync/syncEngine');
    const { useSessionContentDemand } = await import('@/sync/domains/session/useSessionContentDemand');
    const { createEmptyAccountBootstrapHttpResponse } = await import('@/dev/testkit/fixtures/accountBootstrapHttpBoundary');
    const records = Array.from({ length: 11 }, (_, index) => createPlainSessionWithDisplayRecordFixture({
        id: `cold-home-visible-${index}`, metadataVersion: 7,
        metadata: { name: `Visible ${index}`, path: `/visible/${index}`, host: 'owner-host' },
    }));
    const persisted = createSessionMetadataHttpBoundary(() => ({}));
    for (const record of records) persisted.replaceSession(record.id, record);
    const transport = createSessionReadBatchHttpBoundary(request => {
        if (request.path === '/v2/sessions') return Response.json({ sessions: [], hasNext: false, nextCursor: null });
        return persisted.handle(request.url, { method: request.method, headers: request.headers })
            ?? createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined;
    });
    const account = await serveAccountHomes({ homes: [{ key: 'owner', serverUrl: 'https://cold-viewport-demand.test',
        accountId: 'cold-viewport-demand', currentAccount: true }], route: request => transport.handle(request) });
    try {
        await account.restoreActiveConnection();
        await sync.refreshSessions({ awaitSessionListHydration: true });
        const serverId = account.homes.owner!.id;
        const addresses = records.map(record => ({ serverId, sessionId: record.id }));
        const path = '/v2/sessions/read-batch';
        const empty = { [path]: 0 };
        const reads = () => account.httpRequests.filter(request => request.path === path && request.method === 'POST');
        const initialReads = reads().length;
        function HomeViewport({ active }: Readonly<{ active: boolean }>) {
            const [ready, setReady] = React.useState(false);
            const onSettled = React.useCallback(() => setReady(true), []);
            useSessionContentDemand(addresses, { tag: 'sessionsList.hydrateVisibleRows', hydrate: 'viewport', active, onSettled });
            return React.createElement('HomeViewport', { ready });
        }
        const visible = React.createElement(HomeViewport, { active: true, key: 'visible' });
        const hidden = React.createElement(HomeViewport, { active: false, key: 'hidden' });
        const screen = await expectHomePageReadCosts({
            home: { get requests() { return reads(); } },
            mount: () => renderScreen(visible), leave: hidden, returnTo: visible,
            settled: mounted => expect(mounted.root.findByType('HomeViewport').props.ready).toBe(true),
            cold: { [path]: 1 }, returning: empty, checkIdleTimers: false,
        });
        try {
            const issued = reads().slice(initialReads).map(request => SessionReadBatchRequestV1Schema.parse(request.body));
            expect(issued.flatMap(request => request.sessionIds).sort()).toEqual(records.map(record => record.id).sort());
            expect(issued.every(request => request.includeTurns === false)).toBe(true);
            expect(records.every(record => storage.getState().sessions[record.id]?.serverId === serverId)).toBe(true);
            expect(persisted.writes).toEqual([]);
        } finally { await screen.unmount(); }
    } finally { await account.dispose(); }
});

it('budgets late reminder and Workspace catalog readers during Cold Home', async () => {
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
    const { refreshSessionAttentionReminderInventory } = await import('@/activity/attention/runtime/SessionAttentionReminderRuntime');
    const { useWorkspaceState } = await import('@/components/appShell/workspace/useWorkspaceState');
    const { createWorkspaceEmptyTab } = await import('@/components/appShell/workspace/workspaceState');
    const { useWorkspaceTabSync } = await import('@/components/appShell/workspace/useWorkspaceTabSync');
    const { createEmptyAccountBootstrapHttpResponse } = await import('@/dev/testkit/fixtures/accountBootstrapHttpBoundary');
    const { buildSessionOrganizationSnapshotQuery } = await import('@/sync/api/session/sessionOrganizationApi');
    const { createSessionListOrganizationSnapshotRequest } = await import('./sessionListOrganizationSnapshotRequest');
    const organizationPath = '/v2/session-organization';
    const kvPath = '/v1/kv/bulk';
    const tabKey = 'workspace:tabs:v1';
    const initialTab = createWorkspaceEmptyTab('placeholder');
    const catalog: readonly CompactAppDestination[] = [{ id: 'workflows', kind: 'builtin', title: 'Workflows',
        icon: 'tree-structure', order: 40, placement: { kind: 'rail', region: 'app' }, activation: 'navigate',
        availability: 'available', routePath: '/workflows' }];
    const completeProjection = buildSessionOrganizationSnapshotQuery(createSessionListOrganizationSnapshotRequest());
    function ColdHome({ catalog, visible }: Readonly<{ catalog: readonly CompactAppDestination[]; visible: boolean }>) {
        const local = useWorkspaceState({ initialTab, windowId: 'cold-home-budget', persistLayout: false });
        const { sharedTabs, tabSyncStatus } = useWorkspaceTabSync({ local, enabled: true, catalog });
        return React.createElement('ColdHome', { sharedTabs, tabSyncStatus, visible });
    }
    const mounted: {
        account?: Awaited<ReturnType<typeof serveAccountHomes>>;
        screen?: Awaited<ReturnType<typeof renderScreen>>;
    } = {};
    let renderHome: (catalog: readonly CompactAppDestination[], visible: boolean) => React.ReactElement;
    try {
        await expectHomePageReadCosts({
            home: { get requests() {
                return mounted.account?.httpRequests.filter(request => (request.path === organizationPath && request.url.search === completeProjection)
                    || (request.path === kvPath && JSON.stringify(request.body) === JSON.stringify({ keys: [tabKey] }))) ?? [];
            } },
            mount: async () => {
                const account = mounted.account = await serveAccountHomes({ homes: [{ key: 'owner', serverUrl: 'https://cold-home-bootstrap-read-cost.test',
                    accountId: 'cold-home-bootstrap-read-cost', currentAccount: true }], route: request => {
                    if (request.path === organizationPath) return Response.json({ snapshot: {
                        schemaVersion: 1, version: 1, pins: [], folders: [], folderAssignments: [], tags: [],
                        tagAssignments: [], orderEntries: [], labels: [], attentionStandings: [],
                    } });
                    return createEmptyAccountBootstrapHttpResponse(request.path, { method: request.method }) ?? undefined;
                } });
                const home = account.homes.owner!;
                await waitForHomeGovernance(() =>
                    expect(storage.getState().sessionOrganizationFolderAssignmentsCompleteByServerId[home.id]).toBe(true));
                const credentials = await TokenStorage.getCredentialsForServerUrl(home.serverUrl, { serverId: home.id });
                if (!credentials) throw new Error('Expected the Cold Home Account credential');
                const render = (catalog: readonly CompactAppDestination[], visible: boolean) =>
                    React.createElement(InjectedAuthProvider, {
                        credentials, children: React.createElement(ColdHome, { catalog, visible }),
                    });
                const screen = mounted.screen = await renderScreen(render([], true));
                await waitForHomeGovernance(() => expect(screen.root.findByType('ColdHome').props.sharedTabs?.order).toEqual([]));
                // The runtime and catalog mount after the foreground census is already applied.
                await expect(refreshSessionAttentionReminderInventory({ serverId: home.id, serverUrl: home.serverUrl }))
                    .resolves.toEqual({ kind: 'loaded' });
                // Keep the mounted shell across route transitions.
                renderHome = render;
                await screen.update(render(catalog, true));
                return screen;
            },
            leave: async mounted => { await mounted.update(renderHome(catalog, false)); },
            returnTo: async mounted => { await mounted.update(renderHome(catalog, true)); },
            settled: mounted => expect(mounted.root.findByType('ColdHome').props)
                .toMatchObject({ sharedTabs: { order: [] }, tabSyncStatus: 'pending', visible: true }),
            cold: { [organizationPath]: 1, [kvPath]: 1 },
            returning: { [organizationPath]: 0, [kvPath]: 0 },
            checkIdleTimers: false,
        });
    } finally { await mounted.screen?.unmount(); await mounted.account?.dispose(); }
});
