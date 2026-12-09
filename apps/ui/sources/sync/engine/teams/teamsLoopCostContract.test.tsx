import * as React from 'react';
import { act } from 'react-test-renderer';
import { TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/changes';
import type { TeamGroupV1, TeamInvitationRowV1, TeamMembershipV1, TeamSummaryV1 } from '@happier-dev/protocol/teams';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
    createRenderCommitCounter,
    renderHook,
    standardCleanup,
    teamGroupFixture,
    teamMembershipFixture,
    teamSummaryFixture,
    useRenderCommitCounter,
} from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);

const runtimeFetchMock = vi.fn<(request: { url: string; init: RequestInit | undefined }) => Promise<Response>>();

const { createServerAccountScope } = await import('@/sync/domains/scope/serverAccountScope');
const { setActiveServerId } = await import('@/sync/domains/server/serverProfiles');
const { createTeamAddress } = await import('@/sync/domains/teams/teamAddress');
const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
const {
    applyTeamGroupProjection,
    applyTeamMembersPage,
    applyTeamProjection,
    getTeamGroupSnapshot,
    getTeamMembersSnapshot,
    getTeamSnapshot,
    resetTeamsSnapshotsForTests,
    subscribeTeamsSnapshots,
    teamMembersQueryKey,
} = await import('@/sync/store/teams/teamsSnapshots');
const {
    observeTeam,
    observeTeamGroup,
    observeTeamMembers,
    observeTeamsDirectory,
    resetTeamsDirectoryEngineForTests,
} = await import('./teamsDirectoryEngine');
const { useTeamInvitations } = await import('@/hooks/teams/useTeamInvitations');
const { useTeamGroupMembers } = await import('@/hooks/teams/useTeamGroups');
const { useTeamMemberGroups } = await import('@/hooks/teams/useTeamMemberGroups');
const { useTeamPlanRead } = await import('@/components/settings/teams/plan/useTeamPlanRead');

function team(id: string, name = `Team ${id}`): TeamSummaryV1 {
    return teamSummaryFixture({ id, name, viewerRole: 'member' });
}

function group(teamId: string, id: string, name = `Group ${id}`): TeamGroupV1 {
    return teamGroupFixture({ id, teamId, name, memberCount: 1 });
}

function member(teamId: string, id: string): TeamMembershipV1 {
    return teamMembershipFixture({ id, teamId, accountId: `acc-${id}` });
}

async function addTeamsHome(name: string, serverUrl: string): Promise<string> {
    const serverId = await home.addHome({ serverUrl, name, accountId: 'account', teamsEnabled: true });
    for (const path of [
        '/v1/teams/list',
        '/v1/teams/get',
        '/v1/teams/members/list',
        '/v1/teams/groups/get',
        '/v1/teams/groups/members/list',
        '/v1/teams/members/groups/list',
        '/v1/teams/invitations/list',
    ]) {
        home.answer(serverId, path, {
            select: async (_input, request) => {
                const response = await runtimeFetchMock(request);
                return { status: response.status, body: await response.json() };
            },
        });
    }
    return serverId;
}

beforeEach(async () => {
    await home.reset();
    runtimeFetchMock.mockReset();
    resetTeamsSnapshotsForTests();
    resetTeamsDirectoryEngineForTests();
});

afterEach(async () => {
    standardCleanup();
    resetTeamsDirectoryEngineForTests();
    resetTeamsSnapshotsForTests();
    vi.clearAllMocks();
    await home.reset();
});

