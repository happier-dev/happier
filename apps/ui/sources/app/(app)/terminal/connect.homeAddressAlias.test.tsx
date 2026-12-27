import { InjectedAuthProvider } from '@/auth/context/AuthContext';
// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react-test-renderer';
import { MMKV } from 'react-native-mmkv';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildTerminalConnectLinks } from '@happier-dev/cli-common/links';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { installLocalStorageMock, installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { initializeAuthRouteRuntimeForTests } from '@/dev/testkit/harness/authRouteRuntimeHarness';
import { restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { publishAppliedActiveServerRuntimeAvailability } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { readPresentationNotice, retirePresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { t } from '@/text';
import { readStorageScopeFromEnv, scopedStorageId } from '@/utils/system/storageScope';

installTokenStorageWebPlatformMocks();
vi.mock('socket.io-client', async importOriginal => (await import('@/dev/testkit/harness/serverAccountConnectionHarness'))
    .createSocketIoClientBoundary(importOriginal));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Expo Router is the navigation boundary: it writes the browser address and renders the matching route.
const navigation = vi.hoisted(() => ({ listeners: new Set<() => void>(), log: [] as string[] }));
const confirmSpy = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => true));
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    const go = (href: unknown) => {
        navigation.log.push(String(href));
        window.history.replaceState(null, '', String(href));
        for (const listener of navigation.listeners) listener();
    };
    return createExpoRouterMock({
        pathname: () => window.location.pathname,
        params: () => Object.fromEntries(new URLSearchParams(window.location.search)),
        segments: () => window.location.pathname.split('/').filter(Boolean),
        router: { replace: go, push: go },
    }).module;
});
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/text/i18n', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/text/i18n')>(),
    ...(await import('@/dev/testkit/mocks/text')).createTextModuleMock(), setPreferredLanguageFromSettings: vi.fn(),
}));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ spies: { confirm: confirmSpy } }).module);

await initializeAuthRouteRuntimeForTests();
const { default: TerminalConnectScreen } = await import('./connect');
const { WebServerOverrideGate } = await import('@/components/navigation/root/RootLayoutRedirectGate');
const { AuthProvider, useAuth } = await import('@/auth/context/AuthContext');
const { useActiveServerSnapshot } = await import('@/hooks/server/useActiveServerSnapshot');
const { useActiveServerAccountScope } = await import('@/sync/domains/state/storage');
const { resolveTerminalConnectPostAuthResume } = await import('@/auth/terminal/terminalConnectContinuation');
const { clearPendingTerminalConnect, getPendingTerminalConnect } = await import('@/sync/domains/pending/pendingTerminalConnect');
const profiles = await import('@/sync/domains/server/serverProfiles');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const { resolveBootCredentials } = await import('@/boot/resolveBootCredentials');
const { bootstrapTerminalConnectWebHash, readTerminalConnectWebBootstrapHash } = await import('@/utils/path/terminalConnectWebBootstrap');
const { router } = await import('expo-router');
const { Modal } = await import('@/modal');

const TRUSTED = 'http://app-home.localhost:3026';
const LINK = 'http://127.0.0.1:3029';
const OWN = 'srv_own_home';
const OTHER = 'srv_other_home';
const credentials = { token: createAccountTokenForTests('account-a') };
const otherCredentials = { token: createAccountTokenForTests('account-b') };

type Sent = Readonly<{ origin: string; path: string; bearer: string | null }>;
let sent: Sent[] = [];
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
let restoreBrowser: (() => void)[] = [];

