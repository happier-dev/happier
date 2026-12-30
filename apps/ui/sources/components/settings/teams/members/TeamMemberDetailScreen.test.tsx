import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { teamErrorHttpStatusV1 } from '@happier-dev/protocol/teams';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/storage/artifactStoredContent';

import { collectRenderedTestIds } from '@/dev/testkit/render/collectRenderedTestIds';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createDeferred } from '@/dev/testkit';
import { teamCapabilitiesFixture, teamGroupFixture, teamMembershipFixture, teamSummaryFixture } from '@/dev/testkit/fixtures/teamFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';

import { installSettingsViewCommonModuleMocks } from '../../settingsViewTestHelpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const routerPush = vi.hoisted(() => vi.fn());
const routerDismissTo = vi.hoisted(() => vi.fn());
const routerReplace = vi.hoisted(() => vi.fn());

installSettingsViewCommonModuleMocks({
    storage: 'real',
    router: async () => ({
        useRouter: () => ({ push: routerPush, back: vi.fn(), dismissTo: routerDismissTo, replace: routerReplace }),
        useNavigation: () => ({ setOptions: vi.fn() }),
        useLocalSearchParams: () => ({}),
    }),
    modal: async () => {
        const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
        // The transfer is confirmed once; these cases are about what happens
        // after the manager says yes.
        return createModalModuleMock({ confirmResult: true }).module;
    },
});

const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
vi.doUnmock('@/sync/domains/state/storage');
const { Platform } = await import('react-native');
const { applyTeamMembersPage, resetTeamsSnapshotsForTests, teamMembersQueryKey } = await import('@/sync/store/teams/teamsSnapshots');
const { recordTeamMembersCollectionVisit, resolveTeamMembersCollectionLanding } = await import('../collection/teamsCollection');
const { resetTeamsDirectoryEngineForTests } = await import('@/sync/engine/teams/teamsDirectoryEngine');
const { TeamMemberDetailScreen } = await import('./TeamMemberDetailScreen');

const modalShow = vi.mocked((await import('@/modal')).Modal.show);

const TEAM_GET_PATH = '/v1/teams/get';
const MEMBER_GET_PATH = '/v1/teams/members/get';
const MEMBER_GROUPS_PATH = '/v1/teams/members/groups/list';
const MEMBER_ROLE_SET_PATH = '/v1/teams/members/role/set';
const MEMBER_SUSPEND_PATH = '/v1/teams/members/suspend';
const MEMBER_REMOVE_PATH = '/v1/teams/members/remove';
const MANAGEMENT_SET_PATH = '/v1/teams/members/management/set';
const DIRECTORY_SOURCES_PATH = '/v1/teams/team-1/directory-sources';
const ARTIFACT_CREATE_PATH = '/v1/artifacts';

const NO_MEMBER_CAPABILITIES = {
    setRole: false,
    assignableRoles: [],
    suspend: false,
    reactivate: false,
    remove: false,
    setManagement: false,
};

function directorySource(id: string, displayName: string) {
    return {
        v: 1 as const,
        id,
        teamId: 'team-1',
        kind: 'workos_directory' as const,
        displayName,
        state: 'active' as const,
        allowedActions: [],
        sync: {
            mode: 'events_and_full' as const,
            attempt: 'succeeded' as const,
            freshness: 'fresh' as const,
            lastAttemptAt: null,
            lastSuccessAt: null,
            lastFullReconcileAt: null,
            nextScheduledAt: null,
        },
        error: null,
    };
}

async function renderDetail(serverId: string) {
    return renderScreen(
        <TeamMemberDetailScreen serverId={serverId} teamId="team-1" membershipId="membership-1" />,
    );
}

async function addHome(
    team: ReturnType<typeof teamSummaryFixture>,
    options: Readonly<{ plansEnabled?: boolean; paidPlansEnabled?: boolean }> = {},
): Promise<string> {
    const serverId = await harness.addHome({
        name: 'Home A',
        serverUrl: 'https://home-a.example',
        accountId: 'account-ada',
        teamsEnabled: true,
        ...options,
    });
    await harness.selectHomes([serverId]);
    harness.answer(serverId, TEAM_GET_PATH, { body: team });
    harness.answer(serverId, MEMBER_GROUPS_PATH, { body: { items: [], nextCursor: null } });
    harness.answer(serverId, ARTIFACT_CREATE_PATH, {
        body: {
            id: 'artifact-approval',
            header: '',
            body: '',
            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            headerVersion: 1,
            bodyVersion: 1,
            seq: 1,
            createdAt: 1,
            updatedAt: 1,
        },
    });
    return serverId;
}

async function waitForTestId(
    screen: Awaited<ReturnType<typeof renderDetail>>,
    testID: string,
): Promise<void> {
    // The first page of the file loads its chunks cold, which outlasts a plain wait on a busy worker.
    await waitForHomeGovernance(() => {
        expect(collectRenderedTestIds(screen.tree.toJSON())).toContain(testID);
    });
}

beforeEach(async () => {
    const { Modal } = await import('@/modal');
    resetTeamsSnapshotsForTests();
    resetTeamsDirectoryEngineForTests();
    await harness.reset();
    await harness.selectHomes([]);
    routerPush.mockReset();
    routerDismissTo.mockReset();
    routerReplace.mockReset();
});

afterEach(() => {
    standardCleanup();
});

describe('Leave from the Member detail', () => {
    it.each([true, false])('uses the Team Leave capability on the current Account (%s)', async (leave) => {
        const serverId = await addHome(teamSummaryFixture({ viewerRole: 'owner', capabilities: teamCapabilitiesFixture({ leave }) }));
        harness.answer(serverId, MEMBER_GET_PATH, { body: teamMembershipFixture({ role: 'owner', capabilities: NO_MEMBER_CAPABILITIES }) });
        harness.answer(serverId, '/v1/teams/members/leave', { body: { status: 'removed', membershipId: 'membership-1' } });

        const screen = await renderDetail(serverId);
        await waitForTestId(screen, 'team-member-history');
        const ids = collectRenderedTestIds(screen.tree.toJSON());
        expect(ids.includes('team-member-leave')).toBe(leave);
        if (!leave) return;

        await screen.pressByTestIdAsync('team-member-leave');
        await waitForHomeGovernance(() => expect(routerReplace).toHaveBeenCalledWith('/settings/teams'));
        expect(harness.requestsFor('/v1/teams/members/leave')).toHaveLength(1);
    });
});

