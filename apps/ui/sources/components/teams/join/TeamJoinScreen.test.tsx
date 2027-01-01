import { teamInvitationPreviewFixture } from '@/dev/testkit/fixtures/teamFixtures';
import { ACCOUNT_REFRESH_BOOTSTRAP_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/refreshCredential';
import { AuthEntryProjectionV1Schema } from '@happier-dev/protocol/auth/entry';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const runtimeFetchMock = vi.hoisted(() => vi.fn());
// Navigation is a platform boundary owned by the testkit; everything below it —
// admission, credential resolution, the Action front door and the transport —
// stays real, including the refusal cases that must issue no mutation.
const setOptionsSpy = vi.hoisted(() => vi.fn());
const routerReplaceSpy = vi.hoisted(() => vi.fn());
const routerDismissToSpy = vi.hoisted(() => vi.fn());
// The route reads its link from the router, and Expo Router updates a mounted
// dynamic route's params IN PLACE. This holder is how a second link arrives.
const routeParams = vi.hoisted(() => ({ current: {} as Record<string, string> }));
const routePathname = vi.hoisted(() => ({ current: '/' }));
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({
        navigation: { setOptions: setOptionsSpy },
        router: { replace: routerReplaceSpy, dismissTo: routerDismissToSpy },
        params: () => routeParams.current,
        pathname: () => routePathname.current,
    }).module;
});

const PROTECTED_HOME = 'https://certificate-home.example';
vi.mock('@/sync/runtime/homeClientCertificates/native', () => ({
    HomeClientCertificatePasswordInput: null,
    homeClientCertificateNative: {
        async prepareBinding(address: string) {
            return address === 'https://certificate-home.example' ? { status: 'ready', bindingId: 'join-certificate' } : { status: 'unbound' };
        },
        async startEndpoint() { return { handle: 'join-listener', port: 49181, capability: 'join-admission' }; },
        async stopEndpoint() {},
        async isEndpointListening() { return true; },
    },
}));

vi.mock('socket.io-client', async (importOriginal) => (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')
).createSocketIoClientBoundary(importOriginal));

