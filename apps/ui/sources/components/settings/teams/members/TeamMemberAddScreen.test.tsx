import * as React from 'react';
import { teamErrorHttpStatusV1 } from '@happier-dev/protocol/teams';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { collectRenderedTestIds, homeAccountPickerRowFixture, renderScreen, standardCleanup, teamCapabilitiesFixture, teamMembershipFixture, teamSummaryFixture } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';

import { installSettingsViewCommonModuleMocks } from '../../settingsViewTestHelpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const addMemberRouterPush = vi.hoisted(() => vi.fn());
const routerReplace = vi.hoisted(() => vi.fn());
const routerBack = vi.hoisted(() => vi.fn());
const history = vi.hoisted(() => ({ canGoBack: true }));

installSettingsViewCommonModuleMocks({
    storage: 'real',
    router: async () => ({
        useRouter: () => ({ push: addMemberRouterPush, replace: routerReplace, back: routerBack, canGoBack: () => history.canGoBack }),
        useNavigation: () => ({ setOptions: vi.fn() }),
        useLocalSearchParams: () => ({}),
    }),
});

const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);

const TEAM_GET_PATH = '/v1/teams/get';
const ACCOUNT_SEARCH_PATH = '/v1/home/accounts/search';
const MEMBER_ADD_PATH = '/v1/teams/members/add';
const SEATS_PATH = '/v1/teams/billing/seats';
// Load the real screen before behavior deadlines; the first import traverses the full UI graph.
const { TeamMemberAddScreen } = await import('./TeamMemberAddScreen');

async function renderAddMember(serverId: string) {
    return renderScreen(<TeamMemberAddScreen serverId={serverId} teamId="team-1" />);
}

async function waitForTestId(
    screen: Awaited<ReturnType<typeof renderAddMember>>,
    testID: string,
): Promise<void> {
    await vi.waitFor(() => {
        expect(collectRenderedTestIds(screen.tree.toJSON())).toContain(testID);
    });
}

beforeEach(async () => {
    addMemberRouterPush.mockClear();
    routerReplace.mockClear();
    routerBack.mockClear();
    history.canGoBack = true;
    const { resetTeamsSnapshotsForTests } = await import('@/sync/store/teams/teamsSnapshots');
    const { resetTeamsDirectoryEngineForTests } = await import('@/sync/engine/teams/teamsDirectoryEngine');
    resetTeamsSnapshotsForTests();
    resetTeamsDirectoryEngineForTests();
    await harness.reset();
    await harness.selectHomes([]);
});

afterEach(() => {
    standardCleanup();
});