describe('TeamMemberDetailScreen management source', () => {
    it.each([
        { who: 'someone else', accountId: 'account-grace' },
        { who: 'the viewer', accountId: 'account-ada' },
    ])('confirms an explicit Ask removal of $who locally and preserves a declined removal', async ({ accountId }) => {
        const serverId = await addHome(teamSummaryFixture({
            capabilities: teamCapabilitiesFixture({ manageMembers: true, manageOwners: true }),
        }));
        await harness.requireUiApproval(serverId, 'teams.members.remove');
        harness.answer(serverId, MEMBER_GET_PATH, {
            body: teamMembershipFixture({ accountId, capabilities: { ...NO_MEMBER_CAPABILITIES, remove: true } }),
        });
        harness.answer(serverId, MEMBER_REMOVE_PATH, {
            body: { status: 'removed', membershipId: 'membership-1' },
        });
        const address = { serverId, teamId: 'team-1' };
        applyTeamMembersPage({ scope: { serverId, accountId: 'account-ada' }, address, queryKey: teamMembersQueryKey('all'), nextCursor: null,
            items: [teamMembershipFixture({ accountId: 'account-grace' }), teamMembershipFixture({ id: 'membership-own', accountId: 'account-ada' })] });
        recordTeamMembersCollectionVisit({ address, membershipId: 'membership-1' });
        const screen = await renderDetail(serverId);
        await waitForTestId(screen, 'team-member-remove');
        const { Modal } = await import('@/modal');
        vi.mocked(Modal.confirm).mockClear();
        const decision = createDeferred<boolean>();
        vi.mocked(Modal.confirm).mockReturnValueOnce(decision.promise);
        await screen.pressByTestIdAsync('team-member-remove');
        await vi.waitFor(() => expect(Modal.confirm).toHaveBeenCalledTimes(1));
        expect(vi.mocked(Modal.confirm).mock.calls[0]?.[1]).toContain('teams.members.removal.ends');
        expect(harness.requestsFor(MEMBER_REMOVE_PATH)).toHaveLength(0);
        await act(async () => decision.resolve(false));

        await screen.pressByTestIdAsync('team-member-remove');
        await vi.waitFor(() => expect(harness.requestsFor(MEMBER_REMOVE_PATH)).toHaveLength(1));
        // One declined Action confirmation and one accepted confirmation.
        expect(Modal.confirm).toHaveBeenCalledTimes(2);
        expect(harness.requestsFor(ARTIFACT_CREATE_PATH)).toHaveLength(0);
        // Beside the roster the member replaced the page before it, so "back" would stay on a person who is gone.
        // Whoever removed themselves can no longer open that roster and lands on their Teams.
        if (accountId === 'account-ada') await vi.waitFor(() => expect(routerReplace).toHaveBeenCalledWith('/settings/teams'));
        else {
            await vi.waitFor(() => expect(routerDismissTo).toHaveBeenCalledWith(`/settings/teams/${serverId}/team-1/members`));
            // The roster read before the removal still lists the person; the members page must not open them again.
            expect(resolveTeamMembersCollectionLanding(['membership-1', 'membership-own'], address)).toBe('membership-own');
        }
    });

    it.each([
        { why: 'the Team admits people as they sign in', policy: { admissionMode: 'jit' as const }, directory: false, notice: 'joinAgain' },
        { why: 'a directory includes the person', policy: {}, directory: true, notice: 'directoryCanRejoin' },
        { why: 'a directory includes the person and the Team admits on sign-in', policy: { admissionMode: 'jit' as const }, directory: true, notice: 'directoryCanRejoin' },
        { why: 'neither', policy: {}, directory: false, notice: null },
    ])('explains who can bring the person back after removal: $why', async ({ policy, directory, notice }) => {
        const team = teamSummaryFixture({ capabilities: teamCapabilitiesFixture({ manageMembers: true }) });
        const serverId = await addHome({ ...team, policy: { ...team.policy, ...policy } });
        await harness.requireUiApproval(serverId, 'teams.members.remove');
        const membership = teamMembershipFixture({ accountId: 'account-grace',
            capabilities: { ...NO_MEMBER_CAPABILITIES, remove: true, setManagement: directory } });
        harness.answer(serverId, MEMBER_GET_PATH, { body: membership });
        applyTeamMembersPage({ scope: { serverId, accountId: 'account-ada' }, address: { serverId, teamId: 'team-1' },
            queryKey: teamMembersQueryKey('all'), nextCursor: null, items: [membership] });
        const screen = await renderDetail(serverId);
        await waitForTestId(screen, 'team-member-remove');
        const { Modal } = await import('@/modal');
        vi.mocked(Modal.confirm).mockClear().mockResolvedValueOnce(false);
        await screen.pressByTestIdAsync('team-member-remove');
        await vi.waitFor(() => expect(Modal.confirm).toHaveBeenCalledTimes(1));
        const message = String(vi.mocked(Modal.confirm).mock.calls[0]?.[1]);
        expect(message.includes('teams.members.removal.joinAgain')).toBe(notice === 'joinAgain');
        expect(message.includes('teams.members.removal.directoryCanRejoin')).toBe(notice === 'directoryCanRejoin');
    });

    it.each([
        { who: 'a member', role: 'member' as const, platform: 'web' as const, ending: false,
            says: ['teams.members.removal.seatPaidUntil(count=1,date=DATE)', 'teams.members.removal.nextBill(amount=$48)'] },
        { who: 'a member when the Home cannot show one next bill', role: 'member' as const, platform: 'web' as const, ending: false, hideEstimate: true,
            says: ['teams.members.removal.seatPaidUntil(count=1,date=DATE)'] },
        { who: 'a member of a plan that ends', role: 'member' as const, platform: 'web' as const, ending: true,
            says: ['teams.members.removal.seatPaidUntil(count=1,date=DATE)'] },
        { who: 'a member, in a native app', role: 'member' as const, platform: 'ios' as const, ending: false,
            says: ['teams.members.removal.seatPaidUntil(count=1,date=DATE)'] },
        { who: 'a guest', role: 'guest' as const, platform: 'web' as const, ending: false, says: [] },
    ])('tells the billing owner what happens to the paid seat of $who', async ({ role, platform, ending, says, hideEstimate }) => {
        const { Platform } = await import('react-native');
        const { formatPlanDate } = await import('@/components/plans/planSurfaceCopy');
        const platformOS = Platform.OS;
        Platform.OS = platform;
        try {
            const serverId = await addHome(teamSummaryFixture({ capabilities: teamCapabilitiesFixture({ manageMembers: true, manageOwners: true }) }),
                { plansEnabled: true, paidPlansEnabled: true });
            await harness.requireUiApproval(serverId, 'teams.members.remove');
            const membership = teamMembershipFixture({ accountId: 'account-grace', role, capabilities: { ...NO_MEMBER_CAPABILITIES, remove: true } });
            harness.answer(serverId, MEMBER_GET_PATH, { body: membership });
            const periodEndsAt = '2027-01-24T12:00:00.000Z';
            harness.answer(serverId, '/v1/teams/billing/seats', { body: { freeSeats: 0, paidSeats: 3, activeMemberCount: 4, activeGuestCount: 1,
                ...(hideEstimate ? {} : { nextBillSeatCount: 3 }),
                monthlyPrice: { amountMinor: 2400, currency: 'usd' }, checkoutAvailable: false, autoApproveSeats: false, pendingRequests: [],
                billingActions: { portalAvailable: true, cancellationAvailable: !ending, cancellationPending: false, cancellationScheduled: ending, periodEndsAt } } });
            applyTeamMembersPage({ scope: { serverId, accountId: 'account-ada' }, address: { serverId, teamId: 'team-1' },
                queryKey: teamMembersQueryKey('all'), nextCursor: null, items: [membership] });
            const screen = await renderDetail(serverId);
            await waitForTestId(screen, 'team-member-remove');
            await waitForTestId(screen, role === 'guest' ? 'team-member-seat-none' : 'team-member-seat-held');
            await vi.waitFor(() => expect(harness.requestsFor('/v1/teams/billing/seats').length).toBeGreaterThan(0));
            await act(async () => {});
            const { Modal } = await import('@/modal');
            vi.mocked(Modal.confirm).mockClear().mockResolvedValueOnce(false);
            await screen.pressByTestIdAsync('team-member-remove');
            await vi.waitFor(() => expect(Modal.confirm).toHaveBeenCalledTimes(1));
            const question = String(vi.mocked(Modal.confirm).mock.calls[0]?.[1]);
            expect(question.match(/teams\.members\.removal\.(?:seatPaidUntil|nextBill)\([^)]*\)/gu) ?? [])
                .toEqual(says.map(line => line.replace('DATE', formatPlanDate(Date.parse(periodEndsAt)))));
        } finally { Platform.OS = platformOS; }
    });

    it.each([
        { seats: 'answered', says: true },
        { seats: 'not answered', says: false },
    ])('asks the Home about the seat before a removal question when nothing was read yet: $seats', async ({ says }) => {
        const serverId = await addHome(teamSummaryFixture({ capabilities: teamCapabilitiesFixture({ manageMembers: true, manageOwners: true }) }));
        harness.answer(serverId, MEMBER_GET_PATH, { body: teamMembershipFixture({ accountId: 'account-grace' }) });
        harness.answer(serverId, '/v1/teams/billing/seats', says ? { body: { freeSeats: 0, paidSeats: 3, activeMemberCount: 4, activeGuestCount: 1, nextBillSeatCount: 3,
            monthlyPrice: { amountMinor: 2400, currency: 'usd' }, checkoutAvailable: false, autoApproveSeats: false, pendingRequests: [],
            billingActions: { portalAvailable: true, cancellationAvailable: true, cancellationPending: false, cancellationScheduled: false,
                periodEndsAt: '2027-01-24T12:00:00.000Z' } } }
            : { status: 503, body: { error: 'provider_unavailable' } });
        const { Modal } = await import('@/modal');
        const { Platform } = await import('react-native');
        const platformOS = Platform.OS;
        Platform.OS = 'web';
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { createActionConfirmationPresenter } = await import('@/sync/ops/actions/actionConfirmationPresenter');
        const account = await captureLazyActionAccountContext(serverId);
        vi.mocked(Modal.confirm).mockClear().mockResolvedValueOnce(false);
        try {
            await expect(createActionConfirmationPresenter(account)({ actionId: 'teams.members.remove',
                input: { v: 1, teamId: 'team-1', membershipId: 'membership-1' }, context: {} })).resolves.toBeFalsy();
            expect(Modal.confirm).toHaveBeenCalledTimes(1);
            const question = String(vi.mocked(Modal.confirm).mock.calls[0]?.[1]);
            expect(question).toContain('teams.members.removal.ends');
            expect(question.includes('teams.members.removal.seatPaidUntil(count=1')).toBe(says);
            expect(question.includes('teams.members.removal.nextBill(amount=$48)')).toBe(says);
        } finally { Platform.OS = platformOS; account.dispose(); }
    });

    it.each([
        { who: 'a person without a name', name: {} },
        { who: 'a named person', name: { name: 'Grace' } },
    ])('says the whole Account ID of a removed person once: $who', async ({ name }) => {
        const team = teamSummaryFixture({ capabilities: teamCapabilitiesFixture({ manageMembers: true }) });
        const serverId = await addHome(team);
        const fixture = teamMembershipFixture({ accountId: 'account-grace' });
        const membership = { ...fixture, account: { ...fixture.account, name: null, firstName: null, lastName: null, username: null, ...name } };
        harness.answer(serverId, MEMBER_GET_PATH, { body: membership });
        applyTeamMembersPage({ scope: { serverId, accountId: 'account-ada' }, address: { serverId, teamId: 'team-1' },
            queryKey: teamMembersQueryKey('all'), nextCursor: null, items: [membership] });
        const { Modal } = await import('@/modal');
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { createActionConfirmationPresenter } = await import('@/sync/ops/actions/actionConfirmationPresenter');
        const account = await captureLazyActionAccountContext(serverId);
        const asked = createDeferred<string>();
        vi.mocked(Modal.show).mockImplementationOnce((config) => {
            asked.resolve(String(config.chrome?.kind === 'card' ? config.chrome.title : ''));
            config.onRequestClose?.();
            return 'question';
        });
        try {
            await createActionConfirmationPresenter(account)({ actionId: 'teams.members.remove', preview: {},
                input: { v: 1, teamId: 'team-1', membershipId: 'membership-1' }, context: {} });
            const title = await asked.promise;
            // Details name an unnamed person by the whole ID, so the title does not repeat it.
            expect(title).not.toContain('account-grace');
            expect(title.includes('Grace')).toBe('name' in name);
        } finally { account.dispose(); }
    });

    it.each([
        { who: 'an admin', manageOwners: false, role: 'owner' as const, says: true },
        { who: 'an owner', manageOwners: true, role: 'owner' as const, says: false },
        { who: 'an admin about a member', manageOwners: false, role: 'member' as const, says: false },
    ])('says where Remove would stand that only an owner removes an owner: $who', async ({ manageOwners, role, says }) => {
        const serverId = await addHome(teamSummaryFixture({
            capabilities: teamCapabilitiesFixture({ manageMembers: true, manageOwners }),
        }));
        harness.answer(serverId, MEMBER_GET_PATH, {
            body: teamMembershipFixture({ accountId: 'account-grace', role, capabilities: NO_MEMBER_CAPABILITIES }),
        });
        const screen = await renderDetail(serverId);
        await waitForTestId(screen, 'team-member-history');
        expect(screen.getTextContent().includes('teams.members.ownerLifecycleNote')).toBe(says);
    });

    it('says a member who is no longer in the Team is gone, not that access was refused', async () => {
        const serverId = await addHome(teamSummaryFixture({}));
        harness.answer(serverId, MEMBER_GET_PATH, { status: 404, body: { error: 'membership_not_found' } });
        const screen = await renderDetail(serverId);
        await waitForTestId(screen, 'team-member-unavailable');
        expect(screen.getTextContent()).toContain('teams.members.memberUnavailable');
        expect(screen.getTextContent()).not.toContain('errors.permissionDenied');
    });

    it('opens the exact identity connection that owns a JIT-managed lifetime', async () => {
        const serverId = await addHome(teamSummaryFixture({
            capabilities: teamCapabilitiesFixture({ manageMembers: true, manageAuthentication: true }),
        }));
        harness.answer(serverId, MEMBER_GET_PATH, {
            body: teamMembershipFixture({
                management: {
                    kind: 'identity_connection',
                    identityConnectionId: 'connection-sso',
                    label: 'Acme SSO',
                },
            }),
        });

        const screen = await renderDetail(serverId);
        await waitForTestId(screen, 'team-member-open-source');
        // The Team administers a member who joined by signing in; only a directory is changed at its source.
        expect(screen.getTextContent()).not.toContain('teams.members.managedReadOnly');
        await screen.pressByTestIdAsync('team-member-open-source');

        expect(routerPush).toHaveBeenCalledWith(
            `/settings/teams/${encodeURIComponent(serverId)}/team-1/authentication/connection-sso`,
        );
    });

    it('withholds the transfer when the Home says this membership cannot be converted', async () => {
        const serverId = await addHome(teamSummaryFixture({
            capabilities: teamCapabilitiesFixture({ manageMembers: true, manageAuthentication: true }),
        }));
        harness.answer(serverId, MEMBER_GET_PATH, {
            body: teamMembershipFixture({ capabilities: NO_MEMBER_CAPABILITIES }),
        });

        const screen = await renderDetail(serverId);
        await waitForTestId(screen, 'team-member-identity');

        expect(collectRenderedTestIds(screen.tree.toJSON())).not.toContain('team-member-management');
        await act(async () => {
            await Promise.resolve();
        });
        expect(harness.requestsFor(DIRECTORY_SOURCES_PATH)).toHaveLength(0);
    });

    it('transfers to the exact source the manager chose', async () => {
        const serverId = await addHome(teamSummaryFixture({
            capabilities: teamCapabilitiesFixture({ manageMembers: true, manageAuthentication: true }),
        }));
        harness.answer(serverId, MEMBER_GET_PATH, {
            body: teamMembershipFixture({
                capabilities: { ...NO_MEMBER_CAPABILITIES, setManagement: true },
            }),
        });
        harness.answer(serverId, DIRECTORY_SOURCES_PATH, {
            body: {
                items: [directorySource('source-okta', 'Okta'), directorySource('source-entra', 'Entra ID')],
                nextCursor: null,
            },
        });
        harness.answer(serverId, MANAGEMENT_SET_PATH, {
            body: teamMembershipFixture({
                capabilities: { ...NO_MEMBER_CAPABILITIES, setManagement: true },
                management: {
                    kind: 'directory_source',
                    directorySourceId: 'source-entra',
                    label: 'Entra ID',
                },
            }),
        });

        const screen = await renderDetail(serverId);
        await waitForTestId(screen, 'team-member-management');

        await waitForTestId(screen, 'team-member-management:source-entra');
        const { Modal } = await import('@/modal');
        vi.mocked(Modal.confirm).mockClear();
        await screen.pressByTestIdAsync('team-member-management:source-entra');

        await vi.waitFor(() => {
            expect(harness.requestsFor(MANAGEMENT_SET_PATH)).toHaveLength(1);
        });
        expect(harness.requestsFor(MANAGEMENT_SET_PATH)[0]?.input).toEqual({
            v: 1,
            teamId: 'team-1',
            membershipId: 'membership-1',
            // The exact source, never a vague "manage externally".
            management: { kind: 'directory_source', directorySourceId: 'source-entra' },
        });
        expect(Modal.confirm).not.toHaveBeenCalled();
    });

    it('explains a refused conversion in the Home\'s own terms rather than as a generic failure', async () => {
        const serverId = await addHome(teamSummaryFixture({
            capabilities: teamCapabilitiesFixture({ manageMembers: true, manageAuthentication: true }),
        }));
        harness.answer(serverId, MEMBER_GET_PATH, {
            body: teamMembershipFixture({
                capabilities: { ...NO_MEMBER_CAPABILITIES, setManagement: true },
            }),
        });
        harness.answer(serverId, DIRECTORY_SOURCES_PATH, {
            body: { items: [directorySource('source-okta', 'Okta')], nextCursor: null },
        });
        harness.answer(serverId, MANAGEMENT_SET_PATH, {
            status: 409,
            body: { error: 'management_conflict' },
        });

        const screen = await renderDetail(serverId);
        await waitForTestId(screen, 'team-member-management');
        await waitForTestId(screen, 'team-member-management:source-okta');
        await screen.pressByTestIdAsync('team-member-management:source-okta');

        await vi.waitFor(() => {
            expect(screen.getTextContent()).toContain('teams.members.managementConflict');
        });
        expect(screen.getTextContent()).not.toContain('teams.errors.generic');
    });

    it('offers a return to native management for an externally owned lifetime', async () => {
        const serverId = await addHome(teamSummaryFixture({
            capabilities: teamCapabilitiesFixture({ manageMembers: true, manageAuthentication: true }),
        }));
        harness.answer(serverId, MEMBER_GET_PATH, {
            body: teamMembershipFixture({
                capabilities: { ...NO_MEMBER_CAPABILITIES, setManagement: true },
                management: {
                    kind: 'directory_source',
                    directorySourceId: 'source-okta',
                    label: 'Okta',
                },
            }),
        });
        harness.answer(serverId, MANAGEMENT_SET_PATH, { body: teamMembershipFixture() });

        const screen = await renderDetail(serverId);
        await waitForTestId(screen, 'team-member-management');

        // The source that owns this lifetime is reachable from here.
        screen.pressByTestId('team-member-open-source');
        expect(routerPush).toHaveBeenCalledWith(
            `/settings/teams/${encodeURIComponent(serverId)}/team-1/authentication/directory/source-okta`,
        );

        await screen.pressByTestIdAsync('team-member-management:native');

        await vi.waitFor(() => {
            expect(harness.requestsFor(MANAGEMENT_SET_PATH)).toHaveLength(1);
        });
        expect(harness.requestsFor(MANAGEMENT_SET_PATH)[0]?.input).toEqual({
            v: 1,
            teamId: 'team-1',
            membershipId: 'membership-1',
            management: { kind: 'native' },
        });
    });
});