describe('Teams, sharing and billing full-loop UI cost contracts (W26-L)', () => {
    it('refreshes only the woken Team across observed Team/Group/Member snapshots when teamIds is precise', async () => {
        const serverId = await addTeamsHome('Home', 'https://team-scoped-wake.example');
        await setActiveServerId(serverId, { scope: 'device' });
        const scope = createServerAccountScope(serverId, 'account')!;
        const teamIds = Array.from({ length: 8 }, (_, index) => `team-${index + 1}`);
        const addresses = teamIds.map(id => createTeamAddress(serverId, id)!);

        let revision = 0;
        runtimeFetchMock.mockImplementation(async request => {
            const path = new URL(request.url).pathname;
            const body = JSON.parse(String(request.init?.body ?? '{}'));
            if (path === '/v1/teams/list') {
                return new Response(JSON.stringify({
                    items: teamIds.map(id => team(id, `Team ${id} rev ${revision}`)),
                    nextCursor: null,
                }), { status: 200 });
            }
            if (path === '/v1/teams/get') {
                return new Response(JSON.stringify(team(body.teamId, `Team ${body.teamId} rev ${revision}`)), { status: 200 });
            }
            if (path === '/v1/teams/groups/get') {
                return new Response(JSON.stringify(group(body.teamId, body.groupId, `Group ${body.groupId} rev ${revision}`)), { status: 200 });
            }
            if (path === '/v1/teams/members/list') {
                return new Response(JSON.stringify({
                    items: [member(body.teamId, `m-${body.teamId}-${revision}`)],
                    nextCursor: null,
                }), { status: 200 });
            }
            throw new Error(`Unexpected path: ${path}`);
        });

        const releases = [
            observeTeamsDirectory(scope, { v: 1, scope: 'member', archived: 'active' }),
            ...addresses.map(address => observeTeam(scope, address)),
            ...addresses.map(address => observeTeamGroup(scope, address, `g-${address.teamId}`)),
            ...addresses.map(address => observeTeamMembers(scope, address, 'all')),
        ];
        try {
            await waitForHomeGovernance(() => {
                for (const address of addresses) {
                    expect(getTeamSnapshot(scope, address)?.status).toBe('ready');
                    expect(getTeamGroupSnapshot(scope, address, `g-${address.teamId}`)?.status).toBe('ready');
                    expect(getTeamMembersSnapshot(scope, address, teamMembersQueryKey('all'))?.status).toBe('ready');
                }
            });

            const untouchedTeamSnapshots = addresses.slice(1).map(address => getTeamSnapshot(scope, address));
            const untouchedGroupSnapshots = addresses.slice(1).map(address => getTeamGroupSnapshot(scope, address, `g-${address.teamId}`));
            const untouchedMemberSnapshots = addresses.slice(1).map(address => getTeamMembersSnapshot(scope, address, teamMembersQueryKey('all')));
            runtimeFetchMock.mockClear();

            revision = 1;
            publishHomeAccountChange(serverId, [TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1], { teamIds: ['team-1'] });

            await waitForHomeGovernance(() => {
                expect(getTeamSnapshot(scope, addresses[0]!)?.data?.name).toBe('Team team-1 rev 1');
                const groupName = getTeamGroupSnapshot(scope, addresses[0]!, 'g-team-1')?.data?.name;
                expect(groupName?.kind === 'available' && groupName.label.content.t === 'plain' ? groupName.label.content.v : null).toBe('Group g-team-1 rev 1');
                expect(getTeamMembersSnapshot(scope, addresses[0]!, teamMembersQueryKey('all'))?.data?.[0]?.id).toBe('m-team-1-1');
            });

            // Only directory + team-1 (get, group, members) should have fetched; teams 2..8 must have 0 fetches and 0 invalidations.
            const calledPaths = runtimeFetchMock.mock.calls.map(([req]) => {
                const url = new URL(req.url);
                const body = JSON.parse(String(req.init?.body ?? '{}'));
                return `${url.pathname}:${body.teamId ?? 'dir'}`;
            });
            expect(calledPaths.filter(entry => !entry.endsWith(':team-1') && !entry.endsWith(':dir'))).toEqual([]);
            expect(calledPaths.length).toBeLessThanOrEqual(4);

            for (let i = 1; i < addresses.length; i += 1) {
                expect(getTeamSnapshot(scope, addresses[i]!)).toBe(untouchedTeamSnapshots[i - 1]);
                expect(getTeamGroupSnapshot(scope, addresses[i]!, `g-${addresses[i]!.teamId}`)).toBe(untouchedGroupSnapshots[i - 1]);
                expect(getTeamMembersSnapshot(scope, addresses[i]!, teamMembersQueryKey('all'))).toBe(untouchedMemberSnapshots[i - 1]);
            }
        } finally {
            for (const release of releases) release();
        }
    });

    it('emits 0 snapshot notifications and 0 renders on repeated identical Team/Group/Members admissions', async () => {
        const scope = createServerAccountScope('home_a', 'acc_1')!;
        const address = createTeamAddress('home_a', 'team-1')!;
        const teamRow = team('team-1', 'Alpha');
        const groupRow = group('team-1', 'grp-1', 'Core');
        const memberRows = [member('team-1', 'm-1'), member('team-1', 'm-2')];
        const queryKey = teamMembersQueryKey('all');

        applyTeamProjection({ scope, address, team: teamRow, observedAt: 1 });
        applyTeamGroupProjection({ scope, address, group: groupRow, observedAt: 1 });
        applyTeamMembersPage({ scope, address, queryKey, items: memberRows, nextCursor: null });

        const counter = createRenderCommitCounter();
        const subscribe = (listener: () => void) =>
            subscribeTeamsSnapshots(listener, { scopes: [scope], slices: ['team', 'groups', 'members'] });
        const rendered = await renderHook(() => {
            useRenderCommitCounter(counter);
            const t = React.useSyncExternalStore(subscribe, () => getTeamSnapshot(scope, address), () => null);
            const g = React.useSyncExternalStore(subscribe, () => getTeamGroupSnapshot(scope, address, 'grp-1'), () => null);
            const m = React.useSyncExternalStore(subscribe, () => getTeamMembersSnapshot(scope, address, queryKey), () => null);
            return { t, g, m };
        });
        counter.reset();

        for (let i = 0; i < 6; i += 1) {
            await act(async () => {
                applyTeamProjection({ scope, address, team: structuredClone(teamRow), observedAt: i + 2 });
                applyTeamGroupProjection({ scope, address, group: structuredClone(groupRow), observedAt: i + 2 });
                applyTeamMembersPage({ scope, address, queryKey, items: structuredClone(memberRows), nextCursor: null });
            });
        }
        expect(counter.read()).toEqual({ renders: 0, commits: 0 });

        await act(async () => {
            applyTeamProjection({ scope, address, team: { ...teamRow, name: 'Beta' }, observedAt: 20 });
        });
        expect(counter.read().commits).toBe(1);
        expect(rendered.getCurrent().t?.data?.name).toBe('Beta');
        await rendered.unmount();
    });

    it('skips unrelated-Team wakes in useTeamInvitations, useTeamGroupMembers, and useTeamMemberGroups', async () => {
        const serverId = await addTeamsHome('Home', 'https://team-paged-wake.example');
        await setActiveServerId(serverId, { scope: 'device' });
        const scope = createServerAccountScope(serverId, 'account')!;
        const address = createTeamAddress(serverId, 'team-1')!;

        runtimeFetchMock.mockImplementation(async request => {
            const path = new URL(request.url).pathname;
            if (path === '/v1/teams/invitations/list') {
                const items: TeamInvitationRowV1[] = [];
                return new Response(JSON.stringify({
                    items, nextCursor: null, emailDelivery: 'available', linkDelivery: 'available',
                }), { status: 200 });
            }
            if (path === '/v1/teams/groups/members/list' || path === '/v1/teams/members/groups/list') {
                return new Response(JSON.stringify({ items: [], nextCursor: null }), { status: 200 });
            }
            throw new Error(`Unexpected path: ${path}`);
        });

        const hook = await renderHook(() => ({
            invitations: useTeamInvitations({ scope, address, state: null, enabled: true }),
            groupMembers: useTeamGroupMembers({ scope, address, groupId: 'grp-1', enabled: true }),
            memberGroups: useTeamMemberGroups({ scope, address, membershipId: 'mem-1', enabled: true }),
        }));
        try {
            await waitForHomeGovernance(() => {
                expect(hook.getCurrent().invitations.status).toBe('ready');
                expect(hook.getCurrent().groupMembers.status).toBe('ready');
                expect(hook.getCurrent().memberGroups.status).toBe('ready');
            });
            const readsAfterMount = runtimeFetchMock.mock.calls.length;
            expect(readsAfterMount).toBe(3);

            // An unrelated Team wake must trigger 0 refetches across all three paged lists.
            publishHomeAccountChange(serverId, [TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1], { teamIds: ['team-other'] });
            await new Promise(resolve => setTimeout(resolve, 40));
            expect(runtimeFetchMock.mock.calls.length).toBe(readsAfterMount);

            // A wake for this exact Team refreshes all three.
            publishHomeAccountChange(serverId, [TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1], { teamIds: ['team-1'] });
            await waitForHomeGovernance(() => {
                expect(runtimeFetchMock.mock.calls.length).toBe(readsAfterMount + 3);
            });
        } finally {
            await hook.unmount();
        }
    });

    it('coalesces concurrent and remounted useTeamPlanRead calls and ignores unrelated Team/Home wakes', async () => {
        const scope = createServerAccountScope('home_plan', 'acc_plan')!;
        const address = createTeamAddress('home_plan', 'team-plan-1')!;
        const context = { scope, address } as Parameters<typeof useTeamPlanRead>[0];

        let resolveRead: ((value: { kind: 'succeeded'; value: { seats: number } }) => void) | null = null;
        const readSeats = vi.fn(async () => new Promise<{ kind: 'succeeded'; value: { seats: number } }>(resolve => {
            resolveRead = resolve;
        }));

        // Two components mounting simultaneously for the same Team must coalesce into 1 HTTP request.
        const first = await renderHook(() => useTeamPlanRead(context, readSeats, true));
        const second = await renderHook(() => useTeamPlanRead(
            { scope: { ...scope }, address: { ...address } } as Parameters<typeof useTeamPlanRead>[0],
            readSeats,
            true,
        ));
        expect(readSeats).toHaveBeenCalledTimes(1);

        await act(async () => {
            resolveRead?.({ kind: 'succeeded', value: { seats: 5 } });
            await Promise.resolve();
        });
        expect(first.getCurrent().value).toEqual({ seats: 5 });
        expect(second.getCurrent().value).toEqual({ seats: 5 });

        // Unrelated Team wake and unrelated Home wake must trigger 0 reads.
        await act(async () => {
            publishHomeAccountChange('home_plan', [TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1], { teamIds: ['team-other'] });
            publishHomeAccountChange('home_other', [TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1], { teamIds: ['team-plan-1'] });
            await Promise.resolve();
        });
        expect(readSeats).toHaveBeenCalledTimes(1);

        // Navigating to a sibling tab (unmount + remount while retained & no wake) reuses the settled snapshot with 0 extra reads.
        await second.unmount();
        const third = await renderHook(() => useTeamPlanRead(context, readSeats, true));
        expect(third.getCurrent().value).toEqual({ seats: 5 });
        expect(third.getCurrent().loading).toBe(false);
        expect(readSeats).toHaveBeenCalledTimes(1);

        // A real wake for this Team triggers exactly 1 coalesced refresh for all mounted consumers.
        readSeats.mockResolvedValueOnce({ kind: 'succeeded', value: { seats: 8 } });
        await act(async () => {
            publishHomeAccountChange('home_plan', [TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1], { teamIds: ['team-plan-1'] });
            await Promise.resolve();
        });
        await waitForHomeGovernance(() => {
            expect(first.getCurrent().value).toEqual({ seats: 8 });
            expect(third.getCurrent().value).toEqual({ seats: 8 });
        });
        expect(readSeats).toHaveBeenCalledTimes(2);

        await first.unmount();
        await third.unmount();
    });
});
