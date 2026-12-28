import { buildMachineCollection } from '@/components/settings/machines/collection/machineCollectionModel';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { normalizeSessionListFilterV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';

import { act, createSessionFixture, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storageStore';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import * as activityOverview from '@/activity/source/buildActivityOverviewFromSource';
import {
    MachineWorkingCountsProvider,
    useMachineWorkingCount,
    useMachineRosterWorkingTotal,
} from './machineWorkingCounts';
import { listAutomationDefinitions } from '@/sync/api/automations/apiAutomations';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { useWorkspaceOpenActions } from '@/components/appShell/workspace/useWorkspaceOpenActions';
import { useVisibleSessionListViewState } from '@/hooks/session/useVisibleSessionListViewState';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import * as orderingState from '@/sync/domains/session/listing/sessionListOrderingStateV1';
import * as workspaceOrderState from '@/sync/domains/session/listing/sessionWorkspaceOrderStateV1';
import * as visibleProjection from '@/sync/domains/session/listing/computeVisibleSessionListIndex';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({ splitStreamingRevealTextParts: () => [] }));

const NOW_MS = 1_700_000_000_000;
const initialState = storage.getState();
const roster = buildMachineCollection({
    groupedByHome: false,
    groups: [{ serverId: 'server-a', serverName: 'Home A', status: 'idle',
        machines: Array.from({ length: 10 }, (_, index) => `m-${index}`).map(id => createMachineFixture({ id })) }],
    managedByServerId: {},
}).sections;

function makeSession(id: string, machineId: string, thinking: boolean) {
    return createSessionFixture({
        id,
        serverId: 'server-a',
        active: true,
        presence: 'online',
        thinking,
        thinkingAt: NOW_MS - 1_000,
        activeAt: NOW_MS - 1_000,
        updatedAt: NOW_MS - 1_000,
        metadata: { ...createSessionFixture().metadata!, machineId },
    });
}

function publishSessions(sessions: ReturnType<typeof createSessionFixture>[]) {
    storage.getState().applyServerScopedSessionListRows(
        'server-a',
        sessions.map(value => buildSessionListRenderableFromSession(value)),
        { source: 'ordinary', mode: 'append' },
    );
}

describe('W31-R live projection and fetch perf cost contracts', () => {
    beforeEach(() => {
        vi.spyOn(Date, 'now').mockReturnValue(NOW_MS);
        storage.setState({
            isDataReady: true,
            sessions: {},
            sessionListRowsByServerId: {},
            ordinarySessionListMembershipByServerId: {},
            sessionListIndexByServerId: {},
            concurrentSessionListCacheByServerId: {},
        });
    });

    afterEach(async () => {
        await standardCleanup();
        storage.setState(initialState, true);
        vi.restoreAllMocks();
    });

    it('updates MachineWorkingCounts incrementally in O(changed) instead of rescanning all 100 sessions', async () => {
        const sessions = Array.from({ length: 100 }, (_, i) =>
            makeSession(`s-${i}`, `m-${i % 10}`, i < 5),
        );
        publishSessions(sessions);

        function Probe() {
            const m0 = useMachineWorkingCount({ serverId: 'server-a', machineId: 'm-0' });
            const total = useMachineRosterWorkingTotal(roster);
            return React.createElement('Probe', { testID: 'probe', m0, total });
        }

        const screen = await renderScreen(
            <MachineWorkingCountsProvider>
                <Probe />
            </MachineWorkingCountsProvider>,
        );
        expect(screen.findByTestId('probe')?.props.total).toBe(5);

        let visitedCount = 0;
        const origWalk = activityOverview.forEachActivitySummaryCandidate;
        const walkSpy = vi.spyOn(activityOverview, 'forEachActivitySummaryCandidate').mockImplementation((params, visit) => {
            return origWalk(params, (candidate) => {
                visitedCount += 1;
                visit(candidate);
            });
        });

        // Update 1 single session out of 100: incremental projector must visit O(1) sessions, NOT all 100.
        await act(async () => {
            publishSessions([{ ...sessions[10]!, seq: 2, thinking: true }]);
        });

        expect(screen.findByTestId('probe')?.props.total).toBe(6);
        expect(screen.findByTestId('probe')?.props.m0).toBe(2);
        expect(visitedCount).toBeLessThanOrEqual(4);
        walkSpy.mockRestore();
    });

    it('coalesces concurrent in-flight listAutomationDefinitions reads even without readTransport while keeping post-settlement reads fresh', async () => {
        const credentials: AuthCredentials = { token: 'tok-w31r', secret: 'sec-w31r' };
        let resolveFirst!: (response: Response) => void;
        let fetchCount = 0;
        const request = vi.fn(async () => {
            fetchCount += 1;
            if (fetchCount === 1) {
                return await new Promise<Response>((resolve) => {
                    resolveFirst = resolve;
                });
            }
            return Response.json({ automations: [], nextCursor: null });
        });
        const context = { serverId: 'home-w31r', request };

        const fiveConcurrent = Promise.all([
            listAutomationDefinitions(credentials, { limit: 100 }, context),
            listAutomationDefinitions(credentials, { limit: 100 }, context),
            listAutomationDefinitions(credentials, { limit: 100 }, context),
            listAutomationDefinitions(credentials, { limit: 100 }, context),
            listAutomationDefinitions(credentials, { limit: 100 }, context),
        ]);

        // Wait a microtask for single-flight dispatch.
        await Promise.resolve();
        await Promise.resolve();
        expect(request).toHaveBeenCalledTimes(1);

        resolveFirst(Response.json({ automations: [], nextCursor: null }));
        const results = await fiveConcurrent;
        expect(results).toHaveLength(5);
        expect(request).toHaveBeenCalledTimes(1);
        // Each caller receives an independent automations array wrapper.
        expect(results[0]!.automations).not.toBe(results[1]!.automations);

        // Post-settlement read MUST still fetch fresh (zero TTL cache).
        await listAutomationDefinitions(credentials, { limit: 100 }, context);
        expect(request).toHaveBeenCalledTimes(2);
    });

    it('keeps useWorkspaceOpenActions items and presentationItems referentially stable when inactive', async () => {
        let tick = 0;
        const rendered = await renderHook(() => {
            void tick;
            return useWorkspaceOpenActions(null);
        });
        const first = rendered.getCurrent();

        tick = 1;
        await rendered.rerender();
        const second = rendered.getCurrent();

        expect(second.items).toBe(first.items);
        expect(second.presentationItems).toBe(first.presentationItems);
        await rendered.unmount();
    });

    it('skips project/workspace order normalization when collapsing a group or while Session List surface is inactive', async () => {
        const serverId = getActiveServerSnapshot().serverId;
        storage.getState().applySettingsLocal({ sessionListLayoutV1: 'projects' });
        storage.getState().applySessions([
            createSessionFixture({ id: 'sess-1', serverId, metadata: { path: '/repo-a', host: 'host-a' } }),
            createSessionFixture({ id: 'sess-2', serverId, metadata: { path: '/repo-b', host: 'host-a' } }),
        ]);
        const state = storage.getState();
        storage.getState().applyServerScopedSessionListRows(
            serverId,
            Object.values(state.sessionListRowsByServerId[serverId] ?? {}),
            { source: 'ordinary', mode: 'replace' },
        );

        const groupOrderSpy = vi.spyOn(orderingState, 'normalizeSessionListGroupOrderV1ForIndexSource');
        const workspaceOrderSpy = vi.spyOn(workspaceOrderState, 'normalizeSessionWorkspaceOrderV1ForSource');
        const computeSpy = vi.spyOn(visibleProjection, 'computeVisibleSessionListProjection');

        let active = true;
        let filterVersion = 0;
        const hook = await renderHook(() => useVisibleSessionListViewState('all', {
            collapseContextKey: 'w31r-test',
            sessionListSurfaceDataActive: active,
            workFilter: normalizeSessionListFilterV1({
                scope: 'all_accessible',
                startedBy: [],
                source: 'all',
                homeServerIds: [serverId],
                ...(filterVersion >= 0 ? {} : {}),
            }),
        }));

        expect(hook.getCurrent().visibleSessionListIndex?.length).toBeGreaterThan(0);
        groupOrderSpy.mockClear();
        workspaceOrderSpy.mockClear();
        computeSpy.mockClear();
        const firstIndex = hook.getCurrent().visibleSessionListIndex;

        // Toggling collapsed groups must NOT recompute normalizeSessionListGroupOrderV1ForIndexSource
        // (collapsedGroupKeysV1 is unused inside normalizedGroupOrder!).
        const { collapsedGroupsState } = await import('@/sync/domains/state/disclosureUiState');
        const { buildSessionListCollapseKey } = await import('@/sync/domains/session/listing/sessionListCollapseState');
        await act(async () => {
            collapsedGroupsState.set(buildSessionListCollapseKey('w31r-test', 'group-a'), true);
        });
        expect(groupOrderSpy).toHaveBeenCalledTimes(0);

        // Re-render 5 times with fresh structurally-equal workFilter object (e.g. modal open/close transitions):
        // must reuse cached projection with 0 full recomputations!
        computeSpy.mockClear();
        for (let i = 1; i <= 5; i += 1) {
            filterVersion = i;
            await hook.rerender();
        }
        expect(hook.getCurrent().visibleSessionListIndex).toBe(firstIndex);
        expect(computeSpy).toHaveBeenCalledTimes(0);

        // Covered/inactive Session List stays mounted (never unmounted) and retains its last visible index
        // without re-running project/workspace order normalization.
        active = false;
        await hook.rerender();
        expect(hook.getCurrent().visibleSessionListIndex).toBe(firstIndex);
        expect(groupOrderSpy).toHaveBeenCalledTimes(0);
        expect(workspaceOrderSpy).toHaveBeenCalledTimes(0);

        await hook.unmount();
    });
});
