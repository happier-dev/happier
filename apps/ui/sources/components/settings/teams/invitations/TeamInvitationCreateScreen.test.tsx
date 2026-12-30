import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { teamErrorHttpStatusV1 } from '@happier-dev/protocol/teams';

import { collectRenderedTestIds, renderScreen, standardCleanup, teamCapabilitiesFixture, teamInvitationRowFixture, teamSummaryFixture } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { homeGovernanceProjectionFixture } from '@/dev/testkit/fixtures/homeGovernanceFixtures';
import { installBrowserClipboardBoundary } from '@/dev/testkit/harness/browserClipboardBoundary';

import { installSettingsViewCommonModuleMocks } from '../../settingsViewTestHelpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const setClipboardStringSafeMock = vi.hoisted(() => vi.fn(async (_value: string) => true));
const shareTextSafeMock = vi.hoisted(() => vi.fn(async () => 'shared' as const));
const sharingAvailableMock = vi.hoisted(() => ({ current: true }));
const routerPush = vi.hoisted(() => vi.fn());

installSettingsViewCommonModuleMocks({
    storage: 'real',
    router: async () => ({
        useRouter: () => ({ push: routerPush, back: vi.fn() }),
        useNavigation: () => ({ setOptions: vi.fn() }),
        useLocalSearchParams: () => ({}),
    }),
});

// The clipboard and the share sheet are the two genuine platform boundaries on
// this screen; everything below them — the Action transport, the strict result
// schemas and the confined-bearer rules — stays real.
vi.mock('expo-clipboard', () => ({ setStringAsync: setClipboardStringSafeMock }));
vi.mock('@/utils/ui/shareText', () => ({
    isTextSharingAvailable: () => sharingAvailableMock.current,
    shareTextSafe: shareTextSafeMock,
}));

const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
// Load real surfaces after boundary installation, outside any case's deadline.
const { ModalChromeHost } = await import('@/dev/testkit/harness/modalChromeHost');
const { TeamInvitationForm } = await import('./TeamInvitationCreateScreen');
const { TeamSection } = await import('../TeamSection');
// The mocked module the surfaces above read.
const { Platform } = await import('react-native');
const { HomeInvitePeopleDialog } = await import('../../home/governance/HomeInvitePeopleDialog');

const TEAM_GET_PATH = '/v1/teams/get';
const INVITATION_CREATE_PATH = '/v1/teams/invitations/create';
const INVITATION_REISSUE_PATH = '/v1/teams/invitations/reissue';
const INVITATION_LIST_PATH = '/v1/teams/invitations/list';

async function renderCreateScreen(serverId: string) {
    // The form has no page of its own: it mounts inside the Team shell, as the Invite people dialog mounts it.
    return renderScreen(
        <ModalChromeHost>{(setChrome) => (
                <TeamSection serverId={serverId} teamId="team-1">
                    {(context) => <TeamInvitationForm context={context} setChrome={setChrome} />}
                </TeamSection>
            )}</ModalChromeHost>,
    );
}

async function addManagedHome(
    emailDelivery: 'available' | 'unavailable' = 'available',
    linkDelivery: 'available' | 'unavailable' = 'available',
    seats: Readonly<{ manageMembers: boolean; manageOwners: boolean }> | null = null,
    serverUrl = 'https://home-a.example',
): Promise<string> {
    const serverId = await harness.addHome({
        name: 'Home A',
        serverUrl,
        accountId: 'account-ada',
        teamsEnabled: true,
        ...(seats ? { plansEnabled: true, paidPlansEnabled: true } : {}),
    });
    await harness.selectHomes([serverId]);
    harness.answer(serverId, TEAM_GET_PATH, {
        body: teamSummaryFixture({
            capabilities: teamCapabilitiesFixture({ manageInvitations: true, ...seats }),
        }),
    });
    // The sheet asks this exact Home whether it can mail an invitation; it has
    // no other way to know, and it renders no rows from the answer.
    harness.answer(serverId, INVITATION_LIST_PATH, {
        body: { items: [], nextCursor: null, emailDelivery, linkDelivery },
    });
    return serverId;
}

async function waitForTestId(
    screen: Awaited<ReturnType<typeof renderCreateScreen>>,
    testID: string,
): Promise<void> {
    await vi.waitFor(() => {
        expect(collectRenderedTestIds(screen.tree.toJSON())).toContain(testID);
    });
}

beforeEach(async () => {
    const { resetTeamsSnapshotsForTests } = await import('@/sync/store/teams/teamsSnapshots');
    const { resetTeamsDirectoryEngineForTests } = await import('@/sync/engine/teams/teamsDirectoryEngine');
    resetTeamsSnapshotsForTests();
    resetTeamsDirectoryEngineForTests();
    await harness.reset();
    await harness.selectHomes([]);
    setClipboardStringSafeMock.mockReset();
    setClipboardStringSafeMock.mockResolvedValue(true);
    installBrowserClipboardBoundary(async (value) => { await setClipboardStringSafeMock(value); });
    shareTextSafeMock.mockReset();
    shareTextSafeMock.mockResolvedValue('shared');
    sharingAvailableMock.current = true;
    routerPush.mockClear();
});

