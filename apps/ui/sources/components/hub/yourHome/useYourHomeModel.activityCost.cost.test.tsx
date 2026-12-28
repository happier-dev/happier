import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
    createMachineFixture,
    createSessionFixture,
    renderHook,
    renderScreen,
    standardCleanup,
} from '@/dev/testkit';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import * as sessionAttention from '@/activity/attention/buildSessionActivityAttention';
import * as inboxPresentation from '@/activity/presentation/buildInboxSessionPresentation';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { buildMachineCollection } from '@/components/settings/machines/collection/machineCollectionModel';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import type { YourHomeModel } from './yourHomeModel';

const network = await installSessionOpsNetworkBoundary();
const { storage } = await import('@/sync/domains/state/storageStore');
const { setActiveServerId } = await import('@/sync/domains/server/serverProfiles');
const { clearMachineRequestReachabilityForTest } = await import(
    '@/sync/domains/machines/reachability/machineReachability'
);
const { useYourHomeModel } = await import('./useYourHomeModel');

const { MachineWorkingCountsProvider, useMachineWorkingCount, useMachineRosterWorkingTotal } = await import(
    '@/components/machines/work/machineWorkingCounts'
);

const NOW_MS = 1_700_000_000_000;
const STALE_SIGNAL_MS = 120_000;
const initialState = storage.getState();

function makeSession(
    id: string,
    serverId: string,
    machineId: string,
    options: Readonly<{ thinking?: boolean; seq?: number }> = {},
) {
    return createSessionFixture({
        id,
        serverId,
        seq: options.seq ?? 1,
        active: true,
        presence: 'online',
        thinking: options.thinking ?? false,
        thinkingAt: options.thinking ? NOW_MS - 1_000 : 0,
        activeAt: NOW_MS - 1_000,
        updatedAt: NOW_MS - 1_000,
        metadata: { ...createSessionFixture().metadata!, machineId },
    });
}

function publishServerRows(
    serverId: string,
    sessions: readonly ReturnType<typeof createSessionFixture>[],
) {
    storage.getState().applyServerScopedSessionListRows(
        serverId,
        sessions.map((session) => buildSessionListRenderableFromSession(session)),
        { source: 'ordinary', mode: 'append' },
    );
}