import { createDeferred, renderScreen as renderScreenBase, standardCleanup } from '@/dev/testkit';
import { installPasswordKdfWorkerBoundary } from '@/dev/testkit/mocks/passwordKdfWorker';
import { installLocalStorageMock, installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import {
    primeServerFeaturesSnapshot,
    resetServerFeaturesClientForTests,
} from '@/sync/api/capabilities/serverFeaturesClient';
import {
    adoptHomeProfile,
    getActiveServerId,
    getServerProfileById,
    listServerProfiles,
    resolveLinkOnlyHomeDescriptor,
    setActiveServerId,
    setServerProfileIdentityForUrl as setIdentity,
    upsertServerProfile,
} from '@/sync/domains/server/serverProfiles';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import { TeamInvitationAcceptResultV1Schema, TeamInvitationPreviewResultV1Schema, createTeamInvitationTargetBindingV1 } from '@happier-dev/protocol/teams';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit';
import { t } from '@/text';
import { Modal } from '@/modal';
import { SecretKeyBackupModal } from '@/components/account/SecretKeyBackupModal';
import { resolveAuthCredentialsScopeKey } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import { createKeyChallengeIssueFixture } from '@/dev/testkit/fixtures/keyChallengeFixtures';
import { resolveCompactAppDestinations, hrefForDestinationRef } from '@/components/appShell/destinations/compactAppDestinationCatalog';
import { createWorkspaceNavigationAdapter } from '@/components/appShell/workspace/workspaceNavigationAdapter';
import { createWorkspaceState, reduceWorkspaceState } from '@/components/appShell/workspace/workspaceState';
import { WorkspaceNavigationProvider, type WorkspaceNavigationContextValue } from '@/components/appShell/workspace/WorkspaceNavigationContext';
import { WorkspaceProvider } from '@/components/appShell/workspace/WorkspaceProvider';
import { WorkspaceAppShellProvider } from '@/components/appShell/workspace/WorkspaceAppShellProvider';
import { installWorkspaceBrowserHistory } from '@/components/appShell/workspace/workspaceBrowserHistory';
import { TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/changes';
import { publishHomeAccountChange, publishHomeAccountChangeWake } from '@/sync/runtime/orchestration/homeAccountChange';
import { storage } from '@/sync/domains/state/storage';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';

import { MMKV } from 'react-native-mmkv';
import { AppState, Platform, type AppStateStatus } from 'react-native';
import { teamSetupPath } from '@/components/settings/teams/teamsRoutes';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { installTokenStorageTestIsolation, installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries,
    waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { NativeEmailPasswordProvisionResponseV1Schema } from '@happier-dev/protocol/auth/nativeAuthEmailRoutes';

installTokenStorageWebPlatformMocks();
installTokenStorageTestIsolation('team-join-screen', { preserveGenerations: true });
const appStateListeners = new Set<(state: AppStateStatus) => void>();
AppState.addEventListener = ((_event: string, listener: (state: AppStateStatus) => void) => {
    appStateListeners.add(listener);
    return { remove: () => { appStateListeners.delete(listener); } };
}) as typeof AppState.addEventListener;
const homeBoundary = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homeBoundary);
const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
await import('@/sync/syncEngine');
const { disconnectActiveServerConnection, switchConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
const { AuthProvider } = await import('@/auth/context/AuthContext');
const { TeamJoinScreen } = await import('./TeamJoinScreen');
const { default: TeamJoinRoute } = await import('@/app/(app)/join/[token]');

async function renderScreen(element: React.ReactElement) {
    const wrap = (child: React.ReactElement) => <AuthProvider initialCredentials={null}>{child}</AuthProvider>;
    const rendered = await renderScreenBase(wrap(element));
    return { ...rendered, update: (child: React.ReactElement) => rendered.update(wrap(child)) };
}
const originalPlatform = Platform.OS;
let restoreStorage: () => void;
async function clearHomeCredentials() {
    for (const profile of listServerProfiles()) {
        await TokenStorage.removeCredentialsForServerUrl(profile.serverUrl, { serverId: profile.id });
    }
}
async function setServerProfileIdentityForUrl(url: string, identity: string) {
    await setIdentity(url, identity);
    const home = homeBoundary.findByServerUrl(url);
    if (!home) return;
    const features = createRootLayoutFeaturesResponse({ capabilities: {
        serverIdentity: { serverIdentityId: identity }, server: { canonicalServerUrl: url },
    } });
    tryWriteServerEnabledBitInPlace(features, 'teams', true);
    homeBoundary.answer(home.serverId, '/v1/features', { body: features });
}
function blockFocus() {
    const write = MMKV.prototype.set;
    return vi.spyOn(MMKV.prototype, 'set').mockImplementation(function (this: MMKV, key, value) {
        const state: unknown = key === 'server-state-v1' && typeof value === 'string' ? JSON.parse(value) : null;
        if (state && typeof state === 'object' && 'activeServerId' in state) {
            throw new Error('Device storage temporarily unavailable');
        }
        write.call(this, key, value);
    });
}
async function completeProvision(rendered: Awaited<ReturnType<typeof renderScreen>>) {
    await waitForHomeGovernance(() => expect(rendered.findByTestId('email-password-email'), rendered.getTextContent()).not.toBeNull());
    await act(async () => {
        rendered.changeTextByTestId('email-password-email', 'person@example.test');
        rendered.changeTextByTestId('email-password-password', 'a calm sixteen plus password');
        rendered.changeTextByTestId('email-password-confirm', 'a calm sixteen plus password');
    });
    await rendered.pressByTestIdAsync('email-password-create');
    await waitForHomeGovernance(() => {
        expect(rendered.findByTestId('team-auth-entry-admission-complete'), rendered.getTextContent()).not.toBeNull();
        expect(storage.getState().profileScope?.accountId).toBe('fresh-account');
        expect(storage.getState().profile.id).toBe('fresh-account');
    });
}

const TOKEN = 'a'.repeat(43);
let restoreWebLockManager: (() => void) | null = null;

function boundTarget(homeTarget: string): Readonly<{
    homeTarget: string;
    targetBinding: string;
}> {
    return {
        homeTarget,
        targetBinding: createTeamInvitationTargetBindingV1({ token: TOKEN, homeTarget }),
    };
}

async function waitForTestId(
    rendered: Awaited<ReturnType<typeof renderScreen>>,
    testID: string,
) {
    return await waitForHomeGovernance(() => {
        const node = rendered.findByTestId(testID);
        expect(node, rendered.getTextContent()).not.toBeNull();
        return node!;
    });
}

/** Lets an awaited arrival — focus, then the exact Team route — settle. */
async function settle(): Promise<void> {
    for (let attempt = 0; attempt < 10; attempt += 1) {
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
    }
}

function tokenForSub(sub: string): string {
    return createAccountTokenForTests(sub, { currentAccount: true });
}

/** One saved, signed-in, Teams-capable Home — the tempting wrong target. */
async function addCapableHome(name: string, serverUrl: string): Promise<string> {
    return await homeBoundary.addHome({ name, serverUrl, accountId: 'account',
        credentials: { token: tokenForSub('account') }, teamsEnabled: true });
}

beforeEach(() => {
    Platform.OS = 'web';
    routePathname.current = '/';
    restoreWebLockManager = installWebLockManagerMock().restore;
    restoreStorage = installLocalStorageMock().restore;
    installPasswordKdfWorkerBoundary();
    runtimeFetchMock.mockReset();
    runtimeFetchMock.mockResolvedValue(new Response('', { status: 503 }));
    setRuntimeFetch(async (input, init) => {
        const url = new URL(String(input));
        if (url.pathname === '/v1/auth/email/provision') {
            const home = homeBoundary.findByServerUrl(url.origin);
            if (!home) throw new Error('Expected provisioning Home');
            home.accountId = 'fresh-account';
            home.token = tokenForSub('fresh-account');
            return Response.json(NativeEmailPasswordProvisionResponseV1Schema.parse({ token: home.token,
                accountId: home.accountId, teamId: 'team-1' }));
        }
        if (url.pathname === '/v1/auth/entry' || url.pathname.startsWith('/v1/team-invitations/')
            || (url.pathname === '/v1/features' || url.pathname === '/health') && !homeBoundary.findByServerUrl(url.origin)) {
            return runtimeFetchMock(String(input), init);
        }
        return homeBoundary.request(input, init);
    });
    resetServerFeaturesClientForTests();
});

afterEach(async () => {
    await standardCleanup();
    await disconnectActiveServerConnection();
    await homeBoundary.reset();
    restoreStorage();
    Platform.OS = originalPlatform;
    vi.restoreAllMocks();
    restoreWebLockManager?.();
    restoreWebLockManager = null;
    resetServerFeaturesClientForTests();
    vi.clearAllMocks();
});

it('describes the invitation and its sign-in ways through the certificate its Home requires', async () => {
    await addCapableHome('Protected', PROTECTED_HOME);
    await setServerProfileIdentityForUrl(PROTECTED_HOME, 'srv_certificate_home');
    await clearHomeCredentials();
    const requests: Array<Readonly<{ origin: string; path: string; certificate: string | null }>> = [];
    runtimeFetchMock.mockImplementation(async (input: string, init?: RequestInit) => {
        const { origin, pathname } = new URL(input);
        const certificate = new Headers(init?.headers).get('x-happier-home-client-certificate-admission');
        requests.push({ origin, path: pathname, certificate });
        if (certificate !== 'join-admission') return new Response(null, { status: 400 });
        if (pathname.endsWith('/preview')) return Response.json(TeamInvitationPreviewResultV1Schema.parse({
            outcome: 'ok', preview: teamInvitationPreviewFixture(),
        }));
        return Response.json(AuthEntryProjectionV1Schema.parse({
            v: 1, state: 'admission_required', scope: { kind: 'invitation' },
            home: { serverId: 'srv_certificate_home', displayName: 'Protected', storageMode: null },
            team: { teamId: 'team-1', name: 'Protected Team', logo: null },
            invitationEmailVerificationRequired: false,
            actions: [{ kind: 'authenticate', methodId: 'email_password', action: 'login', mode: 'either', origin: 'home',
                presentation: { displayName: 'Email' } }],
            autoRedirect: null,
        }));
    });
    const screen = await renderScreen(<TeamJoinScreen token={TOKEN} homeTarget="srv_certificate_home" />);
    await waitForTestId(screen, 'team-auth-entry-action:email_password');
    const read = (path: string) => requests.filter((request) => request.path === path);
    const admitted = { origin: 'http://127.0.0.1:49181', certificate: 'join-admission' };
    expect(read('/v1/auth/entry')).toEqual([{ ...admitted, path: '/v1/auth/entry' }]);
    expect(read('/v1/team-invitations/preview')).toEqual([{ ...admitted, path: '/v1/team-invitations/preview' }]);
});

it('reads a signed-in invitation once the app its link opened becomes active', async () => {
    await addCapableHome('Acme', 'https://acme-home.example');
    await setServerProfileIdentityForUrl('https://acme-home.example', 'srv_acme_home');
    const previous = AppState.currentState;
    AppState.currentState = 'inactive';
    try {
        await renderScreen(<TeamJoinScreen token={TOKEN} homeTarget="srv_acme_home" />);
        await settle();
        const entries = () => runtimeFetchMock.mock.calls.filter(([url]) => String(url).endsWith('/v1/auth/entry'));
        expect(entries()).toHaveLength(0);
        AppState.currentState = 'active';
        await act(async () => { for (const listener of [...appStateListeners]) listener('active'); });
        await waitForHomeGovernance(() => expect(entries()).toHaveLength(1));
    } finally {
        AppState.currentState = previous;
    }
});

describe('the exact Home contextual entry refusal', () => {
    it.each(['disabled', 'endpoint_missing', 'invalid_payload', 'network'] as const)(
        'keeps %s unavailable without offering authentication or admission', async (state) => {
            await addCapableHome('Acme', 'https://feature-home.example');
            await setServerProfileIdentityForUrl('https://feature-home.example', 'srv_feature_home');
            // Child 02 TA-R4/TA-R18: contextual entry, not a cached features
            // document, owns Team choices. The capable cache above cannot turn
            // a current refusal or unreadable response into an offered action.
            runtimeFetchMock.mockImplementation(async () => {
                if (state === 'network') throw new Error('Home unreachable');
                if (state === 'endpoint_missing') return new Response('', { status: 404 });
                return new Response(JSON.stringify(state === 'disabled'
                    ? { v: 1, state: 'unavailable', scope: { kind: 'invitation' }, reason: 'entry_not_available', autoRedirect: null }
                    : { v: 99, state: 'admission_required', team: { name: 'Untrusted Team' }, actions: [] }));
            });
            const screen = await renderScreen(<TeamJoinScreen token={TOKEN} homeTarget="srv_feature_home" />);
            await waitForTestId(screen, `team-auth-entry-${state === 'disabled' ? 'unavailable' : state === 'network' ? 'offline' : 'incompatible'}`);
            expect(runtimeFetchMock).toHaveBeenCalledWith('https://feature-home.example/v1/auth/entry',
                expect.objectContaining({ headers: expect.any(Headers) }));
            const entry = runtimeFetchMock.mock.calls.find(([url]) => String(url).endsWith('/v1/auth/entry'))!;
            expect(new Headers(entry[1].headers).get('Authorization')).toBe(`Bearer ${tokenForSub('account')}`);
            expect(screen.findByTestId('team-auth-entry-join')).toBeNull();
            expect(screen.findByTestId('email-password-email')).toBeNull();
            expect(screen.getTextContent()).not.toContain('Untrusted Team');
            expect(runtimeFetchMock.mock.calls.some(([path]) => String(path).includes('/accept'))).toBe(false);
            expect(screen.getTextContent()).not.toContain(t('teams.join.updateRequiredTitle'));
        },
    );

    it.each(['disabled', 'endpoint_missing', 'invalid_payload', 'network'] as const)(
        'uses the exact Home feature decision to explain an unreadable entry (%s)', async (state) => {
            await addCapableHome('Acme', 'https://feature-home.example');
            await setServerProfileIdentityForUrl('https://feature-home.example', 'srv_feature_home');
            const features = createRootLayoutFeaturesResponse();
            tryWriteServerEnabledBitInPlace(features, 'teams', false);
            primeServerFeaturesSnapshot({ serverId: 'srv_feature_home', snapshot: state === 'disabled'
                ? { status: 'ready', features }
                : state === 'network'
                    ? { status: 'error', reason: 'network' }
                    : state === 'invalid_payload'
                        ? { status: 'unsupported', reason: 'invalid_payload', cause: 'schema' }
                        : { status: 'unsupported', reason: 'endpoint_missing' } });
            homeBoundary.answer(resolveServerProfileScopeIdForIdentifier('srv_feature_home'), '/v1/features', state === 'disabled' ? { body: features } : { status: state === 'network' ? 503 : state === 'endpoint_missing' ? 404 : 200, body: state === 'invalid_payload' ? { invalid: true } : {} });
            runtimeFetchMock.mockImplementation(async () => new Response(JSON.stringify({ v: 99 })));
            const screen = await renderScreen(<TeamJoinScreen token={TOKEN} homeTarget="srv_feature_home" />);
            await waitForTestId(screen, 'team-auth-entry-incompatible');
            expect(screen.findByTestId('team-auth-entry-join')).toBeNull();
            expect(screen.findByTestId('email-password-email')).toBeNull();
            if (state === 'endpoint_missing') {
                expect(screen.getTextContent()).toContain(t('teams.join.updateRequiredTitle'));
            } else {
                expect(screen.getTextContent()).not.toContain(t('teams.join.updateRequiredTitle'));
            }
            if (state === 'disabled') expect(screen.getTextContent()).toContain(t('teams.unavailable.disabled'));
        },
    );
});

/**
 * Expo Router updates a mounted dynamic route's params in place, so opening a
 * second invitation reuses the same mounted screen. Every state that screen
 * holds — the selected authentication action above all — belongs to ONE
 * invitation, so the second link must start from the entry surface rather than
 * inherit the first link's selection.
 */
describe('the join route receiving a second invitation link', () => {
    const SECOND_TOKEN = 'b'.repeat(43);

    it('starts the next link at the entry surface instead of the previous selection', async () => {
        const home = await addCapableHome('Acme', 'https://acme-home.example');
        await setServerProfileIdentityForUrl('https://acme-home.example', 'srv_acme_home');
        await setActiveServerId(home, { scope: 'device' });
        let authEntryReads = 0;
        const joinFetch = async (input: string | Readonly<{ url: string }>) => {
            const path = typeof input === 'string' ? input : input.url;
            if (path.includes('/v1/team-invitations/preview')) {
                return new Response(JSON.stringify(TeamInvitationPreviewResultV1Schema.parse({
                    outcome: 'ok',
                    preview: teamInvitationPreviewFixture({ recipientEmailMask: 'p\u2022\u2022\u2022@example.test' }),
                })), { status: 200 });
            }
            if (path.includes('/v1/auth/entry')) {
                authEntryReads += 1;
                return new Response(JSON.stringify(AuthEntryProjectionV1Schema.parse({
                    v: 1,
                    state: 'admission_required',
                    scope: { kind: 'invitation' },
                    home: { serverId: 'srv_acme_home', displayName: 'Acme', storageMode: null },
                    team: { teamId: 'team-1', name: 'Acme Team', logo: null },
                    invitationEmailVerificationRequired: false,
                    actions: [{
                        kind: 'authenticate',
                        methodId: 'email_password',
                        action: 'login',
                        mode: 'either',
                        origin: 'home',
                        presentation: { displayName: 'Email' },
                    }, ...(authEntryReads === 1 ? [{ kind: 'switch_account' }] : [])],
                    ...(authEntryReads === 1
                        ? { currentAccountRecipientStatus: 'verification_required' }
                        : {}),
                    autoRedirect: null,
                })), { status: 200 });
            }
            throw new Error(`Unexpected Team join request: ${path}`);
        };
        runtimeFetchMock.mockImplementation(joinFetch);

        routeParams.current = { token: TOKEN, target: 'srv_acme_home' };
        const rendered = await renderScreen(<TeamJoinRoute />);

        await waitForTestId(rendered, 'team-auth-entry-use-another-account');
        await rendered.pressByTestIdAsync('team-auth-entry-use-another-account');
        await waitForTestId(rendered, 'team-auth-entry-action:email_password');
        await rendered.pressByTestIdAsync('team-auth-entry-action:email_password');
        await waitForTestId(rendered, 'email-password-email');

        // The second link arrives as an in-place param update, with no remount.
        routeParams.current = { token: SECOND_TOKEN, target: 'srv_acme_home' };
        await act(async () => {
            await rendered.update(<TeamJoinRoute />);
        });
        await settle();

        // The first invitation's selected authentication must not still be
        // mounted for the second invitation's bearer.
        expect(rendered.findByTestId('email-password-email')).toBeNull();
        expect(runtimeFetchMock.mock.calls.some((call) => String(call[1] && (call[1] as { body?: string }).body)
            .includes(SECOND_TOKEN))).toBe(true);
    });
});

describe('TeamJoinScreen', () => {
    it('never sends the bearer to a Home the link did not name, even when only one is saved', async () => {
        const only = await addCapableHome('Only Home', 'https://only-home.example');
        await setActiveServerId(only, { scope: 'device' });

        const rendered = await renderScreen(<TeamJoinScreen token={TOKEN} />);

        // The issuing Home is unknown, so nothing may be asked of any Home. A
        // sole saved Home is not evidence that it minted this invitation, and
        // previewing against it would disclose the bearer to an unrelated Home.
        expect(runtimeFetchMock).not.toHaveBeenCalled();
        expect(rendered.findByTestId('team-join-invalid')).not.toBeNull();
        // The chooser is explicitly forbidden by the link contract.
        expect(rendered.findByTestId(`team-join-home:${only}`)).toBeNull();
        expect(rendered.findByTestId('team-join-accept')).toBeNull();
    });

    it('never sends the bearer when several Homes are saved either', async () => {
        const first = await addCapableHome('First', 'https://first.example');
        await addCapableHome('Second', 'https://second.example');
        await setActiveServerId(first, { scope: 'device' });

        const rendered = await renderScreen(<TeamJoinScreen token={TOKEN} />);

        expect(runtimeFetchMock).not.toHaveBeenCalled();
        expect(rendered.findByTestId('team-join-invalid')).not.toBeNull();
    });

    it('addresses the Home the carrier names even though its profile id differs', async () => {
        runtimeFetchMock.mockResolvedValue(new Response('', { status: 503 }));
        const other = await addCapableHome('Other', 'https://other-home.example');
        await setServerProfileIdentityForUrl('https://other-home.example', 'srv_other_home');
        await addCapableHome('Acme', 'https://acme-home.example');
        await setServerProfileIdentityForUrl('https://acme-home.example', 'srv_acme_home');
        await setActiveServerId(other, { scope: 'device' });

        const rendered = await renderScreen(
            <TeamJoinScreen token={TOKEN} homeTarget="srv_acme_home" />,
        );

        // The carrier is the Home's portable identity, not a device-local
        // profile id, so the link resolves on any device that saved that Home
        // rather than dead-ending the way a profile-id comparison would. Which
        // Home it resolves *to* is asserted directly against the resolver in
        // teamJoinTarget.test.ts; here the contract is that this screen does not
        // fail closed on a link it can route.
        expect(rendered.findByTestId('team-join-unresolved-home')).toBeNull();
        expect(rendered.findByTestId('team-join-unknown-home')).toBeNull();
        expect(rendered.findByTestId('team-join-invalid')).toBeNull();
    });

    it('fails a binding-less unknown-Home identity closed before manual acquisition', async () => {
        const only = await addCapableHome('Only Home', 'https://only-home.example');
        await setServerProfileIdentityForUrl('https://only-home.example', 'srv_only_home');
        await setActiveServerId(only, { scope: 'device' });

        const rendered = await renderScreen(
            <TeamJoinScreen token={TOKEN} homeTarget="srv_home_elsewhere" />,
        );

        // The identity supplies no endpoint, but it also cannot be resolved to a
        // saved Home. A newly issued invitation must be requested before any
        // later acquisition can decide where the bearer belongs.
        expect(runtimeFetchMock).not.toHaveBeenCalled();
        expect(rendered.findByTestId('team-join-invalid')).not.toBeNull();
    });

    it('leaves an invitation link for Home itself, never back through the page Expo opened with the bearer', async () => {
        const rendered = await renderScreen(<TeamJoinScreen token="not-a-token" />);
        // The state reads as a dead-end step: its heading names the problem and "Back to Happier"
        // is the one way out, in place of the shell's back chevron.
        expect(rendered.findByTestId('team-join-invalid-title')).not.toBeNull();
        expect(rendered.findByTestId('team-join-back')).toBeNull();
        expect(rendered.findByTestId('unauth-shell-back-chevron')).toBeNull();

        await rendered.pressByTestIdAsync('unauth-shell-leave');

        expect(routerDismissToSpy).toHaveBeenCalledWith('/');
    });

    it('answers a broken invitation in the sheet when signed in, and leaves it the same way', async () => {
        const rendered = await renderScreenBase(
            <AuthProvider initialCredentials={{ token: createAccountTokenForTests('account-1', { currentAccount: true }) }}>
                <TeamJoinScreen token="not-a-token" />
            </AuthProvider>,
        );
        expect(rendered.findByTestId('team-join-shell')).toBeNull();
        expect(rendered.findByTestId('team-join-invalid-close')).not.toBeNull();
        expect(rendered.getTextContent()).toContain(t('teams.join.invalidTitle'));

        await rendered.pressByTestIdAsync('unauth-shell-leave');

        expect(routerDismissToSpy).toHaveBeenCalledWith('/');
    });

    it('rejects a malformed bearer before it can reach any Home', async () => {
        const only = await addCapableHome('Only Home', 'https://only-home.example');
        await setActiveServerId(only, { scope: 'device' });

        const rendered = await renderScreen(<TeamJoinScreen token="not-a-token" />);

        expect(runtimeFetchMock).not.toHaveBeenCalled();
        expect(rendered.findByTestId('team-join-invalid')).not.toBeNull();
        expect(rendered.findByTestId('unauth-shell-leave')).not.toBeNull();
        expect(rendered.findByTestId('team-join-shell')).not.toBeNull();
        expect(rendered.findAll((node) => node.props.role === 'status'
            && node.props['aria-live'] === 'polite'
            && node.props.accessibilityRole === 'text'
            && node.props.accessibilityLiveRegion === 'polite')).not.toHaveLength(0);
    });

    it('returns from Account switching and accepts once through workspace setup', async () => {
        const home = await addCapableHome('Acme', 'https://acme-home.example');
        await setServerProfileIdentityForUrl('https://acme-home.example', 'srv_acme_home');
        await setActiveServerId(home, { scope: 'device' });
        homeBoundary.answer(home, '/v1/account/profile', { body: AccountProfileSchema.parse({ id: 'account', firstName: 'Ada' }) });
        const credentials = await switchConnectionToActiveServer();
        let authEntryReads = 0;
        const joinFetch = async (input: string | Readonly<{ url: string }>) => {
            const path = typeof input === 'string' ? input : input.url;
            if (path.includes('/v1/team-invitations/preview')) {
                return new Response(JSON.stringify(TeamInvitationPreviewResultV1Schema.parse({
                    outcome: 'ok',
                    preview: teamInvitationPreviewFixture({ recipientEmailMask: 'p•••@example.test' }),
                })), { status: 200 });
            }
            if (path.includes('/v1/auth/entry')) {
                authEntryReads += 1;
                return new Response(JSON.stringify(AuthEntryProjectionV1Schema.parse({
                    v: 1,
                    state: 'admission_required',
                    scope: { kind: 'invitation' },
                    home: { serverId: 'srv_acme_home', displayName: 'Acme', storageMode: null },
                    team: { teamId: 'team-1', name: 'Acme Team', logo: null },
                    invitationEmailVerificationRequired: false,
                    actions: [{
                        kind: 'authenticate',
                        methodId: 'email_password',
                        action: 'login',
                        mode: 'either',
                        origin: 'home',
                        presentation: { displayName: 'Email' },
                    }, ...(authEntryReads === 1 ? [{ kind: 'switch_account' }] : [])],
                    ...(authEntryReads === 1
                        ? { currentAccountRecipientStatus: 'verification_required' }
                        : {}),
                    autoRedirect: null,
                })), { status: 200 });
            }
            if (new URL(path).pathname === '/v1/team-invitations/accept') {
                return Response.json(TeamInvitationAcceptResultV1Schema.parse({ outcome: 'joined', teamId: 'team-1' }));
            }
            throw new Error(`Unexpected Team join request: ${path}`);
        };
        runtimeFetchMock.mockImplementation(joinFetch);

        const rendered = await renderScreenBase(
            <AuthProvider initialCredentials={credentials}>
                <TeamJoinScreen token={TOKEN} homeTarget="srv_acme_home" />
            </AuthProvider>,
        );

        await waitForTestId(rendered, 'team-auth-entry-use-another-account');
        await rendered.pressByTestIdAsync('team-auth-entry-use-another-account');
        await waitForTestId(rendered, 'team-auth-entry-action:email_password');
        await rendered.pressByTestIdAsync('team-auth-entry-action:email_password');
        await waitForTestId(rendered, 'email-password-email');
        expect(runtimeFetchMock.mock.calls.some((call) => String(call[0]).includes('/accept'))).toBe(false);

        await rendered.pressByTestIdAsync('unauth-shell-back-chevron');
        expect(await waitForTestId(rendered, 'team-auth-entry-action:email_password')).toBeTruthy();
        expect(runtimeFetchMock.mock.calls.some((call) => String(call[0]).includes('/accept'))).toBe(false);

        await rendered.pressByTestIdAsync('team-auth-entry-use-current-account');
        expect(await waitForTestId(rendered, 'team-auth-entry-join')).toBeTruthy();
        expect(getActiveServerId()).toBe('srv_acme_home');
        expect(runtimeFetchMock.mock.calls.some((call) => String(call[0]).includes('/accept'))).toBe(false);

        await rendered.pressByTestIdAsync('team-auth-entry-join');
        await waitForTestId(rendered, 'team-auth-entry-admission-complete-setup');
        await rendered.pressByTestIdAsync('team-auth-entry-admission-complete-setup');
        await waitForHomeGovernance(() => expect(routerReplaceSpy).toHaveBeenCalledExactlyOnceWith(
            teamSetupPath({ serverId: 'srv_acme_home', teamId: 'team-1' }),
        ));
        expect(runtimeFetchMock.mock.calls.filter(([url]) => new URL(String(url)).pathname === '/v1/team-invitations/accept'))
            .toHaveLength(1);
    });

    it.each([
        ['seat_pending', 'teams.billing.requestedTitle', 'teams.seats.joinPending'],
        ['seat_declined', 'teams.billing.declinedTitle', 'teams.join.askForNew'],
    ] as const)('recovers %s on a fresh opening of a used invitation', async (reason, title, lead) => {
        const home = await addCapableHome('Acme', 'https://acme-home.example');
        await setServerProfileIdentityForUrl('https://acme-home.example', 'srv_acme_home');
        await setActiveServerId(home, { scope: 'device' });
        runtimeFetchMock.mockImplementation(async (input: string) => {
            const path = new URL(input).pathname;
            if (path === '/v1/team-invitations/preview') return Response.json({ outcome: 'unavailable', reason: 'used' });
            if (path === '/v1/auth/entry') return Response.json({
                v: 1, state: 'unavailable', scope: { kind: 'invitation' }, reason, autoRedirect: null,
            });
            throw new Error(`Unexpected Team join request: ${path}`);
        });

        const rendered = await renderScreen(<TeamJoinScreen token={TOKEN} homeTarget="srv_acme_home" />);
        await waitForHomeGovernance(() => expect(rendered.getTextContent()).toContain(t(title)));
        expect(rendered.getTextContent()).toContain(t(lead));
        expect(rendered.getTextContent()).not.toContain(t('teams.join.usedTitle'));
        expect(rendered.findByTestId('team-auth-entry-unavailable-action')).toBeNull();
        await rendered.pressByTestIdAsync('team-auth-entry-unavailable-secondary-action');
        expect(routerDismissToSpy).toHaveBeenCalledWith('/');
    });

    it.each([
        ['already_member', 'socket'],
        ['seat_declined', 'socket'],
        ['seat_declined', 'primary reconnect'],
        ['seat_declined', 'secondary reconnect'],
    ] as const)('updates an open seat wait to %s on %s', async (outcome, wake) => {
        const home = await addCapableHome('Acme', 'https://acme-home.example');
        await setServerProfileIdentityForUrl('https://acme-home.example', 'srv_acme_home');
        const activeHome = wake === 'secondary reconnect'
            ? await addCapableHome('Other Home', 'https://other-home.example')
            : home;
        await setActiveServerId(activeHome, { scope: 'device' });
        let resolved = false;
        let entryReads = 0;
        runtimeFetchMock.mockImplementation(async (input: string) => {
            const path = new URL(input).pathname;
            if (path === '/v1/team-invitations/preview') return Response.json({ outcome: 'unavailable', reason: 'used' });
            if (path === '/v1/auth/entry') {
                entryReads += 1;
                const base = { v: 1, scope: { kind: 'invitation' }, autoRedirect: null };
                return Response.json(resolved && outcome === 'already_member' ? {
                    ...base, state: 'already_member',
                    home: { serverId: 'srv_acme_home', displayName: 'Acme', storageMode: null },
                    account: { firstName: 'Ada', lastName: null, username: 'ada', avatarUrl: null },
                    team: { teamId: 'team-1', name: 'Acme Team', logo: null },
                    actions: [{ kind: 'continue' }],
                } : { ...base, state: 'unavailable', reason: resolved ? 'seat_declined' : 'seat_pending' });
            }
            throw new Error(`Unexpected Team join request: ${path}`);
        });
        const rendered = await renderScreen(<TeamJoinScreen token={TOKEN} homeTarget="srv_acme_home" />);
        await waitForHomeGovernance(() => expect(rendered.getTextContent()).toContain(t('teams.billing.requestedTitle')));
        const readsWhileWaiting = entryReads;
        resolved = true;
        await act(async () => {
            publishHomeAccountChange('different-home', undefined, { source: 'connected' });
        });
        expect(entryReads).toBe(readsWhileWaiting);
        await act(async () => {
            if (wake === 'socket') {
                publishHomeAccountChangeWake('srv_acme_home', {
                    t: 'account-change', changeKinds: ['account'], entityIds: [TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1],
                }, 'socket');
            } else {
                publishHomeAccountChange('srv_acme_home', undefined, {
                    source: 'connected', changesCatchUp: wake === 'primary reconnect' ? true : undefined,
                });
            }
        });
        if (outcome === 'already_member') {
            await waitForTestId(rendered, 'team-auth-entry-continue');
        } else {
            await waitForHomeGovernance(() => expect(rendered.getTextContent()).toContain(t('teams.billing.declinedTitle')));
        }
        expect(rendered.getTextContent()).not.toContain(t('teams.billing.requestedTitle'));
    });

    it('opens an already-admitted Team directly without consuming the invitation', async () => {
        const home = await addCapableHome('Acme', 'https://acme-home.example');
        await setServerProfileIdentityForUrl('https://acme-home.example', 'srv_acme_home');
        await setActiveServerId(home, { scope: 'device' });
        const joinFetch = async (input: string | Readonly<{ url: string }>) => {
            const path = typeof input === 'string' ? input : input.url;
            if (path.includes('/v1/team-invitations/preview')) return new Response(JSON.stringify(TeamInvitationPreviewResultV1Schema.parse({
                outcome: 'ok',
                preview: teamInvitationPreviewFixture({ recipientEmailMask: 'p•••@example.test' }),
            })), { status: 200 });
            if (path.includes('/v1/auth/entry')) return new Response(JSON.stringify(AuthEntryProjectionV1Schema.parse({
                v: 1,
                state: 'already_member',
                scope: { kind: 'invitation' },
                home: { serverId: 'srv_acme_home', displayName: 'Acme', storageMode: null },
                account: { firstName: 'Ada', lastName: null, username: 'ada', avatarUrl: null },
                team: { teamId: 'team-1', name: 'Acme Team', logo: null },
                actions: [{ kind: 'continue' }],
                autoRedirect: null,
            })), { status: 200 });
            throw new Error(`Unexpected Team join request: ${path}`);
        };
        runtimeFetchMock.mockImplementation(joinFetch);

        const rendered = await renderScreen(
            <TeamJoinScreen token={TOKEN} homeTarget="srv_acme_home" />,
        );

        await waitForTestId(rendered, 'team-auth-entry-continue');
        expect(rendered.getTextContent()).toContain('Open Acme Team');
        await rendered.pressByTestIdAsync('team-auth-entry-continue');
        await settle();

        // The Team route is reached only after this exact Home is focused, which
        // an already-active Home settles through its refresh.
        expect(getActiveServerId()).toBe('srv_acme_home');
        expect(routerReplaceSpy).toHaveBeenCalledWith('/settings/teams/srv_acme_home/team-1');
        expect(runtimeFetchMock.mock.calls.some((call) => String(call[0]).includes('/accept'))).toBe(false);
    });

    it('never opens a Team before the Home its admission committed on is focused', async () => {
        // The device is looking at Home A while the invitation belongs to Home B.
        // Routing first would render Home A's Teams stack under Home B's Team id.
        const other = await addCapableHome('Other', 'https://other-home.example');
        await setServerProfileIdentityForUrl('https://other-home.example', 'srv_other_home');
        await addCapableHome('Acme', 'https://acme-home.example');
        await setServerProfileIdentityForUrl('https://acme-home.example', 'srv_acme_home');
        await setActiveServerId(other, { scope: 'device' });
        const focusFailure = blockFocus();
        const joinFetch = async (input: string | Readonly<{ url: string }>) => {
            const path = typeof input === 'string' ? input : input.url;
            if (path.includes('/v1/team-invitations/preview')) return new Response(JSON.stringify(TeamInvitationPreviewResultV1Schema.parse({
                outcome: 'ok',
                preview: teamInvitationPreviewFixture(),
            })), { status: 200 });
            if (path.includes('/v1/auth/entry')) return new Response(JSON.stringify(AuthEntryProjectionV1Schema.parse({
                v: 1,
                state: 'already_member',
                scope: { kind: 'invitation' },
                home: { serverId: 'srv_acme_home', displayName: 'Acme', storageMode: null },
                account: { firstName: 'Ada', lastName: null, username: 'ada', avatarUrl: null },
                team: { teamId: 'team-1', name: 'Acme Team', logo: null },
                actions: [{ kind: 'continue' }],
                autoRedirect: null,
            })), { status: 200 });
            throw new Error(`Unexpected Team join request: ${path}`);
        };
        runtimeFetchMock.mockImplementation(joinFetch);

        const rendered = await renderScreen(
            <TeamJoinScreen token={TOKEN} homeTarget="srv_acme_home" />,
        );
        await waitForTestId(rendered, 'team-auth-entry-continue');
        await rendered.pressByTestIdAsync('team-auth-entry-continue');
        await settle();

        expect(routerReplaceSpy).not.toHaveBeenCalled();
        expect(await waitForTestId(rendered, 'team-join-destination-home-action')).toBeTruthy();

        focusFailure.mockRestore();
        await rendered.pressByTestIdAsync('team-join-destination-home-action');
        await settle();

        expect(routerReplaceSpy).toHaveBeenCalledWith('/settings/teams/srv_acme_home/team-1');
        expect(routerReplaceSpy).toHaveBeenCalledOnce();
        // Retry re-ran the focus and the exact Team route; nothing re-accepted the
        // invitation or asked this Home for admission again.
        expect(getActiveServerId()).toBe('srv_acme_home');
        expect(runtimeFetchMock.mock.calls.some((call) => String(call[0]).includes('/accept'))).toBe(false);
    });

    it('retains atomic fresh-Account admission and waits for explicit setup continuation', async () => {
        const home = await addCapableHome('Acme', 'https://acme-home.example');
        await setServerProfileIdentityForUrl('https://acme-home.example', 'srv_acme_home');
        await setActiveServerId(home, { scope: 'device' });
        // This journey begins without an Account on the issuing Home; the
        // authentication flow creates one and returns the atomic admission.
        await clearHomeCredentials();
        let authEntryReads = 0;
        const joinFetch = async (input: string | Readonly<{ url: string }>) => {
            const path = typeof input === 'string' ? input : input.url;
            if (path.includes('/v1/team-invitations/preview')) return new Response(JSON.stringify(TeamInvitationPreviewResultV1Schema.parse({
                outcome: 'ok',
                preview: teamInvitationPreviewFixture(),
            })), { status: 200 });
            if (path.includes('/v1/auth/entry')) {
                authEntryReads += 1;
                return new Response(JSON.stringify(AuthEntryProjectionV1Schema.parse({
                    v: 1, state: 'admission_required', scope: { kind: 'invitation' },
                    home: { serverId: 'srv_acme_home', displayName: 'Acme', storageMode: null },
                    team: { teamId: 'team-1', name: 'Acme Team', logo: null },
                    invitationEmailVerificationRequired: false,
                    actions: [{ kind: 'authenticate', methodId: 'email_password', action: 'provision', mode: 'keyless', origin: 'home', presentation: { displayName: 'Email' } }],
                    autoRedirect: null,
                })), { status: 200 });
            }
            throw new Error(`Unexpected Team join request: ${path}`);
        };
        runtimeFetchMock.mockImplementation(joinFetch);

        let workspaceState = createWorkspaceState({ id: 'settings-tab',
            target: { kind: 'settings', params: {} }, pinned: false, preview: false });
        const catalog = resolveCompactAppDestinations({ builtins: {
            externalSessions: false, inbox: false, workflows: false, friends: false,
        }, pages: [] });
        const committed: string[] = [];
        const workspaceAdapter = createWorkspaceNavigationAdapter({
            getState: () => workspaceState, getCatalog: () => catalog,
            dispatch: (action) => { workspaceState = reduceWorkspaceState(workspaceState, action); },
            transport: { commit: (href) => { committed.push(href); } },
            createId: () => 'team-tab', onChange: () => {},
        });
        const workspace: WorkspaceNavigationContextValue = {
            active: true, state: workspaceState, catalog, canGoBack: false, canGoForward: false,
            openHref: workspaceAdapter.openHref.bind(workspaceAdapter),
            activateTab: workspaceAdapter.activateTab.bind(workspaceAdapter),
            closeTab: workspaceAdapter.closeTab.bind(workspaceAdapter),
            closeTabs: workspaceAdapter.closeTabs.bind(workspaceAdapter),
            dispatch: workspaceAdapter.dispatch.bind(workspaceAdapter),
            navigationForTab: () => { throw new Error('Unexpected tab navigation'); },
            registerBackStep: () => () => {}, back: () => {}, forward: () => {},
        };
        const rendered = await renderScreen(<WorkspaceNavigationProvider value={workspace}>
            <TeamJoinScreen token={TOKEN} homeTarget="srv_acme_home" />
        </WorkspaceNavigationProvider>);
        await waitForTestId(rendered, 'team-auth-entry-action:email_password');
        await rendered.pressByTestIdAsync('team-auth-entry-action:email_password');
        await completeProvision(rendered);

        expect(await waitForTestId(rendered, 'team-auth-entry-admission-complete')).toBeTruthy();
        expect(authEntryReads).toBe(1);
        expect(committed).toEqual([]);
        expect(routerReplaceSpy).not.toHaveBeenCalled();

        // Setup is an explicit arrival, not a bare route push: the Account was created
        // on this Home while another was focused.
        await waitForTestId(rendered, 'team-auth-entry-admission-complete-setup');
        await rendered.pressByTestIdAsync('team-auth-entry-admission-complete-setup');
        const destination = teamSetupPath({ serverId: 'srv_acme_home', teamId: 'team-1' });
        await waitForHomeGovernance(() => {
            expect(committed).toHaveLength(1);
        });
        expect(committed).toEqual([destination]);

        expect(getActiveServerId()).toBe('srv_acme_home');
        const focused = workspaceState.tabs[workspaceState.groups[workspaceState.focusedGroupId]!.activeTabId]!;
        expect(hrefForDestinationRef(catalog, focused.target)).toBe(destination);
        expect(routerReplaceSpy).not.toHaveBeenCalled();
        expect(authEntryReads).toBe(1);
    });

    it.each([
        ['asks the unnamed fresh Account how its colleagues should see it', null, true],
        ['never asks a fresh Account that already has a name', 'Ada Lovelace', false],
    ] as const)('%s on the joined card', async (_label, name, asksName) => {
        const previousScope = storage.getState().profileScope;
        const previousProfile = storage.getState().profile;
        const home = await addCapableHome('Acme', 'https://acme-home.example');
        await setServerProfileIdentityForUrl('https://acme-home.example', 'srv_acme_home');
        await setActiveServerId(home, { scope: 'device' });
        await clearHomeCredentials();
        const joinFetch = async (input: string | Readonly<{ url: string }>) => {
            const path = typeof input === 'string' ? input : input.url;
            if (path.includes('/v1/team-invitations/preview')) return new Response(JSON.stringify(TeamInvitationPreviewResultV1Schema.parse({ outcome: 'ok', preview: teamInvitationPreviewFixture() })));
            if (path.includes('/v1/auth/entry')) return new Response(JSON.stringify(AuthEntryProjectionV1Schema.parse({ v: 1, state: 'admission_required', scope: { kind: 'invitation' },
                home: { serverId: 'srv_acme_home', displayName: 'Acme', storageMode: null },
                team: { teamId: 'team-1', name: 'Acme Team', logo: null },
                invitationEmailVerificationRequired: false,
                actions: [{ kind: 'authenticate', methodId: 'email_password', action: 'provision', mode: 'keyless', origin: 'home', presentation: { displayName: 'Email' } }], autoRedirect: null })));
            throw new Error(`Unexpected Team join request: ${path}`);
        };
        runtimeFetchMock.mockImplementation(joinFetch);
        try {
            const rendered = await renderScreen(<TeamJoinScreen token={TOKEN} homeTarget="srv_acme_home" />);
            await waitForTestId(rendered, 'team-auth-entry-action:email_password');
            await rendered.pressByTestIdAsync('team-auth-entry-action:email_password');
            homeBoundary.answer(home, '/v1/account/profile', { body: AccountProfileSchema.parse({
                id: 'fresh-account', firstName: name, username: 'ada',
            }) });
            await completeProvision(rendered);

            expect(await waitForTestId(rendered, 'team-auth-entry-admission-complete')).toBeTruthy();
            await waitForHomeGovernance(() => {
                expect(storage.getState().profile.id).toBe('fresh-account');
                expect(rendered.findByTestId('team-auth-entry-admission-complete-name-field') !== null).toBe(asksName);
            });
        } finally {
            await act(async () => { storage.setState({ profileScope: previousScope, profile: previousProfile }); });
        }
    });

    it.each([false, true])('opens an already-admitted Team through the current workspace after real Home focus (scope changes=%s)', async scopeChanges => {
        routePathname.current = '/join/invitation';
        const location = { pathname: routePathname.current, search: '', hash: '' };
        const history = { state: null as unknown,
            replaceState(state: unknown, _unused: string, href?: string | URL | null) {
                this.state = state;
                if (href) { const next = new URL(href, 'https://workspace.test'); location.pathname = next.pathname; location.search = next.search; }
            },
            pushState(state: unknown, unused: string, href: string) { this.replaceState(state, unused, href); },
            go() {},
        };
        const events = new EventTarget();
        vi.stubGlobal('window', { location, history, sessionStorage: { getItem: () => 'main' },
            localStorage: globalThis.localStorage,
            addEventListener: events.addEventListener.bind(events), removeEventListener: events.removeEventListener.bind(events),
            dispatchEvent: events.dispatchEvent.bind(events) });
        let rendered: Awaited<ReturnType<typeof renderScreen>> | undefined;
        try {
            const home = await addCapableHome('Acme', 'https://acme-home.example');
            await setServerProfileIdentityForUrl('https://acme-home.example', 'srv_acme_home');
            await setActiveServerId(home, { scope: 'device' });
            if (scopeChanges) {
                const other = await addCapableHome('Other', 'https://other-home.example');
                await setServerProfileIdentityForUrl('https://other-home.example', 'srv_other_home');
                await setActiveServerId(other, { scope: 'device' });
            }
            runtimeFetchMock.mockImplementation(async (input: string) => {
                if (input.includes('/v1/team-invitations/preview')) return Response.json(TeamInvitationPreviewResultV1Schema.parse({ outcome: 'ok', preview: teamInvitationPreviewFixture() }));
                if (input.includes('/v1/auth/entry')) return Response.json(AuthEntryProjectionV1Schema.parse({ v: 1, state: 'already_member', scope: { kind: 'invitation' },
                    home: { serverId: 'srv_acme_home', displayName: 'Acme', storageMode: null },
                    team: { teamId: 'team-1', name: 'Acme Team', logo: null },
                    account: { firstName: 'Ada', lastName: null, username: 'ada', avatarUrl: null },
                    actions: [{ kind: 'continue' }], autoRedirect: null }));
                throw new Error(`Unexpected Team request: ${input}`);
            });
            const catalog = resolveCompactAppDestinations({ pages: [], builtins: {
                externalSessions: false, inbox: false, workflows: false, friends: false,
            } });
            const element = (enabled = false) => <WorkspaceProvider enabled={enabled} entry catalog={catalog}>
                {navigation => <>{React.createElement('WorkspaceOwner', { navigation })}<TeamJoinScreen token={TOKEN} homeTarget="srv_acme_home" /></>}
            </WorkspaceProvider>;
            rendered = await renderScreen(element());
            await waitForTestId(rendered, 'team-auth-entry-continue');
            await rendered.pressByTestIdAsync('team-auth-entry-continue');
            await waitForHomeGovernance(() => expect(location.pathname).toBe('/settings/teams/srv_acme_home/team-1'));
            routePathname.current = '/settings';
            await rendered.update(element(true));
            const navigation = rendered.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
            const state = navigation.state;
            const focused = state.tabs[state.groups[state.focusedGroupId]!.activeTabId]!;
            expect(hrefForDestinationRef(catalog, focused.target)).toBe('/settings/teams/srv_acme_home/team-1');
            expect(location.pathname).toBe('/settings/teams/srv_acme_home/team-1');
            expect(getActiveServerId()).toBe('srv_acme_home');
        } finally {
            await rendered?.unmount();
            vi.unstubAllGlobals();
        }
    });

    it('keeps the first Team destination through workspace restoration after sign-in', async () => {
        routePathname.current = '/join/invitation';
        routeParams.current = { token: TOKEN, target: 'srv_acme_home' };
        const location = {
            origin: 'https://workspace.test', pathname: routePathname.current, search: '', hash: '',
            get href() { return this.origin + this.pathname + this.search + this.hash; },
        };
        const browserWrites: string[] = [];
        const history = { state: null as unknown,
            replaceState(state: unknown, _unused: string, href?: string | URL | null) {
                this.state = state;
                if (!href) return;
                browserWrites.push(String(href));
                const next = new URL(href, location.origin);
                location.pathname = next.pathname;
                location.search = next.search;
            },
            pushState(state: unknown, unused: string, href: string) { this.replaceState(state, unused, href); },
            go() {},
        };
        const events = new EventTarget();
        vi.stubGlobal('window', { location, history, sessionStorage: { getItem: () => 'main' },
            localStorage: globalThis.localStorage,
            addEventListener: events.addEventListener.bind(events), removeEventListener: events.removeEventListener.bind(events),
            dispatchEvent: events.dispatchEvent.bind(events) });
        installWorkspaceBrowserHistory();
        let rendered: Awaited<ReturnType<typeof renderScreen>> | undefined;
        const releaseRestore = createDeferred<void>();
        try {
            const origin = 'https://acme-home.example';
            const home = await homeBoundary.addHome({ name: 'Acme', serverUrl: origin, accountId: null,
                accountEncryptionMode: 'plain', teamsEnabled: true });
            await setServerProfileIdentityForUrl(origin, 'srv_acme_home');
            await setActiveServerId(home, { scope: 'device' });
            homeBoundary.answer(home, '/v1/account/encryption', {
                body: { mode: 'plain', updatedAt: 0 }, respondAfter: releaseRestore.promise,
            });
            // Expo writes its parent while mounting the requested Settings leaf.
            routerReplaceSpy.mockImplementation((href: string) => {
                if (href.startsWith('/settings/teams/')) history.replaceState(history.state, '', '/settings');
            });
            runtimeFetchMock.mockImplementation(async (input: string, init?: RequestInit) => {
                if (input.includes('/v1/team-invitations/preview')) return Response.json(TeamInvitationPreviewResultV1Schema.parse({ outcome: 'ok', preview: teamInvitationPreviewFixture() }));
                if (!input.includes('/v1/auth/entry')) throw new Error(`Unexpected Team request: ${input}`);
                const signedIn = new Headers(init?.headers).get('authorization') === `Bearer ${tokenForSub('fresh-account')}`;
                return Response.json(AuthEntryProjectionV1Schema.parse({ v: 1, state: signedIn ? 'already_member' : 'admission_required',
                    scope: { kind: 'invitation' },
                    home: { serverId: 'srv_acme_home', displayName: 'Acme', storageMode: null },
                    team: { teamId: 'team-1', name: 'Acme Team', logo: null },
                    ...signedIn ? { account: { firstName: 'Ada', lastName: null, username: 'ada', avatarUrl: null } } : { invitationEmailVerificationRequired: false },
                    actions: signedIn ? [{ kind: 'continue' }] : [{ kind: 'authenticate', methodId: 'email_password', action: 'login', mode: 'either', origin: 'home', presentation: { displayName: 'Email' } }], autoRedirect: null }));
            });
            rendered = await renderScreen(<WorkspaceAppShellProvider>
                <TeamJoinRoute />
            </WorkspaceAppShellProvider>);
            await waitForHomeGovernance(() => {
                expect(runtimeFetchMock.mock.calls.some(([input]) => String(input).includes('/v1/auth/entry'))).toBe(true);
                expect(rendered!.findHostByTestId('team-auth-entry-continue')).toBeNull();
            });
            // Publish the credential the invitation observes after sign-in.
            const server = homeBoundary.findByServerUrl(origin)!;
            server.accountId = 'fresh-account';
            const token = tokenForSub(server.accountId);
            server.token = token;
            await act(async () => {
                expect(await TokenStorage.setCredentialsForServerUrl(origin, { serverId: home }, { token })).toBe(true);
                for (const listener of appStateListeners) listener('active');
            });
            await waitForHomeGovernance(() => {
                const button = rendered!.findHostByTestId('team-auth-entry-continue');
                expect(button, rendered!.getTextContent()).not.toBeNull();
                expect(button?.props.disabled).not.toBe(true);
                expect(button?.props.accessibilityState?.disabled).not.toBe(true);
            });
            expect(getActiveServerId()).toBe('srv_acme_home');
            expect(location.pathname).toBe('/join/invitation');
            await act(async () => rendered!.pressByTestId('team-auth-entry-continue'));
            await act(async () => releaseRestore.resolve());
            await waitForHomeGovernance(() => expect(storage.getState().profileScope?.accountId).toBe('fresh-account'));
            await waitForHomeGovernance(() => {
                expect(location.pathname, JSON.stringify(browserWrites)).toBe('/settings/teams/srv_acme_home/team-1');
            });
        } finally {
            releaseRestore.resolve();
            await rendered?.unmount();
            routerReplaceSpy.mockReset();
            routeParams.current = {};
            vi.unstubAllGlobals();
        }
    });

    /** A current link: the Home's own strict descriptor, as the join producer emits it. */
    function currentLinkCarrier(identity: string, url: string, endpointUrl = url): string {
        return JSON.stringify({
            kind: 'descriptor',
            authority: 'trusted_enrollment',
            descriptor: {
                v: 1,
                homeServerIdentityId: identity,
                canonicalServerUrl: url,
                revision: 1,
                endpoints: [{ kind: 'https', url: endpointUrl }],
            },
        });
    }

    /** How the endpoints the link named answer the public feature probe. */
    function featureProbeResponse(observedIdentity: string): Response {
        const features = createRootLayoutFeaturesResponse();
        (features.capabilities as { serverIdentity: { serverIdentityId: string | null } })
            .serverIdentity = { serverIdentityId: observedIdentity };
        (features.features as Record<string, unknown>).teams = { enabled: false };
        tryWriteServerEnabledBitInPlace(features, 'teams', true);
        return new Response(JSON.stringify(features), {
            status: 200,
            headers: { 'content-type': 'application/json' },
        });
    }

    function freshHomeJoinFetch(observedIdentity: string) {
        return async (input: string | Readonly<{ url: string }>) => {
            const path = typeof input === 'string' ? input : input.url;
            if (path.endsWith('/health')) return Response.json({});
            if (path.includes('/v1/features')) return featureProbeResponse(observedIdentity);
            if (path.includes('/v1/team-invitations/preview')) return new Response(JSON.stringify(TeamInvitationPreviewResultV1Schema.parse({
                outcome: 'ok',
                preview: teamInvitationPreviewFixture({ home: { serverId: 'srv_fresh_home', displayName: 'Fresh' }, team: { name: 'Fresh Team' }, recipientEmailMask: 'p\u2022\u2022\u2022@example.test' }),
            })), { status: 200 });
            if (path.includes('/v1/auth/entry')) return new Response(JSON.stringify(AuthEntryProjectionV1Schema.parse({
                v: 1,
                state: 'admission_required',
                scope: { kind: 'invitation' },
                home: { serverId: 'srv_fresh_home', displayName: 'Fresh', storageMode: null },
                team: { teamId: 'team-1', name: 'Fresh Team', logo: null },
                invitationEmailVerificationRequired: false,
                actions: [{
                    kind: 'authenticate', methodId: 'email_password', action: 'login',
                    mode: 'either', origin: 'home', presentation: { displayName: 'Email' },
                }],
                autoRedirect: null,
            })), { status: 200 });
            throw new Error(`Unexpected Team join request: ${path}`);
        };
    }

    it('rejects a target changed independently of its invitation binding before probing it', async () => {
        const honestCarrier = currentLinkCarrier('srv_fresh_home', 'https://fresh-home.example');
        const changedCarrier = honestCarrier.replace(
            'https://fresh-home.example',
            'https://attacker-home.example',
        );
        const rendered = await renderScreen(
            <TeamJoinScreen
                token={TOKEN}
                homeTarget={changedCarrier}
                targetBinding={boundTarget(honestCarrier).targetBinding}
            />,
        );
        await settle();

        expect(runtimeFetchMock).not.toHaveBeenCalled();
        expect(listServerProfiles().some((profile) => (
            profile.serverUrl === 'https://attacker-home.example'
        ))).toBe(false);
        expect(rendered.findByTestId('team-join-invalid')).not.toBeNull();
    });

    it.each([
        ['missing', null],
        ['malformed', 'not-a-binding'],
    ])('rejects a %s binding for an unknown-Home descriptor before probing it', async (_label, targetBinding) => {
        const homeTarget = currentLinkCarrier('srv_fresh_home', 'https://fresh-home.example');
        const rendered = await renderScreen(
            <TeamJoinScreen token={TOKEN} homeTarget={homeTarget} targetBinding={targetBinding} />,
        );
        await settle();

        expect(runtimeFetchMock).not.toHaveBeenCalled();
        expect(rendered.findByTestId('team-join-invalid')).not.toBeNull();
    });

    it('acquires the Home a current link names and continues the same invitation in place', async () => {
        const other = await addCapableHome('Other', 'https://other-home.example');
        await setServerProfileIdentityForUrl('https://other-home.example', 'srv_other_home');
        await setActiveServerId(other, { scope: 'device' });
        const joinFetch = freshHomeJoinFetch('srv_fresh_home');
        runtimeFetchMock.mockImplementation(joinFetch);
        await clearHomeCredentials();

        const homeTarget = currentLinkCarrier('srv_fresh_home', 'https://fresh-home.example');
        const rendered = await renderScreen(
            <TeamJoinScreen token={TOKEN} {...boundTarget(homeTarget)} />,
        );

        // A fresh device has never saved this Home. The link carries the Home's
        // own descriptor, so the invitation continues on the route it is already
        // mounted on instead of dead-ending at manual Home discovery.
        await waitForTestId(rendered, 'team-auth-entry-action:email_password');
        expect(rendered.findByTestId('team-join-unknown-home')).toBeNull();
        expect(rendered.findByTestId('team-join-unreachable-home')).toBeNull();
        expect(listServerProfiles().some((profile) => profile.serverIdentityId === 'srv_fresh_home')).toBe(true);
    });

    it.each([
        ['the address the link leads to', 'https://fresh-home.example'],
        ['its own local address', 'http://fresh-home.localhost:3019'],
    ])('opens the invitation of the Home this App starts with before that Home is known otherwise (%s)', async (_label, startupUrl) => {
        // A build or the page's own address gives a first open this entry; nobody has asked that Home who it is yet.
        await upsertServerProfile({ serverUrl: startupUrl, source: 'stack-env' });
        runtimeFetchMock.mockImplementation(freshHomeJoinFetch('srv_fresh_home'));
        const homeTarget = currentLinkCarrier('srv_fresh_home', startupUrl, 'https://fresh-home.example');
        const rendered = await renderScreen(<TeamJoinScreen token={TOKEN} {...boundTarget(homeTarget)} />);

        await waitForTestId(rendered, 'team-auth-entry-action:email_password');
        expect(listServerProfiles().filter((profile) => profile.serverUrl === startupUrl)).toEqual([expect.objectContaining({
            serverUrl: startupUrl, serverIdentityId: 'srv_fresh_home', source: 'stack-env',
        })]);
    });

    it('gives the Home this App starts with no identity from a link that only claims its address', async () => {
        const startupUrl = 'https://startup-home.example';
        await upsertServerProfile({ serverUrl: startupUrl, source: 'stack-env' });
        const foreign = freshHomeJoinFetch('srv_foreign_home');
        const startup = freshHomeJoinFetch('srv_startup_home');
        runtimeFetchMock.mockImplementation(async (input: string) => (
            await (new URL(input).origin === startupUrl ? startup : foreign)(input)
        ));
        const homeTarget = currentLinkCarrier('srv_foreign_home', startupUrl, 'https://foreign-home.example');
        const rendered = await renderScreen(<TeamJoinScreen token={TOKEN} {...boundTarget(homeTarget)} />);

        await waitForHomeGovernance(() => expect(rendered.findByTestId('team-join-acquiring-home')).toBeNull());
        await settle();
        expect(listServerProfiles().filter((profile) => profile.serverUrl === startupUrl)).toHaveLength(1);
        expect(listServerProfiles().filter((profile) => profile.serverIdentityId === 'srv_foreign_home'
            || profile.legacyServerIds?.includes('srv_foreign_home'))).toEqual([]);
        expect(runtimeFetchMock.mock.calls.map(([url]) => new URL(String(url)).pathname)
            .filter((path) => path === '/v1/auth/entry' || path.startsWith('/v1/team-invitations'))).toEqual([]);
    });

    it('says that a browser cannot reach a Home that has only a private connection', async () => {
        Object.defineProperty(globalThis, 'SharedWorker', { configurable: true, value: function SharedWorkerStub() {} });
        try {
            const homeTarget = JSON.stringify({ kind: 'descriptor', authority: 'trusted_enrollment', descriptor: {
                v: 1, homeServerIdentityId: 'srv_private_home', canonicalServerUrl: 'http://127.0.0.1:28792', revision: 1,
                endpoints: [{ kind: 'iroh', endpointId: 'a'.repeat(64) }] } });
            const rendered = await renderScreen(<TeamJoinScreen token={TOKEN} {...boundTarget(homeTarget)} />);

            await waitForTestId(rendered, 'team-join-unreachable-home');
            expect(rendered.getTextContent()).toContain('This browser can’t reach this Home');
            expect(rendered.getTextContent()).not.toContain('then open the link again');
            expect(rendered.findByTestId('team-join-add-home')).toBeNull();
            expect(rendered.findByTestId('team-join-retry-home')).not.toBeNull();
        } finally {
            Reflect.deleteProperty(globalThis, 'SharedWorker');
        }
    });

    it('never presents the invitation to endpoints that answer as a different Home', async () => {
        const other = await addCapableHome('Other', 'https://other-home.example');
        await setServerProfileIdentityForUrl('https://other-home.example', 'srv_other_home');
        await setActiveServerId(other, { scope: 'device' });
        const joinFetch = freshHomeJoinFetch('srv_impostor_home');
        runtimeFetchMock.mockImplementation(joinFetch);

        const homeTarget = currentLinkCarrier('srv_fresh_home', 'https://fresh-home.example');
        const rendered = await renderScreen(
            <TeamJoinScreen token={TOKEN} {...boundTarget(homeTarget)} />,
        );

        await waitForTestId(rendered, 'team-join-unreachable-home');
        expect(rendered.getTextContent()).toContain('This invitation is for a different Home');
        expect(rendered.getTextContent()).toContain('Ask a Team manager for a new invitation.');
        expect(rendered.getTextContent()).toContain('https://fresh-home.example');
        // The Home answered and named itself; only that made it the wrong one.
        expect(runtimeFetchMock.mock.calls.map(([url]) => String(url))).toContain('https://fresh-home.example/v1/features');
        // Only the unauthenticated identity probe was made; the bearer stayed here.
        for (const call of runtimeFetchMock.mock.calls) {
            expect(String(call[0])).not.toContain('/v1/team-invitations');
        }
        expect(listServerProfiles().some((profile) => profile.serverIdentityId === 'srv_fresh_home')).toBe(false);
        expect(rendered.findByTestId('team-join-retry-home')).toBeNull();
        expect(rendered.findByTestId('team-join-add-home')).toBeNull();
    });

    it('presents an administratively disabled Teams feature as unavailable, not update-required', async () => {
        const home = await addCapableHome('Acme', 'https://acme-home.example');
        await setServerProfileIdentityForUrl('https://acme-home.example', 'srv_acme_home');
        await setActiveServerId(home, { scope: 'device' });
        const joinFetch = async (input: string | Readonly<{ url: string }>) => {
            const path = typeof input === 'string' ? input : input.url;
            if (path.includes('/v1/team-invitations/preview')) {
                // Child 05 §8/§9: a capable Home with Teams administratively
                // disabled answers the declared typed outcome; the join screen
                // must not misread an operator's choice as an old binary.
                return new Response(JSON.stringify(TeamInvitationPreviewResultV1Schema.parse({ outcome: 'feature_unavailable' })), { status: 200 });
            }
            if (path.includes('/v1/auth/entry')) {
                return new Response(JSON.stringify(AuthEntryProjectionV1Schema.parse({
                    v: 1,
                    state: 'admission_required',
                    scope: { kind: 'invitation' },
                    home: { serverId: 'srv_acme_home', displayName: 'Acme', storageMode: null },
                    team: { teamId: 'team-1', name: 'Acme Team', logo: null },
                    invitationEmailVerificationRequired: false,
                    actions: [],
                    autoRedirect: null,
                })), { status: 200 });
            }
            throw new Error(`Unexpected Team join request: ${path}`);
        };
        runtimeFetchMock.mockImplementation(joinFetch);

        const rendered = await renderScreen(
            <TeamJoinScreen token={TOKEN} homeTarget="srv_acme_home" />,
        );

        // The Home is reachable and current and has said so: this is an
        // operator's choice, which is neither an old binary nor an unusable
        // link. Asking for a new link would not help, so the disabled
        // explanation is what the person is shown.
        await waitForTestId(rendered, 'team-join-preview-feature-unavailable');
        expect(rendered.findByTestId('team-join-preview-update-required')).toBeNull();
        expect(rendered.findByTestId('team-join-preview-unavailable')).toBeNull();
        expect(rendered.getTextContent()).toContain(t('teams.unavailable.disabled'));
        // Without a readable offer consequence the Join confirmation stays withheld.
        expect(rendered.findByTestId('team-auth-entry-join')).toBeNull();
    });

    it('never offers sign-in when this device cannot read its saved Home credential', async () => {
        const home = await addCapableHome('Acme', 'https://acme-home.example');
        await setServerProfileIdentityForUrl('https://acme-home.example', 'srv_acme_home');
        await setActiveServerId(home, { scope: 'device' });
        // Secure storage failed: whether an Account is saved here is unknown,
        // so authenticating again could replace a credential that still exists.
        // Mirrors the real owner (serverCredentialAccountScope.test.ts): the failure
        // surfaces only to a reader that opted in; tolerant readers see no credential.
        const readStorage = vi.spyOn(globalThis.localStorage, 'getItem').mockImplementation(() => {
            throw new Error('secure storage read failed');
        });
        const joinFetch = async (input: string | Readonly<{ url: string }>) => {
            const path = typeof input === 'string' ? input : input.url;
            if (path.includes('/v1/team-invitations/preview')) return new Response(JSON.stringify(TeamInvitationPreviewResultV1Schema.parse({
                outcome: 'ok',
                preview: teamInvitationPreviewFixture(),
            })), { status: 200 });
            if (path.includes('/v1/auth/entry')) {
                return new Response(JSON.stringify(AuthEntryProjectionV1Schema.parse({
                    v: 1, state: 'admission_required', scope: { kind: 'invitation' },
                    home: { serverId: 'srv_acme_home', displayName: 'Acme', storageMode: null },
                    team: { teamId: 'team-1', name: 'Acme Team', logo: null },
                    invitationEmailVerificationRequired: false,
                    actions: [{ kind: 'authenticate', methodId: 'email_password', action: 'provision', mode: 'keyless', origin: 'home', presentation: { displayName: 'Email' } }],
                    autoRedirect: null,
                })), { status: 200 });
            }
            throw new Error(`Unexpected Team join request: ${path}`);
        };
        runtimeFetchMock.mockImplementation(joinFetch);

        const rendered = await renderScreen(<TeamJoinScreen token={TOKEN} homeTarget="srv_acme_home" />);

        await waitForTestId(rendered, 'team-join-home-unavailable');
        expect(rendered.findByTestId('team-auth-entry-action:email_password')).toBeNull();
        // The card names the local cause and keeps the invitation, never a Home outage.
        expect(rendered.getTextContent()).toContain(t('homeGovernance.credentialUnreadableTitle'));
        expect(rendered.getTextContent()).toContain(t('homeGovernance.credentialUnreadableInviteBody'));
        expect(rendered.getTextContent()).not.toContain(t('homeGovernance.unavailableTitle'));
        expect(rendered.findByTestId('team-join-home-unavailable-secondary-action')).not.toBeNull();

        // Once storage reads again (here: confirmed empty), Retry settles the
        // screen on the real answer instead of leaving it stranded.
        readStorage.mockRestore();
        await clearHomeCredentials();
        await rendered.pressByTestIdAsync('team-join-home-unavailable-action');
        await waitForTestId(rendered, 'team-auth-entry-action:email_password');
        expect(rendered.findByTestId('team-join-home-unavailable')).toBeNull();
    });
});

describe('certificate browser return with a held Team invitation', () => {
    let database: Awaited<ReturnType<typeof import('../../../../../server/sources/testkit/lightSqliteHarness').createLightSqliteHarness>>;
    let serverTestkit: typeof import('../../../../../server/sources/testkit/lightSqliteHarness');

    beforeAll(async () => {
        serverTestkit = await vi.importActual<typeof serverTestkit>('../../../../../server/sources/testkit/lightSqliteHarness');
        database = await serverTestkit.createLightSqliteHarness({
            tempDirPrefix: 'happier-held-invitation-result-',
            initAuth: true,
            initEncrypt: true,
            env: { HAPPIER_FEATURE_TEAMS__ENABLED: '1' },
        });
    }, 180_000);

    afterAll(async () => { await database?.close(); });

    it.each([
        { scenario: 'keeps the joined result through refresh on a saved address' },
        { scenario: 'keeps the joined result through refresh on an address learned from the invitation', linkOnly: true },
        { scenario: 'drops the first Account’s join screen when another Account signs in after sign-out', replaceAccount: true },
    ])('$scenario', async ({ linkOnly = false, replaceAccount = false }) => {
        const { db } = await vi.importActual<typeof import('../../../../../server/sources/storage/db')>('../../../../../server/sources/storage/db');
        const { inTx } = await vi.importActual<typeof import('../../../../../server/sources/storage/inTx')>('../../../../../server/sources/storage/inTx');
        const { getOrCreateServerIdentityId } = await vi.importActual<typeof import('../../../../../server/sources/app/serverIdentity/serverIdentity')>('../../../../../server/sources/app/serverIdentity/serverIdentity');
        const { createAuthenticatedTestApp } = await vi.importActual<typeof import('../../../../../server/sources/app/api/testkit/sqliteFastify')>('../../../../../server/sources/app/api/testkit/sqliteFastify');
        const { registerAuthEntryRoute } = await vi.importActual<typeof import('../../../../../server/sources/app/api/routes/auth/registerAuthEntryRoute')>('../../../../../server/sources/app/api/routes/auth/registerAuthEntryRoute');
        const { registerRefreshCredentialRoute } = await vi.importActual<typeof import('../../../../../server/sources/app/api/routes/auth/registerRefreshCredentialRoute')>('../../../../../server/sources/app/api/routes/auth/registerRefreshCredentialRoute');
        const { registerTeamInvitationRoutes } = await vi.importActual<typeof import('../../../../../server/sources/app/teams/invitations/registerTeamInvitationRoutes')>('../../../../../server/sources/app/teams/invitations/registerTeamInvitationRoutes');
        const { claimTeamInvitationPostAuthContinuationInTx } = await vi.importActual<typeof import('../../../../../server/sources/app/teams/invitations/postAuthContinuation')>('../../../../../server/sources/app/teams/invitations/postAuthContinuation');
        const { digestTeamInvitationToken, mintTeamInvitationToken } = await vi.importActual<typeof import('../../../../../server/sources/app/teams/invitations/token')>('../../../../../server/sources/app/teams/invitations/token');
        const { default: TeamSignInRoute } = await import('@/app/(app)/teams/[teamId]/sign-in');
        const serverUrl = 'https://acme-home.example';
        const appOrigin = 'https://app.example.test';
        const serverIdentityId = await getOrCreateServerIdentityId();
        const recipientEmail = 'joiner@example.test';
        const joiner = await db.account.create({ data: {
            encryptionMode: 'plain', firstName: 'Ada',
            AccountEmail: { create: { address: recipientEmail, normalizedEmail: recipientEmail } },
        } });
        const team = await db.team.create({ data: { name: 'Acme' } });
        const expiresAt = new Date(Date.now() + 60_000);
        const invitationToken = mintTeamInvitationToken();
        const invitation = await db.teamInvitation.create({ data: {
            teamId: team.id, recipientEmailNormalized: recipientEmail, role: 'member',
            historyAccess: 'from_membership', tokenHash: Uint8Array.from(digestTeamInvitationToken(invitationToken)), expiresAt,
        } });
        const reference = `oauth_pending_${crypto.randomUUID()}`;
        const pendingValue = JSON.stringify({ purpose: 'team_admission' });
        await db.repeatKey.create({ data: { key: reference, value: pendingValue, expiresAt } });
        const claimed = await inTx((tx) => claimTeamInvitationPostAuthContinuationInTx(tx, {
            reference, expectedValue: pendingValue, accountId: joiner.id,
            invitation: { teamId: team.id, invitationId: invitation.id, tokenHash: Buffer.from(invitation.tokenHash).toString('hex') },
        }));
        if (!claimed) throw new Error('Expected the browser finalizer to claim the invitation');
        const token = await serverTestkit.createAccountTokenForTests(joiner.id, {
            kind: 'account', authority: 'present_user', signIn: 'new',
        });
        if (linkOnly) {
            await adoptHomeProfile({
                descriptor: {
                    v: 1, homeServerIdentityId: serverIdentityId, canonicalServerUrl: serverUrl,
                    revision: 1, endpoints: [{ kind: 'https', url: serverUrl }],
                },
                source: 'url',
                descriptorAuthority: 'advisory',
            });
        }
        const home = await homeBoundary.addHome({
            name: 'Acme', serverUrl, ...(linkOnly ? {} : { serverIdentityId }),
            accountId: joiner.id, credentials: { token }, teamsEnabled: true,
        });
        expect(Boolean(resolveLinkOnlyHomeDescriptor(getServerProfileById(home)!))).toBe(linkOnly);
        const other = await addCapableHome('Personal', 'https://personal.example.test');
        await setActiveServerId(other, { scope: 'device' });
        await switchConnectionToActiveServer();
        routePathname.current = `/teams/${team.id}/sign-in`;
        routeParams.current = { teamId: team.id, target: serverIdentityId, postAuthInvitation: '1' };
        expect(await TokenStorage.setPendingExternalAuth({
            provider: 'mtls', serverId: serverIdentityId, serverUrl,
            teamContinuation: {
                v: 1, purpose: 'team_admission', admissionReference: reference, teamId: team.id,
                homeServerIdentityId: serverIdentityId, destination: { kind: 'team_sign_in', teamId: team.id },
            },
            postAuthInvitation: claimed.continuation,
        }, { serverId: serverIdentityId, serverUrl })).toBe(true);

        const app = createAuthenticatedTestApp({ authentication: 'real' });
        registerAuthEntryRoute(app, { isEmailDeliveryReady: () => true });
        registerTeamInvitationRoutes(app, {
            resolveJoinLinkTarget: async () => ({ applicationOrigin: appOrigin, homeTarget: serverIdentityId }),
            resolveJoinScreenHomeIdentity: async () => ({ serverId: serverIdentityId, displayName: 'Acme', storageMode: 'plain', hosting: null }),
            email: { isDeliveryReady: () => true, delivery: { isReady: async () => true, deliver: async () => ({ status: 'sent' }) } },
        });
        registerRefreshCredentialRoute(app);
        const bootstrapStatuses: number[] = [];
        const accepts: unknown[] = [];
        const entries: string[] = [];
        // Hold the real vault re-read long enough to render the credential's resolving state.
        const upgradedVaultRead = createDeferred<void>();
        let upgradedVaultReadStarted = false;
        const readCredentials = TokenStorage.getCredentialsForServerUrl.bind(TokenStorage);
        const vault = vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockImplementation(async (url, options) => {
            if (url === serverUrl && options?.requireConfirmedAbsence && bootstrapStatuses.includes(200)) {
                upgradedVaultReadStarted = true;
                await upgradedVaultRead.promise;
            }
            return readCredentials(url, options);
        });
        try {
            setRuntimeFetch(homeBoundary.request);
            for (const route of ['/v1/auth/entry', '/v1/team-invitations/preview', '/v1/team-invitations/accept', ACCOUNT_REFRESH_BOOTSTRAP_HTTP_PATH_V1]) {
                homeBoundary.answer(home, route, { select: async (body, request) => {
                    const result = await app.inject({
                        method: 'POST', url: route,
                        headers: Object.fromEntries(new Headers(request.init?.headers)),
                        ...(request.init?.body ? { payload: JSON.stringify(body) } : {}),
                    });
                    const answer = result.json();
                    if (route === '/v1/team-invitations/accept') accepts.push(answer);
                    if (route === '/v1/auth/entry') entries.push(answer.reason ?? answer.state);
                    if (route === ACCOUNT_REFRESH_BOOTSTRAP_HTTP_PATH_V1) {
                        bootstrapStatuses.push(result.statusCode);
                        const record = homeBoundary.findByServerUrl(serverUrl);
                        if (record && result.statusCode === 200) record.token = answer.token;
                    }
                    return { body: answer, status: result.statusCode };
                } });
            }
            const returned = await renderScreen(<TeamSignInRoute />);
            await waitForTestId(returned, 'team-auth-entry-join');
            await returned.unmount();

            const reloaded = await renderScreen(<TeamSignInRoute />);
            await waitForTestId(reloaded, 'team-auth-entry-join');
            await reloaded.pressByTestIdAsync('team-auth-entry-join');

            await waitForHomeGovernance(() => {
                expect(accepts, reloaded.getTextContent()).toEqual([{ outcome: 'joined', teamId: team.id }]);
            });
            expect(await db.teamInvitation.findUnique({ where: { id: invitation.id }, select: { acceptedByAccountId: true } }))
                .toEqual({ acceptedByAccountId: joiner.id });
            expect(await db.teamMembership.count({ where: { teamId: team.id, accountId: joiner.id, status: 'active' } })).toBe(1);
            // The Account-bound reference stays, so reopening after a lost answer reads the current membership.
            expect(await db.repeatKey.count({ where: { key: reference } })).toBe(1);
            await waitForHomeGovernance(async () => {
                expect(bootstrapStatuses).toEqual([200]);
                const stored = await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId: home });
                expect(Boolean(stored?.refreshCredential)).toBe(true);
            });
            await waitForHomeGovernance(() => expect(upgradedVaultReadStarted).toBe(true));
            await act(async () => {});
            await act(async () => upgradedVaultRead.resolve());
            await waitForHomeGovernance(() => {
                expect(reloaded.findByTestId('team-auth-entry-admission-complete'),
                    `Entry results: ${entries.join(', ')}. Screen: ${reloaded.getTextContent()}`).not.toBeNull();
            });
            expect(entries).toEqual(['admission_required', 'admission_required']);
            if (replaceAccount) {
                await act(async () => { await TokenStorage.removeCredentialsForServerUrl(serverUrl, { serverId: home }); });
                await waitForHomeGovernance(() => {
                    // The signed-out Team entry has no held reference or joined confirmation.
                    expect(entries.length).toBeGreaterThan(2);
                    expect(reloaded.findByTestId('team-auth-entry-admission-complete')).toBeNull();
                    expect(reloaded.findByTestId('team-auth-entry-join')).toBeNull();
                });
                const successor = await db.account.create({ data: { encryptionMode: 'plain', firstName: 'Grace' } });
                const successorToken = await serverTestkit.createAccountTokenForTests(successor.id, {
                    kind: 'account', authority: 'present_user', signIn: 'new',
                });
                const successorVaultRead = createDeferred<void>();
                vault.mockImplementation(async (url, options) => {
                    if (url === serverUrl && options?.requireConfirmedAbsence) await successorVaultRead.promise;
                    return readCredentials(url, options);
                });
                try {
                    await act(async () => {
                        expect(await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId: home }, { token: successorToken })).toBe(true);
                    });
                    await waitForTestId(reloaded, 'team-sign-in-resolving');
                    expect(reloaded.findByTestId('team-auth-entry-admission-complete')).toBeNull();
                } finally {
                    await act(async () => successorVaultRead.resolve());
                }
                await waitForHomeGovernance(() => {
                    expect(entries.at(-1)).toBe('invitation_unavailable');
                    expect(reloaded.findByTestId('team-auth-entry-unavailable-secondary-action')).not.toBeNull();
                    expect(reloaded.findByTestId('team-auth-entry-admission-complete')).toBeNull();
                    expect(reloaded.findByTestId('team-auth-entry-join')).toBeNull();
                });
                expect(accepts).toHaveLength(1);
                await reloaded.unmount();
                return;
            }
            await reloaded.unmount();

            // Reopening the original link is a fresh read: the Home recognises the member.
            const member = await renderScreen(<TeamJoinScreen token={invitationToken} homeTarget={serverIdentityId} />);
            await waitForTestId(member, 'team-auth-entry-continue');
            expect(member.getTextContent()).toContain(t('teams.join.alreadyMemberTitle'));
            expect(accepts).toHaveLength(1);
            await member.unmount();
        } finally {
            upgradedVaultRead.resolve();
            vault.mockRestore();
            await app.close();
        }
    });
});

