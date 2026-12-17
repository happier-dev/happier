/** @vitest-environment jsdom */
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionListQueryV1 } from '@happier-dev/protocol/sessions/listing/query';

import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import {
    createSessionListQuerySourceHarness,
    waitForSessionListQueryState,
    type SessionListQuerySourceHarness,
} from '@/dev/testkit/harness/sessionListQuerySourceHarness';
import { deleteServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { storage } from '@/sync/domains/state/storageStore';
import { buildSessionListRenderableFromCacheEntry } from '@/sync/domains/state/warmCacheAdapters';
import { loadSessionListWarmCacheEntries, setWarmCacheAccountScope } from '@/sync/domains/state/warmCachePersistence';

import { buildSessionListRenderableFromSession } from './sessionListRenderable';
import { useSessionListQuerySourceState, type SessionListQuerySourceState } from './useSessionListQuerySourceState';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('socket.io-client', async (importOriginal) => (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')
).createSocketIoClientBoundary(importOriginal));

const QUERY: SessionListQueryV1 = {
    v: 1,
    storage: 'active',
    includeInactive: true,
    scope: 'all_accessible',
    attention: 'any',
    audiences: { include: [{ kind: 'team', teamId: 'team-a' }], exclude: [] },
    tagIds: { include: [], exclude: [] },
    includeAttention: false,
};

function renderedSessionIds(state: SessionListQuerySourceState | null): string[] | null {
    if (!state?.source) return null;
    return state.source.flatMap((item) => (item.type === 'session' ? [item.sessionId] : []));
}

async function mount(serverId: string) {
    const state: { current: SessionListQuerySourceState | null } = { current: null };
    const homes = [{ serverId, query: QUERY }];
    function Host() {
        state.current = useSessionListQuerySourceState({ enabled: true, homes });
        return null;
    }

    const environment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const previous = environment.IS_REACT_ACT_ENVIRONMENT;
    environment.IS_REACT_ACT_ENVIRONMENT = true;
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => root.render(<Host />));
    return {
        state,
        async unmount() {
            await act(async () => root.unmount());
            container.remove();
            environment.IS_REACT_ACT_ENVIRONMENT = previous;
        },
    };
}

