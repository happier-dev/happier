import * as React from 'react';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { accountDisplayProfileFixture, collectRenderedTestIds, renderScreen, standardCleanup, teamCapabilitiesFixture, teamMembershipFixture, teamSummaryFixture } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { commitPreferredLanguage } from '@/text/preferredLanguage';

import { installSettingsViewCommonModuleMocks } from '../../settingsViewTestHelpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const routerPush = vi.hoisted(() => vi.fn());
const routerReplace = vi.hoisted(() => vi.fn());
const virtualizedBoundary = vi.hoisted(() => ({
    props: null as Record<string, unknown> | null,
    mountLimit: Number.POSITIVE_INFINITY,
    updateViewport: null as (() => void) | null,
}));
const navigationState = vi.hoisted(() => ({
    focused: true,
    listeners: new Set<() => void>(),
}));

// Native recycling is the boundary; keep the app's list normalization and adapters real.
vi.mock('@legendapp/list/react-native', async () => {
    const { createLegendListModuleMock } = await import('@/dev/testkit/mocks/legendList');
    const boundary = await createLegendListModuleMock({
        get renderItemLimit() { return virtualizedBoundary.mountLimit; },
        onCommit: props => { virtualizedBoundary.props = props; },
    });
    // A native viewport can unmount the initiating row while its confirmation is open.
    const LegendList = React.forwardRef<unknown, React.ComponentProps<typeof boundary.LegendList>>((props, ref) => {
        const [, setViewport] = React.useState(0);
        virtualizedBoundary.updateViewport = () => setViewport(value => value + 1);
        return React.createElement(boundary.LegendList, { ...props, ref });
    });
    return { ...boundary, LegendList };
});

vi.mock('expo-router/build/react-navigation/native/index', async () => {
    const { createReactNavigationNativeMock } = await import('@/dev/testkit/mocks/reactNavigation');
    const subscribe = (listener: () => void) => {
        navigationState.listeners.add(listener);
        return () => { navigationState.listeners.delete(listener); };
    };
    const focused = () => navigationState.focused;
    return {
        ...createReactNavigationNativeMock(),
        useIsFocused: () => React.useSyncExternalStore(subscribe, focused, focused),
    };
});

installSettingsViewCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        const { createCapturingFlatListMock } = await import('@/dev/testkit/mocks/virtualizedList');
        return createReactNativeWebMock(createCapturingFlatListMock({ renderItemLimit: 8 }).module);
    },
    storage: 'real',
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        const { usePreferredLanguage } = await import('@/text/usePreferredLanguage');
        return { ...createTextModuleMock(), usePreferredLanguage };
    },
    router: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        return createExpoRouterMock({ router: { push: routerPush, replace: routerReplace } }).module;
    },
});

const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { resetTeamsSnapshotsForTests } = await import('@/sync/store/teams/teamsSnapshots');
const { resetTeamsDirectoryEngineForTests } = await import('@/sync/engine/teams/teamsDirectoryEngine');
const { TeamMembersScreen } = await import('./TeamMembersScreen');
const { TeamMembersCollectionRail } = await import('./TeamMembersCollectionRail');
const { NavigationContext, useNavigation } = await import('expo-router/build/react-navigation/native/index');
const { SessionCockpitChromeRegistryProvider, useSessionCockpitBottomChromeHeightSetter } = await import('@/components/workspaceCockpit/session/SessionCockpitChromeRegistry');
const { HappierListDetailLayout } = await import('@happier-dev/plugin-ui/presentation');

const TEAM_GET_PATH = '/v1/teams/get';
const MEMBERS_LIST_PATH = '/v1/teams/members/list';

async function renderMembers(serverId: string, split = false, bottomChromeHeight = 0) {
    function FloatingTabBar() {
        const setHeight = useSessionCockpitBottomChromeHeightSetter();
        React.useEffect(() => setHeight(bottomChromeHeight), [setHeight]);
        return null;
    }
    function NativeRoute({ children }: React.PropsWithChildren) {
        return (
            <SessionCockpitChromeRegistryProvider>
                <FloatingTabBar />
                <NavigationContext.Provider value={useNavigation()}>{children}</NavigationContext.Provider>
            </SessionCockpitChromeRegistryProvider>
        );
    }
    const page = <TeamMembersScreen serverId={serverId} teamId="team-1" />;
    return renderScreen(split ? <HappierListDetailLayout testID="members-test-layout" list={null} detail={page} minListWidth={264} minDetailWidth={480} preferredListRatio={0.3} /> : page, { wrapper: NativeRoute });
}

async function addHome(team: ReturnType<typeof teamSummaryFixture>): Promise<string> {
    const serverId = await harness.addHome({
        name: 'Home A',
        serverUrl: 'https://home-a.example',
        accountId: 'account-ada',
        teamsEnabled: true,
    });
    await harness.selectHomes([serverId]);
    harness.answer(serverId, TEAM_GET_PATH, { body: team });
    return serverId;
}

async function waitForTestId(
    screen: Awaited<ReturnType<typeof renderMembers>>,
    testID: string,
): Promise<void> {
    await vi.waitFor(() => {
        expect(collectRenderedTestIds(screen.tree.toJSON())).toContain(testID);
    });
}

beforeEach(() => {
    const deviceLocale = vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-GB']);
    return () => deviceLocale.mockRestore();
});

beforeEach(async () => {
    resetTeamsSnapshotsForTests();
    resetTeamsDirectoryEngineForTests();
    await harness.reset();
    await harness.selectHomes([]);
    routerPush.mockReset();
    routerReplace.mockReset();
    commitPreferredLanguage('en');
    navigationState.focused = true;
    navigationState.listeners.clear();
    virtualizedBoundary.props = null;
    virtualizedBoundary.mountLimit = Number.POSITIVE_INFINITY;
    virtualizedBoundary.updateViewport = null;
});

afterEach(() => {
    standardCleanup();
    commitPreferredLanguage(null);
});