it.each([
    'cancel', 'confirm', 'renewed-at-question', 'renewed-at-registration', 'replaced-at-question', 'replaced-at-registration',
] as const)('reviews the saved sign-in before creating an invited Account (%s)', async (scenario) => {
    const identity = 'srv_invitation_peer_key';
    const origin = 'https://invitation-peer-key.test';
    const home = await homeBoundary.addHome({
        name: 'Acme', serverUrl: origin, serverIdentityId: identity, accountId: null,
        accountEncryptionMode: 'plain', teamsEnabled: true,
    });
    await setActiveServerId(home, { scope: 'device' });
    const features = createRootLayoutFeaturesResponse({ capabilities: {
        serverIdentity: { serverIdentityId: identity }, server: { canonicalServerUrl: origin }, auth: { keyChallenge: { v2: true } },
    } });
    tryWriteServerEnabledBitInPlace(features, 'teams', true);
    homeBoundary.answer(home, '/v1/features', { body: features });
    homeBoundary.answer(home, '/v1/auth/challenge', { body: createKeyChallengeIssueFixture(origin, identity) });
    const newCredentials = { token: tokenForSub('created-account') };
    let changeDuringRegistration = () => {};
    homeBoundary.answer(home, '/v1/auth', { select: () => {
        changeDuringRegistration();
        const record = homeBoundary.findByServerUrl(origin);
        if (!record) throw new Error('Expected the invitation Home');
        record.accountId = 'created-account';
        record.token = newCredentials.token;
        return { body: newCredentials };
    } });
    runtimeFetchMock.mockImplementation(async (input: string) => {
        const { pathname } = new URL(input);
        if (pathname === '/v1/team-invitations/preview') return Response.json(TeamInvitationPreviewResultV1Schema.parse({
            outcome: 'ok', preview: teamInvitationPreviewFixture({ home: { serverId: identity } }),
        }));
        if (pathname === '/v1/auth/entry') return Response.json(AuthEntryProjectionV1Schema.parse({
            v: 1, state: 'admission_required', scope: { kind: 'invitation' },
            home: { serverId: identity, displayName: 'Acme', storageMode: null },
            team: { teamId: 'team-1', name: 'Acme Team', logo: null },
            invitationEmailVerificationRequired: false,
            actions: [{ kind: 'authenticate', methodId: 'key_challenge', action: 'provision', mode: 'keyed',
                origin: 'home', presentation: { displayName: 'Device key' } }],
            autoRedirect: null,
        }));
        return new Response(null, { status: 404 });
    });

    const saved = {
        token: createAccountTokenForTests('already-signed-in', { currentAccount: true, signInId: 'invitation-test-sign-in' }),
        secret: Buffer.alloc(32, 7).toString('base64url'),
        refreshCredential: 'initial-refresh-credential',
    };
    const replaced = scenario.startsWith('replaced');
    const changed = replaced
        ? { token: tokenForSub('different-account'), secret: Buffer.alloc(32, 8).toString('base64url') }
        : { ...saved, token: createAccountTokenForTests('already-signed-in', {
            currentAccount: true, signInId: 'invitation-test-sign-in', expiresAtSeconds: 4_102_444_801,
        }), refreshCredential: 'renewed-refresh-credential' };
    expect(resolveAuthCredentialsScopeKey(changed) === resolveAuthCredentialsScopeKey(saved)).toBe(!replaced);
    const target = { serverId: identity };
    const snapshot = () => Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!)
        .filter(key => key.startsWith('auth_credentials__srv_'))
        .map(key => ({ key, value: localStorage.getItem(key)! }));
    const replay = (written: ReturnType<typeof snapshot>) => {
        for (const { key, value } of written) localStorage.setItem(key, value);
    };
    // Capture valid storage bytes for emulating a peer's writes before this window has heard about them.
    expect(await TokenStorage.setCredentialsForServerUrl(origin, target, changed)).toBe(true);
    const peerChange = snapshot();
    expect(await TokenStorage.setCredentialsForServerUrl(origin, target, saved)).toBe(true);
    const peerWrite = snapshot();
    expect(peerWrite.length).toBeGreaterThan(0);
    for (const { key } of peerWrite) localStorage.removeItem(key);
    const rendered = await renderScreen(<TeamJoinScreen token={TOKEN} {...boundTarget(identity)} />);
    await waitForTestId(rendered, 'team-auth-entry-action:key_challenge');

    // The other tab has saved its sign-in, and this tab has yet to receive the storage event.
    replay(peerWrite);
    if (scenario.endsWith('at-registration')) changeDuringRegistration = () => replay(peerChange);
    const decision = createDeferred<boolean>();
    const confirm = vi.spyOn(Modal, 'confirm').mockReturnValueOnce(decision.promise).mockResolvedValue(false);
    let disclosedRecovery = false;
    const show = vi.spyOn(Modal, 'show').mockImplementation(config => {
        if ('component' in config && config.component === SecretKeyBackupModal) {
            disclosedRecovery = config.props?.secret instanceof Uint8Array
                && config.props.secret.length === 32
                && Buffer.from(config.props.secret).toString('base64url') !== changed.secret;
            queueMicrotask(() => { void config.props?.onSaved(); });
        }
        return 'recovery-modal';
    });
    try {
        act(() => { rendered.pressByTestId('team-auth-entry-action:key_challenge'); });
        await waitForHomeGovernance(() => expect(confirm).toHaveBeenCalledWith(
            t('settingsAccount.accountKeyReplacement.title'), expect.any(String), expect.any(Object),
        ));
        expect(homeBoundary.requestsFor('/v1/auth')).toHaveLength(0);
        if (scenario.endsWith('at-question')) replay(peerChange);
        await act(async () => { decision.resolve(scenario !== 'cancel'); });
        if (scenario === 'replaced-at-registration') {
            await waitForHomeGovernance(() => expect(disclosedRecovery).toBe(true));
            expect(homeBoundary.requestsFor('/v1/auth')).toHaveLength(1);
            expect(confirm).toHaveBeenCalledOnce();
            const stored = await TokenStorage.getCredentialsForServerUrl(origin, target);
            expect(stored?.token === changed.token && 'secret' in stored && stored.secret === changed.secret).toBe(true);
        } else if (scenario !== 'cancel' && scenario !== 'replaced-at-question') {
            await waitForTestId(rendered, 'team-auth-entry-admission-complete-action');
            expect(homeBoundary.requestsFor('/v1/auth')).toHaveLength(1);
            expect(confirm).toHaveBeenCalledOnce();
        } else {
            if (scenario === 'replaced-at-question') {
                await waitForHomeGovernance(() => expect(confirm).toHaveBeenCalledTimes(2));
            }
            await waitForHomeGovernance(() => {
                const action = rendered.findByTestId('home-auth-key_challenge-provision-keyed');
                expect(action).not.toBeNull();
                expect(action?.props.accessibilityState?.busy).not.toBe(true);
            });
            expect(homeBoundary.requestsFor('/v1/auth')).toHaveLength(0);
            const stored = await TokenStorage.getCredentialsForServerUrl(origin, target);
            const kept = scenario === 'cancel' ? saved : changed;
            expect(stored?.token === kept.token && 'secret' in stored && stored.secret === kept.secret).toBe(true);
        }
        expect(runtimeFetchMock.mock.calls.some(([url]) => new URL(String(url)).pathname === '/v1/team-invitations/accept')).toBe(false);
    } finally {
        decision.resolve(false);
        confirm.mockRestore();
        show.mockRestore();
    }
});