describe('TeamMemberDetailScreen current membership', () => {
    it('refreshes point detail only for its Team or an unaddressed wake', async () => {
        const serverId = await addHome(teamSummaryFixture({
            capabilities: teamCapabilitiesFixture({ manageMembers: true }),
        }));
        harness.answer(serverId, MEMBER_GET_PATH, {
            body: teamMembershipFixture({ status: 'active' }),
        });

        const screen = await renderDetail(serverId);
        await waitForTestId(screen, 'team-member-identity');
        // An active membership is the quiet state: nothing on the page says "suspended".
        expect(screen.getTextContent()).not.toContain('teams.status.suspended');

        harness.answer(serverId, MEMBER_GET_PATH, {
            body: teamMembershipFixture({
                status: 'suspended',
                capabilities: {
                    ...NO_MEMBER_CAPABILITIES,
                    reactivate: true,
                },
            }),
        });
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const { TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1} = await import('@happier-dev/protocol/changes');

        publishHomeAccountChange('another-home', [TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1]);
        publishHomeAccountChange(serverId, ['home-governance']);
        await Promise.resolve();
        expect(harness.requestsFor(MEMBER_GET_PATH)).toHaveLength(1);

        for (const [label, teamIds, expected] of [
            ['other Team', ['team-2'], 0],
            ['exact Team', ['team-1'], 1],
            ['gap', undefined, 1],
        ] as const) {
            const before = harness.requestsFor(MEMBER_GET_PATH).length;
            await act(async () => publishHomeAccountChange(serverId,
                label === 'gap' ? undefined : [TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1], { teamIds }));
            expect.soft(harness.requestsFor(MEMBER_GET_PATH).length - before, label).toBe(expected);
        }
        await waitForTestId(screen, 'team-member-reactivate');
    });

    it('says a suspended membership is suspended at the head of the page, without also saying Active', async () => {
        const serverId = await addHome(teamSummaryFixture({
            capabilities: teamCapabilitiesFixture({ manageMembers: true }),
        }));
        harness.answer(serverId, MEMBER_GET_PATH, {
            body: teamMembershipFixture({ status: 'suspended' }),
        });

        const screen = await renderDetail(serverId);
        await waitForTestId(screen, 'team-member-status');

        expect(screen.getTextContent()).toContain('teams.status.suspended');
        expect(screen.getTextContent()).not.toContain('teams.status.active');
    });

    it('preserves the last-known member and offers retry when the Home fails a refresh', async () => {
        const serverId = await addHome(teamSummaryFixture({
            capabilities: teamCapabilitiesFixture({ manageMembers: true }),
        }));
        harness.answer(serverId, MEMBER_GET_PATH, {
            body: teamMembershipFixture(),
        });

        const screen = await renderDetail(serverId);
        await waitForTestId(screen, 'team-member-identity');

        harness.answer(serverId, MEMBER_GET_PATH, { status: 503, body: { error: 'unavailable' } });
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const { TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1} = await import('@happier-dev/protocol/changes');
        await act(async () => {
            publishHomeAccountChange(serverId, [TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1]);
        });

        await waitForTestId(screen, 'team-member-retry');
        expect(collectRenderedTestIds(screen.tree.toJSON())).toContain('team-member-identity');
        expect(screen.getTextContent()).toContain('teams.errors.loadFailed');
    });

    it('withdraws the last-known member after an authoritative access refusal', async () => {
        const serverId = await addHome(teamSummaryFixture({
            capabilities: teamCapabilitiesFixture({ manageMembers: true }),
        }));
        harness.answer(serverId, MEMBER_GET_PATH, { body: teamMembershipFixture() });

        const screen = await renderDetail(serverId);
        await waitForTestId(screen, 'team-member-identity');

        harness.answer(serverId, MEMBER_GET_PATH, { status: 403, body: { error: 'forbidden' } });
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const { TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1} = await import('@happier-dev/protocol/changes');
        await act(async () => {
            publishHomeAccountChange(serverId, [TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1]);
        });

        await waitForTestId(screen, 'team-member-unavailable');
        expect(collectRenderedTestIds(screen.tree.toJSON())).not.toContain('team-member-identity');
        expect(collectRenderedTestIds(screen.tree.toJSON())).not.toContain('team-member-retry');
        expect(screen.getTextContent()).toContain('errors.permissionDenied');
    });

});

