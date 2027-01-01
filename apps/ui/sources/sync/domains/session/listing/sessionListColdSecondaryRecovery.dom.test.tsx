/**
 * @vitest-environment jsdom
 */
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { HomeConnectionDescriptorV1 } from '@happier-dev/protocol/auth/accountDirectory';

import { installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { createSessionFixture, createSessionOwnerViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { buildSessionListFilterQueryHomes, createSessionListViewFilterDefaults } from '@/components/sessions/shell/search/sessionListViewFilters';
import { resolveSessionListViewEmptyState } from '@/components/sessions/shell/sessionListViewEmptyStateModel';
import { useMyWorkSources } from '@/components/sessions/shell/useMyWorkSources';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createConcurrentCacheNetworkHarness } from '@/dev/testkit/harness/concurrentCacheNetworkHarness';
import { useVisibleSessionListSourceState } from '@/hooks/session/useVisibleSessionListSourceState';

import { resolveSessionListQueryPresentation } from './sessionListIndexPresentation';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

const locks = installWebLockManagerMock();
const h = await createConcurrentCacheNetworkHarness('cold-secondary-sessions');
beforeEach(() => h.reset());
afterEach(() => h.cleanup());
afterAll(async () => {
    try { await h.dispose(); } finally { locks.restore(); }
});

it('recovers the secondary Home’s My work lists at HTTPS readiness and catches up on first socket connect', async () => {
    const { homeA, homeB } = h;
    vi.stubGlobal('__TAURI_INTERNALS__', undefined);
    let workerScriptFailed = false;
    vi.stubGlobal('SharedWorker', class {
        readonly port = Object.assign(new EventTarget(), { postMessage() {}, start() {} });
        set onerror(listener: () => void) {
            queueMicrotask(() => {
                workerScriptFailed = true;
                listener();
            });
        }
    });
    expect(await h.TokenStorage.setCredentialsForServerUrl(homeA.serverUrl, { serverId: homeA.id }, { token: homeA.token })).toBe(true);
    const identity = 'srv_cold_secondary_sessions';
    const descriptor: HomeConnectionDescriptorV1 = {
        v: 1, revision: 1, homeServerIdentityId: identity,
        canonicalServerUrl: homeB.serverUrl,
        endpoints: [
            { kind: 'iroh', endpointId: 'b'.repeat(64), relayUrls: ['https://relay.example.test'] },
            { kind: 'https', url: homeB.serverUrl },
        ],
    };
    const profile = await h.profiles.adoptHomeProfile({
        descriptor, source: 'url', descriptorAuthority: 'current_connection_observation',
    });
    expect(await h.TokenStorage.setCredentialsForServerUrl(profile.serverUrl, { serverId: profile.id }, { token: homeB.token })).toBe(true);
    const secondaryId = h.profiles.resolveServerProfileScopeIdForIdentifier(profile.id);
    const selected = [homeA.id, secondaryId];
    await h.select(selected);
    h.network.setSocketConfigurator(({ serverUrl, socket }) => {
        if (serverUrl === homeB.serverUrl) socket.connect.mockImplementation(() => {});
    });
    const fixtures = [[homeA, 'work-session'], [homeB, 'returned-session']] as const;
    const rowsByOrigin = new Map(fixtures.map(([home, id]) => {
        const session = createSessionFixture({ id, active: true, activeAt: Date.now() });
        const rows = [{ ...h.session({ id, active: true, activeAt: session.activeAt }),
            viewer: createSessionOwnerViewerFixture(session) }];
        h.setSessions(home, rows);
        return [home.serverUrl, rows] as const;
    }));

    let reachable = true;
    let secondaryPingSucceeded = false;
    h.setResponder(async (input) => {
        const url = new URL(String(input));
        const secondary = url.origin === homeB.serverUrl;
        if (secondary && !reachable) throw new TypeError('Failed to fetch');
        if (secondary && url.pathname === '/v1/auth/ping') secondaryPingSucceeded = true;
        if (url.pathname === '/v1/features' || url.pathname === '/v1/features/authenticated') {
            return Response.json(createRootLayoutFeaturesResponse({
                features: { sessions: { enabled: true, filteredListing: { enabled: true } } },
                ...(secondary ? {
                    capabilities: { serverIdentity: { serverIdentityId: identity } },
                    ...(url.pathname === '/v1/features/authenticated' ? { homeConnectionDescriptor: descriptor } : {}),
                } : {}),
            }));
        }
        if (url.pathname === '/v2/sessions/query') {
            return Response.json({ sessions: rowsByOrigin.get(url.origin) ?? [], nextCursor: null, hasNext: false,
                attentionNextCursor: null, attentionHasNext: false });
        }
        if (url.pathname === '/v1/discussions') return Response.json({ discussions: [], nextCursor: null });
        if (url.pathname === '/v1/reviews/list') return Response.json({ items: [], cursor: null });
        return null;
    });
    const queryReads = (origin: string) => h.requests('/v2/sessions/query').filter(request => request.url.origin === origin);
    const mixedReads = (origin: string) => ({
        discussions: h.requests('/v1/discussions').filter(({ url }) =>
            url.origin === origin && url.searchParams.get('scope') === 'myWork').length,
        reviews: h.requests('/v1/reviews/list').filter(({ url }) => url.origin === origin).length,
    });
    const filters = createSessionListViewFilterDefaults({ scope: 'my_work' });
    const homes = buildSessionListFilterQueryHomes(filters, {
        storage: 'active', includeInactive: false, mountedHomeServerIds: selected,
    });
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    let listState = '';
    let mixedStates: ReturnType<typeof useMyWorkSources>['snapshots'] = [];
    const statusesFor = (serverId: string) => Object.fromEntries(mixedStates
        .filter(({ source }) => source.binding.serverId === serverId)
        .map(({ kind, snapshot }) => [kind, snapshot.status]));

    function Sessions() {
        const { query } = useVisibleSessionListSourceState({ queryHomes: homes });
        mixedStates = useMyWorkSources(selected, { active: true, discussions: true, reviews: true }).snapshots;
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
        await import('@/sync/ops/actions/defaultActionExecutor');
        const { getServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        const features = await getServerFeaturesSnapshot({ serverId: secondaryId, force: true });
        expect(features.status === 'ready' ? features.features.features.sharing.session.enabled : features).toBe(true);
        reachable = false;
        await h.startFocused();
        const { ConcurrentSessionCacheRuntime } = await import('@/auth/context/AuthContext');
        await React.act(async () => { root.render(<ConcurrentSessionCacheRuntime><Sessions /></ConcurrentSessionCacheRuntime>); });
        await vi.waitFor(async () => {
            await React.act(async () => {});
            expect(container.textContent, `List states: ${listState}, work reads: ${queryReads(homeA.serverUrl).length}`).toContain('work-session');
            expect(container.querySelector('button')?.textContent).toBe('Retry');
            expect(statusesFor(homeA.id)).toEqual({ discussions: 'ready', reviews: 'ready' });
            expect(statusesFor(secondaryId)).toEqual({ discussions: expect.stringMatching(/^(loading|error|offline)$/), reviews: 'error' });
            expect(workerScriptFailed).toBe(true);
        });
        expect(queryReads(homeB.serverUrl)).toHaveLength(0);
        const workReads = queryReads(homeA.serverUrl).length;
        const workMixedReads = mixedReads(homeA.serverUrl);
        const privateMixedReads = mixedReads(homeB.serverUrl);
        // Record a stuck first read as well as a missed wake in the same failure.
        await vi.waitFor(() => expect(statusesFor(secondaryId).discussions).toBe('error'), { timeout: 3_000 }).catch(() => undefined);
        const outage = statusesFor(secondaryId);
        reachable = true;
        await vi.waitFor(() => expect(secondaryPingSucceeded).toBe(true), { timeout: 10_000 });
        await vi.waitFor(async () => {
            await React.act(async () => {});
            expect(container.textContent, `List states: ${listState}, secondary reads: ${queryReads(homeB.serverUrl).length}`).toContain('returned-session');
            expect(container.querySelector('button')).toBeNull();
        }, { timeout: 5_000 });

        expect(queryReads(homeB.serverUrl)).toHaveLength(1);
        expect(queryReads(homeA.serverUrl)).toHaveLength(workReads);
        const secondarySocket = h.socket();
        expect(secondarySocket.socket.connected).toBe(false);
        await vi.waitFor(async () => {
            await React.act(async () => {});
            expect(statusesFor(secondaryId)).toEqual({ discussions: 'ready', reviews: 'ready' });
        }, { timeout: 12_000 }).catch(() => undefined);
        expect({ outage, returned: statusesFor(secondaryId), reads: mixedReads(homeB.serverUrl) }).toEqual({
            outage: { discussions: 'error', reviews: 'error' },
            returned: { discussions: 'ready', reviews: 'ready' },
            reads: {
                discussions: privateMixedReads.discussions + 1,
                reviews: privateMixedReads.reviews + 1,
            },
        });
        // A write between that answer and the socket would otherwise be missed.
        await React.act(async () => { secondarySocket.trigger('connect'); });
        await vi.waitFor(() => expect(mixedReads(homeB.serverUrl)).toEqual({
            discussions: privateMixedReads.discussions + 2,
            reviews: privateMixedReads.reviews + 2,
        }));
        expect(mixedReads(homeA.serverUrl)).toEqual(workMixedReads);
    } finally {
        await React.act(async () => { root.unmount(); });
        (await import('@/sync/ops/discussions/discussionRepositoryRegistry')).clearDiscussionRepositoryRegistryForTests();
        container.remove();
    }
}, 60_000);

it('renders the healthy primary Home’s Sessions and My work immediately when a secondary Home silently hangs', async () => {
    const { homeA, homeB } = h;
    vi.stubGlobal('__TAURI_INTERNALS__', undefined);
    vi.stubGlobal('SharedWorker', class {
        readonly port = Object.assign(new EventTarget(), { postMessage() {}, start() {} });
        set onerror(listener: () => void) {
            queueMicrotask(() => listener());
        }
    });
    expect(await h.TokenStorage.setCredentialsForServerUrl(homeA.serverUrl, { serverId: homeA.id }, { token: homeA.token })).toBe(true);
    expect(await h.TokenStorage.setCredentialsForServerUrl(homeB.serverUrl, { serverId: homeB.id }, { token: homeB.token })).toBe(true);
    const selected = [homeA.id, homeB.id];
    await h.select(selected);
    h.network.setSocketConfigurator(({ serverUrl, socket }) => {
        if (serverUrl === homeB.serverUrl) socket.connect.mockImplementation(() => {});
    });
    const session = createSessionFixture({ id: 'healthy-primary-session', active: true, activeAt: Date.now() });
    const rowsA = [{ ...h.session({ id: session.id, active: true, activeAt: session.activeAt }), viewer: createSessionOwnerViewerFixture(session) }];
    h.setSessions(homeA, rowsA);

    const releaseHung: Array<() => void> = [];
    let silentSecondaryRequests = 0;
    h.setResponder(async (input, init) => {
        const url = new URL(String(input));
        if (url.origin === homeB.serverUrl) {
            silentSecondaryRequests += 1;
            return await new Promise<Response | null>((_resolve, reject) => {
                const abort = () => reject(new DOMException('Aborted', 'AbortError'));
                if (init?.signal?.aborted) {
                    abort();
                    return;
                }
                init?.signal?.addEventListener('abort', abort, { once: true });
                releaseHung.push(abort);
            });
        }
        if (url.pathname === '/v1/features' || url.pathname === '/v1/features/authenticated') {
            return Response.json(createRootLayoutFeaturesResponse({
                features: { sessions: { enabled: true, filteredListing: { enabled: true } } },
            }));
        }
        if (url.pathname === '/v2/sessions/query') {
            return Response.json({
                sessions: rowsA, nextCursor: null, hasNext: false,
                attentionNextCursor: null, attentionHasNext: false,
            });
        }
        if (url.pathname === '/v1/discussions') return Response.json({ discussions: [], nextCursor: null });
        if (url.pathname === '/v1/reviews/list') return Response.json({ items: [], cursor: null });
        return null;
    });

    const filters = createSessionListViewFilterDefaults({ scope: 'my_work' });
    const homes = buildSessionListFilterQueryHomes(filters, {
        storage: 'active', includeInactive: false, mountedHomeServerIds: selected,
    });
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    let latestPresentation: ReturnType<typeof resolveSessionListQueryPresentation> | null = null;
    let latestEmptyLine: ReturnType<typeof resolveSessionListViewEmptyState> | null = null;
    let mixedStates: ReturnType<typeof useMyWorkSources>['snapshots'] = [];
    const statusesFor = (serverId: string) => Object.fromEntries(mixedStates
        .filter(({ source }) => source.binding.serverId === serverId)
        .map(({ kind, snapshot }) => [kind, snapshot.status]));

    function Sessions() {
        const { query } = useVisibleSessionListSourceState({ queryHomes: homes });
        mixedStates = useMyWorkSources(selected, { active: true, discussions: true, reviews: true }).snapshots;
        const rows = selected.flatMap(serverId =>
            (query.byServerId[serverId] ?? []).flatMap(item => item.type === 'session' ? [item] : []));
        latestPresentation = resolveSessionListQueryPresentation({
            selectedServerIds: selected, statesByServerId: query.statesByServerId,
            coverageComplete: query.coverageComplete, retainedRowCount: rows.length,
        });
        latestEmptyLine = resolveSessionListViewEmptyState({
            presentation: latestPresentation, visibleSessionCount: rows.length, filters, defaults: filters,
            viewContext: { kind: 'global' }, includeInactive: false, hasHiddenInactiveSessions: false,
        });
        return <>{rows.map(row => <span key={row.sessionId}>{row.sessionId}</span>)}</>;
    }

    try {
        await h.startFocused();
        const { ConcurrentSessionCacheRuntime } = await import('@/auth/context/AuthContext');
        await React.act(async () => { root.render(<ConcurrentSessionCacheRuntime><Sessions /></ConcurrentSessionCacheRuntime>); });
        await vi.waitFor(async () => {
            await React.act(async () => {});
            expect(container.textContent).toContain('healthy-primary-session');
            expect(statusesFor(homeA.id)).toEqual({ discussions: 'ready', reviews: 'ready' });
            expect(latestPresentation).toEqual({ kind: 'refreshing', retainedRows: true });
            expect(latestEmptyLine).toEqual({ mode: 'status', titleKey: 'sessionsList.queryUpdatingTitle', descriptionKey: null, action: null });
        }, { timeout: 5_000 });
        expect(silentSecondaryRequests).toBeGreaterThan(0);
        expect(statusesFor(homeB.id)).toEqual({ discussions: 'loading', reviews: 'loading' });
        expect(h.requests('/v2/sessions/query').filter(r => r.url.origin === homeB.serverUrl)).toHaveLength(0);
    } finally {
        for (const abort of releaseHung) abort();
        await React.act(async () => { root.unmount(); });
        (await import('@/sync/ops/discussions/discussionRepositoryRegistry')).clearDiscussionRepositoryRegistryForTests();
        container.remove();
    }
}, 30_000);