describe('strict-query membership continuity', () => {
    let boundary: SessionListQuerySourceHarness;
    beforeEach(async () => { boundary = await createSessionListQuerySourceHarness(); });
    afterEach(async () => { await boundary.dispose(); });

    it('keeps the last-known rows through a cold controller while offline, then reconciles, never across Accounts', async () => {
        const home = boundary.serverIds[1]!;
        boundary.setRows(home, ['s1']);
        const online = await mount(home);
        try {
            await waitForSessionListQueryState(() => expect(renderedSessionIds(online.state.current)).toEqual(['s1']));
            boundary.setReachable(home, false);
            await act(async () => {
                boundary.loseTransport(home);
                await online.state.current?.refresh();
            });
            await waitForSessionListQueryState(() => expect(online.state.current?.statesByServerId[home]?.phase).toBe('offline'));
        } finally { await online.unmount(); }

        // An offline controller is disposed on unmount. The next controller reads the store's retained membership.
        const offline = await mount(home);
        try {
            await waitForSessionListQueryState(() => expect(renderedSessionIds(offline.state.current)).toEqual(['s1']));
            expect(offline.state.current?.coverageComplete).toBe(false);

            boundary.setRows(home, ['s2']);
            boundary.setReachable(home, true);
            vi.useFakeTimers({ toFake: ['Date'] });
            vi.setSystemTime(Date.now() + 1_000);
            await act(async () => { await offline.state.current?.refresh(); });
            await waitForSessionListQueryState(() => expect(renderedSessionIds(offline.state.current)).toEqual(['s2']));
            boundary.setReachable(home, false);
            await act(async () => {
                boundary.loseTransport(home);
                await offline.state.current?.refresh();
            });
        } finally {
            vi.useRealTimers();
            await offline.unmount();
        }

        await boundary.switchAccount(home, 'replacement-account');
        const otherAccount = await mount(home);
        try {
            await waitForSessionListQueryState(() => expect(otherAccount.state.current?.statesByServerId[home]?.phase).toBe('offline'));
            expect(renderedSessionIds(otherAccount.state.current) ?? []).toEqual([]);
        } finally { await otherAccount.unmount(); }
    });

    it('restores the exact Account/Home/query last-known membership across a reload, never as complete coverage', async () => {
        const home = boundary.focusedHome();
        const accountId = boundary.accountId(home);
        setWarmCacheAccountScope(accountId);
        storage.getState().applyServerScopedSessionListRows(
            home,
            ['s1', 's2', 's3'].map(id => buildSessionListRenderableFromSession(createSessionFixture({ id, serverId: home }))),
            { source: 'ordinary', mode: 'replace' },
        );
        boundary.setRows(home, ['s1', 's3']);
        const takeHomeOffline = async () => {
            boundary.setReachable(home, false);
            for (const path of ['/v1/features', '/v1/features/authenticated']) {
                boundary.http.answer(home, path, { select: () => ({ dispatchThenFail: true }) });
            }
            await act(async () => {
                boundary.loseTransport(home);
                deleteServerFeaturesSnapshot({ serverId: home });
            });
            await waitForSessionListQueryState(() => expect(storage.getState().socketStatus).not.toBe('connected'));
        };
        const online = await mount(home);
        try {
            await waitForSessionListQueryState(() => expect(renderedSessionIds(online.state.current)).toEqual(['s1', 's3']));
            await takeHomeOffline();
        } finally { await online.unmount(); }

        const warmRows = Object.values(loadSessionListWarmCacheEntries(home, accountId)).map(buildSessionListRenderableFromCacheEntry);
        expect(warmRows.map(row => row.id).sort()).toEqual(['s1', 's2', 's3']);
        const reload = (scopedAccountId: string, withRows: boolean) => {
            storage.setState({
                sessionListRowsByServerId: {},
                ordinarySessionListMembershipByServerId: {},
                sessionListIndexByServerId: {},
                sessionListQueryMembershipByKey: {},
            });
            setWarmCacheAccountScope(scopedAccountId);
            if (withRows) storage.getState().applyServerScopedSessionListRows(home, warmRows, { source: 'ordinary', mode: 'replace' });
            storage.getState().restoreSessionListQueryMemberships(home, scopedAccountId);
        };

        // Feature support is still unknown after the transport loss. Only the exact retained membership can render.
        reload(accountId, true);
        const offline = await mount(home);
        try {
            await waitForSessionListQueryState(() => expect(renderedSessionIds(offline.state.current)).toEqual(['s1', 's3']));
            expect(offline.state.current?.coverageComplete).toBe(false);
        } finally { await offline.unmount(); }

        reload(accountId, false);
        const rowless = await mount(home);
        try {
            await waitForSessionListQueryState(() => expect(rowless.state.current?.statesByServerId[home]).toBeDefined());
            expect(rowless.state.current?.source).toBeNull();
            expect(rowless.state.current?.coverageComplete).toBe(false);
        } finally { await rowless.unmount(); }

        const replacementAccountId = 'replacement-account';
        boundary.setReachable(home, true);
        await boundary.setFollowingEnabled(home, true);
        await boundary.switchAccount(home, replacementAccountId);
        await waitForSessionListQueryState(() => expect(boundary.socket(home).connected).toBe(true));
        await takeHomeOffline();
        // Keep the original ordinary row objects so only the membership's Account boundary decides what renders.
        reload(replacementAccountId, true);
        const otherAccount = await mount(home);
        try {
            await waitForSessionListQueryState(() => expect(otherAccount.state.current?.statesByServerId[home]).toBeDefined());
            expect(renderedSessionIds(otherAccount.state.current) ?? []).toEqual([]);
            expect(otherAccount.state.current?.coverageComplete).toBe(false);
        } finally { await otherAccount.unmount(); }
    });
});