describe('TeamMemberAddScreen search', () => {
    it('distinguishes loading, empty, failure, and a successful retry', async () => {
        const serverId = await harness.addHome({
            name: 'Home A',
            serverUrl: 'https://home-a.example',
            accountId: 'account-ada',
            teamsEnabled: true,
        });
        await harness.selectHomes([serverId]);
        harness.answer(serverId, TEAM_GET_PATH, {
            body: teamSummaryFixture({ capabilities: teamCapabilitiesFixture({ manageMembers: true }) }),
        });

        let releaseEmpty!: () => void;
        const emptyGate = new Promise<void>((resolve) => { releaseEmpty = resolve; });
        harness.answer(serverId, ACCOUNT_SEARCH_PATH, {
            body: { accounts: [] },
            respondAfter: emptyGate,
        });

        const screen = await renderAddMember(serverId);
        await waitForTestId(screen, 'team-member-add-search');
        await act(() => screen.changeTextByTestId('team-member-add-search', 'Grace'));
        await waitForTestId(screen, 'team-member-add-search-loading');
        releaseEmpty();
        await waitForTestId(screen, 'team-member-add-search-empty');

        harness.answer(serverId, ACCOUNT_SEARCH_PATH, { status: 503, body: { error: 'unavailable' } });
        await act(() => screen.changeTextByTestId('team-member-add-search', 'Ada'));
        await waitForTestId(screen, 'team-member-add-search-retry');

        harness.answer(serverId, ACCOUNT_SEARCH_PATH, {
            body: { accounts: [homeAccountPickerRowFixture('account-grace', 'Grace')] },
        });
        await screen.pressByTestIdAsync('team-member-add-search-retry');
        await waitForTestId(screen, 'team-member-add-candidate:account-grace');
    });

    it('names the audience whose history the admission choice grants', async () => {
        const serverId = await harness.addHome({
            name: 'Home A', serverUrl: 'https://home-a.example', accountId: 'account-ada', teamsEnabled: true,
        });
        await harness.selectHomes([serverId]);
        harness.answer(serverId, TEAM_GET_PATH, {
            body: teamSummaryFixture({ capabilities: teamCapabilitiesFixture({ manageMembers: true }) }),
        });

        const screen = await renderAddMember(serverId);
        await waitForTestId(screen, 'team-member-add-history:from_membership');

        // An irreversible-at-mint horizon must say which audience it opens history
        // to. The row's title is rendered text, not a prop of the node the testID
        // resolves to, so it is asserted where a reader would actually see it.
        // The same choice and words Team Settings uses for this fact: two short segments and
        // what the chosen one means beneath them.
        const selected = screen.findByTestId('team-member-add-history:from_membership');
        expect(selected?.props.accessibilityState).toMatchObject({ checked: true });
        expect(screen.getTextContent()).toContain('teams.settings.option.fromJoining');
        expect(screen.getTextContent()).toContain('teams.settings.option.earlierToo');
        expect(screen.getTextContent()).toContain('teams.settings.consequence.historyFromJoining');
    });

    it('says why a found Account cannot be chosen instead of silently disabling it', async () => {
        const serverId = await harness.addHome({
            name: 'Home A', serverUrl: 'https://home-a.example', accountId: 'account-ada', teamsEnabled: true,
        });
        await harness.selectHomes([serverId]);
        harness.answer(serverId, TEAM_GET_PATH, {
            body: teamSummaryFixture({ capabilities: teamCapabilitiesFixture({ manageMembers: true }) }),
        });
        harness.answer(serverId, ACCOUNT_SEARCH_PATH, {
            body: { accounts: [{ ...homeAccountPickerRowFixture('account-grace', 'Grace'), eligible: false }] },
        });

        const screen = await renderAddMember(serverId);
        await act(() => screen.changeTextByTestId('team-member-add-search', 'Grace'));
        await waitForTestId(screen, 'team-member-add-candidate:account-grace');

        expect(screen.getTextContent()).toContain('teams.members.ineligible');
    });

    it('leads to Action settings when finding a person is turned off', async () => {
        const serverId = await harness.addHome({
            name: 'Home A', serverUrl: 'https://home-a.example', accountId: 'account-ada', teamsEnabled: true,
        });
        await harness.selectHomes([serverId]);
        harness.answer(serverId, TEAM_GET_PATH, {
            body: teamSummaryFixture({ capabilities: teamCapabilitiesFixture({ manageMembers: true }) }),
        });
        const { storage } = await import('@/sync/domains/state/storage');
        const { ActionsSettingsV1Schema } = await import('@happier-dev/protocol/actions/actionSettings');
        const previous = storage.getState().settings.actionsSettingsV1;
        const disabled = ActionsSettingsV1Schema.parse({ v: 1, actions: { 'home.accounts.search': { enabled: false } } });
        storage.getState().applySettingsLocal({ actionsSettingsV1: disabled });
        harness.answer(serverId, '/v2/account/settings', { body: {
            version: 1, content: { t: 'plain', v: { actionsSettingsV1: disabled } },
        } });
        try {
            const screen = await renderAddMember(serverId);
            await waitForTestId(screen, 'team-member-add-search');
            await act(() => screen.changeTextByTestId('team-member-add-search', 'Ada'));
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('actionConfirmations.turnedOffReadMessage'));
            expect(screen.findByTestId('team-member-add-search-retry')).toBeNull();
            await screen.pressByTestIdAsync('team-member-add-search-open-actions-settings');
            expect(addMemberRouterPush).toHaveBeenCalledWith('/settings/actions');
            expect(harness.requestsFor(ACCOUNT_SEARCH_PATH)).toHaveLength(0);
        } finally {
            storage.getState().applySettingsLocal({ actionsSettingsV1: previous });
        }
    });

    it('does not offer retry for an authoritative search refusal', async () => {
        const serverId = await harness.addHome({
            name: 'Home A', serverUrl: 'https://home-a.example', accountId: 'account-ada', teamsEnabled: true,
        });
        await harness.selectHomes([serverId]);
        harness.answer(serverId, TEAM_GET_PATH, {
            body: teamSummaryFixture({ capabilities: teamCapabilitiesFixture({ manageMembers: true }) }),
        });
        harness.answer(serverId, ACCOUNT_SEARCH_PATH, { status: 403, body: { error: 'forbidden' } });

        const screen = await renderAddMember(serverId);
        await act(() => screen.changeTextByTestId('team-member-add-search', 'Ada'));
        await waitForTestId(screen, 'team-member-add-search-unavailable');

        expect(collectRenderedTestIds(screen.tree.toJSON())).not.toContain('team-member-add-search-retry');
        expect(screen.getTextContent()).toContain('errors.permissionDenied');
    });
});