describe('TeamMemberDetailScreen role picker', () => {
    it('exposes role choices as one radio group with checked state', async () => {
        const serverId = await addHome(teamSummaryFixture({
            capabilities: teamCapabilitiesFixture({ manageMembers: true, manageOwners: true }),
        }));
        harness.answer(serverId, MEMBER_GET_PATH, {
            body: teamMembershipFixture({
                role: 'member',
                capabilities: { ...NO_MEMBER_CAPABILITIES, setRole: true, assignableRoles: ['owner', 'admin', 'member', 'guest'] },
            }),
        });

        const screen = await renderDetail(serverId);
        await waitForTestId(screen, 'team-member-role:member');

        const selected = screen.findByTestId('team-member-role:member');
        expect([selected?.props.accessibilityRole, selected?.props.role]).toContain('radio');
        expect(selected?.props.accessibilityState).toMatchObject({ checked: true });

        let ancestor = selected?.parent ?? null;
        while (ancestor
            && ancestor.props.accessibilityRole !== 'radiogroup'
            && ancestor.props.role !== 'radiogroup') {
            ancestor = ancestor.parent;
        }
        expect(ancestor).not.toBeNull();
        expect(ancestor?.props.accessibilityLabel ?? ancestor?.props['aria-label']).toBe('teams.members.roleLabel');
    });

    it('withholds owner from an admin the Home has not given owner authority', async () => {
        const serverId = await addHome(teamSummaryFixture({
            viewerRole: 'admin',
            capabilities: teamCapabilitiesFixture({ manageMembers: true }),
        }));
        harness.answer(serverId, MEMBER_GET_PATH, {
            body: teamMembershipFixture({
                capabilities: { ...NO_MEMBER_CAPABILITIES, setRole: true, assignableRoles: ['admin', 'member', 'guest'] },
            }),
        });

        const screen = await renderDetail(serverId);
        await waitForTestId(screen, 'team-member-role:member');

        const ids = collectRenderedTestIds(screen.tree.toJSON());
        expect(ids).not.toContain('team-member-role:owner');
        expect(ids).toContain('team-member-role:admin');
        expect(ids).toContain('team-member-role:guest');
        // The withheld control is explained rather than silently missing.
        expect(screen.getTextContent()).toContain('teams.members.ownerOnlyAction');
    });

    it('offers only owner on the narrow Home owner-required recovery path', async () => {
        const serverId = await addHome(teamSummaryFixture({
            recovery: { kind: 'owner_required', canAppointOwner: true },
            viewerRole: null,
            // A Home administrator: readable, no Team membership authority.
            capabilities: teamCapabilitiesFixture({ manageSettings: true }),
        }));
        harness.answer(serverId, MEMBER_GET_PATH, {
            body: teamMembershipFixture({
                capabilities: { ...NO_MEMBER_CAPABILITIES, setRole: true, assignableRoles: ['owner'] },
            }),
        });

        const screen = await renderDetail(serverId);
        await waitForTestId(screen, 'team-member-role:owner');

        const ids = collectRenderedTestIds(screen.tree.toJSON());
        expect(ids).not.toContain('team-member-role:admin');
        expect(ids).not.toContain('team-member-role:member');
        expect(ids).not.toContain('team-member-role:guest');
    });

    it('offers no roles when the server projects an empty role choice', async () => {
        const serverId = await addHome(teamSummaryFixture({
            recovery: { kind: 'owner_required', canAppointOwner: false },
            viewerRole: 'member',
            capabilities: teamCapabilitiesFixture({ viewTeam: true }),
        }));
        harness.answer(serverId, MEMBER_GET_PATH, {
            body: teamMembershipFixture({
                capabilities: { ...NO_MEMBER_CAPABILITIES, setRole: false },
            }),
        });

        const screen = await renderDetail(serverId);
        await waitForTestId(screen, 'team-member-identity');

        expect(collectRenderedTestIds(screen.tree.toJSON())
            .filter((id) => id.startsWith('team-member-role:'))).toEqual([]);
    });

    it('offers no role control at all when the Home withholds setRole', async () => {
        const serverId = await addHome(teamSummaryFixture({
            capabilities: teamCapabilitiesFixture({ manageMembers: true, manageOwners: true }),
        }));
        harness.answer(serverId, MEMBER_GET_PATH, {
            body: teamMembershipFixture({ capabilities: NO_MEMBER_CAPABILITIES }),
        });

        const screen = await renderDetail(serverId);
        await waitForTestId(screen, 'team-member-identity');

        const ids = collectRenderedTestIds(screen.tree.toJSON());
        expect(ids.filter((id) => id.startsWith('team-member-role:'))).toEqual([]);
    });

    it('reports a refused role change in the Home\'s own terms instead of failing silently', async () => {
        const serverId = await addHome(teamSummaryFixture({
            capabilities: teamCapabilitiesFixture({ manageMembers: true, manageOwners: true }),
        }));
        harness.answer(serverId, MEMBER_GET_PATH, {
            body: teamMembershipFixture({
                role: 'owner',
                capabilities: { ...NO_MEMBER_CAPABILITIES, setRole: true, assignableRoles: ['owner', 'admin', 'member', 'guest'] },
            }),
        });
        harness.answer(serverId, MEMBER_ROLE_SET_PATH, {
            status: 409,
            body: { error: 'team_owner_transfer_required' },
        });

        const screen = await renderDetail(serverId);
        await waitForTestId(screen, 'team-member-role:member');
        await screen.pressByTestIdAsync('team-member-role:member');

        await vi.waitFor(() => {
            expect(harness.requestsFor(MEMBER_ROLE_SET_PATH)).toHaveLength(1);
        });
        await vi.waitFor(() => {
            expect(screen.getTextContent()).toContain('teams.members.lastOwnerBlocked');
        });
        // The refused member is still the Home's truth, not a blank or a lie.
        expect(collectRenderedTestIds(screen.tree.toJSON())).toContain('team-member-identity');
        expect(collectRenderedTestIds(screen.tree.toJSON())).toContain('team-member-notice');
    });

    it('reports a refused suspension without losing the loaded member', async () => {
        const serverId = await addHome(teamSummaryFixture({
            capabilities: teamCapabilitiesFixture({ manageMembers: true, manageOwners: true }),
        }));
        harness.answer(serverId, MEMBER_GET_PATH, {
            body: teamMembershipFixture({
                capabilities: { ...NO_MEMBER_CAPABILITIES, suspend: true },
            }),
        });
        harness.answer(serverId, MEMBER_SUSPEND_PATH, {
            status: 409,
            body: { error: 'team_owner_transfer_required' },
        });

        const screen = await renderDetail(serverId);
        await waitForTestId(screen, 'team-member-suspend');
        await screen.pressByTestIdAsync('team-member-suspend');

        await vi.waitFor(() => {
            expect(harness.requestsFor(MEMBER_SUSPEND_PATH)).toHaveLength(1);
        });
        await vi.waitFor(() => {
            expect(screen.getTextContent()).toContain('teams.members.lastOwnerBlocked');
        });
        expect(collectRenderedTestIds(screen.tree.toJSON())).toContain('team-member-identity');
    });
});