afterEach(() => {
    standardCleanup();
});

describe('TeamInvitationCreateScreen', () => {
    const terms = { subscriptionId: 'shown-plan', currency: 'usd', monthlyMinor: 2400, dueNowMinor: 1200 };
    it.each([
        { name: 'shows an owner the seat’s price and takes their yes with the invitation', owner: true, team: {}, asks: { approveSeat: true, purchaseShown: JSON.stringify({ ...terms, dueNowMinor: 2400 }) }, priced: true },
        { name: 'shows the terms for joining later even when a prepaid seat is available today', owner: true,
            team: { activeMemberCount: 1, nextSeatDueNowMinor: 0, nextSeatBuysSeat: false, nextSeatPurchase: JSON.stringify({ ...terms, dueNowMinor: 0 }) },
            asks: { approveSeat: true, purchaseShown: JSON.stringify({ ...terms, dueNowMinor: 2400 }) }, priced: true },
        { name: 'lets an admin’s invitation wait for an owner', owner: false, team: {}, asks: {}, priced: false },
        { name: 'takes no yes on a phone, where no price can be shown', owner: true, platform: 'ios' as const, team: {}, asks: {}, priced: false },
        { name: 'takes no yes while the plan is set to end', owner: true, team: { billingActions: {
            portalAvailable: true, cancellationAvailable: false, cancellationPending: false, cancellationScheduled: true } }, asks: {}, priced: false },
        { name: 'takes no purchase approval on an older Home', owner: true, team: { nextSeatPurchase: 'shown-plan' }, asks: {}, priced: false },
        { name: 'takes no yes in a Team without a paid plan', owner: true, team: { paidSeats: 0 }, asks: {}, priced: false },
    ])('$name', async ({ owner, platform = 'web' as const, team, asks, priced }) => {
        const previousPlatform = Platform.OS;
        Platform.OS = platform;
        try {
            const serverId = await addManagedHome('available', 'available', { manageMembers: true, manageOwners: owner });
            harness.answer(serverId, '/v1/teams/billing/seats', { body: {
                freeSeats: 0, paidSeats: 2, activeMemberCount: 2, activeGuestCount: 0, nextSeatDueNowMinor: 1200,
                monthlyPrice: { amountMinor: 2400, currency: 'usd' }, nextSeatPurchase: JSON.stringify(terms),
                checkoutAvailable: true, autoApproveSeats: false, pendingRequests: [], ...team,
            } });
            harness.answer(serverId, INVITATION_CREATE_PATH, { body: { invitation: teamInvitationRowFixture(), joinUrl: 'https://app.example/join#t' } });
            const screen = await renderCreateScreen(serverId);
            await waitForTestId(screen, 'team-invite-submit');
            await vi.waitFor(() => expect(screen.findByTestId('team-invite-submit')?.props.disabled).not.toBe(true));
            if (priced) await vi.waitFor(() => expect(screen.getTextContent()).toContain('$24'));
            expect(screen.getTextContent().includes('$24')).toBe(priced);
            expect(screen.getTextContent().includes('teams.billing.invitedSeat')).toBe(priced);
            await screen.pressByTestIdAsync('team-invite-submit');
            await vi.waitFor(() => expect(harness.requestsFor(INVITATION_CREATE_PATH)).toHaveLength(1));
            const { approveSeat, purchaseShown } = harness.requestsFor(INVITATION_CREATE_PATH)[0]!.input as
                { approveSeat?: true; purchaseShown?: string };
            expect({ approveSeat, purchaseShown }).toEqual(asks);
        } finally {
            Platform.OS = previousPlatform;
        }
    });

    it.each([
        { code: 'team_authentication_required', details: undefined, label: 'teams.errors.authenticationRequired', path: '/teams/team-1/sign-in' },
        { code: 'team_forbidden', details: { reason: 'legacy_home_credential' }, label: 'teams.errors.signInOutdated', path: '/settings/account' },
    ] as const)('keeps the invitation draft and routes sign-in after a $code refusal', async ({ code, details, label, path }) => {
        const serverId = await addManagedHome();
        harness.answer(serverId, INVITATION_CREATE_PATH, {
            status: teamErrorHttpStatusV1(code),
            body: { error: code, ...(details ? { details } : {}) },
        });
        const screen = await renderCreateScreen(serverId);
        await waitForTestId(screen, 'team-invite-submit');
        await screen.pressByTestIdAsync('team-invite-submit');

        await vi.waitFor(() => expect(screen.getTextContent(), screen.getTextContent()).toContain(label));
        expect(screen.getTextContent().split(label)).toHaveLength(2);
        expect(collectRenderedTestIds(screen.tree.toJSON())).not.toContain('team-invite-submit');
        await screen.pressByTestIdAsync('team-invite-refusal-sign-in');
        expect(new URL(routerPush.mock.lastCall?.[0] ?? '', 'https://app.example').pathname).toBe(path);
        expect(harness.requestsFor(INVITATION_CREATE_PATH)).toHaveLength(1);
    });

    it('opens the Team owner’s hosted checkout after a seats-required refusal', async () => {
        const previousPlatform = Platform.OS;
        Platform.OS = 'web';
        const open = vi.fn();
        vi.stubGlobal('open', open);
        try {
            const serverId = await addManagedHome('available', 'available', { manageMembers: true, manageOwners: true });
            harness.answer(serverId, '/v1/teams/billing/seats', { body: {
                freeSeats: 3, paidSeats: 0, activeMemberCount: 3, activeGuestCount: 0,
                checkoutAvailable: true, autoApproveSeats: false, pendingRequests: [], monthlyPrice: null,
            } });
            harness.answer(serverId, INVITATION_CREATE_PATH, {
                status: teamErrorHttpStatusV1('team_seats_required'),
                body: { error: 'team_seats_required', details: { current: 3, free: 3 } },
            });
            const checkoutPath = '/v1/teams/team-1/billing/checkout';
            const url = 'https://checkout.example/team';
            const checkoutId = 'c505e71d-4c29-4045-86aa-ec921383884a';
            const refreshPath = '/v1/billing/refresh';
            harness.answer(serverId, `POST ${checkoutPath}`, { body: { url, checkoutId } });
            harness.answer(serverId, `POST ${refreshPath}`, { body: { ok: true, checkoutReceipt: { status: 'refused', reason: 'checkout_failed' } } });

            const onClose = vi.fn();
            const screen = await renderScreen(
                <ModalChromeHost>{(setChrome) => (
                    <HomeInvitePeopleDialog serverId={serverId} teamId="team-1" onClose={onClose} setChrome={setChrome} />
                )}</ModalChromeHost>,
            );
            await waitForTestId(screen, 'team-invite-submit');
            expect(screen.findByTestId('team-invite-checkout')).toBeNull();
            await screen.pressByTestIdAsync('team-invite-submit');
            await waitForTestId(screen, 'team-invite-checkout');
            expect(screen.findByTestId('team-invite-status')).toBeTruthy();
            expect(harness.requestsFor(checkoutPath)).toHaveLength(0);

            await screen.pressByTestIdAsync('team-invite-checkout');
            await vi.waitFor(() => expect(open).toHaveBeenCalledWith(url, '_blank', 'noopener,noreferrer'));
            expect(harness.requestsFor(checkoutPath)).toHaveLength(1);
            await waitForTestId(screen, 'team-invite-check-again');
            await screen.pressByTestIdAsync('team-invite-check-again');
            await waitForTestId(screen, 'team-invite-checkout');
            expect(harness.requestsFor(refreshPath)[0]?.input).toMatchObject({ checkoutId, teamId: 'team-1' });
            expect(screen.getTextContent()).toContain('teams.seats.checkoutFailed');
            expect(harness.requestsFor(INVITATION_CREATE_PATH)).toHaveLength(1);
            expect(onClose).not.toHaveBeenCalled();
            await screen.pressByTestIdAsync('team-invite-cancel');
            expect(onClose).toHaveBeenCalledOnce();
        } finally {
            Platform.OS = previousPlatform;
            vi.unstubAllGlobals();
        }
    });

    it.each([4, 5])('keeps the guest-limit refusal in the invitation when a paid Team with %i active guests has no guest place left', async (activeGuests) => {
        const previousPlatform = Platform.OS;
        Platform.OS = 'web';
        try {
            const serverId = await addManagedHome('available', 'available', { manageMembers: true, manageOwners: true });
            harness.answer(serverId, '/v1/teams/billing/seats', { body: {
                freeSeats: 0, paidSeats: 1, activeMemberCount: activeGuests + 1, activeGuestCount: activeGuests,
                checkoutAvailable: false, autoApproveSeats: false, pendingRequests: [],
                monthlyPrice: { amountMinor: 2400, currency: 'usd' },
            } });
            harness.answer(serverId, INVITATION_CREATE_PATH, {
                status: teamErrorHttpStatusV1('team_seats_required'),
                body: { error: 'team_seats_required', details: { current: 5, free: 5 } },
            });
            const screen = await renderCreateScreen(serverId);
            await waitForTestId(screen, 'team-invite-submit');
            await screen.pressByTestIdAsync('team-invite-role:guest');
            await screen.pressByTestIdAsync('team-invite-submit');
            await waitForTestId(screen, 'team-invite-status');
            expect(harness.requestsFor(INVITATION_CREATE_PATH)[0]?.input).toMatchObject({ role: 'guest' });
            expect(harness.requestsFor('/v1/teams/billing/seats')).toHaveLength(1);
            expect(screen.findByTestId('team-invite-checkout')).toBeNull();
        } finally {
            Platform.OS = previousPlatform;
        }
    });

    it('starts a fresh invitation and finishes through the fixed-Team dialog close callback', async () => {
        const serverId = await addManagedHome();
        harness.answer(serverId, INVITATION_CREATE_PATH, {
            body: { invitation: teamInvitationRowFixture(), joinUrl: 'https://home-a.example/join/first-bearer' },
        });
        const onClose = vi.fn();
        const screen = await renderScreen(<ModalChromeHost>{(setChrome) => <HomeInvitePeopleDialog serverId={serverId} teamId="team-1" onClose={onClose} setChrome={setChrome} />}</ModalChromeHost>);
        await waitForTestId(screen, 'team-invite-submit');
        screen.pressByTestId('team-invite-role:guest');
        await screen.pressByTestIdAsync('team-invite-submit');
        await waitForTestId(screen, 'team-invite-copy-link');
        expect((await import('@/modal')).Modal.confirm).not.toHaveBeenCalled();
        await screen.pressByTestIdAsync('team-invite-another');
        expect(screen.getTextContent()).not.toContain('first-bearer');
        expect(collectRenderedTestIds(screen.tree.toJSON())).not.toContain('team-invite-copy-link');
        await waitForTestId(screen, 'team-invite-submit');
        await screen.pressByTestIdAsync('team-invite-submit');
        await waitForTestId(screen, 'team-invite-copy-link');
        const requests = harness.requestsFor(INVITATION_CREATE_PATH);
        expect(requests.at(-1)?.input).toMatchObject({ role: 'member', recipientEmail: null });
        expect(requests.at(-1)?.input).not.toMatchObject({ requestKey: (requests[0]?.input as { requestKey: string }).requestKey });
        await screen.pressByTestIdAsync('team-invite-done');
        expect(onClose).toHaveBeenCalledOnce();
        expect(collectRenderedTestIds(screen.tree.toJSON())).not.toContain('team-invite-copy-link');
    });

    it('titles the dialog by its Team, then as the ready invitation once the link exists', async () => {
        const serverId = await addManagedHome();
        harness.answer(serverId, INVITATION_CREATE_PATH, {
            body: { invitation: teamInvitationRowFixture(), joinUrl: 'https://home-a.example/join/ready-bearer' },
        });
        const titles: unknown[] = [];
        const screen = await renderScreen(<ModalChromeHost onChrome={(chrome) => { titles.push(chrome?.title); }}>{(setChrome) => <HomeInvitePeopleDialog serverId={serverId} teamId="team-1" onClose={vi.fn()} setChrome={setChrome} />}</ModalChromeHost>);
        await waitForTestId(screen, 'team-invite-submit');
        expect(titles.at(-1)).toBe('teams.invitations.inviteTitle(team=Platform)');
        await screen.pressByTestIdAsync('team-invite-submit');
        await waitForTestId(screen, 'team-invite-copy-link');
        expect(titles.at(-1)).toBe('teams.invitations.readyTitle');
        await screen.pressByTestIdAsync('team-invite-another');
        await waitForTestId(screen, 'team-invite-submit');
        expect(titles.at(-1)).toBe('teams.invitations.inviteTitle(team=Platform)');
    });

    it('issues one invitation and shows its role after the draft role changes', async () => {
        let releaseCreate = (): void => {};
        const respondAfter = new Promise<void>((resolve) => { releaseCreate = resolve; });
        const serverId = await addManagedHome();
        harness.answer(serverId, INVITATION_CREATE_PATH, {
            body: {
                invitation: teamInvitationRowFixture({ role: 'member' }),
                joinUrl: 'https://home-a.example/join/token-1',
            },
            respondAfter,
        });

        const screen = await renderCreateScreen(serverId);
        await waitForTestId(screen, 'team-invite-submit');
        act(() => {
            screen.pressByTestId('team-invite-submit');
            screen.pressByTestId('team-invite-submit');
        });

        await vi.waitFor(() => expect(harness.requestsFor(INVITATION_CREATE_PATH)).toHaveLength(1));
        expect(harness.requestsFor(INVITATION_CREATE_PATH)[0]?.input).toMatchObject({ role: 'member' });
        await screen.pressByTestIdAsync('team-invite-role:guest');
        expect(screen.findByTestId('team-invite-role:guest')?.props.accessibilityState).toMatchObject({ checked: true });

        await act(async () => releaseCreate());
        await waitForTestId(screen, 'team-invite-copy-link');
        expect(screen.getTextContent()).toContain('teams.invitations.linkNotice(role=teams.role.member)');
        expect(harness.requestsFor(INVITATION_CREATE_PATH)).toHaveLength(1);
    });

    it('exposes delivery and role choices as labeled radio groups with checked state', async () => {
        const serverId = await addManagedHome();

        const screen = await renderCreateScreen(serverId);
        await waitForTestId(screen, 'team-invite-delivery:link');

        const selectedChoices = [
            ['team-invite-delivery:link', 'teams.invitations.sendAs'],
            ['team-invite-role:member', 'teams.members.roleLabel'],
        ] as const;

        for (const [testID, groupLabel] of selectedChoices) {
            const selected = screen.findByTestId(testID);
            expect([selected?.props.accessibilityRole, selected?.props.role]).toContain('radio');
            expect(selected?.props.accessibilityState).toMatchObject({ checked: true });

            let ancestor = selected?.parent ?? null;
            while (ancestor
                && ancestor.props.accessibilityRole !== 'radiogroup'
                && ancestor.props.role !== 'radiogroup') {
                ancestor = ancestor.parent;
            }
            expect(ancestor).not.toBeNull();
            expect(ancestor?.props.accessibilityLabel ?? ancestor?.props['aria-label']).toBe(groupLabel);
        }
    });

    it('states what a transferable link gives away before the bearer is minted', async () => {
        const serverId = await addManagedHome();

        const screen = await renderCreateScreen(serverId);
        await waitForTestId(screen, 'team-invite-submit');

        // The consequence belongs beside the button that creates the secret,
        // not only on the screen that already hands it over.
        expect(screen.getTextContent())
            .toContain('teams.invitations.linkNotice(role=teams.role.member)');
        expect(harness.requestsFor(INVITATION_CREATE_PATH)).toHaveLength(0);
    });

    // JOURNEYS-A-ACCEPT-1204 fix 6: an emailed invitation's footer says what the person receives, as a link's says what it gives away.
    it('says what the person gets when the invitation goes by email', async () => {
        const serverId = await addManagedHome();

        const screen = await renderCreateScreen(serverId);
        await waitForTestId(screen, 'team-invite-submit');
        act(() => screen.pressByTestId('team-invite-delivery:email'));

        expect(screen.getTextContent()).toContain('teams.invitations.emailNotice');
        expect(screen.getTextContent()).not.toContain('teams.invitations.linkNotice');
    });

    it('explains why creating a link is unavailable and sends no create request', async () => {
        const serverId = await addManagedHome('unavailable', 'unavailable');
        harness.answer(serverId, INVITATION_CREATE_PATH, {
            body: { invitation: teamInvitationRowFixture(), joinUrl: null },
        });

        const screen = await renderCreateScreen(serverId);
        await waitForTestId(screen, 'team-invite-link-unavailable-notice');

        // "Share a link instead" is false here: there is no link to share.
        expect(screen.getTextContent()).not.toContain('teams.invitations.emailUnavailable');
        expect(screen.getTextContent()).toContain('teams.invitations.linkUnavailableRow');
        expect(screen.getTextContent()).toContain('teams.invitations.linkUnavailableBody');

        await screen.pressByTestIdAsync('team-invite-submit');
        expect(harness.requestsFor(INVITATION_CREATE_PATH)).toHaveLength(0);
    });

    it('leads a Home owner to the Home’s addresses when no link can be made', async () => {
        const serverId = await addManagedHome('unavailable', 'unavailable', null, 'http://127.0.0.1:3005');
        harness.answer(serverId, '/v1/home/governance/get', { body: homeGovernanceProjectionFixture({
            viewer: { accountId: 'account-ada', homeRole: 'owner', status: 'active' },
        }) });

        const screen = await renderCreateScreen(serverId);
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('homeGovernance.overviewPage.setUpReach'));

        const text = screen.getTextContent();
        expect(text.split('teams.invitations.linkUnavailableRow')).toHaveLength(2);
        expect(text.split('homeGovernance.overviewPage.noAddressBody')).toHaveLength(2);
        // The owner is not told to ask an administrator.
        expect(text).not.toContain('teams.invitations.linkUnavailableBody');
        await act(async () => {
            screen.findAll((node) => node.props.accessibilityLabel === 'homeGovernance.overviewPage.setUpReach'
                && typeof node.props.onPress === 'function').at(-1)!.props.onPress();
        });
        expect(routerPush).toHaveBeenCalledExactlyOnceWith(`/settings/home/${serverId}/reach`);
    });

    it.each([
        ['http://127.0.0.1:3005', true],
        ['https://home-a.example', false],
    ])('warns before inviting when only this computer reaches the Home by its address: %s', async (serverUrl, warned) => {
        const serverId = await addManagedHome('available', 'available', null, serverUrl);

        const screen = await renderCreateScreen(serverId);
        await waitForTestId(screen, 'team-invite-delivery:email');

        expect(collectRenderedTestIds(screen.tree.toJSON()).includes('team-invite-no-public-address')).toBe(warned);
        expect(screen.getTextContent().includes('homeGovernance.overviewPage.noAddressBody')).toBe(warned);
    });

    it('says why Email is absent when this Home answered that it cannot mail', async () => {
        const serverId = await addManagedHome('unavailable');

        const screen = await renderCreateScreen(serverId);
        await waitForTestId(screen, 'team-invite-delivery-link-only');

        const ids = collectRenderedTestIds(screen.tree.toJSON());
        // No chooser with one option, and no silent disappearance either.
        expect(ids).not.toContain('team-invite-delivery:email');
        expect(screen.getTextContent()).toContain('teams.invitations.emailUnavailable');
        // It names who can set email up (lab tsInvites-N), rather than only saying no.
        expect(screen.getTextContent(), screen.getTextContent()).toMatch(/teams\.authentication\.add\.ask(Named|Unnamed)/);
    });

    it('offers copy, share and a QR for the one confined link delivery', async () => {
        const serverId = await addManagedHome();
        harness.answer(serverId, INVITATION_CREATE_PATH, {
            body: {
                invitation: teamInvitationRowFixture(),
                joinUrl: 'https://home-a.example/join/token-1',
            },
        });

        const screen = await renderCreateScreen(serverId);
        await waitForTestId(screen, 'team-invite-submit');
        await screen.pressByTestIdAsync('team-invite-submit');
        await waitForTestId(screen, 'team-invite-copy-link');

        const ids = collectRenderedTestIds(screen.tree.toJSON());
        expect(ids).toContain('team-invite-share-link');
        expect(ids).toContain('team-invite-qr');

        await screen.pressByTestIdAsync('team-invite-share-link');
        // The exact minted URL, not a rebuilt one: a link the manager hands over
        // must be the bearer the Home actually issued.
        expect(shareTextSafeMock).toHaveBeenCalledWith('https://home-a.example/join/token-1');
        await screen.pressByTestIdAsync('team-invite-copy-link');
        expect(setClipboardStringSafeMock).toHaveBeenCalledWith('https://home-a.example/join/token-1');
    });

    it('falls back to the usable link when the encoder refuses the QR', async () => {
        const serverId = await addManagedHome();
        // Well past any QR version's capacity. The encoder owns that limit, so
        // this must degrade to the copyable link rather than throwing out of
        // the success state the manager is standing in.
        const oversized = `https://home-a.example/join/${'t'.repeat(6000)}`;
        harness.answer(serverId, INVITATION_CREATE_PATH, {
            body: { invitation: teamInvitationRowFixture(), joinUrl: oversized },
        });

        const screen = await renderCreateScreen(serverId);
        await waitForTestId(screen, 'team-invite-submit');
        await screen.pressByTestIdAsync('team-invite-submit');
        await waitForTestId(screen, 'team-invite-qr-too-large');

        const ids = collectRenderedTestIds(screen.tree.toJSON());
        expect(ids).not.toContain('team-invite-qr');
        // The link itself is still deliverable; only its scannable form is not.
        expect(ids).toContain('team-invite-copy-link');
    });

    it('hides sharing rather than offering a control the platform cannot honour', async () => {
        sharingAvailableMock.current = false;
        const serverId = await addManagedHome();
        harness.answer(serverId, INVITATION_CREATE_PATH, {
            body: {
                invitation: teamInvitationRowFixture(),
                joinUrl: 'https://home-a.example/join/token-1',
            },
        });

        const screen = await renderCreateScreen(serverId);
        await waitForTestId(screen, 'team-invite-submit');
        await screen.pressByTestIdAsync('team-invite-submit');
        await waitForTestId(screen, 'team-invite-copy-link');

        expect(collectRenderedTestIds(screen.tree.toJSON())).not.toContain('team-invite-share-link');
    });

    it('retries a failed email through atomic reissue without exposing its bearer', async () => {
        const serverId = await addManagedHome();
        harness.answer(serverId, INVITATION_CREATE_PATH, {
            body: {
                invitation: teamInvitationRowFixture({
                    recipientEmailMask: 'a•••@example.com',
                    lastEmailDelivery: { status: 'failed', attemptedAt: 1_000_000_000_000 },
                }),
                joinUrl: null,
            },
        });

        const screen = await renderCreateScreen(serverId);
        await waitForTestId(screen, 'team-invite-submit');
        // The address field only exists once email delivery is selected, so
        // that choice has to be committed before it can be typed into.
        act(() => screen.pressByTestId('team-invite-delivery:email'));
        act(() => screen.changeTextByTestId('team-invite-email', 'ada@example.com'));
        await screen.pressByTestIdAsync('team-invite-submit');
        await waitForTestId(screen, 'team-invite-delivery-failed');

        let ids = collectRenderedTestIds(screen.tree.toJSON());
        // A failed submission is said to have failed; a missing link never
        // reads as a delivered email, and an email-bound invitation never
        // shows the manager a bearer or its QR.
        expect(ids).not.toContain('team-invite-delivery-sent');
        expect(ids).not.toContain('team-invite-copy-link');
        expect(ids).not.toContain('team-invite-share-link');
        expect(ids).not.toContain('team-invite-qr');
        expect(ids).toContain('team-invite-retry-delivery');
        expect(ids).not.toContain('team-invite-bearer-unavailable:action');

        harness.answer(serverId, INVITATION_REISSUE_PATH, {
            body: {
                previous: teamInvitationRowFixture({ state: 'revoked' }),
                replacement: teamInvitationRowFixture({
                    id: 'invitation-2',
                    recipientEmailMask: 'a•••@example.com',
                    lastEmailDelivery: { status: 'sent', attemptedAt: 1_000_000_000_001 },
                }),
                joinUrl: null,
            },
        });
        await screen.pressByTestIdAsync('team-invite-retry-delivery');
        await waitForTestId(screen, 'team-invite-delivery-sent');

        expect(harness.requestsFor(INVITATION_REISSUE_PATH)[0]?.input).toMatchObject({
            invitationId: 'invitation-1',
            recipientEmail: null,
        });
        ids = collectRenderedTestIds(screen.tree.toJSON());
        expect(ids).not.toContain('team-invite-retry-delivery');
        expect(ids).not.toContain('team-invite-bearer-unavailable');
    });

    it('reports successful email delivery without pretending its intentionally withheld bearer was lost', async () => {
        const serverId = await addManagedHome();
        harness.answer(serverId, INVITATION_CREATE_PATH, {
            body: {
                invitation: teamInvitationRowFixture({
                    recipientEmailMask: 'a•••@example.com',
                    lastEmailDelivery: { status: 'sent', attemptedAt: 1_000_000_000_000 },
                }),
                joinUrl: null,
            },
        });

        const screen = await renderCreateScreen(serverId);
        await waitForTestId(screen, 'team-invite-submit');
        act(() => screen.pressByTestId('team-invite-delivery:email'));
        act(() => screen.changeTextByTestId('team-invite-email', 'ada@example.com'));
        await screen.pressByTestIdAsync('team-invite-submit');
        await waitForTestId(screen, 'team-invite-delivery-sent');

        const ids = collectRenderedTestIds(screen.tree.toJSON());
        expect(ids).not.toContain('team-invite-bearer-unavailable');
        expect(ids).not.toContain('team-invite-bearer-unavailable:action');
        expect(ids).not.toContain('team-invite-retry-delivery');
        expect(ids).not.toContain('team-invite-copy-link');
    });

    it('keeps one reissue identity while retrying a lost email-delivery response', async () => {
        const serverId = await addManagedHome();
        harness.answer(serverId, INVITATION_CREATE_PATH, {
            body: {
                invitation: teamInvitationRowFixture({
                    recipientEmailMask: 'a•••@example.com',
                    lastEmailDelivery: { status: 'failed', attemptedAt: 1_000_000_000_000 },
                }),
                joinUrl: null,
            },
        });

        const screen = await renderCreateScreen(serverId);
        await waitForTestId(screen, 'team-invite-submit');
        act(() => screen.pressByTestId('team-invite-delivery:email'));
        act(() => screen.changeTextByTestId('team-invite-email', 'ada@example.com'));
        await screen.pressByTestIdAsync('team-invite-submit');
        await waitForTestId(screen, 'team-invite-retry-delivery');

        harness.answer(serverId, INVITATION_REISSUE_PATH, {
            status: 503,
            body: { error: 'unavailable' },
        });
        await screen.pressByTestIdAsync('team-invite-retry-delivery');

        harness.answer(serverId, INVITATION_REISSUE_PATH, {
            body: {
                previous: teamInvitationRowFixture({ state: 'revoked' }),
                replacement: teamInvitationRowFixture({
                    id: 'invitation-2',
                    recipientEmailMask: 'a•••@example.com',
                    lastEmailDelivery: { status: 'sent', attemptedAt: 1_000_000_000_001 },
                }),
                joinUrl: null,
            },
        });
        await screen.pressByTestIdAsync('team-invite-retry-delivery');
        await waitForTestId(screen, 'team-invite-delivery-sent');

        const retries = harness.requestsFor(INVITATION_REISSUE_PATH);
        expect(retries).toHaveLength(2);
        expect((retries[0]?.input as { requestKey?: string }).requestKey).toBeTruthy();
        expect((retries[1]?.input as { requestKey?: string }).requestKey)
            .toBe((retries[0]?.input as { requestKey?: string }).requestKey);
    });

    it('reissues an unrecoverable bearer atomically instead of leaving two live invitations', async () => {
        const serverId = await addManagedHome();
        // A redacted automated result: the invitation exists, the link does not.
        harness.answer(serverId, INVITATION_CREATE_PATH, {
            body: { invitation: teamInvitationRowFixture(), joinUrl: null },
        });

        const screen = await renderCreateScreen(serverId);
        await waitForTestId(screen, 'team-invite-submit');
        await screen.pressByTestIdAsync('team-invite-submit');
        await waitForTestId(screen, 'team-invite-bearer-unavailable');

        const ids = collectRenderedTestIds(screen.tree.toJSON());
        expect(ids).not.toContain('team-invite-copy-link');
        expect(ids).toContain('team-invite-bearer-unavailable:action');

        harness.answer(serverId, INVITATION_REISSUE_PATH, {
            body: {
                previous: teamInvitationRowFixture({ state: 'revoked' }),
                replacement: teamInvitationRowFixture({ id: 'invitation-2' }),
                joinUrl: 'https://home-a.example/join/token-2',
            },
        });
        await screen.pressByTestIdAsync('team-invite-bearer-unavailable:action');
        await waitForTestId(screen, 'team-invite-copy-link');

        expect(harness.requestsFor(INVITATION_CREATE_PATH)).toHaveLength(1);
        expect(harness.requestsFor(INVITATION_REISSUE_PATH)[0]?.input).toMatchObject({
            invitationId: 'invitation-1',
            recipientEmail: null,
        });
    });

    it('withholds the Team history choice for a guest instead of promising access', async () => {
        const serverId = await addManagedHome();

        const screen = await renderCreateScreen(serverId);
        await waitForTestId(screen, 'team-invite-history:from_membership');

        act(() => screen.pressByTestId('team-invite-role:guest'));
        await vi.waitFor(() => {
            expect(collectRenderedTestIds(screen.tree.toJSON()))
                .not.toContain('team-invite-history:from_membership');
        });

        harness.answer(serverId, INVITATION_CREATE_PATH, {
            body: {
                invitation: teamInvitationRowFixture({ role: 'guest' }),
                joinUrl: 'https://home-a.example/join/token-1',
            },
        });
        await screen.pressByTestIdAsync('team-invite-submit');
        await waitForTestId(screen, 'team-invite-copy-link');

        expect(harness.requestsFor(INVITATION_CREATE_PATH)[0]?.input).toMatchObject({
            role: 'guest',
            historyAccess: 'from_membership',
        });
    });

    it('offers Email only while the Home says it can currently deliver it', async () => {
        const serverId = await addManagedHome('unavailable');

        const screen = await renderCreateScreen(serverId);
        await waitForTestId(screen, 'team-invite-submit');
        await vi.waitFor(() => {
            expect(harness.requestsFor(INVITATION_LIST_PATH).length).toBeGreaterThan(0);
        });

        const ids = collectRenderedTestIds(screen.tree.toJSON());
        // No mail boundary means one honest way to invite, so the chooser and the
        // address field both go rather than leaving a control the Home refuses.
        expect(ids).not.toContain('team-invite-delivery:email');
        expect(ids).not.toContain('team-invite-delivery:link');
        expect(ids).not.toContain('team-invite-email');
        // The transferable link is the part that must survive: it is unaffected
        // by mail and is exactly what the manager falls back to.
        expect(ids).toContain('team-invite-submit');

        harness.answer(serverId, INVITATION_CREATE_PATH, {
            body: {
                invitation: teamInvitationRowFixture(),
                joinUrl: 'https://home-a.example/join/token-1',
            },
        });
        await screen.pressByTestIdAsync('team-invite-submit');
        await waitForTestId(screen, 'team-invite-copy-link');
        // A sheet that cannot mail must not submit a recipient it never collected.
        expect(harness.requestsFor(INVITATION_CREATE_PATH)[0]?.input)
            .toMatchObject({ recipientEmail: null });
    });

    it('asks for the smallest page because it wants the answer, not the roster', async () => {
        const serverId = await addManagedHome();

        const screen = await renderCreateScreen(serverId);
        await waitForTestId(screen, 'team-invite-delivery:email');

        // The sheet renders no invitation rows, so paying for fifty of them to
        // learn one Home fact would be waste the manager waits on.
        expect(harness.requestsFor(INVITATION_LIST_PATH)[0]?.input)
            .toMatchObject({ limit: 1 });
    });

    it('explains a viewer without invitation authority and asks the Home for nothing', async () => {
        const serverId = await harness.addHome({
            name: 'Home A',
            serverUrl: 'https://home-a.example',
            accountId: 'account-ada',
            teamsEnabled: true,
        });
        await harness.selectHomes([serverId]);
        harness.answer(serverId, TEAM_GET_PATH, {
            body: teamSummaryFixture({ capabilities: teamCapabilitiesFixture({}) }),
        });

        const screen = await renderCreateScreen(serverId);
        await waitForTestId(screen, 'team-invite-forbidden');

        expect(harness.requestsFor(INVITATION_CREATE_PATH)).toHaveLength(0);
        // A viewer with no invitation authority asks nothing at all — including
        // the delivery question, which is only answered for a manager.
        expect(harness.requestsFor(INVITATION_LIST_PATH)).toHaveLength(0);
    });
});
