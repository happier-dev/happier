import { teamInvitationPreviewFixture } from '@/dev/testkit/fixtures/teamFixtures';
import { createKeyChallengeIssueFixture } from '@/dev/testkit/fixtures/keyChallengeFixtures';
import { installPasswordKdfWorkerBoundary } from '@/dev/testkit/mocks/passwordKdfWorker';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, beforeEach, describe, expect, it, onTestFinished, vi, type MockInstance } from 'vitest';

import { createDeferred, renderScreen, standardCleanup } from '@/dev/testkit';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { installTokenStorageTestIsolation, installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import {
    installWebLockManagerMock,
} from '@/auth/storage/tokenStorage.web.testHelpers';
import {
    createAccountTokenForTests,
    createHomeGovernanceHarness,
    installHomeGovernanceBoundaries,
    waitForHomeGovernance,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { formatRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import { AuthEntryProjectionV1Schema } from '@happier-dev/protocol/auth/entry';
import { adoptHomeProfile, getActiveServerId, getDeviceDefaultServerId, resolveServerProfileScopeIdForIdentifier, setActiveServerId, setServerProfileIdentityForUrl } from '@/sync/domains/server/serverProfiles';
import { publishHomeAccountChangeWake, subscribeHomeCredentialChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { t } from '@/text';
import { TeamInvitationAcceptResultV1Schema, TeamInvitationPreviewResultV1Schema, createTeamInvitationTargetBindingV1 } from '@happier-dev/protocol/teams';
import { TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/changes';
import type { WorkspaceNavigationContextValue } from '@/components/appShell/workspace/WorkspaceNavigationContext';

installTokenStorageWebPlatformMocks();
// Vitest unwinds afterEach hooks in reverse order, so retain this scope through cleanup.
// The real connection singleton retains its generation across cases.
installTokenStorageTestIsolation('team-join-authentication', { preserveGenerations: true });
const browserStorage = await vi.hoisted(async () => {
    const { installLocalStorageMock } = await import('@/auth/storage/tokenStorage.web.testHelpers');
    return { ...installLocalStorageMock(), backend: globalThis.localStorage };
});

it.each([
    ['account_inactive', 'teams.join.inactiveBody', 'teams.join.useAnotherAccount'],
    ['email_mismatch', 'teams.join.mismatchBody', 'teams.join.signInWithInvited'],
    ['feature_unavailable', 'teams.join.updateRequiredBody', 'teams.entry.returnToHappier'],
] as const)('firstOpen.F12.inviteOutcomes offers the right recovery after %s at the invitation receiver', async (outcome, bodyKey, actionKey) => {
    const identity = 'srv_invitation_recovery';
    const accountId = 'saved-invitation-account';
    const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }) };
    const serverId = await home.addHome({ name: 'Acme', serverUrl: 'https://invitation-recovery.test',
        serverIdentityId: identity, accountId, credentials, teamsEnabled: true });
    await switchConnectionToActiveServer();
    answerSavedAccountInvitation(serverId, identity, accountId);
    home.answer(serverId, '/v1/team-invitations/accept', {
        body: TeamInvitationAcceptResultV1Schema.parse({ outcome }),
    });
    const onRecoverIdentity = vi.fn();
    const onAdmissionComplete = vi.fn();
    const screen = await renderScreen(<AuthProvider initialCredentials={credentials}>
        <TeamAuthEntrySurface target={{ kind: 'saved_profile', profileRef: serverId }}
            invitation={{ token: 'a'.repeat(43), accountScope: { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId } }}
            onSelectAction={() => { throw new Error('A saved Account can try to join directly'); }}
            onRecoverIdentity={onRecoverIdentity}
            onAdmissionComplete={onAdmissionComplete} />
    </AuthProvider>);
    await waitForHomeGovernance(() => expect(screen.findByTestId('team-auth-entry-join')).not.toBeNull());
    await screen.pressByTestIdAsync('team-auth-entry-join');
    const result = `team-auth-entry-admission-${outcome}`;
    await waitForHomeGovernance(() => expect(screen.findByTestId(result)).not.toBeNull());
    expect(screen.getTextContent()).toContain(t(bodyKey));
    expect(screen.getTextContent()).toContain(t(actionKey));
    expect(screen.findByTestId('team-auth-entry-join')).toBeNull();
    await screen.pressByTestIdAsync(`${result}-action`);
    if (outcome === 'feature_unavailable') {
        expect(navigation.replace).toHaveBeenCalledWith('/');
    } else {
        expect(onRecoverIdentity).toHaveBeenCalledOnce();
    }
    expect(onAdmissionComplete).not.toHaveBeenCalled();
    expect(home.requestsFor('/v1/team-invitations/preview')).toHaveLength(1);
    expect(home.requestsFor('/v1/team-invitations/accept')).toHaveLength(1);
});

function answerSavedAccountInvitation(serverId: string, identity: string, accountId: string) {
    home.answer(serverId, '/v1/account/profile', { body: AccountProfileSchema.parse({ id: accountId }) });
    home.answer(serverId, '/v1/team-invitations/preview', { body: TeamInvitationPreviewResultV1Schema.parse({
        outcome: 'ok', preview: teamInvitationPreviewFixture({ home: { serverId: identity } }),
    }) });
    home.answer(serverId, '/v1/auth/entry', { body: AuthEntryProjectionV1Schema.parse({
        v: 1, state: 'admission_required', scope: { kind: 'invitation' },
        home: { serverId: identity, displayName: 'Acme', storageMode: null },
        team: { teamId: 'team-1', name: 'Acme Team', logo: null },
        account: { firstName: null, lastName: null, username: null, avatarUrl: null },
        invitationEmailVerificationRequired: false, actions: [], autoRedirect: null,
    }) });
    home.answer(serverId, '/v1/team-invitations/accept', { body: TeamInvitationAcceptResultV1Schema.parse({ outcome: 'joined', teamId: 'team-1' }) });
}

it.each(['none', 'retry', 'new_invitation'] as const)('reaches the admitted profile before offering a name after an off-Home saved Account joins (focus recovery: %s)', async recovery => {
    const browser = await installBrowserRuntimeForTests({ url: 'https://app.happier.dev/' });
    onTestFinished(browser.restore);
    const identity = 'srv_saved_account_join';
    const origin = 'https://saved-account-join.test';
    const credentials = { token: createAccountTokenForTests('admitted-account', { currentAccount: true }) };
    const serverId = await home.addHome({ name: 'Acme', serverUrl: origin,
        serverIdentityId: identity, accountId: 'admitted-account', credentials, teamsEnabled: true });
    const otherCredentials = { token: createAccountTokenForTests('other-account', { currentAccount: true }) };
    const otherIdentity = 'srv_other_account_join';
    const otherServerId = await home.addHome({ name: 'Other Home', serverUrl: 'https://other-home.test',
        serverIdentityId: otherIdentity, accountId: 'other-account', credentials: otherCredentials, teamsEnabled: true });
    await setActiveServerId(otherServerId, { scope: 'device' });
    await switchConnectionToActiveServer();
    answerSavedAccountInvitation(serverId, identity, 'admitted-account');
    // The saved target uses a device-local profile reference; authenticated
    // Account scope uses the Home's stable identity, as the real join host does.
    const renderEntry = (targetServerId: string, accountId: string, token: string) => <AuthProvider initialCredentials={otherCredentials}>
        <TeamAuthEntrySurface target={{ kind: 'saved_profile', profileRef: targetServerId }}
            invitation={{ token, accountScope: { serverId: resolveServerProfileScopeIdForIdentifier(targetServerId), accountId } }}
            onSelectAction={() => { throw new Error('The saved Account must join without authentication'); }}
            onAdmissionComplete={() => {}} />
    </AuthProvider>;
    const screen = await renderScreen(renderEntry(serverId, 'admitted-account', 'a'.repeat(43)));
    await waitForHomeGovernance(() => expect(screen.findByTestId('team-auth-entry-join'), screen.getTextContent()).not.toBeNull());
    expect(home.requestsFor('/v1/auth/entry').map(request => ({
        serverId: request.serverId,
        authenticatedAsAdmittedAccount: request.token === credentials.token,
    }))).toEqual([{ serverId, authenticatedAsAdmittedAccount: true }]);
    const identityHeading = screen.findByTestId('team-auth-entry-heading');
    const writeStorage = browser.window.Storage.prototype.setItem;
    const focusStorage = recovery !== 'none'
        ? vi.spyOn(browser.window.Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
            if (this === browser.window.sessionStorage) throw new Error('Tab storage is temporarily unavailable');
            writeStorage.call(this, key, value);
        })
        : null;
    try {
        await screen.pressByTestIdAsync('team-auth-entry-join');
        if (recovery !== 'none') {
            await waitForHomeGovernance(() => expect(screen.findByTestId('team-auth-entry-destination-home-retry'), screen.getTextContent()).not.toBeNull());
            expect(screen.findByTestId('team-auth-entry-heading')).toBe(identityHeading);
            expect(screen.findByTestId('team-auth-entry-admission-complete-name-field')).toBeNull();
            expect(home.requestsFor('/v1/team-invitations/accept')).toHaveLength(1);
            focusStorage?.mockRestore();
            if (recovery === 'new_invitation') {
                answerSavedAccountInvitation(otherServerId, otherIdentity, 'other-account');
                await screen.update(renderEntry(otherServerId, 'other-account', 'b'.repeat(43)));
                await waitForHomeGovernance(() => expect(screen.findByTestId('team-auth-entry-join'), screen.getTextContent()).not.toBeNull());
                await screen.pressByTestIdAsync('team-auth-entry-join');
                await waitForHomeGovernance(() => expect(screen.findByTestId('team-auth-entry-admission-complete-action'), screen.getTextContent()).not.toBeNull());
                expect(home.requestsFor('/v1/team-invitations/accept')).toHaveLength(2);
                expect(home.requestsFor('/v1/team-invitations/accept').map(request => ({
                    serverId: request.serverId,
                    authenticatedAsExpectedAccount: request.token === (request.serverId === serverId ? credentials.token : otherCredentials.token),
                }))).toEqual([
                    { serverId, authenticatedAsExpectedAccount: true },
                    { serverId: otherServerId, authenticatedAsExpectedAccount: true },
                ]);
                expect(screen.findByTestId('team-auth-entry-destination-home-retry')).toBeNull();
                expect(screen.findByTestId('team-auth-entry-admission-complete-name-field'), screen.getTextContent()).not.toBeNull();
                return;
            }
            await screen.pressByTestIdAsync('team-auth-entry-destination-home-retry');
        }
        await waitForHomeGovernance(() => expect(screen.findByTestId('team-auth-entry-admission-complete-action'), screen.getTextContent()).not.toBeNull());
        expect(screen.findByTestId('team-auth-entry-admission-complete-name-field'), screen.getTextContent()).not.toBeNull();
        expect(screen.findByTestId('team-auth-entry-heading')).toBe(identityHeading);
        expect(getActiveServerId()).toBe(identity);
        expect(getDeviceDefaultServerId()).toBe(otherServerId);
        expect(home.requestsFor('/v1/team-invitations/accept')).toEqual([
            expect.objectContaining({ serverId, token: credentials.token }),
        ]);
        const profileReads = home.requests.filter(request =>
            request.method === 'GET' && new URL(request.path, request.serverUrl).pathname === '/v1/account/profile',
        );
        expect(profileReads).toEqual(expect.arrayContaining([
            expect.objectContaining({ serverId, token: credentials.token }),
        ]));
    } finally {
        focusStorage?.mockRestore();
    }
});
const navigation = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), dismissTo: vi.fn(), params: {} as Record<string, string> }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
    router: { push: navigation.push, replace: navigation.replace, dismissTo: navigation.dismissTo },
    params: () => navigation.params,
}).module);
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('socket.io-client', async (importOriginal) => (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')
).createSocketIoClientBoundary(importOriginal));

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
setRuntimeFetch(home.request);
// Match the app entry so credential adoption publishes the real Account scope
// instead of stopping at an unloaded Sync singleton in this composed journey.
await import('@/sync/syncEngine');
const { disconnectActiveServerConnection, switchConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
const { AuthProvider } = await import('@/auth/context/AuthContext');
const { TeamJoinScreen } = await import('./TeamJoinScreen');
const { TeamAuthEntrySurface } = await import('../entry/TeamAuthEntrySurface');
const { default: TeamSignInRoute } = await import('@/app/(app)/teams/[teamId]/sign-in');
const { openAddHome } = await import('@/components/homes/add/openAddHome');
const { Modal } = await import('@/modal');
const { WorkspaceNavigationProvider } = await import('@/components/appShell/workspace/WorkspaceNavigationContext');
const { createWorkspaceNavigationAdapter } = await import('@/components/appShell/workspace/workspaceNavigationAdapter');
const { createWorkspaceState, reduceWorkspaceState } = await import('@/components/appShell/workspace/workspaceState');
const { resolveCompactAppDestinations } = await import('@/components/appShell/destinations/compactAppDestinationCatalog');

it('opens Add a Home as the sheet over the retained workspace instead of navigating it', async () => {
    const credentials = { token: createAccountTokenForTests('home-add-account', { currentAccount: true }) };
    await home.addHome({ name: 'Current Home', serverUrl: 'https://home-add.test', accountId: 'home-add-account', credentials });
    navigation.params = { teamId: 'team-add-home', serverId: 'srv_home_not_saved' };
    let state = createWorkspaceState({ id: 'settings-tab', target: { kind: 'settings', params: {} }, pinned: false, preview: false });
    const catalog = resolveCompactAppDestinations({ builtins: { externalSessions: false, inbox: false, workflows: false, friends: false }, pages: [] });
    const committed: string[] = [];
    const adapter = createWorkspaceNavigationAdapter({
        getState: () => state, getCatalog: () => catalog,
        dispatch: action => { state = reduceWorkspaceState(state, action); },
        transport: { commit: href => { committed.push(href); } }, createId: () => 'home-draft-tab', onChange: () => {},
    });
    const workspace: WorkspaceNavigationContextValue = {
        active: true, state, catalog, canGoBack: false, canGoForward: false,
        openHref: adapter.openHref.bind(adapter), activateTab: adapter.activateTab.bind(adapter),
        closeTab: adapter.closeTab.bind(adapter), closeTabs: adapter.closeTabs.bind(adapter), dispatch: adapter.dispatch.bind(adapter),
        navigationForTab: () => { throw new Error('Unexpected hosted-tab navigation'); },
        registerBackStep: () => () => {}, back: () => {}, forward: () => {},
    };
    const screen = await renderScreen(<WorkspaceNavigationProvider value={workspace}>
        <AuthProvider initialCredentials={credentials}><TeamSignInRoute /></AuthProvider>
    </WorkspaceNavigationProvider>);
    const before = state;
    await screen.pressByTestIdAsync('team-sign-in-add-home-action');
    expect(vi.mocked(Modal.show)).toHaveBeenLastCalledWith(expect.objectContaining({ chrome: expect.objectContaining({ testID: 'add-home-sheet' }) }));
    expect(state).toBe(before);
    expect(committed).toEqual([]);
});

it.each([
    { signedIn: false, expected: '/?step=home' },
    { signedIn: true, expected: null },
])('opens Add a Home from both Team entries in the correct shell (signedIn: $signedIn)', async ({ signedIn, expected }) => {
    // Signed in, Add a Home is the sheet over the Team page; signed out, the welcome's Home step.
    const expectOpened = () => {
        if (expected) expect(navigation.push).toHaveBeenLastCalledWith(expected);
        else {
            expect(navigation.push).not.toHaveBeenCalled();
            expect(vi.mocked(Modal.show)).toHaveBeenLastCalledWith(expect.objectContaining({ chrome: expect.objectContaining({ testID: 'add-home-sheet' }) }));
            // Neither page knows an address here, so the person types it.
            expect(vi.mocked(Modal.show).mock.lastCall?.[0]).not.toHaveProperty('props.initialAddress', expect.anything());
        }
    };
    const credentials = signedIn ? { token: createAccountTokenForTests('home-add-account', { currentAccount: true }) } : null;
    if (credentials) await home.addHome({ name: 'Current Home', serverUrl: 'https://home-add.test', accountId: 'home-add-account', credentials });
    navigation.params = { teamId: 'team-add-home', serverId: 'srv_home_not_saved' };
    const screen = await renderScreen(<AuthProvider initialCredentials={credentials}><TeamSignInRoute /></AuthProvider>);
    await waitForHomeGovernance(() => expect(screen.findByTestId('team-sign-in-add-home')).not.toBeNull());
    // Both Team entries present the missing Home as the same step: a heading and Add Home as its action.
    expect(screen.findByTestId('team-sign-in-add-home-title')).not.toBeNull();
    await screen.pressByTestIdAsync('team-sign-in-add-home-action');
    expectOpened();

    const token = 'a'.repeat(43);
    const homeTarget = 'srv_home_not_saved';
    await screen.update(<AuthProvider initialCredentials={credentials}><TeamJoinScreen token={token} homeTarget={homeTarget}
        targetBinding={createTeamInvitationTargetBindingV1({ token, homeTarget })} /></AuthProvider>);
    await waitForHomeGovernance(() => expect(screen.findByTestId('team-join-add-home')).not.toBeNull());
    expect(screen.findByTestId('team-join-unknown-home-title')).not.toBeNull();
    await screen.pressByTestIdAsync('team-join-add-home');
    expectOpened();

    openAddHome(navigation, { replace: true, address: 'https://next-home.test', auto: true, source: 'notification', path: 'direct' });
    expect(navigation.replace).toHaveBeenLastCalledWith(signedIn
        ? '/settings/server/add?address=https%3A%2F%2Fnext-home.test&auto=1&source=notification&path=direct'
        : '/?step=home&server=https%3A%2F%2Fnext-home.test');
    const inWelcome = vi.fn();
    openAddHome(navigation, { onWelcomeHomeStep: inWelcome });
    if (signedIn) {
        expect(inWelcome).not.toHaveBeenCalled();
        expectOpened();
    } else expect(inWelcome).toHaveBeenCalledOnce();
});

it.each([
    { page: 'invitation', answer: 503, signedIn: true, named: true },
    { page: 'invitation', answer: 503, signedIn: false, named: true },
    { page: 'invitation', answer: 400, signedIn: true, named: true },
    { page: 'sign-in', answer: 400, signedIn: true, named: true },
    { page: 'sign-in', answer: 400, signedIn: false, named: true },
    { page: 'sign-in', answer: 503, signedIn: true, named: false },
] as const)('hands Add a Home the address the $page page names ($answer, signedIn: $signedIn, named: $named)', async ({ page, answer, signedIn, named }) => {
    const address = 'https://out-of-reach.example:8443';
    // A server that refuses the connection for want of a certificate answers 400; 503 is a Home that is down.
    const asked: string[] = [];
    setRuntimeFetch(async (input, init) => {
        const url = new URL(String(input));
        if (url.origin !== address) return home.request(input, init);
        asked.push(url.pathname);
        return url.pathname === '/v1/features' || answer === 503 ? new Response(null, { status: answer }) : Response.json({ ok: true });
    });
    try {
        const credentials = signedIn ? { token: createAccountTokenForTests('home-add-account', { currentAccount: true }) } : null;
        if (credentials) await home.addHome({ name: 'Current Home', serverUrl: 'https://home-add.test', accountId: 'home-add-account', credentials });
        const homeTarget = JSON.stringify({ kind: 'descriptor', authority: 'trusted_enrollment', descriptor: {
            v: 1, homeServerIdentityId: 'srv_out_of_reach', canonicalServerUrl: address, revision: 1, endpoints: [{ kind: 'https', url: address }],
        } });
        const token = 'a'.repeat(43);
        navigation.params = { teamId: 'team-add-home', target: homeTarget };
        const screen = await renderScreen(<AuthProvider initialCredentials={credentials}>{page === 'sign-in' ? <TeamSignInRoute />
            : <TeamJoinScreen token={token} homeTarget={homeTarget} targetBinding={createTeamInvitationTargetBindingV1({ token, homeTarget })} />}</AuthProvider>);
        const addHome = page === 'sign-in' ? 'team-sign-in-unreachable-home-secondary-action' : 'team-join-add-home';
        await waitForHomeGovernance(() => expect(screen.findByTestId(addHome), screen.getTextContent()).not.toBeNull());
        expect(screen.getTextContent().includes(address)).toBe(named);
        const askedBefore = asked.length;
        await screen.pressByTestIdAsync(addHome);
        if (signedIn) {
            const sheet = vi.mocked(Modal.show).mock.lastCall?.[0];
            expect(sheet).toMatchObject({ chrome: { testID: 'add-home-sheet' } });
            expect(sheet && 'props' in sheet ? sheet.props : undefined).toEqual(named ? { initialAddress: address } : {});
        } else {
            expect(navigation.push).toHaveBeenLastCalledWith(`/?${new URLSearchParams({ step: 'home', ...(named ? { server: address } : {}) })}`);
        }
        // Handing the address over asks that Home nothing; the person still presses Connect.
        expect(asked).toHaveLength(askedBefore);
    } finally {
        setRuntimeFetch(home.request);
    }
});

let restoreLocks: () => void;
let stopCredentialObservation: (() => void) | undefined;
beforeEach(() => {
    navigation.params = {};
    navigation.push.mockClear();
    vi.mocked(Modal.show).mockClear();
    navigation.replace.mockClear();
    installHomeGovernanceBoundaries(home);
    vi.stubGlobal('localStorage', browserStorage.backend);
    installPasswordKdfWorkerBoundary();
    browserStorage.store.clear();
    restoreLocks = installWebLockManagerMock().restore;
});
afterEach(async () => {
    stopCredentialObservation?.();
    stopCredentialObservation = undefined;
    await standardCleanup();
    await disconnectActiveServerConnection();
    await home.reset();
    restoreLocks();
});
afterAll(() => browserStorage.restore());

it('signs in with a rotated key before accepting the invitation as the existing Account', async () => {
    const identity = 'srv_rotated_key_team_join';
    const origin = 'https://rotated-key-join.test';
    const accountId = 'rotated-key-account';
    const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }) };
    const serverId = await home.addHome({ name: 'Acme', serverUrl: origin,
        serverIdentityId: identity, accountId: null, accountEncryptionMode: 'plain', teamsEnabled: true });
    await setServerProfileIdentityForUrl(origin, identity);
    await setActiveServerId(identity, { scope: 'device' });
    answerSavedAccountInvitation(serverId, identity, accountId);
    const features = createRootLayoutFeaturesResponse({ capabilities: {
        serverIdentity: { serverIdentityId: identity }, server: { canonicalServerUrl: origin }, auth: { keyChallenge: { v2: true } },
    } });
    tryWriteServerEnabledBitInPlace(features, 'teams', true);
    home.answer(serverId, '/v1/features', { body: features });
    home.answer(serverId, '/v1/auth/challenge', { body: createKeyChallengeIssueFixture(origin, identity) });
    home.answer(serverId, '/v1/auth/entry', { body: AuthEntryProjectionV1Schema.parse({
        v: 1, state: 'admission_required', scope: { kind: 'invitation' },
        home: { serverId: identity, displayName: 'Acme', storageMode: null },
        team: { teamId: 'team-1', name: 'Acme Team', logo: null },
        invitationEmailVerificationRequired: false,
        actions: [{ kind: 'authenticate', methodId: 'key_challenge', action: 'login',
            mode: 'keyed', origin: 'home', presentation: { displayName: 'Device key' } }],
        autoRedirect: null,
    }) });
    home.answer(serverId, '/v1/auth', { select: () => {
        const record = home.findByServerUrl(origin);
        if (!record) throw new Error('The invitation Home must exist');
        record.accountId = accountId;
        record.token = credentials.token;
        return { body: credentials };
    } });
    const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValue(true);
    try {
        const token = 'a'.repeat(43);
        const screen = await renderScreen(<AuthProvider initialCredentials={null}>
            <TeamJoinScreen token={token} homeTarget={identity} />
        </AuthProvider>);
        await waitForHomeGovernance(() => expect(screen.findByTestId('team-auth-entry-action:key_challenge')).not.toBeNull());
        await screen.pressByTestIdAsync('team-auth-entry-action:key_challenge');
        await act(async () => {
            screen.changeTextByTestId('restore-manual-secret-input', formatRecoveryKey(new Uint8Array(32).fill(7), new Uint8Array(32).fill(9)));
        });
        await screen.pressByTestIdAsync('restore-manual-submit');
        await waitForHomeGovernance(() => expect(home.requestsFor('/v1/auth')).toEqual([
            expect.objectContaining({ serverId, input: expect.objectContaining({ proofSuite: 'ml-dsa-65', requireExistingAccount: true }) }),
        ]));
        expect(home.requestsFor('/v1/auth')[0]?.input).not.toHaveProperty('admission');
        await waitForHomeGovernance(() => expect(screen.findByTestId('team-auth-entry-join'), screen.getTextContent()).not.toBeNull());
        expect(home.requestsFor('/v1/team-invitations/accept')).toHaveLength(0);
        await screen.pressByTestIdAsync('team-auth-entry-join');
        await waitForHomeGovernance(() => expect(screen.findByTestId('team-auth-entry-admission-complete-action')).not.toBeNull());
        expect(home.requestsFor('/v1/team-invitations/accept')).toEqual([
            expect.objectContaining({ serverId, token: credentials.token }),
        ]);
    } finally {
        confirm.mockRestore();
    }
});