describe('TeamMemberDetailScreen effective Groups', () => {
    it.each([
        { status: 403, code: 'team_authentication_required', message: 'session.access.authenticationRequired', signIn: true },
        { status: 503, code: 'team_authentication_unavailable', message: 'teams.credentials.externalApi.authenticationUnavailable', signIn: false },
    ])('offers the working recovery when member details return $code', async ({ status, code, message, signIn }) => {
        const serverId = await addHome(teamSummaryFixture({ capabilities: teamCapabilitiesFixture({}) }));
        harness.answer(serverId, MEMBER_GET_PATH, { status, body: { error: code } });

        const screen = await renderDetail(serverId);
        await vi.waitFor(() => expect(collectRenderedTestIds(screen.tree.toJSON())).toContain('team-member-unavailable'));
        expect(screen.getTextContent()).toContain(message);
        expect(screen.getTextContent().includes('teams.errors.signInRequiredAction')).toBe(signIn);
        expect(screen.getTextContent()).not.toContain('teams.unavailable.retry');
    });

    it.each([
        { status: 403, label: 'errors.permissionDenied' },
        { status: 404, label: 'teams.unavailable.updateRequired' },
    ])('explains an initial Group read refusal ($status) without offering an ineffective retry', async ({ status, label }) => {
        const serverId = await addHome(teamSummaryFixture({ capabilities: teamCapabilitiesFixture({}) }));
        harness.answer(serverId, MEMBER_GET_PATH, {
            body: teamMembershipFixture({ capabilities: NO_MEMBER_CAPABILITIES }),
        });
        harness.answer(serverId, MEMBER_GROUPS_PATH, { status });

        const screen = await renderDetail(serverId);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(label));

        const ids = collectRenderedTestIds(screen.tree.toJSON());
        expect(ids).toContain('team-member-identity');
        expect(ids).not.toContain('team-member-groups-retry');
        expect(ids).not.toContain('team-member-groups-empty');
        expect(screen.getTextContent()).not.toContain('teams.unavailable.offline');
    });

    it('recovers an initial transient Group read failure and retains loaded Groups when the next page fails', async () => {
        const serverId = await addHome(teamSummaryFixture({ capabilities: teamCapabilitiesFixture({}) }));
        harness.answer(serverId, MEMBER_GET_PATH, {
            body: teamMembershipFixture({ capabilities: NO_MEMBER_CAPABILITIES }),
        });
        harness.answer(serverId, MEMBER_GROUPS_PATH, { status: 503 });

        const screen = await renderDetail(serverId);
        await waitForTestId(screen, 'team-member-groups-retry');
        expect(screen.getTextContent()).toContain('teams.errors.loadFailed');

        harness.answer(serverId, MEMBER_GROUPS_PATH, {
            body: { items: [teamGroupFixture({ id: 'group-infra' })], nextCursor: 'next-page' },
        });
        await screen.pressByTestIdAsync('team-member-groups-retry');
        await waitForTestId(screen, 'team-member-group:group-infra');
        expect(collectRenderedTestIds(screen.tree.toJSON())).not.toContain('team-member-groups-retry');

        harness.answer(serverId, MEMBER_GROUPS_PATH, { status: 503 });
        await screen.pressByTestIdAsync('team-member-groups-load-more');
        await waitForTestId(screen, 'team-member-groups-retry');
        expect(collectRenderedTestIds(screen.tree.toJSON())).toContain('team-member-group:group-infra');
        expect(screen.getTextContent()).toContain('teams.errors.loadFailed');
    });

    it('reads the membership\'s own Groups and opens one at its exact address', async () => {
        const serverId = await addHome(teamSummaryFixture({
            viewerRole: 'member',
            capabilities: teamCapabilitiesFixture({}),
        }));
        harness.answer(serverId, MEMBER_GET_PATH, {
            body: teamMembershipFixture({ capabilities: NO_MEMBER_CAPABILITIES }),
        });
        harness.answer(serverId, MEMBER_GROUPS_PATH, {
            body: { items: [teamGroupFixture({ id: 'group-infra', name: 'Infrastructure' })], nextCursor: null },
        });

        const screen = await renderDetail(serverId);
        await waitForTestId(screen, 'team-member-group:group-infra');

        // Addressed by the membership lifetime, never by Account.
        expect(harness.requestsFor(MEMBER_GROUPS_PATH)[0]?.input).toEqual({
            v: 1,
            teamId: 'team-1',
            membershipId: 'membership-1',
        });

        screen.pressByTestId('team-member-group:group-infra');
        expect(routerPush).toHaveBeenCalledWith(
            `/settings/teams/${encodeURIComponent(serverId)}/team-1/groups/group-infra`,
        );
    });

    it('says the membership is in no Groups only once the Home has answered', async () => {
        const serverId = await addHome(teamSummaryFixture({
            viewerRole: 'member',
            capabilities: teamCapabilitiesFixture({}),
        }));
        harness.answer(serverId, MEMBER_GET_PATH, {
            body: teamMembershipFixture({ capabilities: NO_MEMBER_CAPABILITIES }),
        });

        const screen = await renderDetail(serverId);
        await waitForTestId(screen, 'team-member-groups-empty');
        expect(screen.getTextContent()).toContain('teams.members.detailGroupsEmpty');
    });
});

