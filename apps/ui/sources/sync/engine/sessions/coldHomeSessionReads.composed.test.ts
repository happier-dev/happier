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
