/**
 * @vitest-environment jsdom
 */
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_MANAGED_CONNECTION_POLICY } from '@happier-dev/connection-supervisor';
import type { HomeConnectionDescriptorV1 } from '@happier-dev/protocol/auth/accountDirectory';

import { installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { createSessionFixture, createSessionOwnerViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createSessionListViewFilterDefaults } from '@/components/sessions/shell/search/sessionListViewFilters';
import { resolveSessionListViewEmptyState } from '@/components/sessions/shell/sessionListViewEmptyStateModel';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createConcurrentCacheNetworkHarness } from '@/dev/testkit/harness/concurrentCacheNetworkHarness';
import { useVisibleSessionListSourceState } from '@/hooks/session/useVisibleSessionListSourceState';

import { resolveSessionListQueryPresentation } from './sessionListIndexPresentation';
import type { SessionListQueryHomeInput } from './useSessionListQuerySourceState';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

const locks = installWebLockManagerMock();
const h = await createConcurrentCacheNetworkHarness('cold-secondary-sessions');
beforeEach(() => h.reset());
afterEach(() => h.cleanup());
afterAll(async () => {
    try { await h.dispose(); } finally { locks.restore(); }
});

it('shows the returned secondary Session once and clears Retry before the socket connects', async () => {
    const { homeA, homeB } = h;
    const identity = 'srv_cold_secondary_sessions';
    const descriptor: HomeConnectionDescriptorV1 = {
        v: 1, revision: 1, homeServerIdentityId: identity,
        canonicalServerUrl: 'https://announced-secondary.example.test',
        endpoints: [
            { kind: 'iroh', endpointId: 'b'.repeat(64), relayUrls: ['https://relay.example.test'] },
            { kind: 'https', url: homeB.serverUrl },
        ],
    };
    const profile = await h.profiles.adoptHomeProfile({ descriptor, source: 'url', addressSelection: {
        serverIdentityId: identity, enteredUrl: homeB.serverUrl,
        canonicalServerUrl: descriptor.canonicalServerUrl, useCanonical: false,
    } });
    expect(await h.TokenStorage.setCredentialsForServerUrl(profile.serverUrl, { serverId: profile.id }, { token: homeB.token })).toBe(true);
    const secondaryId = h.profiles.resolveServerProfileScopeIdForIdentifier(profile.id);
    const selected = [homeA.id, secondaryId];
    await h.select(selected);
    for (const [home, id] of [[homeA, 'work-session'], [homeB, 'returned-session']] as const) {
        const session = createSessionFixture({ id, active: true, activeAt: Date.now() });
        h.setSessions(home, [{ ...h.session({ id, active: true, activeAt: session.activeAt }),
            viewer: createSessionOwnerViewerFixture(session) }]);
    }
    h.network.setSocketConfigurator(({ serverUrl, socket }) => {
        if (serverUrl === homeB.serverUrl) socket.connect.mockImplementation(() => {});
    });

    let reachable = false;
    let secondaryPingSucceeded = false;
    let finishFeatureRead!: () => void;
    const pendingFeatures = new Promise<void>(resolve => { finishFeatureRead = resolve; });
    h.setResponder(async (input) => {
        const url = new URL(String(input));
        if (url.origin !== homeB.serverUrl) return null;
        if (!reachable) throw new TypeError('Failed to fetch');
        if (url.pathname === '/v1/auth/ping') secondaryPingSucceeded = true;
        if (url.pathname === '/v1/features/authenticated') await pendingFeatures;
        if (url.pathname === '/v1/features' || url.pathname === '/v1/features/authenticated') {
            return Response.json(createRootLayoutFeaturesResponse({
                features: { sessions: { enabled: true, filteredListing: { enabled: false } } },
                capabilities: { serverIdentity: { serverIdentityId: identity } },
                ...(url.pathname === '/v1/features/authenticated' ? { homeConnectionDescriptor: descriptor } : {}),
            }));
        }
        return null;
    });
    const ordinaryReads = (origin: string) => h.requests('/v2/sessions').filter(request => request.url.origin === origin);
    const homes: SessionListQueryHomeInput[] = selected.map(serverId => ({
        serverId,
        query: {
            v: 1, storage: 'active', includeInactive: false, scope: 'my_work', attention: 'any',
            audiences: { include: [], exclude: [] }, tagIds: { include: [], exclude: [] }, includeAttention: true,
        },
        ordinaryAdapter: { path: '/v2/sessions', allowV1Fallback: true, membership: 'ordinary' },
    }));
    const filters = createSessionListViewFilterDefaults();
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    let listState = '';

    function Sessions() {
        const { query } = useVisibleSessionListSourceState({ queryHomes: homes });
        const rows = selected.flatMap(serverId =>
            (query.byServerId[serverId] ?? []).flatMap(item => item.type === 'session' ? [item] : []));
        const presentation = resolveSessionListQueryPresentation({
            selectedServerIds: selected, statesByServerId: query.statesByServerId,
            coverageComplete: query.coverageComplete, retainedRowCount: rows.length,
        });
        listState = selected.map(id => `${query.statesByServerId[id]?.phase ?? 'unknown'}:${query.statesByServerId[id]?.failureCode ?? query.statesByServerId[id]?.failureReason ?? ''}`).join(', ');
        const line = resolveSessionListViewEmptyState({
            presentation, visibleSessionCount: rows.length, filters, defaults: filters,
            viewContext: { kind: 'global' }, includeInactive: false, hasHiddenInactiveSessions: false,
        });
        return <>{rows.map(row => <span key={row.sessionId}>{row.sessionId}</span>)}
            {'action' in line && line.action === 'retry' ? <button onClick={() => void query.retry()}>Retry</button> : null}
        </>;
    }

    try {
        await h.startFocused();
        const { sync } = await import('@/sync/sync');
        await sync.refreshSessions({ awaitSessionListHydration: true });
        h.startConcurrentSessionCacheSync();
        await React.act(async () => { root.render(<Sessions />); });
        await vi.waitFor(() => {
            expect(container.textContent, `List states: ${listState}, work reads: ${ordinaryReads(homeA.serverUrl).length}`).toContain('work-session');
            expect(container.querySelector('button')?.textContent).toBe('Retry');
        });
        expect(ordinaryReads(homeB.serverUrl)).toHaveLength(0);
        const workReads = ordinaryReads(homeA.serverUrl).length;
        reachable = true;
        const { backoffMaxMs, jitterRatio } = DEFAULT_MANAGED_CONNECTION_POLICY;
        const timeout = backoffMaxMs * (1 + jitterRatio);
        await vi.waitFor(() => expect(secondaryPingSucceeded).toBe(true), { timeout });
        await vi.waitFor(() => expect(ordinaryReads(homeB.serverUrl),
            'The returning Home must read its Sessions while signed discovery is pending').toHaveLength(1),
        { timeout: 2_500 });
        finishFeatureRead();
        await vi.waitFor(() => {
            expect(container.textContent, `List states: ${listState}`).toContain('returned-session');
            expect(container.querySelector('button')).toBeNull();
        }, { timeout: 2_500 });

        expect(ordinaryReads(homeA.serverUrl)).toHaveLength(workReads);
    } finally {
        finishFeatureRead();
        await React.act(async () => { root.unmount(); });
        container.remove();
        h.stopConcurrentSessionCacheSync();
        h.network.setSocketConfigurator(() => {});
    }
});