describe('TeamMemberDetailScreen first frame', () => {
    it('opens a person the roster already holds under their own header, and says "no Groups" at once for a Team that counts none', async () => {
        const serverId = await addHome(teamSummaryFixture({
            capabilities: teamCapabilitiesFixture({ viewRoster: true }),
            counts: { members: 2, suspendedMembers: 0, groups: 0, waitingInvitations: null },
        }));
        // The person's own read and their Groups are held: only last-known facts can paint the first frame.
        harness.answer(serverId, MEMBER_GET_PATH, { body: teamMembershipFixture(), respondAfter: new Promise<void>(() => {}) });
        harness.answer(serverId, MEMBER_GROUPS_PATH, { body: { items: [], nextCursor: null }, respondAfter: new Promise<void>(() => {}) });
        const { applyTeamMembersPage, teamMembersQueryKey } = await import('@/sync/store/teams/teamsSnapshots');
        const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
        const scopeServerId = resolveServerProfileScopeIdForIdentifier(serverId);
        applyTeamMembersPage({
            scope: { serverId: scopeServerId, accountId: 'account-ada' },
            address: { serverId: scopeServerId, teamId: 'team-1' },
            queryKey: teamMembersQueryKey('all'),
            items: [teamMembershipFixture()],
            nextCursor: null,
        });
        const screen = await renderDetail(serverId);
        await vi.waitFor(() => expect(harness.requestsFor(MEMBER_GET_PATH).length).toBeGreaterThan(0));
        const ids = collectRenderedTestIds(screen.tree.toJSON());
        expect(ids).toContain('team-member-identity');
        expect(ids).not.toContain('team-member-loading');
        expect(ids).toContain('team-member-groups-empty');
        expect(ids.filter((id) => id.startsWith('team-member-groups-loading'))).toEqual([]);
    });
});