/** The two addresses answer like one Home server process would; `identities` is what each claims on `/v1/features`. */
async function startApp(
    identities: Readonly<Record<string, string>>,
    approveResponse = () => Response.json({ success: true }),
    declineResponse = () => Response.json({ declined: true }),
    /** A first visit: this device hasn't learned the Home's identity, and the Home names this address as its own. */
    firstVisitAnnouncing?: string,
) {
    connection = await restoreServerAccountForTest({
        serverUrl: TRUSTED,
        credentials,
        additionalRequestOrigins: [LINK],
        prepareHome: async home => { if (!firstVisitAnnouncing) await profiles.setServerProfileIdentityForUrl(home.serverUrl, OWN); },
        request: async (input, init) => {
            const url = new URL(String(input));
            const bearer = new Headers(init?.headers as HeadersInit | undefined).get('authorization');
            sent.push({ origin: url.origin, path: url.pathname, bearer });
            if (url.pathname === '/v1/features') return Response.json(createRootLayoutFeaturesResponse({
                features: { encryption: { plaintextStorage: { enabled: true } } } as never,
                capabilities: { serverIdentity: { serverIdentityId: identities[url.origin]! },
                    ...(firstVisitAnnouncing ? { server: { canonicalServerUrl: firstVisitAnnouncing } } : {}) },
            }));
            if (url.pathname === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (url.pathname === '/v1/auth/request/status') return Response.json({ status: 'pending', supportsV2: true });
            if (url.pathname === '/v1/auth/request/decline') return declineResponse();
            if (url.pathname === '/v1/auth/response') return approveResponse();
            return null;
        },
    });
}

/** The link the computer prints: the CLI's own builder, for a loopback Home that publishes no descriptor. */
// Valid X25519 keys: the approval really seals its answer to them. Each printed link carries its own.
const FIRST_KEY = `CQ${'A'.repeat(41)}`;
const SECOND_KEY = 'LRcmrLlhkst-5yBND-OErGrqvnimUeCs3CMR64LdpCY';
function printedLink(serverUrl: string, serverIdentityId: string, publicKeyB64Url = FIRST_KEY): string {
    const now = Date.now();
    return new URL(buildTerminalConnectLinks({
        webappUrl: window.location.origin, serverUrl, serverIdentityId, supportsTokenOnly: true,
        publicKeyB64Url,
        machineName: 'werkbank (Linux)',
        pairing: { secretB64Url: `${'AQEB'.repeat(10)}AQE`, createdAtMs: now, expiresAtMs: now + 600_000 },
    }).webUrl).href;
}

let signIn: ReturnType<typeof useAuth>['loginWithCredentials'] | undefined;
/** `/` asks the same owner the Home route asks before it reveals Home. */
function HomeEntry() {
    const auth = useAuth();
    useActiveServerAccountScope(useActiveServerSnapshot().serverId);
    const resume = auth.isAuthenticated ? resolveTerminalConnectPostAuthResume() : null;
    const href = resume?.kind === 'ready' ? resume.href : null;
    React.useEffect(() => { if (href) router.replace(href); }, [href]);
    return React.createElement('View', { testID: auth.isAuthenticated ? 'home' : 'signed-out' });
}
function Routes() {
    signIn = useAuth().loginWithCredentials;
    const [, rerender] = React.useReducer((value: number) => value + 1, 0);
    React.useEffect(() => { navigation.listeners.add(rerender); return () => { navigation.listeners.delete(rerender); }; }, []);
    return window.location.pathname === '/terminal/connect' ? <TerminalConnectScreen /> : <HomeEntry />;
}
/** A page load: the link's hash is taken off the address, and the start-up decides which Home and sign-in the App opens with. */
async function openApp(href: string) {
    window.history.replaceState(null, '', new URL(href, window.location.href).href);
    bootstrapTerminalConnectWebHash({ url: new URL(window.location.href), sessionStorage: window.sessionStorage, history: window.history });
    const saved = await resolveBootCredentials('web');
    return await renderScreen(<AuthProvider initialCredentials={saved}><WebServerOverrideGate><Routes /></WebServerOverrideGate></AuthProvider>);
}
async function saveOtherHome({ signedIn }: Readonly<{ signedIn: boolean }>) {
    const { upsertServerProfileOnly } = await import('@/sync/domains/server/serverRuntime');
    const other = await upsertServerProfileOnly({ serverUrl: LINK, name: 'Other Home' });
    await profiles.setServerProfileIdentityForUrl(other.serverUrl, OTHER);
    if (signedIn) await TokenStorage.setCredentialsForServerUrl(other.serverUrl, { serverId: OTHER }, otherCredentials);
}
const signOutHere = () => TokenStorage.removeCredentialsForServerUrl(TRUSTED, { serverId: OWN });
const settle = async () => { for (let i = 0; i < 12; i += 1) await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)); }); };

