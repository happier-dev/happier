import { useLayoutEffect } from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { bindHomeDomainActionHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainActionFamily';
import { TEAM_SHARED_RESOURCES_SUMMARY_ACTION_ID_V1 } from '@happier-dev/protocol/teams/actionIdsV1';
import { TeamSharedResourcesSummaryInputV1Schema } from '@happier-dev/protocol/teams/teamShareableResourceKindV1';
import { PROJECT_SOURCES_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/changes';
import { UpdateContainerSchema } from '@happier-dev/protocol/updates';
import { renderHook, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
const { useTeamSharedResourcesSummary } = await import('./useTeamSharedResourcesSummary');
const { resetTeamActionClientForTests } = await import('@/sync/ops/teams/teamActionClient');
const { publishHomeAccountChange, publishHomeAccountChangeWake } = await import('@/sync/runtime/orchestration/homeAccountChange');
const { planSyncActionsFromChanges, plannedChangesAffectTeamSharedResources } = await import('@/sync/runtime/orchestration/changesPlanner');

beforeEach(async () => { resetTeamActionClientForTests(); await home.reset(); });
afterEach(async () => { standardCleanup(); resetTeamActionClientForTests(); await home.reset(); });

it('keeps observed Team counts current without requesting summaries for private Session cursor wakes', async () => {
    const accountId = 'cursor-reader';
    const serverId = await home.addHome({ name: 'Cursor Home', serverUrl: 'https://cursor-summary.example.test', accountId, teamsEnabled: true });
    const scope = { serverId, accountId };
    const addresses = ['team-one', 'team-two'].map(teamId => ({ serverId, teamId }));
    const { path } = bindHomeDomainActionHttpRequestV1(
        TEAM_SHARED_RESOURCES_SUMMARY_ACTION_ID_V1, { v: 1, teamId: addresses[0]!.teamId },
    );
    function answer(count: number) {
        home.answer(serverId, path, { select: input => {
            const { teamId } = TeamSharedResourcesSummaryInputV1Schema.parse(input);
            return { body: { teamId, kinds: [{ kind: 'sessions', status: 'available', count }] } };
        } });
    }
    answer(1);
    const invalidations: string[] = [];
    const renderSummary = (address: (typeof addresses)[number]) => renderHook(() => {
        const summary = useTeamSharedResourcesSummary({ scope, address, enabled: true });
        useLayoutEffect(() => {
            if (!summary.isCurrent) invalidations.push(address.teamId);
        }, [summary.isCurrent]);
        return summary;
    });
    const screens = [await renderSummary(addresses[0]!), await renderSummary(addresses[1]!)];
    const settled = (count: number) => waitForHomeGovernance(() => {
        for (const screen of screens) expect(screen.getCurrent()).toMatchObject({
            isCurrent: true, kinds: [{ kind: 'sessions', status: 'available', count }],
        });
    });
    const requestCounts = () => {
        const requested = home.requestsFor(path).map(({ input }) => TeamSharedResourcesSummaryInputV1Schema.parse(input).teamId);
        return addresses.map(({ teamId }) => requested.filter(id => id === teamId).length);
    };
    await settled(1);
    invalidations.length = 0;

    const session = { kind: 'session', entityId: 'some-session', cursor: 14, changedAt: 0 } as const;
    function publishWake(source: 'socket' | 'catch-up-pending', hint?: unknown) {
        const wake = UpdateContainerSchema.parse({
            id: 'wake', seq: 14, createdAt: 0,
            ...(typeof hint === 'object' && hint !== null ? hint : {}),
            body: { t: 'account-change', changeKinds: ['session'], entityIds: [session.entityId] },
        });
        if (wake.body.t !== 'account-change') throw new Error('Expected an Account change wake');
        publishHomeAccountChangeWake(serverId, wake.body, source, undefined, wake);
    }
    function publishPage(hint: unknown, afterCursor?: number) {
        const plan = planSyncActionsFromChanges([{ ...session, hint }], { afterCursor });
        publishHomeAccountChange(serverId, [session.entityId], {
            changeKinds: ['session'], feedPageConsumed: true,
            teamSharedResourcesAffect: plannedChangesAffectTeamSharedResources(plan),
        });
    }
    const quiet = { teamSharedResourcesAffect: false };
    const coalesced = { ...quiet, lastViewedSessionSeq: 4, teamSharedResourcesUnchangedSinceCursor: 11 };
    for (const publish of [
        () => publishWake('socket', quiet),
        () => publishWake('catch-up-pending', quiet),
        () => publishPage(coalesced, 11),
    ]) {
        await act(async () => { publish(); });
        await settled(1);
    }
    expect(requestCounts()).toEqual([1, 1]);
    expect(invalidations).toEqual([]);

    for (const [index, publish] of [
        () => publishPage({ archivedAt: 1 }, 13),
        () => publishPage(coalesced, 10),
        () => publishWake('socket'),
        () => publishWake('socket', { teamSharedResourcesAffect: 'false' }),
        () => publishPage({ ...coalesced, teamSharedResourcesUnchangedSinceCursor: '11' }, 13),
        () => publishPage(null, 13),
        () => publishPage(coalesced),
        () => publishHomeAccountChange(serverId, undefined, { source: 'catch-up-pending' }),
    ].entries()) {
        const count = index + 2;
        answer(count);
        await act(async () => { publish(); });
        await settled(count);
        expect(requestCounts()).toEqual([count, count]);
    }
});

it('counts only on visible demand, existing resource pushes and reopening without loading resource pages', async () => {
    const serverId = await home.addHome({ name: 'Resource Home', serverUrl: 'https://resource-demand.example.test',
        accountId: 'resource-reader', teamsEnabled: true });
    const scope = { serverId, accountId: 'resource-reader' };
    const address = { serverId, teamId: 'selected-team' };
    const request = bindHomeDomainActionHttpRequestV1(TEAM_SHARED_RESOURCES_SUMMARY_ACTION_ID_V1, { v: 1, teamId: address.teamId });
    const answer = (count: number) => ({ teamId: address.teamId, kinds: [
        { kind: 'projectSources', status: 'available', count },
        { kind: 'credentials', status: 'unavailable', count: null, reason: 'team_authentication_required' },
    ] });
    home.answer(serverId, request.path, { body: answer(1) });
    const screen = await renderHook((values: { enabled: boolean }) => useTeamSharedResourcesSummary({
        scope: { ...scope }, address: { ...address }, enabled: values.enabled,
    }), { initialProps: { enabled: false } });
    expect(home.requestsFor(request.path)).toHaveLength(0);
    await screen.rerender({ enabled: true });
    await waitForHomeGovernance(() => expect(screen.getCurrent().isCurrent).toBe(true));
    expect(screen.getCurrent().kinds).toEqual(answer(1).kinds);
    const rows = screen.getCurrent().kinds;
    await screen.rerender({ enabled: true });
    expect(screen.getCurrent().kinds).toBe(rows);
    expect(home.requestsFor(request.path)).toHaveLength(1);
    home.answer(serverId, request.path, { body: answer(2) });
    await act(async () => { publishHomeAccountChange(serverId, [PROJECT_SOURCES_ACCOUNT_CHANGE_ENTITY_ID_V1]); });
    await waitForHomeGovernance(() => expect(screen.getCurrent().kinds).toEqual(answer(2).kinds));
    expect(home.requestsFor(request.path)).toHaveLength(2);
    await screen.rerender({ enabled: false });
    await act(async () => { publishHomeAccountChange(serverId, [PROJECT_SOURCES_ACCOUNT_CHANGE_ENTITY_ID_V1]); });
    expect(home.requestsFor(request.path)).toHaveLength(2);
    await screen.rerender({ enabled: true });
    await waitForHomeGovernance(() => expect(screen.getCurrent().isCurrent).toBe(true));
    expect(home.requestsFor(request.path)).toHaveLength(3);
    expect(home.requests.filter(row => row.path.includes('/projects/sources') || row.path.includes('/artifacts') || row.path.includes('/machines'))).toEqual([]);
    await act(async () => { await home.switchAccount(serverId, 'replacement-reader'); });
    await waitForHomeGovernance(() => expect(screen.getCurrent().kinds).toEqual([]));
    expect(screen.getCurrent().isCurrent).toBe(false);
});

it('never retargets a Team address to another Home credential', async () => {
    const serverId = await home.addHome({ name: 'Selected Home', serverUrl: 'https://resource-scope.example.test',
        accountId: 'scope-reader', teamsEnabled: true });
    const screen = await renderHook(() => useTeamSharedResourcesSummary({
        scope: { serverId, accountId: 'scope-reader' }, address: { serverId: 'another-home', teamId: 'selected-team' }, enabled: true,
    }));
    expect(screen.getCurrent().kinds).toEqual([]);
    expect(screen.getCurrent().isCurrent).toBe(false);
    expect(home.requests.some(row => row.path.includes('/shared-resources/summary'))).toBe(false);
});

it.each([
    { kinds: [] },
    { kinds: [{ kind: 'sessions', status: 'available', count: 4 }] },
] as const)('shows the retained summary on reopening with $kinds', async ({ kinds }) => {
    const serverId = await home.addHome({ name: 'Retained Home', serverUrl: 'https://retained-summary.example.test',
        accountId: 'retained-reader', teamsEnabled: true });
    const scope = { serverId, accountId: 'retained-reader' };
    const address = { serverId, teamId: 'selected-team' };
    const request = bindHomeDomainActionHttpRequestV1(TEAM_SHARED_RESOURCES_SUMMARY_ACTION_ID_V1, { v: 1, teamId: address.teamId });
    const first = { teamId: address.teamId, kinds };
    const second = { teamId: address.teamId, kinds: [{ kind: 'sessions', status: 'available', count: 5 }] } as const;
    home.answer(serverId, request.path, { body: first });
    const firstScreen = await renderHook(() => useTeamSharedResourcesSummary({ scope, address, enabled: true }));
    await waitForHomeGovernance(() => expect(firstScreen.getCurrent().isCurrent).toBe(true));
    await firstScreen.unmount();

    // Nothing changed while it was closed: the retained counts are current and need no second read.
    const unchanged = await renderHook(() => useTeamSharedResourcesSummary({ scope, address, enabled: true }));
    await waitForHomeGovernance(() => expect(unchanged.getCurrent()).toMatchObject({ kinds: first.kinds, isCurrent: true }));
    expect(home.requestsFor(request.path)).toHaveLength(1);
    await unchanged.unmount();

    // A Team change while it is closed keeps the counts on screen but marks them as being read again.
    await act(async () => { publishHomeAccountChange(serverId, [TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1]); });
    let releaseResponse!: () => void;
    const pending = new Promise<void>(resolve => { releaseResponse = resolve; });
    home.answer(serverId, request.path, { body: second, respondAfter: pending });
    // A summary the Home has not changed opens without a new read (21f7d84bc37); this one changed while closed.
    await act(async () => { publishHomeAccountChange(serverId, [PROJECT_SOURCES_ACCOUNT_CHANGE_ENTITY_ID_V1]); });
    const rendered: Array<ReturnType<typeof useTeamSharedResourcesSummary>> = [];
    const reopened = await renderHook(() => {
        const summary = useTeamSharedResourcesSummary({ scope, address, enabled: true });
        useLayoutEffect(() => { rendered.push(summary); });
        return summary;
    });
    expect(rendered[0]).toMatchObject({ kinds: first.kinds, status: 'refreshing', isCurrent: false });
    expect(reopened.getCurrent().kinds).toEqual(first.kinds);
    expect(reopened.getCurrent().status).toBe('refreshing');
    expect(reopened.getCurrent().isCurrent).toBe(false);
    await act(async () => { releaseResponse(); });
    await waitForHomeGovernance(() => expect(reopened.getCurrent()).toMatchObject({
        kinds: second.kinds, status: 'ready', isCurrent: true,
    }));
    await reopened.unmount();
});

it('does not render the retired summary on remount after the same Account replaces its credential', async () => {
    const accountId = 'credential-reader';
    const serverId = await home.addHome({
        name: 'Credential Home', serverUrl: 'https://summary-credential.example.test', accountId, teamsEnabled: true,
    });
    const address = { serverId, teamId: 'selected-team' };
    const request = bindHomeDomainActionHttpRequestV1(TEAM_SHARED_RESOURCES_SUMMARY_ACTION_ID_V1, { v: 1, teamId: address.teamId });
    home.answer(serverId, request.path, {
        body: { teamId: address.teamId, kinds: [{ kind: 'sessions', status: 'available', count: 4 }] },
    });
    const read = () => useTeamSharedResourcesSummary({ scope: { serverId, accountId }, address, enabled: true });
    const first = await renderHook(read);
    await waitForHomeGovernance(() => expect(first.getCurrent().isCurrent).toBe(true));
    await first.unmount();

    await home.switchAccount(serverId, accountId, { currentAccount: true });
    home.answer(serverId, request.path, {
        body: { teamId: address.teamId, kinds: [] }, respondAfter: new Promise<void>(() => {}),
    });
    const rendered: Array<ReturnType<typeof useTeamSharedResourcesSummary>> = [];
    const reopened = await renderHook(() => {
        const summary = read();
        useLayoutEffect(() => { rendered.push(summary); });
        return summary;
    });
    await waitForHomeGovernance(() => expect(home.requestsFor(request.path)).toHaveLength(2));
    expect(rendered[0]).toMatchObject({ kinds: [], status: 'loading', isCurrent: false });
    expect(rendered.every(frame => frame.kinds.length === 0)).toBe(true);
    await reopened.unmount();
});

it('ignores known settings and profile changes while retaining membership, share and recovery refreshes', async () => {
    const serverId = await home.addHome({ name: 'Routing Home', serverUrl: 'https://resource-routing.example.test',
        accountId: 'routing-reader', teamsEnabled: true });
    const scope = { serverId, accountId: 'routing-reader' };
    const address = { serverId, teamId: 'selected-team' };
    const request = bindHomeDomainActionHttpRequestV1(TEAM_SHARED_RESOURCES_SUMMARY_ACTION_ID_V1, { v: 1, teamId: address.teamId });
    home.answer(serverId, request.path, { body: { teamId: address.teamId, kinds: [
        { kind: 'projectSources', status: 'available', count: 1 },
    ] } });
    const screen = await renderHook(() => useTeamSharedResourcesSummary({ scope, address, enabled: true }));
    await waitForHomeGovernance(() => expect(screen.getCurrent().isCurrent).toBe(true));
    const rows = screen.getCurrent().kinds;
    await act(async () => {
        for (let version = 1; version <= 20; version++) {
            publishHomeAccountChangeWake(serverId, { t: 'account-settings-changed', settingsVersion: version }, 'socket');
            publishHomeAccountChangeWake(serverId, { t: 'account-change', changeKinds: ['account'], entityIds: ['public-profile'] }, 'socket');
        }
    });
    expect(home.requestsFor(request.path)).toHaveLength(1);
    expect(screen.getCurrent().kinds).toBe(rows);
    for (const entityId of [TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1, PROJECT_SOURCES_ACCOUNT_CHANGE_ENTITY_ID_V1]) {
        const before = home.requestsFor(request.path).length;
        await act(async () => { publishHomeAccountChangeWake(serverId, {
            t: 'account-change', changeKinds: ['account'], entityIds: [entityId],
        }, 'socket'); });
        await waitForHomeGovernance(() => expect(home.requestsFor(request.path)).toHaveLength(before + 1));
    }
    home.answer(serverId, request.path, { body: { teamId: address.teamId, kinds: [
        { kind: 'sessions', status: 'available', count: 2 },
    ] } });
    await act(async () => { publishHomeAccountChangeWake(serverId, {
        t: 'account-change', changeKinds: ['share'], entityIds: ['shared-session'],
    }, 'socket'); });
    await waitForHomeGovernance(() => expect(home.requestsFor(request.path)).toHaveLength(4));
    await waitForHomeGovernance(() => expect(screen.getCurrent().kinds).toEqual([
        { kind: 'sessions', status: 'available', count: 2 },
    ]));
    await act(async () => { publishHomeAccountChange(serverId, undefined, { source: 'snapshot' }); });
    await waitForHomeGovernance(() => expect(home.requestsFor(request.path)).toHaveLength(5));
    await act(async () => { publishHomeAccountChange(serverId, undefined, { source: 'connected' }); });
    await waitForHomeGovernance(() => expect(home.requestsFor(request.path)).toHaveLength(6));
    await act(async () => { publishHomeAccountChange(serverId); });
    await waitForHomeGovernance(() => expect(home.requestsFor(request.path)).toHaveLength(7));
});
