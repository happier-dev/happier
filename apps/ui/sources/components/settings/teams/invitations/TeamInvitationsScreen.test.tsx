import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { collectRenderedTestIds, createDeferred, renderScreen, standardCleanup, teamCapabilitiesFixture, teamInvitationRowFixture, teamSummaryFixture } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { commitPreferredLanguage } from '@/text/preferredLanguage';

import { installSettingsViewCommonModuleMocks } from '../../settingsViewTestHelpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type AlertButton = Readonly<{ text: string; onPress?: () => void }>;

/** Which offered action a case takes, and what it types when asked. */
const modalChoice = vi.hoisted(() => ({
    press: null as string | null,
    promptAnswer: null as string | null,
}));
const modalBoundary = vi.hoisted(() => ({
    calls: 0,
    wait: null as Promise<void> | null,
    /** Every destructive confirmation this screen raised, in order. */
    confirmations: [] as Array<Readonly<{ title: string; body: string }>>,
    confirmed: true,
}));

const promptSpy = vi.hoisted(() => vi.fn(async () => modalChoice.promptAnswer));
const shareTextSafeMock = vi.hoisted(() => vi.fn(async () => 'shared' as const));
const sharingAvailableMock = vi.hoisted(() => ({ current: true }));
const announceForAccessibility = vi.hoisted(() => vi.fn());
const accessibilityPlatform = vi.hoisted(() => ({ current: 'web' }));
const virtualizedBoundary = vi.hoisted(() => ({
    props: null as Record<string, unknown> | null,
    mountLimit: Number.POSITIVE_INFINITY,
}));
const navigationState = vi.hoisted(() => ({
    focused: true,
}));

// Native recycling is the boundary; keep the app's list normalization and adapters real.
vi.mock('@legendapp/list/react-native', async () => {
    const { createLegendListModuleMock } = await import('@/dev/testkit/mocks/legendList');
    return createLegendListModuleMock({
        get renderItemLimit() { return virtualizedBoundary.mountLimit; },
        onCommit: props => { virtualizedBoundary.props = props; },
    });
});

// Sharing is a genuine platform boundary. Make its availability explicit so
// this screen proves the same link handoff as invitation creation on every host.
vi.mock('@/utils/ui/shareText', () => ({
    isTextSharingAvailable: () => sharingAvailableMock.current,
    shareTextSafe: shareTextSafeMock,
}));

vi.mock('expo-router/build/react-navigation/native/index', async () => {
    const { createReactNavigationNativeMock } = await import('@/dev/testkit/mocks/reactNavigation');
    return {
        ...createReactNavigationNativeMock(),
        useIsFocused: () => navigationState.focused,
    };
});

installSettingsViewCommonModuleMocks({
    storage: 'real',
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            Platform: { get OS() { return accessibilityPlatform.current; } },
            AccessibilityInfo: { announceForAccessibility },
        });
    },
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        const { usePreferredLanguage } = await import('@/text/usePreferredLanguage');
        return { ...createTextModuleMock(), usePreferredLanguage };
    },
    router: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        return createExpoRouterMock().module;
    },
    modal: async () => {
        const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
        return createModalModuleMock({
            spies: {
                // The screen offers its actions as explicit alert buttons, so a
                // case picks one by the exact action it means to take.
                alertAsync: (async (_title: string, _body: string, buttons?: readonly AlertButton[]) => {
                    modalBoundary.calls += 1;
                    if (modalBoundary.wait) await modalBoundary.wait;
                    const chosen = buttons?.find((button) => button.text === modalChoice.press);
                    chosen?.onPress?.();
                }) as never,
                prompt: promptSpy as never,
                confirm: (async (title: string, body: string) => {
                    modalBoundary.confirmations.push({ title, body });
                    return modalBoundary.confirmed;
                }) as never,
            },
        }).module;
    },
});

const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { resetTeamsSnapshotsForTests } = await import('@/sync/store/teams/teamsSnapshots');
const { resetTeamsDirectoryEngineForTests } = await import('@/sync/engine/teams/teamsDirectoryEngine');
// Load the real graph after transport installation, before a case owns an act scope.
const { TeamInvitationsScreen } = await import('./TeamInvitationsScreen');
const { Modal } = await import('@/modal');
const { NavigationContext } = await import('expo-router/build/react-navigation/native/index');
const { createNavigationPropMock } = await import('@/dev/testkit/mocks/reactNavigation');

const TEAM_GET_PATH = '/v1/teams/get';
const INVITATIONS_LIST_PATH = '/v1/teams/invitations/list';
const INVITATION_REISSUE_PATH = '/v1/teams/invitations/reissue';
const INVITATION_REVOKE_PATH = '/v1/teams/invitations/revoke';

async function renderInvitations(serverId: string) {
    function NativeRoute({ children }: React.PropsWithChildren) {
        // A native navigator publishes a changed context on focus transitions;
        // a plain mutable flag cannot wake the real memoized destination owner.
        return <NavigationContext.Provider value={createNavigationPropMock({ isFocused: () => navigationState.focused })}>{children}</NavigationContext.Provider>;
    }
    return renderScreen(<TeamInvitationsScreen serverId={serverId} teamId="team-1" />, { wrapper: NativeRoute });
}

async function addManagedHome(): Promise<string> {
    const serverId = await harness.addHome({
        name: 'Home A',
        serverUrl: 'https://home-a.example',
        accountId: 'account-ada',
        teamsEnabled: true,
    });
    await harness.selectHomes([serverId]);
    harness.answer(serverId, TEAM_GET_PATH, {
        body: teamSummaryFixture({
            capabilities: teamCapabilitiesFixture({ manageInvitations: true }),
        }),
    });
    return serverId;
}