/** What the person and the app hold, so a failure names the step rather than a timeout. */
function state(screen: Awaited<ReturnType<typeof openApp>>) {
    const storage = new MMKV({ id: scopedStorageId('pending-terminal-connect', readStorageScopeFromEnv()) });
    const raw = storage.getString('record:pre-auth:v1');
    const active = profiles.getActiveServerSnapshot();
    return {
        path: `${window.location.pathname}${window.location.search}`,
        shown: ['home', 'signed-out', 'terminal-connect-approve', 'terminal-connect-surface-title'].filter(id => screen.findByTestId(id)),
        title: screen.findByTestId('terminal-connect-surface-title')?.props.children,
        active: active.serverUrl, activeIdentity: profiles.getServerProfileById(active.serverId)?.serverIdentityId,
        heldFor: raw ? JSON.parse(raw).record?.serverUrl : null,
        readable: getPendingTerminalConnect()?.serverUrl ?? null,
        questions: confirmSpy.mock.calls.length, navigations: navigation.log,
        sent: sent.filter(request => request.path.startsWith('/v1/auth/') || request.origin === LINK).map(request => `${request.bearer ? 'bearer ' : ''}${request.origin}${request.path}`),
    };
}
const approvals = () => sent.filter(request => request.path === '/v1/auth/response');
const bearerTo = (origin: string, token: string) => sent.filter(request => request.origin === origin && request.bearer?.includes(token));