describe('TeamMemberDetailScreen cold load onto a person', () => {
    it.each(['team', 'person'] as const)('holds the person page header shape while the %s is read', async (held) => {
        const serverId = await addHome(teamSummaryFixture({ capabilities: teamCapabilitiesFixture({ viewRoster: true }) }));
        if (held === 'team') {
            harness.answer(serverId, TEAM_GET_PATH, { body: teamSummaryFixture(), respondAfter: new Promise<void>(() => {}) });
        }
        harness.answer(serverId, MEMBER_GET_PATH, { body: teamMembershipFixture(), respondAfter: new Promise<void>(() => {}) });
        const screen = await renderDetail(serverId);
        await vi.waitFor(() => expect(harness.requestsFor(held === 'team' ? TEAM_GET_PATH : MEMBER_GET_PATH).length).toBeGreaterThan(0));
        const ids = collectRenderedTestIds(screen.tree.toJSON());
        // The person's own header (their avatar's place and a pending name), never the Members sub-page header.
        expect(ids).toContain('team-member-identity-loading');
        expect(ids).toContain('team-member-identity-loading-avatar');
        expect(ids).not.toContain('team-page-header');
        expect(ids).not.toContain('team-member-header');
    });
});


describe('Team member administration HTTP refusals', () => {
    const ownerCases = [
        { code: 'invalid_team_input', message: 'homeGovernance.invalidRead', destination: /\/team-1\/members$/u },
        { code: 'teams_unavailable', message: 'teams.unavailable.disabled' },
        { code: 'team_not_found', message: 'teams.errors.notFound', destination: '/settings/teams' },
        { code: 'team_archived', message: 'teams.errors.archived', destination: /\/team-1\/settings$/u },
        { code: 'team_forbidden', message: 'teams.errors.forbidden' },
        { code: 'team_forbidden', details: { reason: 'legacy_home_credential' }, message: 'teams.errors.signInOutdated', destination: '/settings/account' },
        { code: 'team_authentication_required', message: 'teams.errors.authenticationRequired', destination: '/teams/team-1/sign-in' },
        { code: 'team_authentication_unavailable', message: 'teams.credentials.externalApi.authenticationUnavailable' },
    ] as const;
    const absentMember = {
        code: 'membership_not_found', message: 'teams.members.memberUnavailable', destination: /\/team-1\/members$/u,
    } as const;
    const managedMember = { code: 'managed_by_directory', message: 'teams.members.managedReadOnly' } as const;
    const lastOwner = {
        code: 'team_owner_transfer_required', message: 'teams.members.lastOwnerBlocked', destination: /\/team-1\/members$/u,
    } as const;
    const operations = [
        {
            path: MEMBER_ROLE_SET_PATH, submit: 'team-member-role:member',
            refusals: [...ownerCases, absentMember, lastOwner, { code: 'account_ineligible', message: 'teams.members.accountInactive' }],
        },
        { path: MEMBER_SUSPEND_PATH, submit: 'team-member-suspend', refusals: [...ownerCases, absentMember, managedMember, lastOwner] },
        { path: '/v1/teams/members/reactivate', submit: 'team-member-reactivate', refusals: [...ownerCases, absentMember, managedMember] },
        { path: MEMBER_REMOVE_PATH, submit: 'team-member-remove', refusals: [...ownerCases, managedMember, lastOwner] },
    ] as const;

    it.each(operations.flatMap(({ path, submit, refusals }) => refusals.map((refusal) => ({
        path, submit, refusal, code: refusal.code,
    }))))('presents $code once at $path', async ({ path, submit, refusal }) => {
        const reactivating = path.endsWith('/reactivate');
        const serverId = await addHome(teamSummaryFixture({
            capabilities: teamCapabilitiesFixture({ manageMembers: true, manageOwners: true }),
        }));
        harness.answer(serverId, MEMBER_GET_PATH, {
            body: teamMembershipFixture({
                role: 'owner',
                status: reactivating ? 'suspended' : 'active',
                capabilities: {
                    ...NO_MEMBER_CAPABILITIES, setRole: true, assignableRoles: ['owner', 'member'],
                    suspend: !reactivating, reactivate: reactivating, remove: true,
                },
            }),
        });
        harness.answer(serverId, path, {
            status: teamErrorHttpStatusV1(refusal.code),
            body: { error: refusal.code, ...('details' in refusal ? { details: refusal.details } : {}) },
        });
        const screen = await renderDetail(serverId);
        await waitForTestId(screen, submit);
        await screen.pressByTestIdAsync(submit);
        await vi.waitFor(() => expect(harness.requestsFor(path)).toHaveLength(1));
        await vi.waitFor(() => expect(screen.getTextContent().split(refusal.message)).toHaveLength(2));

        const action = screen.findByTestId('team-member-refusal-action');
        if ('destination' in refusal) {
            expect(action).not.toBeNull();
            await screen.pressByTestIdAsync('team-member-refusal-action');
            const pathname = new URL(routerPush.mock.lastCall?.[0] ?? '', 'https://app.example').pathname;
            expect(pathname).toMatch(refusal.destination);
        } else {
            expect(action).toBeNull();
        }
        expect(screen.getTextContent()).not.toContain('teams.unavailable.retry');
        expect(harness.requestsFor(path)).toHaveLength(1);
    });
});