describe('useYourHomeModel activity projection cost contract', () => {
    beforeEach(() => {
        vi.spyOn(Date, 'now').mockReturnValue(NOW_MS);
    });

    afterEach(async () => {
        await standardCleanup();
        storage.setState(initialState, true);
        clearMachineRequestReachabilityForTest();
        vi.useRealTimers();
        vi.restoreAllMocks();
        network.resetRequests();
    });

    afterAll(() => network.dispose());

    it('avoids duplicate corpus walks on mount and scales O(1) with changed sessions', async () => {
        const home = await network.addHome('https://your-home-cost-a.test', 'account-home');
        const otherHome = await network.addHome('https://your-home-cost-b.test', 'account-other');
        setActiveServerId(home.id);

        const m1 = createMachineFixture({ id: 'studio-1', active: true, activeAt: NOW_MS });
        const m2 = createMachineFixture({ id: 'studio-2', active: true, activeAt: NOW_MS });
        const scope = { serverId: home.id, accountId: 'account-home' };
        storage.setState((state) => ({
            isDataReady: true,
            profileScope: scope,
            profile: { ...state.profile, id: scope.accountId },
            sessions: {},
            sessionListRowsByServerId: {},
            ordinarySessionListMembershipByServerId: {},
            sessionListIndexByServerId: {},
            concurrentSessionListCacheByServerId: {},
        }));
        storage.getState().applyMachines([m1, m2], true, {
            sourceServerId: scope.serverId,
            sourceAccountId: scope.accountId,
        });

        const homeSessions = Array.from({ length: 40 }, (_, index) =>
            makeSession(`s-${index}`, home.id, index % 2 === 0 ? m1.id : m2.id, {
                thinking: index < 10,
            }),
        );
        const otherSessions = Array.from({ length: 10 }, (_, index) =>
            makeSession(`other-${index}`, otherHome.id, 'other-machine', {
                thinking: index < 5,
            }),
        );
        publishServerRows(home.id, homeSessions);
        publishServerRows(otherHome.id, otherSessions);

        // Observe real owner calls without replacing internal behavior.
        const attentionSpy = vi.spyOn(sessionAttention, 'buildSessionActivityAttention');
        const inboxSpy = vi.spyOn(inboxPresentation, 'classifyInboxSessionCandidate');

        const hook = await renderHook(() => useYourHomeModel());
        expect(hook.getCurrent().online).toBe(2);
        expect(hook.getCurrent().working).toBe(10);
        expect(hook.getCurrent().needsYou).toBe(0);

        // Initial projection must classify each active-Home session once (never a second corpus walk
        // through buildActivityOverviewSummaryFromSource or any Inbox classification).
        expect(attentionSpy.mock.calls.length).toBeLessThanOrEqual(homeSessions.length);
        expect(inboxSpy).toHaveBeenCalledTimes(0);

        attentionSpy.mockClear();
        inboxSpy.mockClear();

        // Updating 1 session on the active Home must classify only that 1 session (O(1)).
        const target = homeSessions[20]!;
        await act(async () => {
            publishServerRows(home.id, [
                makeSession(target.id, home.id, m1.id, { thinking: true, seq: 2 }),
            ]);
        });
        expect(hook.getCurrent().working).toBe(11);
        expect(attentionSpy.mock.calls.length).toBe(1);
        expect(inboxSpy).toHaveBeenCalledTimes(0);

        // Updating a session on another Home must do zero active-Home work and keep model identity.
        attentionSpy.mockClear();
        inboxSpy.mockClear();
        const settledModel = hook.getCurrent();
        const foreign = otherSessions[0]!;
        await act(async () => {
            publishServerRows(otherHome.id, [
                makeSession(foreign.id, otherHome.id, 'other-machine', { thinking: false, seq: 2 }),
            ]);
        });
        expect(hook.getCurrent()).toBe(settledModel);
        expect(attentionSpy.mock.calls.length).toBe(0);
        expect(inboxSpy).toHaveBeenCalledTimes(0);

        await hook.unmount();
    });

    it('moves working Sessions across Machine counts when the replacement link is published', async () => {
        const home = await network.addHome('https://your-home-replacement.test', 'account-home');
        setActiveServerId(home.id);
        const scope = { serverId: home.id, accountId: 'account-home' };
        const original = createMachineFixture({ id: 'original', active: true, activeAt: NOW_MS });
        const replacement = createMachineFixture({ id: 'replacement', active: true, activeAt: NOW_MS });
        await publishMachineInventoryForTest(scope, [original, replacement]);
        storage.setState({ isDataReady: true });
        publishServerRows(home.id, Array.from({ length: 1_000 }, (_, index) =>
            makeSession(`work-${index}`, home.id, original.id, { thinking: index === 0 })));

        const roster = buildMachineCollection({
            groupedByHome: false,
            groups: [{ serverId: home.id, serverName: 'Home', status: 'idle', machines: [replacement] }],
            managedByServerId: {},
        }).sections;
        let homeModel: YourHomeModel | undefined;
        function Probe() {
            const oldCount = useMachineWorkingCount({ serverId: home.id, machineId: original.id });
            const newCount = useMachineWorkingCount({ serverId: home.id, machineId: replacement.id });
            const rosterCount = useMachineRosterWorkingTotal(roster);
            homeModel = useYourHomeModel();
            return React.createElement('Counts', { testID: 'counts', oldCount, newCount, rosterCount });
        }
        const screen = await renderScreen(<MachineWorkingCountsProvider><Probe /></MachineWorkingCountsProvider>);
        const read = () => ({
            machine: screen.findByTestId('counts')?.props.oldCount,
            replacement: screen.findByTestId('counts')?.props.newCount,
            roster: screen.findByTestId('counts')?.props.rosterCount,
            home: homeModel?.machines.find(row => row.id === replacement.id)?.working,
            homeTotal: homeModel?.working,
        });
        expect(read()).toEqual({ machine: 1, replacement: 0, roster: 0, home: 0, homeTotal: 1 });

        const attention = vi.spyOn(sessionAttention, 'buildSessionActivityAttention');
        const initial = homeModel;
        const publishOriginal = (change: Partial<typeof original>) => {
            storage.setState(state => ({
                machines: { ...state.machines, [original.id]: { ...state.machines[original.id]!, ...change } },
                machineListByServerId: { ...state.machineListByServerId,
                    [home.id]: state.machineListByServerId[home.id]!.map(row =>
                        row.id === original.id ? { ...row, ...change } : row),
                },
            }));
        };
        await act(async () => publishOriginal({ metadata: { ...original.metadata!, platform: 'linux-alt' } }));
        expect(homeModel).toBe(initial);
        expect(attention).toHaveBeenCalledTimes(0);

        await act(async () => publishOriginal({ replacedByMachineId: replacement.id }));
        expect(read()).toEqual({ machine: 0, replacement: 1, roster: 1, home: 1, homeTotal: 1 });
    });

    it('suspends live projection work while hidden and catches up on re-presentation', async () => {
        const home = await network.addHome('https://your-home-hidden.test', 'account-home');
        setActiveServerId(home.id);
        const machine = createMachineFixture({ id: 'studio-hidden', active: true, activeAt: NOW_MS });
        const scope = { serverId: home.id, accountId: 'account-home' };
        storage.setState((state) => ({
            isDataReady: true,
            profileScope: scope,
            profile: { ...state.profile, id: scope.accountId },
            sessions: {},
            sessionListRowsByServerId: {},
            ordinarySessionListMembershipByServerId: {},
            sessionListIndexByServerId: {},
            concurrentSessionListCacheByServerId: {},
        }));
        storage.getState().applyMachines([machine], true, {
            sourceServerId: scope.serverId,
            sourceAccountId: scope.accountId,
        });

        const s1 = makeSession('hidden-s1', home.id, machine.id, { thinking: false });
        publishServerRows(home.id, [s1]);

        let latest = null as YourHomeModel | null;
        const Probe = React.memo(function Probe() {
            latest = useYourHomeModel();
            return null;
        });

        const tree = (active: boolean) => (
            <PluginSurfaceFocusEligibilityProvider active={active}>
                <Probe />
            </PluginSurfaceFocusEligibilityProvider>
        );

        const screen = await renderScreen(tree(true));
        expect(latest?.working).toBe(0);

        await screen.update(tree(false));
        const attentionSpy = vi.spyOn(sessionAttention, 'buildSessionActivityAttention');
        for (let seq = 2; seq <= 6; seq += 1) {
            await act(async () => {
                publishServerRows(home.id, [
                    makeSession(s1.id, home.id, machine.id, { thinking: true, seq }),
                ]);
            });
        }
        expect(attentionSpy).not.toHaveBeenCalled();
        expect(latest?.working).toBe(0);

        await screen.update(tree(true));
        expect(latest?.working).toBe(1);
    });

    it('retires expired personal-attention need state across the freshness boundary', async () => {
        const home = await network.addHome('https://your-home-boundary.test', 'account-home');
        setActiveServerId(home.id);
        vi.useFakeTimers();
        vi.setSystemTime(NOW_MS);

        const machine = createMachineFixture({ id: 'studio-boundary', active: true, activeAt: NOW_MS });
        const createdAt = NOW_MS - 1_000;
        const pendingSession = createSessionFixture({
            id: 'legacy-need',
            serverId: home.id,
            viewer: undefined,
            active: true,
            presence: 'online',
            createdAt,
            updatedAt: createdAt,
            activeAt: createdAt,
            lastViewedSessionSeq: 1,
            metadata: { ...createSessionFixture().metadata!, machineId: machine.id },
            agentState: {
                requests: {
                    ask_1: {
                        tool: 'AskUserQuestion',
                        kind: 'user_action',
                        arguments: {},
                        createdAt,
                    },
                },
                completedRequests: {},
            },
        });
        const scope = { serverId: home.id, accountId: 'account-home' };
        storage.setState((state) => ({
            isDataReady: true,
            profileScope: scope,
            profile: { ...state.profile, id: scope.accountId },
            sessions: { [pendingSession.id]: pendingSession },
            sessionListRowsByServerId: {
                [home.id]: {
                    [pendingSession.id]: buildSessionListRenderableFromSession(pendingSession),
                },
            },
            ordinarySessionListMembershipByServerId: { [home.id]: [pendingSession.id] },
            sessionListIndexByServerId: {},
            concurrentSessionListCacheByServerId: {},
        }));
        storage.getState().applyMachines([machine], true, {
            sourceServerId: scope.serverId,
            sourceAccountId: scope.accountId,
        });

        const hook = await renderHook(() => useYourHomeModel());
        expect(hook.getCurrent().needsYou).toBe(1);

        await act(async () => {
            await vi.advanceTimersByTimeAsync(STALE_SIGNAL_MS + 100);
        });
        expect(hook.getCurrent().needsYou).toBe(0);

        await hook.unmount();
    });
});