it.each([
    { method: 'key_challenge', offHome: false },
    { method: 'email_password', offHome: false },
    { method: 'email_password', offHome: true },
] as const)('retains the invitation authentication host through credential adoption and offers Open Team after atomic $method provisioning (off-Home: $offHome)', async ({ method, offHome }) => {
    if (offHome) {
        const browser = await installBrowserRuntimeForTests({ url: 'https://app.happier.dev/' });
        onTestFinished(browser.restore);
    }
    const identity = `srv_${method}_join`;
    const origin = `https://${method.replaceAll('_', '-')}-join.test`;
    const mode = method === 'key_challenge' ? 'keyed' : 'keyless';
    const serverId = await home.addHome({ name: 'Acme', serverUrl: origin,
        serverIdentityId: identity, accountId: null, accountEncryptionMode: 'plain', teamsEnabled: true });
    await setServerProfileIdentityForUrl(origin, identity);
    await setActiveServerId(identity, { scope: 'device' });
    const initialCredentials = offHome ? { token: createAccountTokenForTests('other-account', { currentAccount: true }) } : null;
    if (initialCredentials) {
        await home.addHome({ name: 'Other Home', serverUrl: 'https://other-home.test', accountId: 'other-account', credentials: initialCredentials });
        home.answer(serverId, '/v1/account/profile', { body: AccountProfileSchema.parse({ id: 'new-account' }) });
    }
    const features = createRootLayoutFeaturesResponse({ capabilities: {
        serverIdentity: { serverIdentityId: identity }, server: { canonicalServerUrl: origin }, auth: { keyChallenge: { v2: true } },
    } });
    tryWriteServerEnabledBitInPlace(features, 'teams', true);
    home.answer(serverId, '/v1/features', { body: features });
    home.answer(serverId, '/v1/auth/challenge', { body: createKeyChallengeIssueFixture(origin, identity) });
    const token = 'a'.repeat(43);
    home.answer(serverId, '/v1/team-invitations/preview', { body: TeamInvitationPreviewResultV1Schema.parse({
        outcome: 'ok', preview: teamInvitationPreviewFixture({ home: { serverId: identity } }),
    }) });
    home.answer(serverId, '/v1/auth/entry', { body: AuthEntryProjectionV1Schema.parse({
        v: 1, state: 'admission_required', scope: { kind: 'invitation' },
        home: { serverId: identity, displayName: 'Acme', storageMode: null },
        team: { teamId: 'team-1', name: 'Acme Team', logo: null },
        invitationEmailVerificationRequired: false,
        actions: [{ kind: 'authenticate', methodId: method, action: 'provision',
            mode, origin: 'home', presentation: { displayName: method === 'key_challenge' ? 'Device key' : 'Email and password' } }],
        autoRedirect: null,
    }) });
    const credentials = { token: createAccountTokenForTests('new-account', { currentAccount: true }) };
    const authPath = method === 'key_challenge' ? '/v1/auth' : '/v1/auth/email/provision';
    home.answer(serverId, authPath, { select: () => {
        const record = home.findByServerUrl(origin);
        if (!record) throw new Error('The provisioning Home must exist');
        // Provisioning commits the Account before authenticated Sync reads its cursor.
        record.accountId = 'new-account';
        record.token = credentials.token;
        return { body: method === 'key_challenge' ? credentials : {
            ...credentials, accountId: 'new-account', teamId: 'team-1',
        } };
    } });
    const screen = await renderScreen(<AuthProvider initialCredentials={initialCredentials}>
        <TeamJoinScreen token={token} homeTarget={identity} />
    </AuthProvider>);
    await waitForHomeGovernance(() => expect(screen.findByTestId(`team-auth-entry-action:${method}`), screen.getTextContent()).not.toBeNull());
    const actionId = `home-auth-${method}-provision-${mode}`;
    const submitId = method === 'key_challenge' ? actionId : 'email-password-create';
    const credentialWritten = createDeferred<void>();
    const releaseStorage = createDeferred<void>();
    let credentialChanged = false;
    stopCredentialObservation = subscribeHomeCredentialChange(() => {
        credentialChanged = true;
        credentialWritten.resolve();
    });
    // The genuine browser storage-lock boundary retains the write while its
    // subscribers render. A single async act around the whole submission
    // batches this reachable adoption frame away and misses the cancellation.
    const requestLock = navigator.locks.request.bind(navigator.locks);
    const lockRequest = vi.spyOn(navigator.locks, 'request').mockImplementation(async <T,>(
        name: string,
        optionsOrCallback: LockOptions | ((lock: Lock | null) => T | PromiseLike<T>),
        optionalCallback?: (lock: Lock | null) => T | PromiseLike<T>,
    ): Promise<T> => {
        const callback = typeof optionsOrCallback === 'function' ? optionsOrCallback : optionalCallback;
        if (!callback) throw new Error('Missing storage-lock callback');
        return await requestLock(name, async lock => {
            const result = await callback(lock);
            if (credentialChanged) await releaseStorage.promise;
            return result;
        });
    });
    try {
        // One-tap authentication starts on selection, so observe adoption and
        // retain the storage lock before that first user action.
        act(() => { screen.pressByTestId(`team-auth-entry-action:${method}`); });
        // The chosen method continues inside the same split shell, under the
        // Team's identity, instead of replacing the page with a bare form.
        await waitForHomeGovernance(() => expect(screen.findByTestId('team-auth-step-shell'), screen.getTextContent()).not.toBeNull());
        expect(screen.findByTestId('team-auth-step-heading')?.props.children).toContain('Acme Team');
        if (method === 'email_password') {
            // The entry card already chose this form; the step does not ask again.
            expect(screen.findByTestId(actionId)).toBeNull();
            await act(async () => {
                screen.changeTextByTestId('email-password-email', 'person@example.test');
                screen.changeTextByTestId('email-password-password', 'a calm sixteen plus password');
                screen.changeTextByTestId('email-password-confirm', 'a calm sixteen plus password');
            });
            act(() => { screen.pressByTestId(submitId); });
        }
        await credentialWritten.promise;
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
        expect(screen.findByTestId(submitId), screen.getTextContent()).not.toBeNull();
    } finally {
        releaseStorage.resolve();
        lockRequest.mockRestore();
    }
    await waitForHomeGovernance(() => expect(screen.findByTestId('team-auth-entry-admission-complete-action'), screen.getTextContent()).not.toBeNull());
    if (offHome) {
        expect(screen.findByTestId('team-auth-entry-admission-complete-name-field'), screen.getTextContent()).not.toBeNull();
        const profileReads = home.requests.filter(request =>
            request.method === 'GET' && new URL(request.path, request.serverUrl).pathname === '/v1/account/profile',
        );
        expect(profileReads).toEqual(expect.arrayContaining([
            expect.objectContaining({ serverId, token: credentials.token }),
        ]));
        expect(home.requestsFor('/v1/team-invitations/accept')).toHaveLength(0);
    }
    const storedCredentials = await TokenStorage.getCredentialsForServerUrl(origin, { serverId: identity });
    expect(storedCredentials).toEqual(method === 'key_challenge'
        ? { ...credentials, secret: expect.any(String), custody: 'historical' }
        : credentials);
    expect(home.requestsFor(authPath).map(request => request.input)).toEqual([
        expect.objectContaining({ admission: { kind: 'team_invitation', token } }),
    ]);
    // Provisioning committed admission; re-reading a consumed bearer would lose
    // the completed state and can never be how this journey reaches its Team.
    expect(home.requestsFor('/v1/auth/entry')).toHaveLength(1);
});