describe('TeamMemberDetailScreen seats, where the Home sells plans', () => {
    const SEATS_PATH = '/v1/teams/billing/seats';
    const USAGE_PATH = '/v1/teams/usage';
    const usage = {
        quota: { period: '2026-12', expiresAt: '2027-01-01T00:00:00.000Z', meters: [
            { metric: 'hosted_ingress_events', used: 3_900, baseLimit: 25_000, granted: 0, limit: 25_000, remaining: 21_100 },
        ] },
        members: [{ accountId: 'account-chloe', meters: [{ metric: 'hosted_ingress_events', reserved: 0, settled: 3_900 }] }],
    };
    const lifecycle = { ...NO_MEMBER_CAPABILITIES, suspend: true, remove: true };
    const adminTeam = () => teamSummaryFixture({ capabilities: teamCapabilitiesFixture({ manageMembers: true }) });

    it('says which roles hold a seat, this member’s own use this month, and that leaving frees the seat', async () => {
        const serverId = await addHome(adminTeam(), { plansEnabled: true, paidPlansEnabled: true });
        harness.answer(serverId, USAGE_PATH, { body: usage });
        harness.answer(serverId, MEMBER_GET_PATH, {
            body: teamMembershipFixture({ role: 'member', accountId: 'account-chloe', capabilities: lifecycle }),
        });

        const screen = await renderDetail(serverId);
        await waitForTestId(screen, 'team-member-seat-usage');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('teams.billing.memberMeter('));

        const text = screen.getTextContent();
        expect(text).toContain('teams.billing.roleSeatDescription');
        expect(text).toContain('teams.billing.footnoteSeat');
        expect(text).not.toContain('teams.members.lifecycleFootnote');
        expect(harness.requestsFor(USAGE_PATH)).toHaveLength(1);
    });

    it('tells a guest’s admin that removing them bills nothing, and reads no Team use for them', async () => {
        const serverId = await addHome(adminTeam(), { plansEnabled: true, paidPlansEnabled: true });
        harness.answer(serverId, MEMBER_GET_PATH, {
            body: teamMembershipFixture({ role: 'guest', accountId: 'account-eva', capabilities: lifecycle }),
        });

        const screen = await renderDetail(serverId);
        await waitForTestId(screen, 'team-member-seat-none');

        expect(screen.getTextContent()).toContain('teams.billing.footnoteGuest');
        expect(harness.requestsFor(USAGE_PATH)).toHaveLength(0);
    });

    it.each(['web', 'ios', 'android'] as const)('shows a guest’s seat info on %s, with Give Seat reserved for web', async (platform) => {
        const previousPlatform = Platform.OS;
        Platform.OS = platform;
        try {
            const serverId = await addHome(teamSummaryFixture({
                capabilities: teamCapabilitiesFixture({ manageMembers: true, manageOwners: true }),
            }), { plansEnabled: true, paidPlansEnabled: true });
            harness.answer(serverId, MEMBER_GET_PATH, {
                body: teamMembershipFixture({ role: 'guest', accountId: 'account-eva', capabilities: { ...lifecycle, setRole: true } }),
            });
            const seatResponse = createDeferred<void>();
            harness.answer(serverId, SEATS_PATH, { select: async () => {
                await seatResponse.promise;
                return { body: {
                    freeSeats: 3, paidSeats: 6, activeMemberCount: 2, activeGuestCount: 1,
                    monthlyPrice: { amountMinor: 2400, currency: 'usd' },
                    checkoutAvailable: true, autoApproveSeats: false, pendingRequests: [],
                } };
            } });
            const screen = await renderDetail(serverId);
            await waitForTestId(screen, 'team-member-seat-none');
            await vi.waitFor(() => expect(harness.requestsFor(SEATS_PATH)).toHaveLength(1));
            await act(async () => { seatResponse.resolve(); });

            const give = screen.findByTestId('team-member-seat-give');
            if (platform === 'web') expect(give).not.toBeNull();
            else expect(give).toBeNull();
        } finally {
            Platform.OS = previousPlatform;
        }
    });

    describe('an owner’s own press that takes a seat', () => {
        const DECIDE_PATH = '/v1/teams/seats/requests/decide';
        const REACTIVATE_PATH = '/v1/teams/members/reactivate';
        const cases = [
            { press: 'team-member-role:admin', path: MEMBER_ROLE_SET_PATH, member: { role: 'guest', status: 'active' }, sends: { role: 'admin' } },
            { press: 'team-member-role:owner', path: MEMBER_ROLE_SET_PATH, member: { role: 'guest', status: 'active' }, sends: { role: 'owner' } },
            { press: 'team-member-reactivate', path: REACTIVATE_PATH, member: { role: 'member', status: 'suspended' }, sends: {} },
        ] as const;
        async function open(entry: (typeof cases)[number], viewer: Readonly<{ manageOwners: boolean }>, seats: object = {}) {
            modalShow.mockClear();
            const serverId = await addHome(teamSummaryFixture({
                capabilities: teamCapabilitiesFixture({ manageMembers: true, manageOwners: viewer.manageOwners }),
            }), { plansEnabled: true, paidPlansEnabled: true });
            harness.answer(serverId, USAGE_PATH, { body: usage });
            harness.answer(serverId, MEMBER_GET_PATH, { body: teamMembershipFixture({
                ...entry.member, accountId: 'account-eva',
                capabilities: { ...NO_MEMBER_CAPABILITIES, setRole: true, assignableRoles: ['owner', 'admin', 'member', 'guest'],
                    reactivate: entry.member.status === 'suspended' },
            }) });
            harness.answer(serverId, SEATS_PATH, { body: {
                freeSeats: 0, paidSeats: 2, activeMemberCount: 3, activeGuestCount: 1, nextSeatDueNowMinor: 1200, nextSeatPurchase: 'plan-oak',
                monthlyPrice: { amountMinor: 2400, currency: 'usd' },
                checkoutAvailable: true, autoApproveSeats: false, pendingRequests: [], ...seats,
            } });
            harness.answer(serverId, entry.path, { body: { outcome: 'seat_pending', requestId: 'seat-9' } });
            const screen = await renderDetail(serverId);
            await waitForTestId(screen, entry.press);
            if (viewer.manageOwners) await vi.waitFor(() => expect(harness.requestsFor(SEATS_PATH)).not.toHaveLength(0));
            await vi.waitFor(() => expect(screen.findByTestId(entry.press)?.props.disabled).not.toBe(true));
            return screen;
        }

        it.each(cases)('shows what the seat costs first and is then the only yes ($press)', async (entry) => {
            const screen = await open(entry, { manageOwners: true });
            await screen.pressByTestIdAsync(entry.press);
            await vi.waitFor(() => expect(modalShow).toHaveBeenCalledTimes(1));
            expect(harness.requestsFor(entry.path)).toHaveLength(0);

            const { component, props } = modalShow.mock.calls[0]![0];
            const Sheet = component as React.ComponentType<Record<string, unknown>>;
            const setChrome = vi.fn();
            const sheet = await renderScreen(<Sheet {...props} onClose={vi.fn()} setChrome={setChrome} />);
            expect(sheet.getTextContent()).toContain('teams.billing.aboutAmount(amount=$12)');
            const footer = await renderScreen(setChrome.mock.calls.at(-1)![0].footer);
            expect(footer.getTextContent()).toContain('$24');
            await footer.pressByTestIdAsync('team-seat-review-confirm');

            await vi.waitFor(() => expect(harness.requestsFor(entry.path).map((request) => request.input)).toEqual([
                { v: 1, teamId: 'team-1', membershipId: 'membership-1', ...entry.sends, approveSeat: true, renewalShown: false, purchaseShown: 'plan-oak' },
            ]));
            expect(harness.requestsFor(DECIDE_PATH)).toEqual([]);
        });

        it.each(cases.filter((entry) => entry.press !== 'team-member-role:owner'))('shows an admin that their change is waiting for a seat ($press)', async (entry) => {
            const screen = await open(entry, { manageOwners: false });
            await screen.pressByTestIdAsync(entry.press);
            await waitForTestId(screen, 'team-member-seat-pending');
            expect(screen.getTextContent()).toContain('teams.billing.waitsOnSeats');
            expect(modalShow).not.toHaveBeenCalled();
            expect(harness.requestsFor(DECIDE_PATH)).toHaveLength(0);
        });

        it.each([
            { name: 'on a phone, where no price can be shown', platform: 'ios', seats: {} },
            { name: 'in a Team without a paid plan, where nothing is charged', platform: 'web', seats: { paidSeats: 0 } },
            { name: 'where new seats are added automatically', platform: 'web', seats: { autoApproveSeats: true } },
        ] as const)('asks for no yes $name', async ({ platform, seats }) => {
            const previousPlatform = Platform.OS;
            Platform.OS = platform;
            try {
                const screen = await open(cases[0], { manageOwners: true }, seats);
                await screen.pressByTestIdAsync(cases[0].press);
                await vi.waitFor(() => expect(harness.requestsFor(MEMBER_ROLE_SET_PATH)).toHaveLength(1));
                expect(modalShow).not.toHaveBeenCalled();
                expect(harness.requestsFor(DECIDE_PATH)).toHaveLength(0);
            } finally {
                Platform.OS = previousPlatform;
            }
        });

        it('still asks where automatic seats meet a plan set to end, because the seat renews it', async () => {
            const screen = await open(cases[0], { manageOwners: true }, { autoApproveSeats: true, billingActions: {
                portalAvailable: true, cancellationAvailable: false, cancellationPending: false, cancellationScheduled: true } });
            await screen.pressByTestIdAsync(cases[0].press);
            await vi.waitFor(() => expect(modalShow).toHaveBeenCalledTimes(1));
            expect(harness.requestsFor(MEMBER_ROLE_SET_PATH)).toHaveLength(0);
        });
    });

    it('keeps the page as it was on a Home that sells no plans', async () => {
        const serverId = await addHome(adminTeam(), { plansEnabled: true, paidPlansEnabled: false });
        harness.answer(serverId, MEMBER_GET_PATH, {
            body: teamMembershipFixture({ role: 'member', accountId: 'account-chloe', capabilities: lifecycle }),
        });

        const screen = await renderDetail(serverId);
        await waitForTestId(screen, 'team-member-remove');

        const text = screen.getTextContent();
        expect(text).toContain('teams.members.lifecycleFootnote');
        expect(text).not.toContain('teams.billing.roleSeatDescription');
        expect(collectRenderedTestIds(screen.tree.toJSON())).not.toContain('team-member-seat');
        expect(harness.requestsFor(USAGE_PATH)).toHaveLength(0);
    });
});