describe('a computer link that carries another address', () => {
    beforeEach(() => {
        sent = [];
        navigation.log.length = 0;
        confirmSpy.mockReset();
        confirmSpy.mockResolvedValue(true);
        const locks = installWebLockManagerMock();
        const storage = installLocalStorageMock();
        restoreBrowser = [storage.restore, locks.restore];
        profiles.resetServerProfilesRuntimeForTests({ preserveGenerations: true });
        window.sessionStorage.clear();
        // Each case starts on a plain page, as a person opening the link would.
        window.history.replaceState(null, '', '/');
    });
    afterEach(async () => {
        await standardCleanup();
        clearPendingTerminalConnect();
        retirePresentationNotice('terminal-connect-team-access');
        // The credential owner outlives the browser storage of one case.
        await TokenStorage.removeCredentialsForServerUrl(LINK, { serverId: OTHER });
        await connection?.dispose();
        connection = undefined;
        for (const restore of restoreBrowser) restore();
        vi.mocked(Modal.alertAsync).mockClear();
    });

    /** The person presses Approve whenever the app offers it, as they would. */
    async function approveWhileOffered(screen: Awaited<ReturnType<typeof openApp>>) {
        const previousApprovals = approvals().length;
        for (let press = 0; press < 2 && approvals().length === previousApprovals && screen.findByTestId('terminal-connect-approve'); press += 1) {
            await screen.pressByTestIdAsync('terminal-connect-approve');
            await settle();
        }
    }

    it('control: approves a link that carries the address the app already uses', async () => {
        await startApp({ [TRUSTED]: OWN, [LINK]: OWN });
        const screen = await openApp(printedLink(TRUSTED, OWN));
        await settle();
        await approveWhileOffered(screen);
        expect(approvals(), JSON.stringify(state(screen))).toEqual([expect.objectContaining({ origin: TRUSTED })]);
        expect(confirmSpy).not.toHaveBeenCalled();
        await screen.unmount();
    });

    it.each([
        ['tells the Home', () => Response.json({ declined: true }), 'terminal.connectDeclinedBody'],
        ['admits that a Home which can\'t be told keeps the link open', () => Response.json({}, { status: 404 }), 'terminal.connectDeclinedLinkOpen'],
        ['says so when the computer was connected before', () => Response.json({ error: 'already_completed' }, { status: 409 }), 'terminal.linkUsed'],
    ] as const)('on Don\'t connect, %s', async (_case, declineResponse, shown) => {
        await startApp({ [TRUSTED]: OWN, [LINK]: OWN }, undefined, declineResponse);
        const screen = await openApp(printedLink(TRUSTED, OWN));
        await settle();
        expect(screen.getTextContent()).toContain(t('terminal.connectNamedMachine', { machineName: 'werkbank (Linux)' }));
        await screen.pressByTestIdAsync('terminal-connect-reject');
        await settle();
        expect(screen.getTextContent()).toContain(t(shown));
        // The link itself is the permission to decline it; no sign-in travels with the answer.
        expect(sent.filter(request => request.path === '/v1/auth/request/decline')).toEqual([{ origin: TRUSTED, path: '/v1/auth/request/decline', bearer: null }]);
        expect(approvals()).toEqual([]);
        // The next link in the same tab changes only what stands after the '#'.
        window.location.hash = new URL(printedLink(TRUSTED, OWN, SECOND_KEY)).hash;
        await settle();
        expect(screen.getTextContent()).not.toContain(t(shown));
        expect(screen.findByTestId('terminal-connect-approve'), JSON.stringify(state(screen))).toBeTruthy();
        await screen.unmount();
    });

    it('publishes the restricted Team approval notice when the Machine wait scope is unavailable', async () => {
        await startApp({ [TRUSTED]: OWN, [LINK]: OWN }, () => Response.json({
            success: true,
            unattendedTeamAccess: 'authentication_evidence_unavailable',
            machineId: 'approved-b',
        }));
        const screen = await openApp(printedLink(TRUSTED, OWN));
        await vi.waitFor(() => {
            const approve = screen.findByTestId('terminal-connect-approve');
            expect(approve).not.toBeNull();
            expect(approve?.props.disabled).toBeFalsy();
        });
        await act(async () => { publishAppliedActiveServerRuntimeAvailability(false); });
        expect(getActiveServerAccountScope()).toBeNull();

        await screen.pressByTestIdAsync('terminal-connect-approve');

        await vi.waitFor(() => expect(screen.findByTestId('home')).not.toBeNull());
        expect(approvals()).toEqual([expect.objectContaining({ origin: TRUSTED })]);
        expect(readPresentationNotice()).toMatchObject({
            key: 'terminal-connect-team-access',
            severity: 'warning',
            message: t('terminal.connectedStep.restrictedTeamAccessUnavailable'),
        });
        await screen.unmount();
    });

    it('shows the present-person refusal after Ready without offering a fresh scan or transport retry', async () => {
        await startApp({ [TRUSTED]: OWN, [LINK]: OWN }, () => Response.json(
            { error: 'present_user_required' }, { status: 403 },
        ));
        const screen = await openApp(printedLink(TRUSTED, OWN));
        await vi.waitFor(() => {
            const approve = screen.findByTestId('terminal-connect-approve');
            expect(approve).not.toBeNull();
            expect(approve?.props.disabled).toBeFalsy();
        });

        await screen.pressByTestIdAsync('terminal-connect-approve');

        await vi.waitFor(() => expect(screen.findByTestId('terminal-connect-go-home')).not.toBeNull());
        expect(screen.getTextContent()).toContain(t('connect.approveFromDeviceTitle'));
        expect(approvals()).toHaveLength(1);
        expect(screen.findByTestId('terminal-connect-next')).toBeNull();
        await screen.unmount();
    });

    // The link's address is the signed-in Home's: the approval finishes there, through the address the app trusts.
    it.each(['in the running app', 'after a page load'] as const)('finishes the approval of the own Home\'s other address (%s)', async entry => {
        await startApp({ [TRUSTED]: OWN, [LINK]: OWN });
        let screen = await openApp(printedLink(LINK, OWN));
        await settle();
        if (entry === 'after a page load') {
            await screen.pressByTestIdAsync('terminal-connect-approve');
            await settle();
            // The router keeps its own address, without the link.
            const href = window.location.pathname;
            await screen.unmount();
            screen = await openApp(href);
            await settle();
        }
        await approveWhileOffered(screen);
        expect(approvals(), JSON.stringify(state(screen))).toEqual([expect.objectContaining({ origin: TRUSTED })]);
        // The link's address only claims this identity, so it may receive nothing of the person's.
        expect(bearerTo(LINK, credentials.token)).toEqual([]);
        await screen.unmount();
    });

    // Part 2: it is not another Home, so nothing is asked and the link's address is not contacted.
    it('does not ask to switch to another address of the signed-in Home, and leaves that address alone', async () => {
        await startApp({ [TRUSTED]: OWN, [LINK]: OWN });
        const screen = await openApp(printedLink(LINK, OWN));
        await settle();
        await approveWhileOffered(screen);
        expect(confirmSpy, JSON.stringify(state(screen))).not.toHaveBeenCalled();
        expect(sent.filter(request => request.origin === LINK)).toEqual([]);
        await screen.unmount();
    });

    it('keeps the mounted approval ready after the same authenticated credential is republished', async () => {
        await startApp({ [TRUSTED]: OWN, [LINK]: OWN });
        window.history.replaceState(null, '', printedLink(TRUSTED, OWN));
        const renderRoute = (current: typeof credentials) => (
            <InjectedAuthProvider credentials={current}><TerminalConnectScreen /></InjectedAuthProvider>
        );
        const screen = await renderScreen(renderRoute(credentials));
        await vi.waitFor(() => {
            const approval = screen.findByTestId('terminal-connect-approve');
            expect(approval).not.toBeNull();
            expect(approval?.props.disabled).toBeFalsy();
        });
        const statusReads = () => sent.filter(request => request.path === '/v1/auth/request/status');
        expect(statusReads()).toHaveLength(1);
        expect(approvals()).toHaveLength(0);
        await screen.update(renderRoute({ ...credentials }));
        await settle();
        expect(screen.findByTestId('terminal-connect-approve')).not.toBeNull();
        expect(screen.findByTestId('terminal-connect-approve')?.props.disabled).toBeFalsy();
        expect(statusReads()).toHaveLength(1);
        expect(approvals()).toHaveLength(0);
        await screen.unmount();
    });

    it('approves a second link for the own Home\'s other address after the first one', async () => {
        await startApp({ [TRUSTED]: OWN, [LINK]: OWN });
        let screen = await openApp(printedLink(LINK, OWN));
        await settle();
        await approveWhileOffered(screen);
        await screen.unmount();
        screen = await openApp(printedLink(LINK, OWN, SECOND_KEY));
        await settle();
        await approveWhileOffered(screen);
        expect(approvals().map(request => request.origin), JSON.stringify(state(screen))).toEqual([TRUSTED, TRUSTED]);
        expect(confirmSpy).not.toHaveBeenCalled();
        expect(sent.filter(request => request.origin === LINK)).toEqual([]);
        await screen.unmount();
    });

    it.each(['signed in', 'signed out'] as const)('leaves the saved Home unchanged when an unknown address reports a different identity (%s)', async entry => {
        await startApp({ [TRUSTED]: OWN, [LINK]: OTHER });
        const savedHomes = profiles.listServerProfiles().map(home => home.id);
        if (entry === 'signed out') await signOutHere();
        const screen = await openApp(printedLink(LINK, 'srv_unrecognized_home'));
        await settle();
        expect(sent.some(request => request.origin === LINK && request.path === '/v1/features')).toBe(true);
        expect(profiles.listServerProfiles().map(home => home.id)).toEqual(savedHomes);
        expect(profiles.getActiveServerSnapshot().serverUrl).toBe(TRUSTED);
        expect(screen.findByTestId('terminal-connect-approve')).toBeNull();
        expect(screen.findByTestId('terminal-connect-sign-in')).toBeNull();
        expect(approvals()).toEqual([]);
        expect(sent.filter(request => request.path === '/v1/auth/request/status')).toEqual([]);
        await screen.unmount();
    });

    it('sends nothing of the person\'s to an address that does not carry the identity the link claims', async () => {
        await startApp({ [TRUSTED]: OWN, [LINK]: OTHER });
        const screen = await openApp(printedLink(LINK, OWN));
        await settle();
        await approveWhileOffered(screen);
        expect(approvals().map(request => request.origin), JSON.stringify(state(screen))).toEqual([TRUSTED]);
        expect(sent.filter(request => request.origin === LINK)).toEqual([]);
        expect(window.location.pathname).toBe('/');
        await screen.unmount();
    });

    it.each([
        ['already signed in there', 'in the running app'], ['already signed in there', 'after a page load'],
        ['signed out there', 'in the running app'], ['signed out there', 'after a page load'],
    ] as const)('carries the approval to another Home (%s, %s)', async (account, entry) => {
        const signedInThere = account === 'already signed in there';
        await startApp({ [TRUSTED]: OWN, [LINK]: OTHER });
        if (signedInThere) {
            await saveOtherHome({ signedIn: true });
        }
        let screen = await openApp(printedLink(LINK, OTHER));
        await settle();
        if (entry === 'after a page load') {
            // The router keeps its own address, without the link.
            const href = window.location.pathname;
            await screen.unmount();
            screen = await openApp(href);
            await settle();
        }
        // Only the one question stands between the link and that Home: nothing has switched to it yet.
        expect(profiles.getActiveServerSnapshot().serverUrl, JSON.stringify(state(screen))).toBe(TRUSTED);
        expect(approvals()).toEqual([]);
        expect(screen.getTextContent()).toContain(LINK);
        await approveWhileOffered(screen);
        if (!signedInThere) {
            await screen.pressByTestIdAsync('terminal-connect-sign-in');
            await settle();
            await act(async () => { await signIn!(otherCredentials); });
            await vi.waitFor(() => expect(screen.findByTestId('terminal-connect-approve')).not.toBeNull());
            await settle();
            await approveWhileOffered(screen);
        }
        expect(approvals(), JSON.stringify(state(screen))).toEqual([expect.objectContaining({ origin: LINK })]);
        expect(profiles.getActiveServerSnapshot().serverUrl).toBe(LINK);
        expect(confirmSpy).not.toHaveBeenCalled();
        expect(bearerTo(LINK, credentials.token)).toEqual([]);
        await screen.unmount();
    });

    it.each([true, false])('leaves the person at their own Home when they refuse a link to another one (signed in there: %s)', async signedInThere => {
        await startApp({ [TRUSTED]: OWN, [LINK]: OTHER });
        if (signedInThere) {
            await saveOtherHome({ signedIn: true });
        }
        const screen = await openApp(printedLink(LINK, OTHER));
        await settle();
        await screen.pressByTestIdAsync('terminal-connect-reject');
        await settle();
        // The answered link is not asked again in this tab.
        expect(readTerminalConnectWebBootstrapHash(window.sessionStorage)).toBeNull();
        await screen.pressByTestIdAsync('terminal-connect-go-home');
        await settle();
        expect(profiles.getActiveServerSnapshot().serverUrl, JSON.stringify(state(screen))).toBe(TRUSTED);
        expect(screen.findByTestId('home')).not.toBeNull();
        expect(approvals()).toEqual([]);
        expect(confirmSpy).not.toHaveBeenCalled();
        expect(bearerTo(LINK, credentials.token)).toEqual([]);
        await screen.unmount();
    });

    it('stays at the own Home on a link to a saved Home it is signed out of, until the person answers', async () => {
        await startApp({ [TRUSTED]: OWN, [LINK]: OTHER });
        await saveOtherHome({ signedIn: false });
        const screen = await openApp(printedLink(LINK, OTHER));
        await settle();
        expect(profiles.getActiveServerSnapshot().serverUrl, JSON.stringify(state(screen))).toBe(TRUSTED);
        await screen.pressByTestIdAsync('terminal-connect-reject');
        await settle();
        // The answered link is not asked again in this tab.
        expect(readTerminalConnectWebBootstrapHash(window.sessionStorage)).toBeNull();
        await screen.pressByTestIdAsync('terminal-connect-go-home');
        await settle();
        expect(profiles.getActiveServerSnapshot().serverUrl, JSON.stringify(state(screen))).toBe(TRUSTED);
        expect(screen.findByTestId('home')).not.toBeNull();
        await screen.unmount();
    });

    it('opens the link\'s Home for somebody signed in only there once they press', async () => {
        await startApp({ [TRUSTED]: OWN, [LINK]: OTHER });
        await saveOtherHome({ signedIn: true });
        await signOutHere();
        const screen = await openApp(printedLink(LINK, OTHER));
        await settle();
        expect(profiles.getActiveServerSnapshot().serverUrl, JSON.stringify(state(screen))).toBe(TRUSTED);
        await screen.pressByTestIdAsync('terminal-connect-sign-in');
        await vi.waitFor(() => expect(screen.findByTestId('terminal-connect-approve'), JSON.stringify(state(screen))).not.toBeNull());
        await settle();
        expect(profiles.getActiveServerSnapshot().serverUrl).toBe(LINK);
        await approveWhileOffered(screen);
        expect(approvals(), JSON.stringify(state(screen))).toEqual([expect.objectContaining({ origin: LINK })]);
        await screen.unmount();
    });

    it.each([true, false])('asks somebody signed out everywhere to sign in at the link\'s Home (saved here: %s)', async saved => {
        await startApp({ [TRUSTED]: OWN, [LINK]: OTHER });
        if (saved) await saveOtherHome({ signedIn: false });
        await signOutHere();
        const savedHomes = profiles.listServerProfiles().map(home => home.id);
        let screen = await openApp(printedLink(LINK, OTHER));
        for (const visit of ['opened', 'reloaded']) {
            await settle();
            expect(screen.findByTestId('terminal-connect-sign-in'), `${visit} ${JSON.stringify(state(screen))}`).not.toBeNull();
            expect(screen.findByTestId('terminal-connect-approve')).toBeNull();
            expect(screen.getTextContent()).toContain(LINK);
            // Nothing is answered yet: leaving now signs in at the own Home, not at the link sender's.
            expect(profiles.getActiveServerSnapshot().serverUrl, visit).toBe(TRUSTED);
            expect(profiles.listServerProfiles().map(home => home.id)).toEqual(savedHomes);
            if (visit === 'reloaded') break;
            const href = window.location.pathname;
            await screen.unmount();
            screen = await openApp(href);
        }
        await screen.pressByTestIdAsync('terminal-connect-sign-in');
        await settle();
        expect(profiles.getActiveServerSnapshot().serverUrl, JSON.stringify(state(screen))).toBe(LINK);
        await act(async () => { await signIn!(otherCredentials); });
        await vi.waitFor(() => expect(screen.findByTestId('terminal-connect-approve'), JSON.stringify(state(screen))).not.toBeNull());
        await settle();
        await approveWhileOffered(screen);
        expect(approvals(), JSON.stringify(state(screen))).toEqual([expect.objectContaining({ origin: LINK })]);
        await screen.unmount();
    });

    it('never adds an entry for the Home in use when that Home names another address as its own', async () => {
        await startApp({ [TRUSTED]: OWN }, undefined, undefined, 'http://happier-main-live.localhost:19500');
        await settle();
        // A fresh browser: signed out, and the App knows its own Home by address only.
        await signOutHere();
        await profiles.removeServerProfile(profiles.resolveUniqueServerProfileByUrl(TRUSTED)!.id);
        const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
        const own = await upsertAndActivateServer({ serverUrl: TRUSTED, source: 'stack-env', scope: 'device' });
        const entries = () => profiles.listServerProfiles().map(home => home.id);
        const before = entries();
        expect(profiles.getServerProfileById(own.id)?.serverIdentityId).toBeFalsy();

        let screen = await openApp(printedLink(TRUSTED, OWN));
        await vi.waitFor(() => expect(screen.findByTestId('terminal-connect-sign-in'), JSON.stringify(state(screen))).not.toBeNull());
        expect(entries()).toEqual(before);
        await screen.pressByTestIdAsync('terminal-connect-reject');
        await settle();
        expect(entries()).toEqual(before);
        await screen.unmount();

        screen = await openApp(printedLink(TRUSTED, OWN, SECOND_KEY));
        await vi.waitFor(() => expect(screen.findByTestId('terminal-connect-sign-in'), JSON.stringify(state(screen))).not.toBeNull());
        await screen.pressByTestIdAsync('terminal-connect-sign-in');
        await settle();
        expect(entries()).toEqual(before);
        expect(profiles.getServerProfileById(profiles.getActiveServerSnapshot().serverId)?.id).toBe(own.id);
        expect(confirmSpy).not.toHaveBeenCalled();
        // The address the Home names was never reached, so everything stays at the one that answers.
        expect(new Set(sent.map(request => request.origin))).toEqual(new Set([TRUSTED]));
        await screen.unmount();
    });

    it('approves a second link for another Home after the first approval carried there', async () => {
        await startApp({ [TRUSTED]: OWN, [LINK]: OTHER });
        await saveOtherHome({ signedIn: true });
        let screen = await openApp(printedLink(LINK, OTHER));
        await settle();
        await approveWhileOffered(screen);
        const questionsForFirst = confirmSpy.mock.calls.length;
        await screen.unmount();
        // The next link opens the app as it was left: the device's credential owner restores whichever Home is active.
        screen = await openApp(printedLink(LINK, OTHER, SECOND_KEY));
        await settle();
        await approveWhileOffered(screen);
        expect(approvals().map(request => request.origin), JSON.stringify(state(screen))).toEqual([LINK, LINK]);
        expect(confirmSpy.mock.calls.length).toBe(questionsForFirst);
        expect(bearerTo(LINK, credentials.token)).toEqual([]);
        await screen.unmount();
    });
});