it.each([
    ['key_challenge', 'while the first pending snapshot is in flight'],
    ['key_challenge', 'after the pending view is visible'],
    ['email_password', 'after the pending view is visible'],
] as const)('follows a paid-seat decision after provisioning a new Account (%s, %s)', async (method, delivery) => {
    const identity = `srv_${method}_seat`;
    const origin = `https://${method.replaceAll('_', '-')}-seat.test`;
    const mode = method === 'key_challenge' ? 'keyed' : 'keyless';
    const serverId = await home.addHome({ name: 'Acme', serverUrl: origin,
        serverIdentityId: identity, accountId: null, accountEncryptionMode: 'plain', teamsEnabled: true });
    await setServerProfileIdentityForUrl(origin, identity);
    await setActiveServerId(identity, { scope: 'device' });
    const features = createRootLayoutFeaturesResponse({ capabilities: {
        serverIdentity: { serverIdentityId: identity }, server: { canonicalServerUrl: origin }, auth: { keyChallenge: { v2: true } },
    } });
    tryWriteServerEnabledBitInPlace(features, 'teams', true);
    home.answer(serverId, '/v1/features', { body: features });
    home.answer(serverId, '/v1/auth/challenge', { body: createKeyChallengeIssueFixture(origin, identity) });
    const token = 'a'.repeat(43);
    const accountToken = createAccountTokenForTests('new-account', { currentAccount: true });
    let invitationSpent = false;
    let declined = false;
    const publishDecline = () => {
        declined = true;
        publishHomeAccountChangeWake(identity, {
            t: 'account-change', changeKinds: ['account'], entityIds: [TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1],
        }, 'socket');
    };
    home.answer(serverId, '/v1/team-invitations/preview', { select: () => ({
        body: TeamInvitationPreviewResultV1Schema.parse(invitationSpent
            ? { outcome: 'unavailable', reason: 'used' }
            : { outcome: 'ok', preview: teamInvitationPreviewFixture({ home: { serverId: identity } }) }),
    }) });
    home.answer(serverId, '/v1/auth/entry', { select: (_input, request) => {
        const authenticated = new Headers(request.init?.headers).get('authorization') === `Bearer ${accountToken}`;
        const body = AuthEntryProjectionV1Schema.parse(invitationSpent
            ? {
                v: 1, state: 'unavailable', scope: { kind: 'invitation' }, autoRedirect: null,
                reason: authenticated ? declined ? 'seat_declined' : 'seat_pending' : 'invitation_unavailable',
            }
            : {
                v: 1, state: 'admission_required', scope: { kind: 'invitation' },
                home: { serverId: identity, displayName: 'Acme', storageMode: null },
                team: { teamId: 'team-1', name: 'Acme Team', logo: null },
                invitationEmailVerificationRequired: false,
                actions: [{ kind: 'authenticate', methodId: method, action: 'provision',
                    mode, origin: 'home', presentation: { displayName: method === 'key_challenge' ? 'Device key' : 'Email and password' } }],
                autoRedirect: null,
            });
        if (body.state === 'unavailable' && body.reason === 'seat_pending'
            && delivery === 'while the first pending snapshot is in flight') {
            publishDecline();
        }
        return { body };
    } });
    home.answer(serverId, method === 'key_challenge' ? '/v1/auth' : '/v1/auth/email/provision', { select: () => {
        const record = home.findByServerUrl(origin);
        if (!record) throw new Error('The provisioning Home must exist');
        record.accountId = 'new-account';
        record.token = accountToken;
        invitationSpent = true;
        return { body: { token: accountToken, teamId: null, ...(method === 'key_challenge' ? {} : { accountId: 'new-account' }) } };
    } });
    const screen = await renderScreen(<AuthProvider initialCredentials={null}>
        <TeamJoinScreen token={token} homeTarget={identity} />
    </AuthProvider>);
    await waitForHomeGovernance(() => expect(screen.findByTestId(`team-auth-entry-action:${method}`), screen.getTextContent()).not.toBeNull());
    await screen.pressByTestIdAsync(`team-auth-entry-action:${method}`);
    if (method === 'email_password') {
        await waitForHomeGovernance(() => expect(screen.findByTestId('email-password-email'), screen.getTextContent()).not.toBeNull());
        await act(async () => {
            screen.changeTextByTestId('email-password-email', 'person@example.test');
            screen.changeTextByTestId('email-password-password', 'a calm sixteen plus password');
            screen.changeTextByTestId('email-password-confirm', 'a calm sixteen plus password');
        });
        await screen.pressByTestIdAsync('email-password-create');
    }
    if (delivery === 'after the pending view is visible') {
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('teams.billing.requestedTitle')));
        expect(screen.getTextContent()).toContain(t('teams.seats.joinPending'));
        expect(screen.findByTestId('team-auth-entry-admission-complete-action')).toBeNull();
        expect(screen.findByTestId('team-auth-entry-join')).toBeNull();
        await act(async () => publishDecline());
    }
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('teams.billing.declinedTitle')));
    if (delivery === 'while the first pending snapshot is in flight') {
        expect(home.requestsFor('/v1/auth/entry').filter((request) => request.token === accountToken)).toHaveLength(2);
    }
    await screen.pressByTestIdAsync('team-auth-entry-unavailable-secondary-action');
    expect(navigation.dismissTo).toHaveBeenCalledWith('/');
});