describe('Leaving after someone was added', () => {
    it.each([
        { opened: 'from the member list', canGoBack: true, outcome: 'added', leavesTo: 'the new member' },
        { opened: 'by its address', canGoBack: false, outcome: 'added', leavesTo: 'the new member' },
        { opened: 'from the member list', canGoBack: true, outcome: 'seat requested', leavesTo: 'the member list' },
        { opened: 'by its address', canGoBack: false, outcome: 'seat requested', leavesTo: 'the member list' },
    ] as const)('leaves to $leavesTo when the page was opened $opened ($outcome)', async ({ canGoBack, outcome }) => {
        history.canGoBack = canGoBack;
        const serverId = await harness.addHome({
            name: 'Home A', serverUrl: 'https://home-a.example', accountId: 'account-ada', teamsEnabled: true,
        });
        await harness.selectHomes([serverId]);
        harness.answer(serverId, TEAM_GET_PATH, {
            body: teamSummaryFixture({ capabilities: teamCapabilitiesFixture({ manageMembers: true }) }),
        });
        harness.answer(serverId, ACCOUNT_SEARCH_PATH, { body: { accounts: [homeAccountPickerRowFixture('account-grace', 'Grace')] } });
        harness.answer(serverId, MEMBER_ADD_PATH, { body: outcome === 'added'
            ? teamMembershipFixture({ id: 'membership-grace' })
            : { outcome: 'seat_pending', requestId: 'seat-1' } });

        const screen = await renderAddMember(serverId);
        await waitForTestId(screen, 'team-member-add-search');
        await act(() => screen.changeTextByTestId('team-member-add-search', 'Grace'));
        await waitForTestId(screen, 'team-member-add-candidate:account-grace');
        await screen.pressByTestIdAsync('team-member-add-candidate:account-grace');
        await screen.pressByTestIdAsync('team-member-add-submit');
        if (outcome === 'seat requested') {
            await waitForTestId(screen, 'team-member-add-done');
            await screen.pressByTestIdAsync('team-member-add-done');
        }

        const goesBack = canGoBack && outcome === 'seat requested';
        await vi.waitFor(() => expect(goesBack ? routerBack : routerReplace).toHaveBeenCalledOnce());
        if (goesBack) expect(routerReplace).not.toHaveBeenCalled();
        else {
            expect(routerReplace).toHaveBeenCalledWith(`/settings/teams/${encodeURIComponent(serverId)}/team-1/members${
                outcome === 'added' ? '/membership-grace' : ''}`);
            expect(routerBack).not.toHaveBeenCalled();
        }
        await screen.unmount();
    });
});