describe('TeamMembersScreen', () => {
    it.each(['page', 'rail'] as const)('selects removable people on the %s through the shared List and confirms the count before existing per-person Actions', async surface => {
        const serverId = await addHome(teamSummaryFixture({ capabilities: teamCapabilitiesFixture({ manageMembers: true }) }));
        const capabilities = { ...teamMembershipFixture().capabilities, remove: true };
        harness.answer(serverId, MEMBERS_LIST_PATH, { body: { items: [
            teamMembershipFixture({ id: 'first', accountId: 'first', capabilities }),
            teamMembershipFixture({ id: 'last-owner', accountId: 'last-owner', capabilities }),
            teamMembershipFixture({ id: 'self', accountId: 'account-ada' }),
        ], nextCursor: null } });
        // Removal reads each person first: someone who would lock Team items is asked about by name.
        harness.answer(serverId, '/v1/teams/members/get', { select: input => ({ body: teamMembershipFixture({
            id: (input as { membershipId: string }).membershipId, accountId: (input as { membershipId: string }).membershipId, capabilities }) }) });
        harness.answer(serverId, '/v1/teams/members/remove', { select: input => (input as { membershipId: string }).membershipId === 'first'
            ? { body: { status: 'removed', membershipId: 'first' } }
            : { status: 409, body: { error: 'team_owner_transfer_required' } } });
        const screen = surface === 'page' ? await renderMembers(serverId)
            : await renderScreen(<TeamMembersCollectionRail address={{ serverId, teamId: 'team-1' }} selectedMembershipId={null} />);
        await waitForTestId(screen, surface === 'page' ? 'team-members-row:first' : 'team-members-rail-row:first');
        const { List } = await import('@happier-dev/plugin-ui/components');
        const { HappierListItem } = await import('@happier-dev/plugin-ui/presentation');
        const store = screen.findAllByType(List)[0]?.props.selection?.multiple?.store;
        expect(store, 'the roster must opt into the shared selection owner').toBeDefined();
        const prefix = surface === 'page' ? 'team-members-row:' : 'team-members-rail-row:';
        const key = (id: string, key: string, modifiers = {}) => act(() => {
            const row = screen.findAllByType(HappierListItem).find(row => row.props.testID === `${prefix}${id}`)!;
            expect(row.props.rovingCollectionItem.onKeyDown(key, modifiers)).toBe(true);
        });
        key('first', 'x');
        expect([...store.getSnapshot().selectedKeys]).toEqual(['first']);
        key('first', 'ArrowDown', { shiftKey: true });
        expect([...store.getSnapshot().selectedKeys]).toEqual(['first', 'last-owner']);
        key('last-owner', ' ', {});
        expect([...store.getSnapshot().selectedKeys]).toEqual(['first']);
        key('first', 'a', { ctrlKey: true });
        expect([...store.getSnapshot().selectedKeys]).toEqual(['first', 'last-owner']);
        key('first', 'Escape');
        expect([...store.getSnapshot().selectedKeys]).toEqual([]);
        act(() => store.selectAllVisible());
        expect([...store.getSnapshot().selectedKeys]).toEqual(['first', 'last-owner']);
        const { Modal } = await import('@/modal');
        vi.mocked(Modal.confirm).mockClear().mockResolvedValueOnce(false);
        await screen.pressByTestIdAsync('team-members-bulk-remove');
        expect(Modal.confirm).toHaveBeenCalledWith('teams.members.removal.bulkTitle(count=2,team=Platform)', 'teams.members.removal.bulkBody(count=2)', expect.anything());
        expect(harness.requestsFor('/v1/teams/members/remove')).toHaveLength(0);
        vi.mocked(Modal.confirm).mockClear().mockResolvedValue(true);
        await screen.pressByTestIdAsync('team-members-bulk-remove');
        await vi.waitFor(() => expect(harness.requestsFor('/v1/teams/members/remove')).toHaveLength(2));
        expect(harness.requestsFor('/v1/teams/members/remove').map(request => request.input)).toEqual([
            { v: 1, teamId: 'team-1', membershipId: 'first' },
            { v: 1, teamId: 'team-1', membershipId: 'last-owner' },
        ]);
        expect(Modal.confirm).toHaveBeenCalledTimes(1);
        expect(screen.getTextContent()).toContain('teams.members.lastOwnerBlocked');
        expect(screen.findByTestId('team-members-bulk-result:first')).not.toBeNull();
        expect([...store.getSnapshot().selectedKeys]).toEqual(['last-owner']);
        if (surface === 'rail') {
            harness.answer(serverId, TEAM_GET_PATH, { body: teamSummaryFixture({ id: 'team-2',
                capabilities: teamCapabilitiesFixture({ manageMembers: true }) }) });
            harness.answer(serverId, MEMBERS_LIST_PATH, { body: { items: [teamMembershipFixture({
                id: 'other-team-person', teamId: 'team-2', capabilities,
            })], nextCursor: null } });
            await screen.update(<TeamMembersCollectionRail address={{ serverId, teamId: 'team-2' }} selectedMembershipId={null} />);
            await waitForTestId(screen, 'team-members-rail-row:other-team-person');
            expect(screen.findByTestId('team-members-bulk-result:first')).toBeNull();
            expect(screen.findByTestId('team-members-bulk-result:last-owner')).toBeNull();
        }
    });

    it.each(['page', 'rail'] as const)('removes the selected peers before leaving from the %s', async surface => {
        const serverId = await addHome(teamSummaryFixture({ capabilities: teamCapabilitiesFixture({ manageMembers: true }) }));
        const capabilities = { ...teamMembershipFixture().capabilities, remove: true };
        const memberships = [
            teamMembershipFixture({ id: 'self', accountId: 'account-ada', capabilities }),
            teamMembershipFixture({ id: 'first-peer', accountId: 'first-peer', capabilities }),
            teamMembershipFixture({ id: 'second-peer', accountId: 'second-peer', capabilities }),
        ];
        harness.answer(serverId, MEMBERS_LIST_PATH, { body: { items: memberships, nextCursor: null } });
        harness.answer(serverId, '/v1/teams/members/get', { select: input => ({
            body: memberships.find(member => member.id === (input as { membershipId: string }).membershipId),
        }) });
        const completed: string[] = [];
        harness.answer(serverId, '/v1/teams/members/remove', { select: input => {
            if (completed.includes('self')) return { status: 403, body: { error: 'team_forbidden' } };
            const { membershipId } = input as { membershipId: string };
            completed.push(membershipId);
            return { body: { status: 'removed', membershipId } };
        } });
        const screen = surface === 'page' ? await renderMembers(serverId)
            : await renderScreen(<TeamMembersCollectionRail address={{ serverId, teamId: 'team-1' }} selectedMembershipId={null} />);
        const prefix = surface === 'page' ? 'team-members-row:' : 'team-members-rail-row:';
        await waitForTestId(screen, `${prefix}self`);
        const { HappierListItem } = await import('@happier-dev/plugin-ui/presentation');
        for (const id of ['self', 'second-peer', 'first-peer']) {
            const row = screen.findAllByType(HappierListItem).find(item => item.props.testID === `${prefix}${id}`)!;
            act(() => { expect(row.props.rovingCollectionItem.onKeyDown('x', {})).toBe(true); });
        }
        const { Modal } = await import('@/modal');
        vi.mocked(Modal.confirm).mockClear().mockResolvedValue(true);
        await screen.pressByTestIdAsync('team-members-bulk-remove');
        await vi.waitFor(() => expect(completed).toEqual(['second-peer', 'first-peer', 'self']));
        expect(Modal.confirm).toHaveBeenCalledTimes(1);
        expect(vi.mocked(Modal.confirm).mock.calls[0]?.[1]).toContain('teams.leave.description');
    });

    it('reads the seats for the billing owner before asking to remove several people', async () => {
        const serverId = await addHome(teamSummaryFixture({ capabilities: teamCapabilitiesFixture({ manageMembers: true, manageOwners: true }) }));
        const capabilities = { ...teamMembershipFixture().capabilities, remove: true };
        harness.answer(serverId, MEMBERS_LIST_PATH, { body: { items: [
            teamMembershipFixture({ id: 'seated', accountId: 'seated', capabilities }),
            teamMembershipFixture({ id: 'guest', accountId: 'guest', role: 'guest', capabilities }),
        ], nextCursor: null } });
        harness.answer(serverId, '/v1/teams/billing/seats', { body: { freeSeats: 0, paidSeats: 3, activeMemberCount: 4, activeGuestCount: 1,
            monthlyPrice: { amountMinor: 2400, currency: 'usd' }, checkoutAvailable: false, autoApproveSeats: false, pendingRequests: [],
            billingActions: { portalAvailable: true, cancellationAvailable: true, cancellationPending: false, cancellationScheduled: false,
                periodEndsAt: '2027-01-24T12:00:00.000Z' } } });
        const screen = await renderMembers(serverId);
        await waitForTestId(screen, 'team-members-row:seated');
        const { List } = await import('@happier-dev/plugin-ui/components');
        const store = screen.findAllByType(List)[0].props.selection.multiple.store;
        act(() => store.selectAllVisible());
        const { Modal } = await import('@/modal');
        vi.mocked(Modal.confirm).mockClear().mockResolvedValueOnce(false);
        await screen.pressByTestIdAsync('team-members-bulk-remove');
        await vi.waitFor(() => expect(Modal.confirm).toHaveBeenCalledTimes(1));
        const question = String(vi.mocked(Modal.confirm).mock.calls[0]?.[1]);
        expect(question).toContain('teams.members.removal.seatPaidUntil(count=1');
        expect(harness.requestsFor('/v1/teams/members/remove')).toHaveLength(0);
    });

    it('retains the Action owner’s typed refusal under explicit Ask after count confirmation', async () => {
        const serverId = await addHome(teamSummaryFixture({ capabilities: teamCapabilitiesFixture({ manageMembers: true }) }));
        await harness.requireUiApproval(serverId, 'teams.members.remove');
        harness.answer(serverId, MEMBERS_LIST_PATH, { body: { items: [teamMembershipFixture({
            capabilities: { ...teamMembershipFixture().capabilities, remove: true },
        })], nextCursor: null } });
        harness.answer(serverId, '/v1/teams/members/get', { body: teamMembershipFixture() });
        harness.answer(serverId, '/v1/teams/members/remove', { status: 403, body: { error: 'team_forbidden' } });
        const screen = await renderMembers(serverId);
        await waitForTestId(screen, 'team-members-row:membership-1');
        const { List } = await import('@happier-dev/plugin-ui/components');
        const store = screen.findAllByType(List)[0].props.selection.multiple.store;
        act(() => store.selectAllVisible());
        const { Modal } = await import('@/modal');
        vi.mocked(Modal.confirm).mockClear().mockResolvedValueOnce(true);
        await screen.pressByTestIdAsync('team-members-bulk-remove');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('teams.errors.forbidden'));
        expect(Modal.confirm).toHaveBeenCalledTimes(1);
        expect(harness.requestsFor('/v1/teams/members/remove')).toHaveLength(1);
        expect([...store.getSnapshot().selectedKeys]).toEqual(['membership-1']);
    });

    it('lands on a person beside the Members rail instead of rendering the roster twice', async () => {
        const serverId = await addHome(teamSummaryFixture({ capabilities: teamCapabilitiesFixture({ viewRoster: true }) }));
        harness.answer(serverId, MEMBERS_LIST_PATH, { body: { items: [teamMembershipFixture()], nextCursor: null } });
        const screen = await renderMembers(serverId, true);
        await act(async () => screen.findByTestId('members-test-layout')?.props.onLayout({ nativeEvent: { layout: { width: 1200 } } }));
        await vi.waitFor(() => expect(screen.findAllByType('Redirect' as never)[0]?.props.href).toBe(`/settings/teams/${encodeURIComponent(serverId)}/team-1/members/membership-1`));
        expect(collectRenderedTestIds(screen.tree.toJSON())).not.toContain('team-members-virtualized-list');
    });
    it('keeps the detail header and rows in place while the Members landing waits and redirects', async () => {
        const serverId = await addHome(teamSummaryFixture({ capabilities: teamCapabilitiesFixture({ viewRoster: true }) }));
        let answer!: () => void;
        harness.answer(serverId, MEMBERS_LIST_PATH, { body: { items: [teamMembershipFixture()], nextCursor: null },
            respondAfter: new Promise<void>((resolve) => { answer = resolve; }) });
        const screen = await renderMembers(serverId, true);
        await act(async () => screen.findByTestId('members-test-layout')?.props.onLayout({ nativeEvent: { layout: { width: 1200 } } }));
        await vi.waitFor(() => expect(harness.requestsFor(MEMBERS_LIST_PATH).length).toBeGreaterThan(0));
        const frame = () => {
            const ids = collectRenderedTestIds(screen.tree.toJSON());
            return {
                header: ids.includes('workspace-destination-body-loading-header'),
                rows: ids.includes('workspace-destination-body-loading-rows'),
            };
        };
        const firstFrame = frame();
        // The index does not take the person's title while the roster is pending.
        expect(collectRenderedTestIds(screen.tree.toJSON())).not.toContain('team-page-header');
        expect(screen.findAllByType('Redirect' as never)).toEqual([]);
        await act(async () => { answer(); });
        await vi.waitFor(() => expect(screen.findAllByType('Redirect' as never)[0]?.props.href).toBe(`/settings/teams/${encodeURIComponent(serverId)}/team-1/members/membership-1`));
        expect(firstFrame).toEqual({ header: true, rows: true });
        expect(frame()).toEqual(firstFrame);
    });
    it('keeps the last roster row, and its Load more control, clear of the phone floating tab bar', async () => {
        const serverId = await addHome(teamSummaryFixture({ capabilities: teamCapabilitiesFixture({ viewRoster: true }) }));
        harness.answer(serverId, MEMBERS_LIST_PATH, { body: { items: [teamMembershipFixture()], nextCursor: 'cursor-2' } });

        const floatingTabBarHeight = 83;
        const screen = await renderMembers(serverId, false, floatingTabBarHeight);
        await waitForTestId(screen, 'team-members-load-more');

        // The page scroller adds the end room; a style array is what the list receives.
        const { StyleSheet } = await import('react-native');
        const contentContainerStyle = StyleSheet.flatten(virtualizedBoundary.props?.contentContainerStyle as Record<string, unknown>) as { paddingBottom?: number };
        expect(contentContainerStyle.paddingBottom).toBeGreaterThanOrEqual(floatingTabBarHeight);
    });

    it('finishes a locally confirmed Ask leave even when the own-entry row was virtualized away', async () => {
        const serverId = await addHome(teamSummaryFixture({ viewerRole: 'member', capabilities: teamCapabilitiesFixture({ leave: true }) }));
        const { Modal } = await import('@/modal');
        let settleConfirmation!: (confirmed: boolean) => void;
        vi.spyOn(Modal, 'confirm').mockImplementationOnce(() => new Promise(resolve => { settleConfirmation = resolve; }));
        await harness.requireUiApproval(serverId, 'teams.members.leave');
        harness.answer(serverId, MEMBERS_LIST_PATH, { body: { items: [teamMembershipFixture()], nextCursor: null } });
        harness.answer(serverId, '/v1/teams/members/leave', { body: { status: 'removed', membershipId: 'membership-1' } });
        harness.answer(serverId, '/v1/teams/list', { body: { items: [], nextCursor: null } });
        const screen = await renderMembers(serverId);
        await waitForTestId(screen, 'team-members-leave:membership-1');
        act(() => screen.pressByTestId('team-members-leave:membership-1'));
        await vi.waitFor(() => expect(Modal.confirm).toHaveBeenCalled());
        await act(async () => {
            virtualizedBoundary.mountLimit = 0;
            virtualizedBoundary.updateViewport?.();
        });
        expect(collectRenderedTestIds(screen.tree.toJSON())).not.toContain('team-members-leave:membership-1');
        expect(routerReplace).not.toHaveBeenCalled();
        expect(harness.artifacts(serverId).list()).toHaveLength(0);
        expect(harness.requestsFor('/v1/teams/members/leave')).toHaveLength(0);
        await act(async () => settleConfirmation(true));
        await vi.waitFor(() => expect(routerReplace).toHaveBeenCalledWith('/settings/teams'));
        expect(harness.requestsFor('/v1/teams/members/leave')).toHaveLength(1);
    });

    it.each([
        { leave: true, status: 'active' },
        { leave: false, status: 'active' },
        { leave: false, status: 'suspended' },
    ] as const)('offers leave only on the acting Account entry and preserves status: %j', async ({ leave, status }) => {
        const serverId = await addHome(teamSummaryFixture({ viewerRole: 'member', capabilities: teamCapabilitiesFixture({ leave }) }));
        harness.answer(serverId, MEMBERS_LIST_PATH, { body: {
            items: [teamMembershipFixture({ status }), teamMembershipFixture({ id: 'other', accountId: 'account-other' })], nextCursor: null,
        } });
        const screen = await renderMembers(serverId);
        await waitForTestId(screen, 'team-members-row:membership-1');
        const ids = collectRenderedTestIds(screen.tree.toJSON());
        expect(ids.includes('team-members-leave:membership-1')).toBe(leave);
        expect(ids).not.toContain('team-members-leave:other');
        expect(ids.includes('team-members-status:membership-1')).toBe(status === 'suspended');
    });

    it('names a readable item on cold Leave refusal and keeps a withheld item count-only', async () => {
        const serverId = await addHome(teamSummaryFixture({ viewerRole: 'owner', capabilities: teamCapabilitiesFixture({ leave: true }) }));
        harness.answer(serverId, MEMBERS_LIST_PATH, { body: { items: [teamMembershipFixture({ role: 'owner' })], nextCursor: null } });
        const readableId = '11111111-1111-4111-8111-000000000001';
        const withheldId = '11111111-1111-4111-8111-000000000002';
        harness.answer(serverId, '/v1/teams/members/leave', { status: 409, body: {
            error: 'artifact_key_handoff_required', details: { items: [readableId, withheldId].map(artifactId => ({
                artifactId, teamId: 'team-1', kind: null,
            })) },
        } });
        harness.answer(serverId, 'POST /v1/artifacts/read', { select: input => {
            expect(input).toEqual({ artifactIds: [readableId, withheldId], projection: 'headers' });
            return { body: { projection: 'headers', items: [
                { artifactId: readableId, ok: true, artifact: { id: readableId, ownerAccountId: 'account-ada',
                    access: 'owner', encryptionMode: 'plain', publicAudience: 'none',
                    header: encodePlainArtifactStoredContent({ title: 'Checkout handoff' }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                    headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } },
                { artifactId: withheldId, ok: false, error: 'artifact_not_found', status: 404, retryable: false },
            ] } };
        } });
        const { Modal } = await import('@/modal');
        vi.spyOn(Modal, 'confirm').mockResolvedValueOnce(true);
        vi.mocked(Modal.alert).mockClear();
        await harness.requireUiApproval(serverId, 'teams.members.leave');
        const screen = await renderMembers(serverId);
        await waitForTestId(screen, 'team-members-leave:membership-1');
        await screen.pressByTestIdAsync('team-members-leave:membership-1');
        await vi.waitFor(() => {
            const message = vi.mocked(Modal.alert).mock.calls.at(-1)?.[1] ?? '';
            expect(message).toContain('count=2');
            expect(message).toContain('Checkout handoff');
            expect(message).not.toContain(withheldId);
        });
    });

    it('formats member join dates for the device region and updates the mounted row on language change', async () => {
        const joinedAt = Date.parse('2025-02-03T12:00:00Z');
        const serverId = await addHome(teamSummaryFixture({ viewerRole: 'member', capabilities: teamCapabilitiesFixture({}) }));
        harness.answer(serverId, MEMBERS_LIST_PATH, {
            body: { items: [teamMembershipFixture({ joinedAt })], nextCursor: null },
        });

        const screen = await renderMembers(serverId);
        await waitForTestId(screen, 'team-members-row:membership-1');
        expect(screen.getTextContent()).toContain('3 Feb 2025');

        await act(async () => commitPreferredLanguage('de'));
        expect(screen.getTextContent())
            .toContain(new Intl.DateTimeFormat('de', { day: 'numeric', month: 'short', year: 'numeric' }).format(joinedAt));
    });
    it('keeps all logical members in the shared List while windowing their page rows', async () => {
        // The shared List now owns membership windows and selection together (KBD-BULK-ADMIN-1129).
        virtualizedBoundary.mountLimit = 3;
        const serverId = await addHome(teamSummaryFixture({
            viewerRole: 'member',
            capabilities: teamCapabilitiesFixture({}),
        }));
        harness.answer(serverId, MEMBERS_LIST_PATH, {
            body: {
                items: Array.from({ length: 100 }, (_, index) => teamMembershipFixture({
                    id: `membership-${index}`,
                    accountId: `account-${index}`,
                })),
                nextCursor: null,
            },
        });

        const screen = await renderMembers(serverId);
        await waitForTestId(screen, 'team-members-row:membership-0');

        expect(virtualizedBoundary.props?.['data-testid']).toBe('team-members-virtualized-list');
        expect(virtualizedBoundary.props?.maintainVisibleContentPosition).toBe(true);
        const data = virtualizedBoundary.props?.data as readonly unknown[];
        expect(data.length).toBeLessThan(100);
        const keyExtractor = virtualizedBoundary.props?.keyExtractor as (item: unknown) => string;
        expect(data.map(keyExtractor)).toContain('members');
        const { List } = await import('@happier-dev/plugin-ui/components');
        const memberList = screen.findAllByType(List)[0];
        expect(memberList.props.items).toHaveLength(100);
        expect(memberList.props.selection.multiple.store.getSnapshot().visibleOrderedKeys).toHaveLength(100);
        expect(collectRenderedTestIds(screen.tree.toJSON())).not.toContain('team-members-row:membership-99');
    });

    it.each([
        { members: 2, reserved: 2 },
        { members: null, reserved: 0 },
    ])('reserves as many people as the Team summary counts ($members) while the roster is read', async ({ members, reserved }) => {
        const serverId = await addHome(teamSummaryFixture({
            capabilities: teamCapabilitiesFixture({}),
            counts: members === null ? null : { members, suspendedMembers: 0, groups: 0, archivedGroups: 0, waitingInvitations: 0 },
        }));
        harness.answer(serverId, MEMBERS_LIST_PATH, {
            body: { items: [], nextCursor: null },
            respondAfter: new Promise<void>(() => {}),
        });
        const screen = await renderMembers(serverId);
        await vi.waitFor(() => expect(harness.requestsFor(MEMBERS_LIST_PATH).length).toBeGreaterThan(0));
        const ids = collectRenderedTestIds(screen.tree.toJSON());
        expect(ids.filter((id) => /^team-members-loading-skeleton:\d+$/.test(id))).toHaveLength(reserved);
    });

    it('reads the roster for a plain viewer and offers no add control', async () => {
        // Exactly what the Home projects for an ordinary member: it authorizes
        // the roster read on `viewTeam` and withholds every mutation.
        const serverId = await addHome(teamSummaryFixture({
            viewerRole: 'member',
            capabilities: teamCapabilitiesFixture({}),
        }));
        harness.answer(serverId, MEMBERS_LIST_PATH, {
            body: { items: [teamMembershipFixture()], nextCursor: null },
        });

        const screen = await renderMembers(serverId);
        await waitForTestId(screen, 'team-members-row:membership-1');

        const ids = collectRenderedTestIds(screen.tree.toJSON());
        expect(ids).not.toContain('team-members-forbidden');
        expect(ids).not.toContain('team-members-add');
        // No empty action either: an action slot that draws nothing still stacks beneath a narrow title (+8).
        const { ItemGroup } = await import('@/components/ui/lists/ItemGroup');
        const controls = screen.findAllByType(ItemGroup).find((node) => node.props.title === 'teams.tabs.members');
        expect(controls?.props.action).toBeUndefined();
        expect(harness.requestsFor(MEMBERS_LIST_PATH).length).toBeGreaterThan(0);
    });

    it('offers the add control to a manager', async () => {
        const serverId = await addHome(teamSummaryFixture({
            capabilities: teamCapabilitiesFixture({ manageMembers: true }),
        }));
        harness.answer(serverId, MEMBERS_LIST_PATH, {
            body: { items: [teamMembershipFixture()], nextCursor: null },
        });

        const screen = await renderMembers(serverId);
        await waitForTestId(screen, 'team-members-add');

        screen.pressByTestId('team-members-add');
        expect(routerPush).toHaveBeenCalledWith(
            `/settings/teams/${encodeURIComponent(serverId)}/team-1/members/add`,
        );
    });

    it('offers both ways to add someone when the viewer may also invite', async () => {
        const serverId = await addHome(teamSummaryFixture({
            capabilities: teamCapabilitiesFixture({ manageMembers: true, manageInvitations: true }),
        }));
        harness.answer(serverId, MEMBERS_LIST_PATH, {
            body: { items: [teamMembershipFixture()], nextCursor: null },
        });

        const screen = await renderMembers(serverId);
        await waitForTestId(screen, 'team-members-add');

        // Adding is not a guess at the common path: the action opens the two ways to add,
        // named by what the owner knows (DR-06, lab `tsMembers-M`).
        const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
        const menu = () => screen.findAllByType(DropdownMenu as never)
            .find((node) => node.props?.testID === 'team-members-add-menu') as
            | { props: { open: boolean; items: ReadonlyArray<{ id: string }>; onSelect: (id: string) => void } }
            | undefined;
        // The menu boundary is driven through its props (as UsageAnalyticsDashboard.test does):
        // opening the real Popover needs a DOM window this native renderer does not have.
        expect(menu()?.props.open).toBe(false);
        expect(menu()?.props.items.map((item) => item.id)).toEqual(['existing', 'invite']);
        expect(routerPush).not.toHaveBeenCalled();
        // Someone already on this Home is added on the existing add page.
        React.act(() => menu()!.props.onSelect('existing'));
        expect(routerPush).toHaveBeenCalledWith(
            `/settings/teams/${encodeURIComponent(serverId)}/team-1/members/add`,
        );
    });

    it('asks the Home for the searched person instead of filtering the pages it holds', async () => {
        const serverId = await addHome(teamSummaryFixture({
            viewerRole: 'member',
            capabilities: teamCapabilitiesFixture({}),
        }));
        harness.answer(serverId, MEMBERS_LIST_PATH, {
            body: { items: [teamMembershipFixture()], nextCursor: 'cursor-2' },
        });

        const screen = await renderMembers(serverId);
        await waitForTestId(screen, 'team-members-row:membership-1');

        // Grace is on a page this roster has not read, so no narrowing of the
        // rows it holds could ever find her. The Home answers the search.
        harness.answer(serverId, MEMBERS_LIST_PATH, {
            body: {
                items: [teamMembershipFixture({
                    id: 'membership-grace',
                    accountId: 'account-grace',
                    account: accountDisplayProfileFixture('Grace'),
                })],
                nextCursor: null,
            },
        });
        screen.changeTextByTestId('team-members-search', 'gra');

        await waitForTestId(screen, 'team-members-row:membership-grace');
        const ids = collectRenderedTestIds(screen.tree.toJSON());
        expect(ids).not.toContain('team-members-row:membership-1');
        // The Home answered the whole searched sequence, so nothing implies
        // another page of matches.
        expect(ids).not.toContain('team-members-load-more');
        expect(harness.requestsFor(MEMBERS_LIST_PATH).at(-1)?.input).toMatchObject({
            teamId: 'team-1',
            filter: 'all',
            query: 'gra',
        });

        harness.answer(serverId, MEMBERS_LIST_PATH, { body: { items: [], nextCursor: null } });
        screen.changeTextByTestId('team-members-search', 'nobody-here');
        await waitForTestId(screen, 'team-members-empty');
        expect(harness.requestsFor(MEMBERS_LIST_PATH).at(-1)?.input).toMatchObject({ query: 'nobody-here' });
    });

    it('narrows the roster through one labelled select that asks the Home for the chosen filter', async () => {
        const serverId = await addHome(teamSummaryFixture({
            viewerRole: 'member',
            capabilities: teamCapabilitiesFixture({}),
        }));
        harness.answer(serverId, MEMBERS_LIST_PATH, {
            body: { items: [teamMembershipFixture()], nextCursor: null },
        });

        const screen = await renderMembers(serverId);
        await waitForTestId(screen, 'team-members-row:membership-1');

        // One choice among five role/status filters: a field select showing the current choice.
        const findMenu = () => screen.tree.root.findAll((node) => node.props?.testID === 'team-members-filter'
            && Array.isArray(node.props?.items))[0];
        const menu = findMenu() as unknown as {
            props: {
                selectedId: string;
                items: ReadonlyArray<{ id: string }>;
                itemTrigger: { title: string };
                onSelect: (id: string) => void;
            };
        };
        expect(menu.props.selectedId).toBe('all');
        expect(menu.props.itemTrigger.title).toBe('teams.members.filterLabel');
        expect(menu.props.items.map((item) => item.id)).toEqual(['all', 'owners_admins', 'members', 'guests', 'suspended']);

        harness.answer(serverId, MEMBERS_LIST_PATH, { body: { items: [], nextCursor: null } });
        await React.act(async () => {
            menu.props.onSelect('suspended');
        });
        await waitForTestId(screen, 'team-members-empty');
        expect(harness.requestsFor(MEMBERS_LIST_PATH).at(-1)?.input).toMatchObject({ filter: 'suspended' });
        expect((findMenu() as unknown as { props: { selectedId: string } }).props.selectedId)
            .toBe('suspended');
    });

    it('refreshes the canonical roster when returning from Add member', async () => {
        const serverId = await addHome(teamSummaryFixture({
            capabilities: teamCapabilitiesFixture({ manageMembers: true }),
        }));
        harness.answer(serverId, MEMBERS_LIST_PATH, {
            body: { items: [teamMembershipFixture()], nextCursor: null },
        });

        const screen = await renderMembers(serverId);
        await waitForTestId(screen, 'team-members-row:membership-1');

        // The add route returns the canonical membership, but this retained
        // roster must re-read its own canonical page before it is shown again;
        // it cannot depend on the asynchronous AccountChange catch-up winning
        // a navigation race.
        harness.answer(serverId, MEMBERS_LIST_PATH, {
            body: {
                items: [
                    teamMembershipFixture(),
                    teamMembershipFixture({
                        id: 'membership-new',
                        accountId: 'account-grace',
                        account: accountDisplayProfileFixture('Grace'),
                    }),
                ],
                nextCursor: null,
            },
        });
        // Native focus is an observable event, not a prop update that a memoized
        // route can legitimately ignore.
        await act(async () => {
            navigationState.focused = false;
            navigationState.listeners.forEach((listener) => listener());
        });
        await act(async () => {
            navigationState.focused = true;
            navigationState.listeners.forEach((listener) => listener());
        });

        await waitForTestId(screen, 'team-members-row:membership-new');
        expect(harness.requestsFor(MEMBERS_LIST_PATH)).toHaveLength(2);
    });

    it('explains a viewer the Home would not answer, and reads no roster', async () => {
        const serverId = await addHome(teamSummaryFixture({
            viewerRole: null,
            // A non-member Home administrator: the Team is visible, its roster and Groups are not (DR-20).
            capabilities: teamCapabilitiesFixture({ viewRoster: false, manageSettings: true }),
        }));

        const screen = await renderMembers(serverId);
        await waitForTestId(screen, 'team-members-forbidden');

        expect(harness.requestsFor(MEMBERS_LIST_PATH)).toHaveLength(0);
    });

    it('does not offer retry after the Home authoritatively refuses the Members read', async () => {
        const serverId = await addHome(teamSummaryFixture({
            viewerRole: 'member',
            capabilities: teamCapabilitiesFixture({}),
        }));
        harness.answer(serverId, MEMBERS_LIST_PATH, { status: 403, body: { error: 'forbidden' } });

        const screen = await renderMembers(serverId);
        await waitForTestId(screen, 'team-members-unavailable');

        expect(collectRenderedTestIds(screen.tree.toJSON())).not.toContain('team-members-retry');
        expect(screen.getTextContent()).toContain('errors.permissionDenied');
    });

    it('explains the invalid Members cursor and opens the roster again from its first page', async () => {
        const serverId = await addHome(teamSummaryFixture({ capabilities: teamCapabilitiesFixture({ viewRoster: true }) }));
        harness.answer(serverId, MEMBERS_LIST_PATH, { body: { items: [teamMembershipFixture()], nextCursor: 'cursor-2' } });
        const screen = await renderMembers(serverId);
        await waitForTestId(screen, 'team-members-load-more');

        harness.answer(serverId, MEMBERS_LIST_PATH, { status: 400, body: { error: 'invalid_team_cursor' } });
        await screen.pressByTestIdAsync('team-members-load-more');
        await waitForTestId(screen, 'team-members-unavailable');

        expect(screen.getTextContent().split('teams.errors.listCursorExpired')).toHaveLength(2);
        expect(screen.findByTestId('team-members-retry')).toBeNull();
        expect(screen.findByTestId('team-members-load-more')).toBeNull();
        harness.answer(serverId, MEMBERS_LIST_PATH, { body: { items: [teamMembershipFixture()], nextCursor: null } });
        await screen.pressByTestIdAsync('team-members-reload');
        await vi.waitFor(() => expect(screen.findByTestId('team-members-unavailable')).toBeNull());
        expect(harness.requestsFor(MEMBERS_LIST_PATH).at(-1)?.input).not.toHaveProperty('cursor');
    });

    it.each([
        { code: 'team_authentication_required', status: 403, label: 'session.access.authenticationRequired', signIn: true },
        { code: 'team_authentication_unavailable', status: 503, label: 'teams.credentials.externalApi.authenticationUnavailable', signIn: false },
    ])('announces $code only once beside the wide Members rail', async ({ code, status, label, signIn }) => {
        const serverId = await addHome(teamSummaryFixture({ capabilities: teamCapabilitiesFixture({ viewRoster: true }) }));
        harness.answer(serverId, MEMBERS_LIST_PATH, { status, body: { error: code } });
        const address = { serverId, teamId: 'team-1' };
        const screen = await renderScreen(<HappierListDetailLayout testID="members-test-layout"
            list={<TeamMembersCollectionRail address={address} selectedMembershipId={null} />}
            detail={<TeamMembersScreen {...address} />} minListWidth={264} minDetailWidth={480} preferredListRatio={0.3} />);
        await act(async () => screen.findByTestId('members-test-layout')?.props.onLayout({ nativeEvent: { layout: { width: 1200 } } }));
        await waitForTestId(screen, 'team-members-rail-failed');

        expect(screen.getTextContent().split(label)).toHaveLength(2);
        expect(screen.findByTestId('team-members-rail-failed-retry')).toBeNull();
        expect(screen.findByTestId('team-members-retry')).toBeNull();
        expect(screen.findByTestId('team-members-rail-failed-sign-in') !== null).toBe(signIn);
        if (signIn) {
            await screen.pressByTestIdAsync('team-members-rail-failed-sign-in');
            expect(routerPush).toHaveBeenCalledWith(expect.stringContaining(`/teams/team-1/sign-in?serverId=${encodeURIComponent(serverId)}`));
        }
    });

    it('shows the owner-required notice from the Team condition, not from a local owner count', async () => {
        const serverId = await addHome(teamSummaryFixture({
            recovery: { kind: 'owner_required', canAppointOwner: true },
            viewerRole: null,
            // The Home administrator's projection: readable, no Team management.
            capabilities: teamCapabilitiesFixture({ manageSettings: true }),
        }));
        harness.answer(serverId, MEMBERS_LIST_PATH, {
            body: {
                items: [teamMembershipFixture({
                    id: 'membership-grace',
                    accountId: 'account-grace',
                    account: accountDisplayProfileFixture('Grace'),
                    // The one capability the recovery path projects.
                    capabilities: {
                        setRole: true,
                        assignableRoles: ['owner'],
                        suspend: false,
                        reactivate: false,
                        remove: false,
                        setManagement: false,
                    },
                })],
                nextCursor: null,
            },
        });

        const screen = await renderMembers(serverId);
        await waitForTestId(screen, 'team-owner-required');

        // A candidate exists, so the notice must not claim there is none.
        expect(screen.getTextContent()).not.toContain('teams.members.ownerRequiredNoCandidate');
    });

    it('withholds owner appointment from viewers without Home recovery authority', async () => {
        const serverId = await addHome(teamSummaryFixture({
            recovery: { kind: 'owner_required', canAppointOwner: false },
            viewerRole: 'member',
            capabilities: teamCapabilitiesFixture({ viewTeam: true }),
        }));
        harness.answer(serverId, MEMBERS_LIST_PATH, {
            body: { items: [teamMembershipFixture()], nextCursor: null },
        });

        const screen = await renderMembers(serverId);
        await waitForTestId(screen, 'team-owner-required');

        expect(screen.findByTestId('team-owner-required-choose')).toBeNull();
        expect(screen.getTextContent()).not.toContain('teams.members.ownerRequiredNoCandidate');
    });

    it('claims there is no eligible candidate only once the whole roster has been read', async () => {
        const serverId = await addHome(teamSummaryFixture({
            recovery: { kind: 'owner_required', canAppointOwner: true },
            viewerRole: null,
            capabilities: teamCapabilitiesFixture({ manageSettings: true }),
        }));
        // A first page with no promotable row and more pages to come.
        harness.answer(serverId, MEMBERS_LIST_PATH, {
            body: { items: [teamMembershipFixture()], nextCursor: 'cursor-2' },
        });

        const screen = await renderMembers(serverId);
        await waitForTestId(screen, 'team-members-load-more');
        expect(screen.getTextContent()).not.toContain('teams.members.ownerRequiredNoCandidate');

        harness.answer(serverId, MEMBERS_LIST_PATH, { body: { items: [], nextCursor: null } });
        await screen.pressByTestIdAsync('team-members-load-more');

        await vi.waitFor(() => {
            expect(screen.getTextContent()).toContain('teams.members.ownerRequiredNoCandidate');
        });
    });

    it('does not render the notice for a Team that has an owner', async () => {
        const serverId = await addHome(teamSummaryFixture({
            capabilities: teamCapabilitiesFixture({ manageMembers: true }),
        }));
        harness.answer(serverId, MEMBERS_LIST_PATH, {
            body: { items: [teamMembershipFixture()], nextCursor: null },
        });

        const screen = await renderMembers(serverId);
        await waitForTestId(screen, 'team-members-row:membership-1');

        expect(collectRenderedTestIds(screen.tree.toJSON())).not.toContain('team-owner-required');
    });
});