describe('a Home added by its address that takes certificates at another one', () => {
    const identity = 'srv_certificate_gateway_team';
    const address = 'https://gateway-team.test';
    const gateway = 'https://certificates.gateway-team.test:8443';
    const token = 'a'.repeat(43);
    const action = 'team-auth-entry-action:mtls';
    const retry = 'home-auth-certificate-retry';
    let serverId: string;
    let assign: ReturnType<typeof vi.fn<(url: string) => void>>;
    let confirm: MockInstance<typeof Modal.confirm>;

    const answerFeatures = (answeringIdentity = identity) => {
        const features = createRootLayoutFeaturesResponse({
            capabilities: { serverIdentity: { serverIdentityId: answeringIdentity }, server: { canonicalServerUrl: gateway } },
        });
        tryWriteServerEnabledBitInPlace(features, 'teams', true);
        home.answer(serverId, '/v1/features', { body: { ...features, homeConnectionDescriptor: {
            v: 1, homeServerIdentityId: answeringIdentity, canonicalServerUrl: gateway, revision: 1,
            endpoints: [{ kind: 'https', url: gateway }],
        } } });
    };
    const answerEntry = (scope: 'invitation' | 'team') => home.answer(serverId, '/v1/auth/entry', { body: AuthEntryProjectionV1Schema.parse({
        v: 1, state: 'admission_required', scope: { kind: scope },
        home: { serverId: identity, displayName: 'Acme', storageMode: null },
        team: { teamId: 'team-1', name: 'Acme Team', logo: null },
        ...(scope === 'invitation' ? { invitationEmailVerificationRequired: false } : {}),
        actions: [{ kind: 'authenticate', methodId: 'mtls', action: scope === 'invitation' ? 'provision' : 'login',
            mode: 'keyless', origin: 'home', presentation: { displayName: 'Certificate' } },
        ...(scope === 'invitation' ? [{ kind: 'switch_account' }] : [])],
        autoRedirect: null,
    }) });
    const open = async (page: 'invitation' | 'team', credentials: { token: string } | null = null) => {
        answerEntry(page);
        navigation.params = page === 'team' ? { teamId: 'team-1', target: identity } : {};
        return renderScreen(<AuthProvider initialCredentials={credentials}>
            {page === 'team' ? <TeamSignInRoute /> : <TeamJoinScreen token={token} homeTarget={identity} />}
        </AuthProvider>);
    };
    let atGateway: string[];

    beforeEach(async () => {
        serverId = await home.addHome({ name: 'Acme', serverUrl: address, serverIdentityId: identity, accountId: null, teamsEnabled: true });
        // What adding a Home by its address leaves behind: the address the person typed, and no connection description.
        await adoptHomeProfile({
            descriptor: { serverUrl: address, canonicalServerUrl: gateway, homeServerIdentityId: identity }, source: 'manual',
            addressSelection: { serverIdentityId: identity, enteredUrl: address, canonicalServerUrl: gateway, useCanonical: false },
        });
        answerFeatures();
        home.answer(serverId, '/v1/team-invitations/preview', { body: TeamInvitationPreviewResultV1Schema.parse({
            outcome: 'ok', preview: teamInvitationPreviewFixture({ home: { serverId: identity } }),
        }) });
        home.answer(serverId, 'POST /v1/auth/mtls/start', { body: {
            startUrl: '/v1/auth/mtls/start?request=newcomer', admissionReference: 'r'.repeat(43),
        } });
        home.answer(serverId, '/v1/auth/mtls', { status: 401, body: { error: 'mtls-required' } });
        // The certificate address answers nobody without a certificate, so the page itself can never read it.
        atGateway = [];
        setRuntimeFetch(async (input, init) => {
            const url = new URL(input instanceof Request ? input.url : String(input));
            if (url.origin !== gateway) return home.request(input, init);
            atGateway.push(url.pathname);
            throw new TypeError('Failed to fetch');
        });
        assign = vi.fn<(url: string) => void>();
        vi.stubGlobal('location', { origin: address, href: `${address}/`, assign });
        vi.stubGlobal('window', { location: globalThis.location });
        confirm = vi.spyOn(Modal, 'confirm').mockResolvedValue(false);
    });
    afterEach(() => {
        confirm.mockRestore();
        vi.unstubAllGlobals();
    });

    it.each(['invitation', 'team'] as const)('asks about the exact certificate address before going there (%s page)', async page => {
        const screen = await open(page);
        await waitForHomeGovernance(() => expect(screen.findByTestId(action), screen.getTextContent()).not.toBeNull());
        expect(confirm).not.toHaveBeenCalled();

        await screen.pressByTestIdAsync(action);
        await waitForHomeGovernance(() => expect(confirm, screen.getTextContent()).toHaveBeenCalledOnce());
        expect(confirm.mock.calls[0]?.[1]).toBe(t('homesJourneys.certificate.gatewayQuestionBody', { address: gateway }));
        // No leaves everything as it was.
        expect(assign).not.toHaveBeenCalled();
        expect(atGateway).toEqual([]);
        expect(home.requestsFor('/v1/auth/mtls')).toEqual([]);
        expect((await TokenStorage.readPendingExternalAuthContinuationState()).value).toBeNull();
        await screen.unmount();

        confirm.mockResolvedValue(true);
        const again = await open(page);
        await waitForHomeGovernance(() => expect(again.findByTestId(action), again.getTextContent()).not.toBeNull());
        await again.pressByTestIdAsync(action);
        await waitForHomeGovernance(() => expect(assign, again.getTextContent()).toHaveBeenCalledOnce());
        const start = new URL(assign.mock.calls[0]![0]);
        expect(start.origin + start.pathname).toBe(gateway + '/v1/auth/mtls/start');
        expect(start.searchParams.get('expectedHomeServerIdentityId')).toBe(identity);
        // The sign-in itself is prepared where the person added the Home.
        expect(home.requestsFor('/v1/auth/mtls/start').map(request => request.serverUrl)).toEqual([address]);
        expect(home.requestsFor('/v1/auth/mtls')).toEqual([]);
    });

    it('asks about it when a signed-in person uses another Account', async () => {
        const credentials = { token: createAccountTokenForTests('present-account', { currentAccount: true }) };
        const record = home.findByServerUrl(address);
        if (!record) throw new Error('The invitation Home must exist');
        record.accountId = 'present-account';
        record.token = credentials.token;
        expect(await TokenStorage.setCredentialsForServerUrl(gateway, { serverId: identity }, credentials)).toBe(true);
        const screen = await open('invitation', credentials);
        await waitForHomeGovernance(() => expect(screen.findByTestId('team-auth-entry-use-another-account'), screen.getTextContent()).not.toBeNull());
        await screen.pressByTestIdAsync('team-auth-entry-use-another-account');
        await waitForHomeGovernance(() => expect(screen.findByTestId(action), screen.getTextContent()).not.toBeNull());
        await screen.pressByTestIdAsync(action);
        await waitForHomeGovernance(() => expect(confirm, screen.getTextContent()).toHaveBeenCalledOnce());
        expect(confirm.mock.calls[0]?.[1]).toContain(gateway);
    });

    it('asks about it on the next try after the Home was away', async () => {
        const screen = await open('invitation');
        await waitForHomeGovernance(() => expect(screen.findByTestId(action), screen.getTextContent()).not.toBeNull());
        home.answer(serverId, '/v1/features', { dispatchThenFail: true });
        await screen.pressByTestIdAsync(action);
        await waitForHomeGovernance(() => expect(screen.findByTestId(retry), screen.getTextContent()).not.toBeNull());
        expect(confirm).not.toHaveBeenCalled();

        answerFeatures();
        await screen.pressByTestIdAsync(retry);
        await waitForHomeGovernance(() => expect(confirm, screen.getTextContent()).toHaveBeenCalledOnce());
        expect(confirm.mock.calls[0]?.[1]).toContain(gateway);
    });

    it('never takes the certificate address from another Home that answers there', async () => {
        const screen = await open('invitation');
        await waitForHomeGovernance(() => expect(screen.findByTestId(action), screen.getTextContent()).not.toBeNull());
        answerFeatures('srv_someone_elses_home');
        await screen.pressByTestIdAsync(action);
        await waitForHomeGovernance(() => expect(screen.findByTestId(retry), screen.getTextContent()).not.toBeNull());
        expect(confirm).not.toHaveBeenCalled();
        expect(assign).not.toHaveBeenCalled();
        expect(atGateway).toEqual([]);
        expect(home.requestsFor('/v1/auth/mtls')).toEqual([]);
    });
});