describe('Adding someone to a Team that pays per seat', () => {
    const seats = { freeSeats: 0, paidSeats: 3, activeMemberCount: 3, activeGuestCount: 0, monthlyPrice: { amountMinor: 2400, currency: 'usd' },
        nextSeatDueNowMinor: 1200, nextSeatPurchase: 'plan-oak', checkoutAvailable: false, autoApproveSeats: false, pendingRequests: [] };
    async function chooseGrace(manageOwners: boolean, answer: object | null = seats) {
        const serverId = await harness.addHome({
            name: 'Home A', serverUrl: 'https://home-a.example', accountId: 'account-ada', teamsEnabled: true, plansEnabled: true, paidPlansEnabled: true,
        });
        await harness.selectHomes([serverId]);
        harness.answer(serverId, TEAM_GET_PATH, {
            body: teamSummaryFixture({ capabilities: teamCapabilitiesFixture({ manageMembers: true, manageOwners }) }),
        });
        harness.answer(serverId, SEATS_PATH, answer ? { body: answer } : { status: 503, body: { error: 'teams_unavailable' } });
        harness.answer(serverId, ACCOUNT_SEARCH_PATH, { body: { accounts: [homeAccountPickerRowFixture('account-grace', 'Grace')] } });
        harness.answer(serverId, MEMBER_ADD_PATH, { body: { outcome: 'seat_pending', requestId: 'seat-1' } });
        const screen = await renderAddMember(serverId);
        await waitForTestId(screen, 'team-member-add-search');
        await act(() => screen.changeTextByTestId('team-member-add-search', 'Grace'));
        await waitForTestId(screen, 'team-member-add-candidate:account-grace');
        await screen.pressByTestIdAsync('team-member-add-candidate:account-grace');
        return { serverId, screen };
    }

    it.each(['added', 'paymentFailed'] as const)('shows the result when billing auto-approves an admin request: %s', async (outcome) => {
        const { serverId, screen } = await chooseGrace(false, { ...seats, autoApproveSeats: true });
        harness.answer(serverId, MEMBER_ADD_PATH, outcome === 'added'
            ? { body: teamMembershipFixture({ id: 'membership-grace', accountId: 'account-grace' }) }
            : { status: 402, body: { error: 'payment_failed' } });
        await screen.pressByTestIdAsync('team-member-add-submit');
        if (outcome === 'added') {
            await vi.waitFor(() => expect(routerReplace).toHaveBeenCalledWith(
                expect.stringContaining('/members/membership-grace'),
            ));
        } else {
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('teams.billing.paymentFailed'));
        }
        expect(screen.findByTestId('team-member-add-seat-pending')).toBeNull();
        expect(harness.requestsFor(MEMBER_ADD_PATH)[0]?.input).not.toHaveProperty('approveSeat');
    });

    it('shows an owner what the seat costs before the one press that adds and charges', async () => {
        const { serverId, screen } = await chooseGrace(true, { ...seats, nextBillSeatCount: 3 });
        await waitForTestId(screen, 'team-member-add-seat-receipt');
        expect(screen.getTextContent()).toContain('$12');
        expect(screen.getTextContent()).toContain('$96');
        expect(screen.getTextContent()).toContain('$24');

        // The card is refused: the reason shows, and the same press tries again.
        harness.answer(serverId, MEMBER_ADD_PATH, { status: 402, body: { error: 'payment_failed' } });
        await screen.pressByTestIdAsync('team-member-add-submit');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('teams.billing.paymentFailed'));
        harness.answer(serverId, MEMBER_ADD_PATH, { body: { outcome: 'seat_pending', requestId: 'seat-1' } });
        await screen.pressByTestIdAsync('team-member-add-submit');
        await waitForTestId(screen, 'team-member-add-seat-pending');
        // Billing is still adding it; nobody has to approve anything.
        expect(screen.getTextContent()).toContain('teams.billing.requestAdding');
        expect(screen.getTextContent()).not.toContain('teams.billing.requestedFor');
        expect(harness.requestsFor(MEMBER_ADD_PATH).map(request => request.input)).toEqual(
            Array.from({ length: 2 }, () => expect.objectContaining({ accountId: 'account-grace', role: 'member', approveSeat: true, renewalShown: false, purchaseShown: 'plan-oak' })));
        await screen.unmount();
    });

    it('shows the seat price without a total when billing cannot quote one next bill', async () => {
        const { serverId, screen } = await chooseGrace(true, { ...seats, nextSeatBuysSeat: true });
        await waitForTestId(screen, 'team-member-add-seat-receipt');
        const expectUnitPriceOnly = () => {
            const receipt = screen.getTextContent();
            expect.soft(receipt).not.toContain('teams.billing.receiptNextBill');
            expect.soft(receipt).toContain('teams.billing.pricePerSeat(price=$24)');
        };
        expectUnitPriceOnly();
        expect(screen.getTextContent()).toContain('teams.billing.aboutAmount(amount=$12)');

        harness.answer(serverId, MEMBER_ADD_PATH, { status: 402, body: { error: 'payment_failed' } });
        await screen.pressByTestIdAsync('team-member-add-submit');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('teams.billing.paymentFailed'));
        expectUnitPriceOnly();
        expect(harness.requestsFor(MEMBER_ADD_PATH)[0]?.input).toMatchObject({
            approveSeat: true, renewalShown: false, purchaseShown: 'plan-oak',
        });
        await screen.unmount();
    });

    it('shows the seat rate and a plain Add action when a prepaid seat is available', async () => {
        const { serverId, screen } = await chooseGrace(true, {
            ...seats, activeMemberCount: 2, nextSeatDueNowMinor: 0, nextSeatBuysSeat: false,
        });
        await waitForTestId(screen, 'team-member-add-seat-receipt');
        const text = screen.getTextContent();
        expect(text).toContain('teams.billing.pricePerSeat(price=$24)');
        expect(text).not.toContain('teams.billing.receiptNextBill');
        expect(text).toContain('teams.members.addSubmit');
        expect(text).not.toContain('+teams.billing.perMonthShort');

        harness.answer(serverId, MEMBER_ADD_PATH, { body: teamMembershipFixture({ id: 'membership-grace', accountId: 'account-grace' }) });
        await screen.pressByTestIdAsync('team-member-add-submit');
        await vi.waitFor(() => expect(routerReplace).toHaveBeenCalledWith(expect.stringContaining('/members/membership-grace')));
        expect(harness.requestsFor(MEMBER_ADD_PATH)[0]?.input).toMatchObject({ approveSeat: true, renewalShown: false });
        expect(harness.requestsFor(MEMBER_ADD_PATH)[0]?.input).not.toHaveProperty('purchaseShown');
        await screen.unmount();
    });

    it('keeps saying that an ending plan renews beside a refusal, and sends that it was shown', async () => {
        const { serverId, screen } = await chooseGrace(true, { ...seats, billingActions: {
            portalAvailable: true, cancellationAvailable: false, cancellationPending: false, cancellationScheduled: true } });
        await waitForTestId(screen, 'team-member-add-seat-receipt');
        for (const [status, code, cause] of [[402, 'payment_failed', 'teams.billing.paymentFailed'], [409, 'team_seat_request_conflict', 'teams.errors.conflict']] as const) {
            harness.answer(serverId, MEMBER_ADD_PATH, { status, body: { error: code } });
            await screen.pressByTestIdAsync('team-member-add-submit');
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(cause));
            expect(screen.getTextContent()).toContain('planSurface.renewsAgain');
        }
        harness.answer(serverId, MEMBER_ADD_PATH, { body: { outcome: 'seat_pending', requestId: 'seat-1' } });
        await screen.pressByTestIdAsync('team-member-add-submit');
        await waitForTestId(screen, 'team-member-add-seat-pending');
        expect(harness.requestsFor(MEMBER_ADD_PATH).map(request => request.input)).toEqual(
            Array.from({ length: 3 }, () => expect.objectContaining({ approveSeat: true, renewalShown: true, purchaseShown: 'plan-oak' })));
        await screen.unmount();
    });

    it('charges nothing for a guest and asks no price', async () => {
        const { screen } = await chooseGrace(true);
        await waitForTestId(screen, 'team-member-add-seat-receipt');
        await screen.pressByTestIdAsync('team-member-add-role:guest');
        expect(collectRenderedTestIds(screen.tree.toJSON())).not.toContain('team-member-add-seat-receipt');
        await screen.pressByTestIdAsync('team-member-add-submit');
        await vi.waitFor(() => expect(harness.requestsFor(MEMBER_ADD_PATH)).toHaveLength(1));
        expect(harness.requestsFor(MEMBER_ADD_PATH)[0]?.input).not.toHaveProperty('approveSeat');
        await screen.unmount();
    });

    it.each([
        { who: 'an admin', manageOwners: false, answer: seats },
        { who: 'an owner whose price could not be read', manageOwners: true, answer: null },
    ])('shows a pending seat request for $who', async ({ manageOwners, answer }) => {
        const { screen } = await chooseGrace(manageOwners, answer);
        await vi.waitFor(() => expect(screen.findByTestId('team-member-add-submit')?.props.disabled).toBeFalsy());
        await screen.pressByTestIdAsync('team-member-add-submit');
        await waitForTestId(screen, 'team-member-add-seat-pending');
        expect(screen.getTextContent()).toContain('teams.billing.waitsOnSeats');
        expect(screen.getTextContent()).not.toContain('teams.billing.requestedFor');
        expect(harness.requestsFor(MEMBER_ADD_PATH)[0]?.input).not.toHaveProperty('approveSeat');
        expect(harness.requestsFor(SEATS_PATH)).toHaveLength(manageOwners ? 1 : 0);
        await screen.unmount();
    });
});