describe('TeamMembersScreen return', () => {
    it('paints the last-known roster and its Add member control in the first frame of a return', async () => {
        const serverId = await addHome(teamSummaryFixture({ capabilities: teamCapabilitiesFixture({ manageMembers: true }) }));
        harness.answer(serverId, MEMBERS_LIST_PATH, { body: { items: [teamMembershipFixture()], nextCursor: null } });
        const screen = await renderMembers(serverId);
        await waitForTestId(screen, 'team-members-row:membership-1');
        await waitForTestId(screen, 'team-members-add');

        // Away and back in the same document; the return's own reads are held, so only last-known data can paint.
        harness.answer(serverId, MEMBERS_LIST_PATH, { body: { items: [teamMembershipFixture()], nextCursor: null }, respondAfter: new Promise<void>(() => {}) });
        harness.answer(serverId, TEAM_GET_PATH, { body: teamSummaryFixture({ capabilities: teamCapabilitiesFixture({ manageMembers: true }) }), respondAfter: new Promise<void>(() => {}) });
        await screen.update(<></>);
        const commits: string[][] = [];
        const stop = screen.tree.subscribe(() => { commits.push(collectRenderedTestIds(screen.tree.toJSON())); });
        try {
            await screen.update(<TeamMembersScreen serverId={serverId} teamId="team-1" />);
        } finally { stop(); }
        expect(commits[0]).toEqual(expect.arrayContaining(['team-members-row:membership-1', 'team-members-add']));
        expect(commits.filter((ids) => ids.includes('team-members-loading'))).toEqual([]);
    });

    it.each(['page', 'rail'] as const)('shows the Supporter ring only on the person the Home sends one for (%s)', async surface => {
        const serverId = await addHome(teamSummaryFixture({ capabilities: teamCapabilitiesFixture({ viewRoster: true }) }));
        const wearer = teamMembershipFixture({ id: 'wearer', accountId: 'account-ada' });
        harness.answer(serverId, MEMBERS_LIST_PATH, { body: {
            items: [{ ...wearer, account: { ...wearer.account, supporter: true } }, teamMembershipFixture({ id: 'guest', accountId: 'account-eva' })],
            nextCursor: null,
        } });
        const screen = surface === 'page' ? await renderMembers(serverId)
            : await renderScreen(<TeamMembersCollectionRail address={{ serverId, teamId: 'team-1' }} selectedMembershipId={null} />);
        const prefix = surface === 'page' ? 'team-members-row:' : 'team-members-rail-row:';
        await waitForTestId(screen, `${prefix}wearer`);
        const rings = (id: string) => screen.root.findAll(node => node.props.testID === `${prefix}${id}`)
            .flatMap(row => row.findAll(node => node.props.testID === 'account-avatar-supporter-ring' && typeof node.type === 'string'));
        expect(rings('wearer').length).toBeGreaterThan(0);
        expect(rings('guest')).toHaveLength(0);
        await screen.unmount();
    });
});