async function waitForTestId(
    screen: Awaited<ReturnType<typeof renderInvitations>>,
    testID: string,
): Promise<void> {
    await vi.waitFor(() => {
        const ids = collectRenderedTestIds(screen.tree.toJSON());
        expect(ids, JSON.stringify({ ids, text: screen.getTextContent() })).toContain(testID);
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
    modalChoice.press = null;
    modalChoice.promptAnswer = null;
    modalBoundary.calls = 0;
    modalBoundary.wait = null;
    modalBoundary.confirmations = [];
    modalBoundary.confirmed = true;
    promptSpy.mockClear();
    commitPreferredLanguage('en');
    shareTextSafeMock.mockReset();
    shareTextSafeMock.mockResolvedValue('shared');
    sharingAvailableMock.current = true;
    navigationState.focused = true;
    virtualizedBoundary.props = null;
    virtualizedBoundary.mountLimit = Number.POSITIVE_INFINITY;
});

afterEach(() => {
    standardCleanup();
    commitPreferredLanguage(null);
});

describe('TeamInvitationsScreen', () => {
    it.each([
        { status: 403, code: 'team_authentication_required', message: 'session.access.authenticationRequired', action: 'team-invitations-sign-in' },
        { status: 503, code: 'team_authentication_unavailable', message: 'teams.credentials.externalApi.authenticationUnavailable', action: null },
        { status: 503, code: 'unavailable', message: 'teams.errors.loadFailed', action: 'team-invitations-retry' },
    ])('offers the recovery for the invitation read refusal $code', async ({ status, code, message, action }) => {
        const serverId = await addManagedHome();
        harness.answer(serverId, INVITATIONS_LIST_PATH, { status, body: { error: code } });
        const screen = await renderInvitations(serverId);
        await waitForTestId(screen, 'team-invitations-unavailable');
        expect(screen.getTextContent()).toContain(message);
        expect(screen.findByTestId('team-invitations-sign-in') !== null).toBe(action === 'team-invitations-sign-in');
        expect(screen.findByTestId('team-invitations-retry') !== null).toBe(action === 'team-invitations-retry');
    });

    it('moves a paged-in invitation to Finished at its deadline', async () => {
        const serverId = await addManagedHome();
        harness.answer(serverId, INVITATIONS_LIST_PATH, { body: {
            items: [teamInvitationRowFixture()],
            nextCursor: 'page-two', emailDelivery: 'available', linkDelivery: 'available',
        } });
        const screen = await renderInvitations(serverId);
        await waitForTestId(screen, 'team-invitations-load-more');

        const realNow = Date.now.bind(Date);
        let now = realNow() + 60_000;
        const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
        try {
            const expiresAt = now + 250;
            harness.answer(serverId, INVITATIONS_LIST_PATH, { body: {
                items: [teamInvitationRowFixture({ id: 'later', expiresAt })],
                nextCursor: null, emailDelivery: 'available', linkDelivery: 'available',
            } });
            await screen.pressByTestIdAsync('team-invitations-load-more');
            await waitForTestId(screen, 'team-invitations-row:later');
            expect(screen.findByTestId('team-invitations-invite-again:later')).toBeNull();

            now = expiresAt + 1;
            await waitForTestId(screen, 'team-invitations-invite-again:later');
        } finally {
            clock.mockRestore();
        }
    });

    it('refreshes the invitation roster from page one when its cursor expires', async () => {
        const serverId = await addManagedHome();
        harness.answer(serverId, INVITATIONS_LIST_PATH, {
            body: { items: [teamInvitationRowFixture()], nextCursor: 'expired', emailDelivery: 'available', linkDelivery: 'available' },
        });
        const screen = await renderInvitations(serverId);
        await waitForTestId(screen, 'team-invitations-load-more');
        harness.answer(serverId, INVITATIONS_LIST_PATH, { status: 400, body: { error: 'invalid_team_cursor' } });
        await screen.pressByTestIdAsync('team-invitations-load-more');
        await waitForTestId(screen, 'team-invitations-unavailable');
        expect(screen.getTextContent()).toContain('teams.errors.listCursorExpired');
        expect(screen.findByTestId('team-invitations-retry')).toBeNull();
        harness.answer(serverId, INVITATIONS_LIST_PATH, {
            body: { items: [], nextCursor: null, emailDelivery: 'available', linkDelivery: 'available' },
        });
        await screen.pressByTestIdAsync('team-invitations-reload');
        await vi.waitFor(() => expect(screen.findByTestId('team-invitations-row:invitation-1')).toBeNull());
        expect(harness.requestsFor(INVITATIONS_LIST_PATH).map(({ input }) =>
            (input as { cursor?: string | null }).cursor ?? null)).toEqual([null, 'expired', null]);
    });

    it('keeps observed invitations visible on return until a Home refusal withdraws them', async () => {
        const serverId = await addManagedHome();
        const row = 'team-invitations-row:invitation-1';
        harness.answer(serverId, INVITATIONS_LIST_PATH, {
            body: { items: [teamInvitationRowFixture()], nextCursor: null, emailDelivery: 'available', linkDelivery: 'available' },
        });
        const initial = await renderInvitations(serverId);
        await waitForTestId(initial, row);
        await initial.unmount();

        const observedRequests = harness.requestsFor(INVITATIONS_LIST_PATH).length;
        const fresh = createDeferred<void>();
        harness.answer(serverId, INVITATIONS_LIST_PATH, { status: 403, respondAfter: fresh.promise });
        const returned = await renderInvitations(serverId);
        await vi.waitFor(() => expect(harness.requestsFor(INVITATIONS_LIST_PATH).length).toBeGreaterThan(observedRequests));
        const returningIds = collectRenderedTestIds(returned.tree.toJSON());
        expect(returningIds).toContain(row);
        expect(returningIds).not.toContain('team-invitations-loading');
        await act(async () => fresh.resolve());
        await waitForTestId(returned, 'team-invitations-unavailable');
        expect(collectRenderedTestIds(returned.tree.toJSON())).not.toContain(row);
        await returned.unmount();
    });

    it('formats invitation expiry for the device region and updates the mounted row on language change', async () => {
        const expiresAt = Date.parse('2025-02-03T12:00:00Z');
        const serverId = await addManagedHome();
        harness.answer(serverId, INVITATIONS_LIST_PATH, {
            body: {
                items: [teamInvitationRowFixture({ expiresAt })],
                nextCursor: null,
                emailDelivery: 'available',
                linkDelivery: 'available',
            },
        });

        const screen = await renderInvitations(serverId);
        await waitForTestId(screen, 'team-invitations-row:invitation-1');
        expect(screen.getTextContent()).toContain('3 Feb 2025');

        await act(async () => commitPreferredLanguage('de'));
        expect(screen.getTextContent())
            .toContain(new Intl.DateTimeFormat('de', { day: 'numeric', month: 'short', year: 'numeric' }).format(expiresAt));
    });
    it.each([
        { status: 403, label: 'errors.permissionDenied' },
        { status: 404, label: 'teams.unavailable.updateRequired' },
    ])('explains an invitation read refusal ($status) without offering an ineffective retry', async ({ status, label }) => {
        const serverId = await addManagedHome();
        harness.answer(serverId, INVITATIONS_LIST_PATH, { status });

        const screen = await renderInvitations(serverId);
        await waitForTestId(screen, 'team-invitations-unavailable');

        expect(screen.getTextContent()).toContain(label);
        expect(screen.getTextContent()).not.toContain('teams.unavailable.offline');
        expect(collectRenderedTestIds(screen.tree.toJSON())).not.toContain('team-invitations-retry');
    });

    it('recovers an initial transient invitation read failure and retains loaded invitations when refresh fails', async () => {
        const serverId = await addManagedHome();
        harness.answer(serverId, INVITATIONS_LIST_PATH, { status: 503 });

        const screen = await renderInvitations(serverId);
        await waitForTestId(screen, 'team-invitations-retry');
        expect(screen.getTextContent()).toContain('teams.errors.loadFailed');

        harness.answer(serverId, INVITATIONS_LIST_PATH, {
            body: {
                items: [teamInvitationRowFixture()],
                nextCursor: null,
                emailDelivery: 'available',
                linkDelivery: 'available',
            },
        });
        await screen.pressByTestIdAsync('team-invitations-retry');
        await waitForTestId(screen, 'team-invitations-row:invitation-1');
        expect(collectRenderedTestIds(screen.tree.toJSON())).not.toContain('team-invitations-unavailable');

        harness.answer(serverId, INVITATIONS_LIST_PATH, { status: 503 });
        const { TeamInvitationsScreen } = await import('./TeamInvitationsScreen');
        navigationState.focused = false;
        await screen.update(<TeamInvitationsScreen serverId={serverId} teamId="team-1" />);
        navigationState.focused = true;
        await screen.update(<TeamInvitationsScreen serverId={serverId} teamId="team-1" />);
        await waitForTestId(screen, 'team-invitations-retry');
        expect(collectRenderedTestIds(screen.tree.toJSON())).toContain('team-invitations-row:invitation-1');
        expect(screen.getTextContent()).toContain('teams.errors.loadFailed');
    });

    it('retains the invitation action and avoids a stale warning while a woken Team is revalidated', async () => {
        const serverId = await addManagedHome();
        harness.answer(serverId, INVITATIONS_LIST_PATH, { body: {
            items: [teamInvitationRowFixture()], nextCursor: null, emailDelivery: 'available', linkDelivery: 'available',
        } });
        const screen = await renderInvitations(serverId);
        await waitForTestId(screen, 'team-invitations-create');
        const held = createDeferred<void>();
        harness.answer(serverId, TEAM_GET_PATH, { status: 503, respondAfter: held.promise });
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const { TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1 } = await import('@happier-dev/protocol/changes');
        const { getTeamSnapshot } = await import('@/sync/store/teams/teamsSnapshots');
        try {
            await act(async () => publishHomeAccountChange(serverId, [TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1]));
            await vi.waitFor(() => expect(getTeamSnapshot({ serverId, accountId: 'account-ada' }, { serverId, teamId: 'team-1' })?.status).toBe('refreshing'));
            expect(collectRenderedTestIds(screen.tree.toJSON())).not.toContain('team-stale');
            expect(screen.findByTestId('team-invitations-create')?.props.disabled).toBe(true);
        } finally {
            await act(async () => held.resolve());
        }
        await waitForTestId(screen, 'team-stale');
        harness.answer(serverId, TEAM_GET_PATH, { body: teamSummaryFixture({
            capabilities: teamCapabilitiesFixture({ manageInvitations: true }),
        }) });
        const { refreshTeam } = await import('@/sync/engine/teams/teamsDirectoryEngine');
        await act(async () => refreshTeam({ serverId, accountId: 'account-ada' }, { serverId, teamId: 'team-1' }));
        expect(collectRenderedTestIds(screen.tree.toJSON())).not.toContain('team-stale');
        expect(screen.findByTestId('team-invitations-create')?.props.disabled).toBe(false);
    });

    it('opens only one row action while the first choice is still pending', async () => {
        let releaseChoice = (): void => {};
        modalBoundary.wait = new Promise<void>((resolve) => { releaseChoice = resolve; });
        modalChoice.press = 'teams.invitations.reissue';
        const serverId = await addManagedHome();
        harness.answer(serverId, INVITATIONS_LIST_PATH, {
            body: { items: [teamInvitationRowFixture()], nextCursor: null, emailDelivery: 'available', linkDelivery: 'available' },
        });
        harness.answer(serverId, INVITATION_REISSUE_PATH, {
            body: {
                previous: teamInvitationRowFixture({ state: 'revoked' }),
                replacement: teamInvitationRowFixture({ id: 'invitation-2' }),
                joinUrl: 'https://home-a.example/join/token-2',
            },
        });

        const screen = await renderInvitations(serverId);
        await waitForTestId(screen, 'team-invitations-row:invitation-1');
        act(() => {
            screen.pressByTestId('team-invitations-row:invitation-1');
            screen.pressByTestId('team-invitations-row:invitation-1');
        });

        expect(modalBoundary.calls).toBe(1);
        await act(async () => releaseChoice());
        await vi.waitFor(() => expect(harness.requestsFor(INVITATION_REISSUE_PATH)).toHaveLength(1));
    });

    it('revokes an invitation from the chooser without asking again', async () => {
        modalChoice.press = 'teams.invitations.revoke';
        const serverId = await addManagedHome();
        harness.answer(serverId, INVITATIONS_LIST_PATH, {
            body: { items: [teamInvitationRowFixture()], nextCursor: null, emailDelivery: 'available', linkDelivery: 'available' },
        });
        harness.answer(serverId, INVITATION_REVOKE_PATH, {
            body: teamInvitationRowFixture({ state: 'revoked' }),
        });

        const screen = await renderInvitations(serverId);
        await waitForTestId(screen, 'team-invitations-row:invitation-1');
        await screen.pressByTestIdAsync('team-invitations-row:invitation-1');

        await vi.waitFor(() => expect(harness.requestsFor(INVITATION_REVOKE_PATH)).toHaveLength(1));
        expect(modalBoundary.calls).toBe(1);
        expect(modalBoundary.confirmations).toHaveLength(0);
    });

    it('announces the accepted state when acceptance won the race with revocation', async () => {
        modalChoice.press = 'teams.invitations.revoke';
        const serverId = await addManagedHome();
        harness.answer(serverId, INVITATIONS_LIST_PATH, {
            body: { items: [teamInvitationRowFixture()], nextCursor: null, emailDelivery: 'available', linkDelivery: 'available' },
        });
        harness.answer(serverId, INVITATION_REVOKE_PATH, {
            body: teamInvitationRowFixture({ state: 'accepted' }),
        });

        const screen = await renderInvitations(serverId);
        await waitForTestId(screen, 'team-invitations-row:invitation-1');
        announceForAccessibility.mockClear();
        accessibilityPlatform.current = 'ios';
        try {
            await screen.pressByTestIdAsync('team-invitations-row:invitation-1');
            await vi.waitFor(() => expect(announceForAccessibility).toHaveBeenCalledWith('teams.invitations.stateAccepted'));
            expect(announceForAccessibility).not.toHaveBeenCalledWith('teams.invitations.stateRevoked');
        } finally {
            accessibilityPlatform.current = 'web';
        }
    });

    it('keeps the Waiting description once a revoke has moved its row to Finished', async () => {
        modalChoice.press = 'teams.invitations.revoke';
        const serverId = await addManagedHome();
        const listAnswer = (items: ReturnType<typeof teamInvitationRowFixture>[]) => ({
            body: { items, nextCursor: null, emailDelivery: 'available', linkDelivery: 'available' },
        });
        harness.answer(serverId, INVITATIONS_LIST_PATH, listAnswer([
            teamInvitationRowFixture({ id: 'invitation-1' }),
            teamInvitationRowFixture({ id: 'invitation-2' }),
        ]));
        harness.answer(serverId, INVITATION_REVOKE_PATH, {
            body: teamInvitationRowFixture({ id: 'invitation-1', state: 'revoked' }),
        });

        const screen = await renderInvitations(serverId);
        await waitForTestId(screen, 'team-invitations-row:invitation-1');
        harness.answer(serverId, INVITATIONS_LIST_PATH, listAnswer([
            teamInvitationRowFixture({ id: 'invitation-1', state: 'revoked' }),
            teamInvitationRowFixture({ id: 'invitation-2' }),
        ]));
        await screen.pressByTestIdAsync('team-invitations-row:invitation-1');

        await vi.waitFor(() => expect(harness.requestsFor(INVITATION_REVOKE_PATH)).toHaveLength(1));
        // The row moving to Finished is the confirmation; the Waiting section must still describe
        // what is waiting rather than carry the revoke outcome.
        await vi.waitFor(() => {
            const keyExtractor = virtualizedBoundary.props?.keyExtractor as (item: unknown) => string;
            const data = virtualizedBoundary.props?.data as readonly unknown[];
            expect(data.map(keyExtractor)).toEqual(['waiting:invitation-2', 'finished:invitation-1']);
        });
        expect(screen.getTextContent()).toContain('teams.invitations.waitingDescription');
    });

    it('leaves the invitation live when the chooser is cancelled', async () => {
        modalChoice.press = 'common.cancel';
        const serverId = await addManagedHome();
        harness.answer(serverId, INVITATIONS_LIST_PATH, {
            body: { items: [teamInvitationRowFixture()], nextCursor: null, emailDelivery: 'available', linkDelivery: 'available' },
        });

        const screen = await renderInvitations(serverId);
        await waitForTestId(screen, 'team-invitations-row:invitation-1');
        await screen.pressByTestIdAsync('team-invitations-row:invitation-1');

        expect(modalBoundary.calls).toBe(1);
        expect(harness.requestsFor(INVITATION_REVOKE_PATH)).toHaveLength(0);
        await screen.pressByTestIdAsync('team-invitations-row:invitation-1');
        expect(modalBoundary.calls).toBe(2);
    });

    it('groups invitations still waiting apart from finished ones, with an undelivered email offering Send again', async () => {
        const serverId = await addManagedHome();
        harness.answer(serverId, INVITATIONS_LIST_PATH, {
            body: {
                items: [
                    teamInvitationRowFixture({ id: 'waiting-ok' }),
                    teamInvitationRowFixture({
                        id: 'waiting-undelivered',
                        recipientEmailMask: 's•••@gmail.com',
                        lastEmailDelivery: { status: 'failed', attemptedAt: 1 },
                    }),
                    teamInvitationRowFixture({ id: 'finished-accepted', state: 'accepted' }),
                ],
                nextCursor: null,
                emailDelivery: 'available',
                linkDelivery: 'available',
            },
        });

        const screen = await renderInvitations(serverId);
        await waitForTestId(screen, 'team-invitations-row:finished-accepted');
        const { PageHeader } = await import('@/components/ui/layout/PageHeader');
        expect(screen.tree.findByType(PageHeader).props.primaryAction).toMatchObject({ testID: 'team-invitations-create' });
        // Its siblings (Authentication, Credentials) name the Team and its Home under the title.
        expect(screen.tree.findByType(PageHeader).props.meta).toEqual([
            expect.objectContaining({ key: 'team', text: 'Platform' }),
            expect.objectContaining({ key: 'home', text: 'Home A' }),
        ]);

        const keyExtractor = virtualizedBoundary.props?.keyExtractor as (item: unknown) => string;
        const data = virtualizedBoundary.props?.data as readonly unknown[];
        expect(data.map(keyExtractor)).toEqual(['waiting:waiting-ok', 'finished:finished-accepted']);
        const ids = collectRenderedTestIds(screen.tree.toJSON());
        // Trouble carries its action in its own row; nothing else does.
        expect(ids).toContain('team-invitations-send-again:waiting-undelivered');
        expect(ids).not.toContain('team-invitations-send-again:waiting-ok');
        expect(ids).not.toContain('team-invitations-send-again:finished-accepted');

        // "Send again" is the same-recipient retry, asked for directly: no chooser opens.
        harness.answer(serverId, INVITATION_REISSUE_PATH, {
            body: {
                previous: teamInvitationRowFixture({ id: 'waiting-undelivered', state: 'revoked' }),
                replacement: teamInvitationRowFixture({ id: 'replacement' }),
                joinUrl: null,
            },
        });
        await screen.pressByTestIdAsync('team-invitations-send-again:waiting-undelivered');
        await vi.waitFor(() => expect(harness.requestsFor(INVITATION_REISSUE_PATH)).toHaveLength(1));
        expect(modalBoundary.calls).toBe(0);
        expect(harness.requestsFor(INVITATION_REISSUE_PATH)[0]?.input)
            .toMatchObject({ invitationId: 'waiting-undelivered', recipientEmail: null });
    });

    it('renders a large invitation ledger as stable chunks in the canonical virtualized list', async () => {
        virtualizedBoundary.mountLimit = 2;
        const serverId = await addManagedHome();
        harness.answer(serverId, INVITATIONS_LIST_PATH, {
            body: {
                items: Array.from({ length: 25 }, (_, index) => teamInvitationRowFixture({
                    id: `invitation-${index}`,
                })),
                nextCursor: null,
                emailDelivery: 'available',
                linkDelivery: 'available',
            },
        });

        const screen = await renderInvitations(serverId);
        await waitForTestId(screen, 'team-invitations-row:invitation-0');

        expect(virtualizedBoundary.props?.['data-testid']).toBe('team-invitations-virtualized-list');
        expect(virtualizedBoundary.props?.maintainVisibleContentPosition).toBe(true);
        const data = virtualizedBoundary.props?.data as readonly unknown[];
        expect(data.length).toBeLessThan(25);
        const keyExtractor = virtualizedBoundary.props?.keyExtractor as (item: unknown) => string;
        // Every one of these is still waiting, so all three chunks belong to the Waiting group.
        expect(data.map(keyExtractor)).toEqual([
            'waiting:invitation-0',
            'waiting:invitation-12',
            'waiting:invitation-24',
        ]);
        expect(collectRenderedTestIds(screen.tree.toJSON())).not.toContain('team-invitations-row:invitation-24');
    });

    it('refetches the retained list when returning from invitation creation', async () => {
        const serverId = await addManagedHome();
        harness.answer(serverId, INVITATIONS_LIST_PATH, {
            body: {
                items: [teamInvitationRowFixture()],
                nextCursor: null,
                emailDelivery: 'available',
                linkDelivery: 'available',
            },
        });

        const screen = await renderInvitations(serverId);
        await waitForTestId(screen, 'team-invitations-row:invitation-1');
        const before = harness.requestsFor(INVITATIONS_LIST_PATH).length;

        const { TeamInvitationsScreen } = await import('./TeamInvitationsScreen');
        navigationState.focused = false;
        await screen.update(<TeamInvitationsScreen serverId={serverId} teamId="team-1" />);
        navigationState.focused = true;
        await screen.update(<TeamInvitationsScreen serverId={serverId} teamId="team-1" />);

        await vi.waitFor(() => {
            expect(harness.requestsFor(INVITATIONS_LIST_PATH).length).toBeGreaterThan(before);
        });
    });

    it('delivers a replacement invitation only until it is revoked', async () => {
        const serverId = await addManagedHome();
        harness.answer(serverId, INVITATIONS_LIST_PATH, {
            body: {
                items: [teamInvitationRowFixture()],
                nextCursor: null,
                emailDelivery: 'available',
                linkDelivery: 'available',
            },
        });
        harness.answer(serverId, INVITATION_REISSUE_PATH, {
            body: {
                previous: teamInvitationRowFixture({ state: 'revoked' }),
                replacement: teamInvitationRowFixture({ id: 'invitation-2' }),
                joinUrl: 'https://home-a.example/join/token-2',
            },
        });
        modalChoice.press = 'teams.invitations.reissue';

        const screen = await renderInvitations(serverId);
        await waitForTestId(screen, 'team-invitations-row:invitation-1');
        harness.answer(serverId, INVITATIONS_LIST_PATH, { body: {
            items: [teamInvitationRowFixture({ id: 'invitation-2' })],
            nextCursor: null, emailDelivery: 'available', linkDelivery: 'available',
        } });
        await screen.pressByTestIdAsync('team-invitations-row:invitation-1');
        await waitForTestId(screen, 'team-invitations-fresh-copy-link');

        // The same secret must be deliverable the same way on both screens; a
        // scannable link on create and a copy-only link on reissue is a
        // difference no manager could discover a reason for.
        const ids = collectRenderedTestIds(screen.tree.toJSON());
        expect(ids).toContain('team-invitations-fresh-share-link');
        expect(ids).toContain('team-invitations-fresh-qr');
        await waitForTestId(screen, 'team-invitations-row:invitation-2');

        modalChoice.press = 'teams.invitations.revoke';
        harness.answer(serverId, INVITATION_REVOKE_PATH, {
            body: teamInvitationRowFixture({ id: 'invitation-2', state: 'revoked' }),
        });
        await screen.pressByTestIdAsync('team-invitations-row:invitation-2');
        await vi.waitFor(() => expect(harness.requestsFor(INVITATION_REVOKE_PATH)).toHaveLength(1));
        await vi.waitFor(() => {
            const ids = collectRenderedTestIds(screen.tree.toJSON());
            expect(ids).not.toContain('team-invitations-fresh-copy-link');
            expect(ids).not.toContain('team-invitations-fresh-share-link');
            expect(ids).not.toContain('team-invitations-fresh-qr');
        });
    });

    it('offers Revoke when this Home cannot issue a replacement link', async () => {
        const serverId = await addManagedHome();
        harness.answer(serverId, INVITATIONS_LIST_PATH, {
            body: { items: [teamInvitationRowFixture()], nextCursor: null, emailDelivery: 'unavailable', linkDelivery: 'unavailable' },
        });
        harness.answer(serverId, INVITATION_REVOKE_PATH, {
            body: teamInvitationRowFixture({ state: 'revoked' }),
        });

        const screen = await renderInvitations(serverId);
        await waitForTestId(screen, 'team-invitations-row:invitation-1');
        modalChoice.press = 'teams.invitations.reissue';
        await screen.pressByTestIdAsync('team-invitations-row:invitation-1');
        expect(harness.requestsFor(INVITATION_REISSUE_PATH)).toHaveLength(0);

        modalChoice.press = 'teams.invitations.revoke';
        await screen.pressByTestIdAsync('team-invitations-row:invitation-1');
        await vi.waitFor(() => expect(harness.requestsFor(INVITATION_REVOKE_PATH)).toHaveLength(1));
    });

    it('withholds Change email when this Home can no longer mail one', async () => {
        const serverId = await addManagedHome();
        harness.answer(serverId, INVITATIONS_LIST_PATH, {
            body: {
                items: [teamInvitationRowFixture({ recipientEmailMask: 'a•••@example.com' })],
                nextCursor: null,
                emailDelivery: 'unavailable',
                linkDelivery: 'available',
            },
        });
        // The case picks Change email if it is offered at all.
        modalChoice.press = 'teams.invitations.deliveryChangeEmail';
        modalChoice.promptAnswer = 'ada@example.com';

        const screen = await renderInvitations(serverId);
        await waitForTestId(screen, 'team-invitations-row:invitation-1');
        await screen.pressByTestIdAsync('team-invitations-row:invitation-1');

        // Offering it would promise a reissue the Home refuses — and a refused
        // reissue retires nothing, so the manager would be left guessing.
        expect(promptSpy).not.toHaveBeenCalled();
        expect(harness.requestsFor(INVITATION_REISSUE_PATH)).toHaveLength(0);
    });

    it('refetches the authoritative page when this Home says its Teams changed', async () => {
        const serverId = await addManagedHome();
        harness.answer(serverId, INVITATIONS_LIST_PATH, {
            body: {
                items: [teamInvitationRowFixture()],
                nextCursor: null,
                emailDelivery: 'available',
                linkDelivery: 'available',
            },
        });

        const screen = await renderInvitations(serverId);
        await waitForTestId(screen, 'team-invitations-row:invitation-1');
        const before = harness.requestsFor(INVITATIONS_LIST_PATH).length;

        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const { TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1} = await import('@happier-dev/protocol/changes');

        // A wake naming other entities is not this list's business.
        await act(async () => {
            publishHomeAccountChange(serverId, ['home-governance']);
        });
        expect(harness.requestsFor(INVITATIONS_LIST_PATH).length).toBe(before);

        // A Teams wake means another manager committed something; the row this
        // screen is showing may already say the wrong thing.
        await act(async () => {
            publishHomeAccountChange(serverId, [TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1]);
        });
        await vi.waitFor(() => {
            expect(harness.requestsFor(INVITATIONS_LIST_PATH).length).toBeGreaterThan(before);
        });
    });

    it.each([
        { recipientEmailMask: 'a•••@example.com', notice: 'teams.invitations.deliveryUnknown' },
        { recipientEmailMask: null, notice: 'teams.invitations.linkUnavailableRow' },
    ])('reports $notice for a replacement with no returned URL', async ({ recipientEmailMask, notice }) => {
        const serverId = await addManagedHome();
        harness.answer(serverId, INVITATIONS_LIST_PATH, {
            body: {
                items: [teamInvitationRowFixture({ recipientEmailMask })],
                nextCursor: null,
                emailDelivery: 'available',
                linkDelivery: 'available',
            },
        });
        harness.answer(serverId, INVITATION_REISSUE_PATH, {
            body: {
                previous: teamInvitationRowFixture({ state: 'revoked', recipientEmailMask }),
                replacement: teamInvitationRowFixture({ id: 'invitation-2', recipientEmailMask }),
                joinUrl: null,
            },
        });
        modalChoice.press = 'teams.invitations.reissue';

        const screen = await renderInvitations(serverId);
        await waitForTestId(screen, 'team-invitations-row:invitation-1');
        await screen.pressByTestIdAsync('team-invitations-row:invitation-1');

        await vi.waitFor(() => {
            expect(harness.requestsFor(INVITATION_REISSUE_PATH)).toHaveLength(1);
        });
        // `null` is Retry, and the Home preserves the existing constraint, so
        // this cannot widen an email-bound invitation into a transferable link
        // and the manager is never asked to retype an address they cannot see.
        expect(promptSpy).not.toHaveBeenCalled();
        expect(harness.requestsFor(INVITATION_REISSUE_PATH)[0]?.input).toMatchObject({
            invitationId: 'invitation-1',
            recipientEmail: null,
        });
        await vi.waitFor(() => {
            const rendered = screen.getTextContent();
            expect(rendered).toContain(notice);
            expect(rendered).not.toContain('teams.invitations.bearerUnavailable');
        });
    });

    it('reuses the same reissue identity after an uncertain response', async () => {
        const serverId = await addManagedHome();
        harness.answer(serverId, INVITATIONS_LIST_PATH, {
            body: {
                items: [teamInvitationRowFixture({ recipientEmailMask: 'a•••@example.com' })],
                nextCursor: null,
                emailDelivery: 'available',
                linkDelivery: 'available',
            },
        });
        harness.answer(serverId, INVITATION_REISSUE_PATH, {
            status: 503,
            body: { error: 'unavailable' },
        });
        modalChoice.press = 'teams.invitations.reissue';

        const screen = await renderInvitations(serverId);
        await waitForTestId(screen, 'team-invitations-row:invitation-1');
        await screen.pressByTestIdAsync('team-invitations-row:invitation-1');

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
        await screen.pressByTestIdAsync('team-invitations-row:invitation-1');

        const retries = harness.requestsFor(INVITATION_REISSUE_PATH);
        expect(retries).toHaveLength(2);
        expect((retries[0]?.input as { requestKey?: string }).requestKey).toBeTruthy();
        expect((retries[1]?.input as { requestKey?: string }).requestKey)
            .toBe((retries[0]?.input as { requestKey?: string }).requestKey);
    });

    it('replaces the recipient only when Change email is the chosen intent', async () => {
        const serverId = await addManagedHome();
        harness.answer(serverId, INVITATIONS_LIST_PATH, {
            body: {
                items: [teamInvitationRowFixture({ recipientEmailMask: 'a•••@example.com' })],
                nextCursor: null,
                emailDelivery: 'available',
                linkDelivery: 'available',
            },
        });
        harness.answer(serverId, INVITATION_REISSUE_PATH, {
            body: {
                previous: teamInvitationRowFixture({ state: 'revoked' }),
                replacement: teamInvitationRowFixture({ id: 'invitation-2' }),
                joinUrl: null,
            },
        });
        modalChoice.press = 'teams.invitations.deliveryChangeEmail';
        modalChoice.promptAnswer = 'grace@example.com';

        const screen = await renderInvitations(serverId);
        await waitForTestId(screen, 'team-invitations-row:invitation-1');
        await screen.pressByTestIdAsync('team-invitations-row:invitation-1');

        await vi.waitFor(() => {
            expect(harness.requestsFor(INVITATION_REISSUE_PATH)).toHaveLength(1);
        });
        expect(promptSpy).toHaveBeenCalled();
        expect(harness.requestsFor(INVITATION_REISSUE_PATH)[0]?.input).toMatchObject({
            recipientEmail: 'grace@example.com',
        });
    });

    it('asks the Home for nothing when the replacement address is abandoned', async () => {
        const serverId = await addManagedHome();
        harness.answer(serverId, INVITATIONS_LIST_PATH, {
            body: {
                items: [teamInvitationRowFixture({ recipientEmailMask: 'a•••@example.com' })],
                nextCursor: null,
                emailDelivery: 'available',
                linkDelivery: 'available',
            },
        });
        modalChoice.press = 'teams.invitations.deliveryChangeEmail';
        modalChoice.promptAnswer = null;

        const screen = await renderInvitations(serverId);
        await waitForTestId(screen, 'team-invitations-row:invitation-1');
        await screen.pressByTestIdAsync('team-invitations-row:invitation-1');

        expect(promptSpy).toHaveBeenCalled();
        expect(harness.requestsFor(INVITATION_REISSUE_PATH)).toHaveLength(0);
    });

    it('never offers Change email for a link invitation that has no recipient', async () => {
        const serverId = await addManagedHome();
        harness.answer(serverId, INVITATIONS_LIST_PATH, {
            body: { items: [teamInvitationRowFixture()], nextCursor: null, emailDelivery: 'available', linkDelivery: 'available' },
        });
        modalChoice.press = 'teams.invitations.deliveryChangeEmail';

        const screen = await renderInvitations(serverId);
        await waitForTestId(screen, 'team-invitations-row:invitation-1');
        await screen.pressByTestIdAsync('team-invitations-row:invitation-1');

        // The action was not offered, so choosing it selects nothing at all.
        expect(promptSpy).not.toHaveBeenCalled();
        expect(harness.requestsFor(INVITATION_REISSUE_PATH)).toHaveLength(0);
    });

    it('reissues a transferable link without asking for an address it never had', async () => {
        const serverId = await addManagedHome();
        harness.answer(serverId, INVITATIONS_LIST_PATH, {
            body: { items: [teamInvitationRowFixture()], nextCursor: null, emailDelivery: 'available', linkDelivery: 'available' },
        });
        harness.answer(serverId, INVITATION_REISSUE_PATH, {
            body: {
                previous: teamInvitationRowFixture({ state: 'revoked' }),
                replacement: teamInvitationRowFixture({ id: 'invitation-2' }),
                joinUrl: 'https://home-a.example/join/token-2',
            },
        });
        modalChoice.press = 'teams.invitations.reissue';

        const screen = await renderInvitations(serverId);
        await waitForTestId(screen, 'team-invitations-row:invitation-1');
        await screen.pressByTestIdAsync('team-invitations-row:invitation-1');

        await waitForTestId(screen, 'team-invitations-fresh-copy-link');
        expect(promptSpy).not.toHaveBeenCalled();
        expect(harness.requestsFor(INVITATION_REISSUE_PATH)[0]?.input)
            .toMatchObject({ recipientEmail: null });
    });

    it('shows no link at all when the replacement bearer never reached this manager', async () => {
        const serverId = await addManagedHome();
        harness.answer(serverId, INVITATIONS_LIST_PATH, {
            body: {
                items: [teamInvitationRowFixture({ recipientEmailMask: 'a•••@example.com' })],
                nextCursor: null,
                emailDelivery: 'available',
                linkDelivery: 'available',
            },
        });
        harness.answer(serverId, INVITATION_REISSUE_PATH, {
            body: {
                previous: teamInvitationRowFixture({ state: 'revoked' }),
                replacement: teamInvitationRowFixture({
                    id: 'invitation-2',
                    recipientEmailMask: 'a•••@example.com',
                    lastEmailDelivery: { status: 'sent', attemptedAt: 1_000_000_000_000 },
                }),
                joinUrl: null,
            },
        });
        modalChoice.press = 'teams.invitations.reissue';
        modalChoice.promptAnswer = 'ada@example.com';

        const screen = await renderInvitations(serverId);
        await waitForTestId(screen, 'team-invitations-row:invitation-1');
        await screen.pressByTestIdAsync('team-invitations-row:invitation-1');

        await vi.waitFor(() => {
            expect(harness.requestsFor(INVITATION_REISSUE_PATH)).toHaveLength(1);
        });
        // The bearer went only to the mail boundary. Rendering a copy control
        // over an absent link would be a false promise of a recoverable secret.
        expect(collectRenderedTestIds(screen.tree.toJSON())).not.toContain('team-invitations-fresh-copy-link');
    });

    it('does not offer a replacement for an accepted invitation', async () => {
        const serverId = await addManagedHome();
        harness.answer(serverId, INVITATIONS_LIST_PATH, {
            body: {
                items: [teamInvitationRowFixture({
                    state: 'accepted',
                    acceptedByAccountId: 'account-grace',
                })],
                nextCursor: null,
                emailDelivery: 'available',
                linkDelivery: 'available',
            },
        });
        modalChoice.press = 'teams.invitations.reissue';

        const screen = await renderInvitations(serverId);
        await waitForTestId(screen, 'team-invitations-row:invitation-1');

        // Reissuing a spent invitation would mint access for a person who has
        // already joined, so the row is informational rather than pressable.
        expect(screen.findHostByTestId('team-invitations-row:invitation-1')?.props.onPress).toBeUndefined();
        expect(harness.requestsFor(INVITATION_REISSUE_PATH)).toHaveLength(0);
        expect(harness.requestsFor(INVITATION_REVOKE_PATH)).toHaveLength(0);
    });

    it('invites again from an expired invitation instead of offering a new link the Home refuses', async () => {
        const serverId = await addManagedHome();
        harness.answer(serverId, INVITATIONS_LIST_PATH, {
            body: {
                items: [teamInvitationRowFixture({ state: 'expired', expiresAt: 1 })],
                nextCursor: null, emailDelivery: 'available', linkDelivery: 'available',
            },
        });
        const screen = await renderInvitations(serverId);
        await waitForTestId(screen, 'team-invitations-invite-again:invitation-1');
        await screen.pressByTestIdAsync('team-invitations-invite-again:invitation-1');
        expect(modalBoundary.calls).toBe(0);
        expect(harness.requestsFor(INVITATION_REISSUE_PATH)).toHaveLength(0);
        expect(vi.mocked(Modal.show).mock.calls.at(-1)?.[0].props).toMatchObject({ serverId, teamId: 'team-1' });
    });

    it('explains a viewer without invitation authority and reads no invitations', async () => {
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

        const screen = await renderInvitations(serverId);
        await waitForTestId(screen, 'team-invitations-forbidden');

        expect(harness.requestsFor(INVITATIONS_LIST_PATH)).toHaveLength(0);
    });
});