describe('Team roster admission refusal', () => {
    it.each([
        { code: 'invalid_team_input', message: 'homeGovernance.invalidRead', destination: /\/team-1\/members$/u },
        { code: 'teams_unavailable', message: 'teams.unavailable.disabled' },
        { code: 'team_not_found', message: 'teams.errors.notFound', destination: '/settings/teams' },
        { code: 'team_archived', message: 'teams.errors.archived', destination: /\/team-1\/settings$/u },
        { code: 'team_forbidden', message: 'teams.errors.forbidden' },
        { code: 'team_forbidden', details: { reason: 'legacy_home_credential' }, message: 'teams.errors.signInOutdated', destination: '/settings/account' },
        { code: 'team_authentication_required', message: 'teams.errors.authenticationRequired', destination: '/teams/team-1/sign-in' },
        { code: 'team_authentication_unavailable', message: 'teams.credentials.externalApi.authenticationUnavailable' },
        { code: 'account_not_found', message: 'homeGovernance.errorAccountNotFound' },
        { code: 'account_ineligible', message: 'teams.members.accountInactive' },
        { code: 'membership_not_found', message: 'teams.members.memberUnavailable', destination: /\/team-1\/members$/u },
    ] as const)('presents $code and permits only its recovery', async (refusal) => {
        const serverId = await harness.addHome({
            name: 'Home A', serverUrl: 'https://home-a.example', accountId: 'account-ada', teamsEnabled: true,
        });
        await harness.selectHomes([serverId]);
        harness.answer(serverId, TEAM_GET_PATH, {
            body: teamSummaryFixture({ capabilities: teamCapabilitiesFixture({ manageMembers: true }) }),
        });
        harness.answer(serverId, ACCOUNT_SEARCH_PATH, {
            body: { accounts: [homeAccountPickerRowFixture('account-grace', 'Grace')] },
        });
        harness.answer(serverId, MEMBER_ADD_PATH, {
            status: teamErrorHttpStatusV1(refusal.code),
            body: { error: refusal.code, ...('details' in refusal ? { details: refusal.details } : {}) },
        });

        const screen = await renderAddMember(serverId);
        await act(() => screen.changeTextByTestId('team-member-add-search', 'Grace'));
        await waitForTestId(screen, 'team-member-add-candidate:account-grace');
        await screen.pressByTestIdAsync('team-member-add-candidate:account-grace');
        await screen.pressByTestIdAsync('team-member-add-submit');
        await vi.waitFor(() => expect(screen.getTextContent().split(refusal.message)).toHaveLength(2));
        const submit = screen.findByTestId('team-member-add-submit');
        expect(!submit || submit.props.disabled || submit.props.accessibilityState?.disabled).toBeTruthy();
        if ('destination' in refusal && refusal.destination) {
            await screen.pressByTestIdAsync('team-member-add-refusal-action');
            const path = new URL(addMemberRouterPush.mock.lastCall?.[0] ?? '', 'https://app.example').pathname;
            expect(path).toMatch(refusal.destination);
        } else {
            expect(screen.findByTestId('team-member-add-refusal-action')).toBeNull();
        }
        expect(harness.requestsFor(MEMBER_ADD_PATH)).toHaveLength(1);
    });
});
