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

it('reads the returning secondary Home once in My work and clears Retry without a click', async () => {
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
    const fixtures = [[homeA, 'work-session'], [homeB, 'returned-session']] as const;
    const rowsByOrigin = new Map(fixtures.map(([home, id]) => {
        const session = createSessionFixture({ id, active: true, activeAt: Date.now() });
        const rows = [{ ...h.session({ id, active: true, activeAt: session.activeAt }),
            viewer: createSessionOwnerViewerFixture(session) }];
        h.setSessions(home, rows);
        return [home.serverUrl, rows] as const;
    }));

    let reachable = false;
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
        return null;
    });
    const queryReads = (origin: string) => h.requests('/v2/sessions/query').filter(request => request.url.origin === origin);
    const filters = createSessionListViewFilterDefaults({ scope: 'my_work' });
    const homes = buildSessionListFilterQueryHomes(filters, {
        storage: 'active', includeInactive: false, mountedHomeServerIds: selected,
    });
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
        const { ConcurrentSessionCacheRuntime } = await import('@/auth/context/AuthContext');
        await React.act(async () => { root.render(<ConcurrentSessionCacheRuntime><Sessions /></ConcurrentSessionCacheRuntime>); });
        await vi.waitFor(async () => {
            await React.act(async () => {});
            expect(container.textContent, `List states: ${listState}, work reads: ${queryReads(homeA.serverUrl).length}`).toContain('work-session');
            expect(container.querySelector('button')?.textContent).toBe('Retry');
            expect(workerScriptFailed).toBe(true);
        });
        expect(queryReads(homeB.serverUrl)).toHaveLength(0);
        const workReads = queryReads(homeA.serverUrl).length;
        reachable = true;
        await vi.waitFor(() => expect(secondaryPingSucceeded).toBe(true), { timeout: 10_000 });
        await vi.waitFor(async () => {
            await React.act(async () => {});
            expect(container.textContent, `List states: ${listState}, secondary reads: ${queryReads(homeB.serverUrl).length}`).toContain('returned-session');
            expect(container.querySelector('button')).toBeNull();
        }, { timeout: 5_000 });

        expect(queryReads(homeB.serverUrl)).toHaveLength(1);
        expect(queryReads(homeA.serverUrl)).toHaveLength(workReads);
    } finally {
        await React.act(async () => { root.unmount(); });
        container.remove();
    }
});
