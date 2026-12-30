import React from 'react';
import { act } from 'react-test-renderer';
import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';

import { flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { createPlainArtifactHomeFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createPromptLibraryCatalogBoundary } from '@/dev/testkit/harness/promptLibraryCatalogBoundary';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { WelcomeRoute } from '@/components/onboarding/preAuth/WelcomeHost';
import { HomeHub } from '@/components/hub/HomeHub';
import { DestinationInstanceHost } from '@/components/appShell/workspace/DestinationInstanceHost';
import { MainAppTabStateProvider } from '@/components/navigation/mobile/chrome/MainAppTabStateProvider';
import { beginHomeArrival, cancelHomeArrival, finishHomeArrival, readHomeArrival } from '@/components/hub/homeArrival';
import { clearPendingSetupIntent, getPendingSetupIntent, setPendingSetupIntent } from '@/sync/domains/pending/pendingSetupIntent';
import { adoptHomeProfile } from '@/sync/domains/server/serverProfiles';
import { storage } from '@/sync/domains/state/storage';
import { captureActiveServerRuntimeTarget, getActiveServerSnapshot, publishActiveServerRuntimeOrigin, setActiveServer } from '@/sync/domains/server/serverRuntime';
import { prepareSessionDraftPersistenceStorage } from '@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage';
import { resetSessionDraftRepositoryForTests } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { resolveWizardAuthReturnToRoute } from '@/components/onboarding/state/wizardResume';
import { finishLaunchCurtain, resetLaunchCurtainForTests, useLaunchCurtainState, useLaunchDestinationBodyMounted } from '@/boot/launchCurtain';
import { Home } from './index';

// Expo is the navigation boundary: a retained root owns local params while
// global params can belong to a different machine/person/session destination.
const route = vi.hoisted(() => ({
    local: {} as Record<string, string>, global: {} as Record<string, string>,
    replace: vi.fn(),
}));
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    const boundary = createExpoRouterMock({ params: () => route.local, router: { replace: route.replace } });
    return { ...boundary.module, useGlobalSearchParams: () => route.global };
});
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

let home: Awaited<ReturnType<typeof createPlainArtifactHomeFixture>> | undefined;
const homeOrigin = 'https://root-route-params.test';
const savedAlias = 'https://saved-home-alias.test';
let browser: Awaited<ReturnType<typeof installBrowserRuntimeForTests>> | undefined;

async function openBrowser(url: string) {
    browser = await installBrowserRuntimeForTests({ url });
    return browser;
}

afterEach(async () => {
    try {
        standardCleanup();
        finishHomeArrival();
        cancelHomeArrival();
        clearPendingSetupIntent();
        await home?.dispose();
    } finally {
        home = undefined;
        resetSessionDraftRepositoryForTests();
        route.local = {}; route.global = {}; route.replace.mockReset();
        browser?.restore();
        browser = undefined;
    }
});

// The retained workspace reads this fact (WorkspaceProvider) to let the launch curtain go on Home's address.
const launchBody = { mounted: false };
function LaunchBodyProbe() {
    launchBody.mounted = useLaunchDestinationBodyMounted();
    // The curtain itself reads its state from the first frame.
    useLaunchCurtainState();
    return null;
}

/** The page starts under the launch curtain, as the HTML shell opens it. */
function raiseLaunchCurtain() {
    resetLaunchCurtainForTests();
    document.documentElement.classList.add('launch-planet');
}

async function renderRoot(handleMcpRequest?: (url: URL, init?: RequestInit) => Response, prepareHome?: () => Promise<void>, body: React.ReactNode = <Home />, signedOut = false) {
    const catalog = createPromptLibraryCatalogBoundary();
    const handleHomeRequest = async (url: URL, init?: RequestInit) => {
        if (handleMcpRequest && url.pathname === '/oauth/mcp/authorize') return handleMcpRequest(url, init);
        const path = `${url.pathname}${url.search}`;
        if (path === '/v1/kv/bulk' && init?.method === 'POST') return Response.json({ values: [] });
        return catalog.handle(path, init);
    };
    home = await createPlainArtifactHomeFixture(homeOrigin, {
        currentAccount: true,
        handleRequest: (path, init) => handleHomeRequest(new URL(path, homeOrigin), init),
        handleExternalRequest: async (url, init) => {
            const target = new URL(url);
            if (target.origin === savedAlias || target.pathname === '/oauth/mcp/authorize') return handleHomeRequest(target, init);
            return null;
        },
    });
    clearPendingSetupIntent();
    await prepareHome?.();
    await prepareSessionDraftPersistenceStorage();
    const credentials = await TokenStorage.getCredentialsForServerUrl(homeOrigin);
    if (!credentials) throw new Error('Expected fixture Home credentials');
    return renderScreen(<InjectedAuthProvider credentials={signedOut ? null : credentials}>
        <MainAppTabStateProvider>{body}<LaunchBodyProbe /></MainAppTabStateProvider>
    </InjectedAuthProvider>);
}

const resumedConsent = {
    consentToken: 'consent-fixture',
    clientName: 'Fixture assistant',
    nameOrigin: 'app',
    returnsTo: { host: '127.0.0.1:48231', loopback: true },
    resource: `${homeOrigin}/mcp`,
    expiresAt: '2035-02-01T10:00:00.000Z',
    tokenLifetimeDays: 30,
};

// First in this file: no earlier case has drawn a launch body yet.
it('lets the launch curtain go once consent stands where Home would', async () => {
    const authorize = `${homeOrigin}/oauth/mcp/authorize?response_type=code`;
    await openBrowser(`${homeOrigin}/?returnTo=${encodeURIComponent(authorize)}`);
    raiseLaunchCurtain();
    const screen = await renderRoot(() => Response.json(resumedConsent));
    await vi.waitFor(() => expect(screen.findByTestId('mcp-oauth-consent-connect')).not.toBeNull());
    expect(launchBody.mounted).toBe(true);
});

it.each([homeOrigin, savedAlias])('opens consent and sends the decision to the authorizing Home at %s', async origin => {
    const authorize = new URL('/oauth/mcp/authorize?response_type=code&state=connector-state', homeOrigin);
    const activeBrowser = await openBrowser(`${homeOrigin}/?server=${encodeURIComponent(homeOrigin)}&returnTo=${encodeURIComponent(authorize.href)}`);
    const request = vi.fn((_url: URL, init?: RequestInit) => init?.method === 'POST'
        ? Response.json({ error: 'invalid_request', reason: 'invalid_access_selection' }, { status: 400 })
        : Response.json(resumedConsent));
    expect(new URL(resolveWizardAuthReturnToRoute(), activeBrowser.window.location.href).searchParams.get('returnTo')).toBe(authorize.href);
    const screen = await renderRoot(request, origin === savedAlias ? async () => {
        const serverIdentityId = 'srv_mcp_oauth_saved_address';
        const profile = await adoptHomeProfile({
            descriptor: { serverUrl: homeOrigin, canonicalServerUrl: homeOrigin, homeServerIdentityId: serverIdentityId },
            source: 'url',
            addressSelection: { serverIdentityId, enteredUrl: savedAlias, canonicalServerUrl: homeOrigin, useCanonical: false },
        });
        await setActiveServer({ serverId: profile.id, scope: 'tab' });
        // The person is signed in at the saved address too; only then may the decision leave.
        const accountScope = { serverId: getActiveServerSnapshot().serverId, accountId: 'artifact-account' };
        storage.setState({ settingsScope: accountScope, profileScope: accountScope });
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    } : undefined);
    const active = getActiveServerSnapshot();
    expect(active.runtimeOrigin ?? active.serverUrl).toBe(origin);
    await vi.waitFor(() => expect(screen.findByTestId('mcp-oauth-consent-connect')).not.toBeNull());
    expect(request).toHaveBeenCalledOnce();
    const [requestUrl, requestInit] = request.mock.calls[0]!;
    expect(requestUrl.origin).toBe(origin);
    expect(requestUrl.searchParams.get('state')).toBe('connector-state');
    expect(requestUrl.searchParams.get('resume')).toBe('1');
    expect(new Headers(requestInit?.headers).get('authorization')).toMatch(/^Bearer /);
    await screen.pressByTestIdAsync('mcp-oauth-consent-full');
    await screen.pressByTestIdAsync('mcp-oauth-consent-connect');
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    const [decisionUrl, decisionInit] = request.mock.calls[1]!;
    expect(decisionUrl.href).toBe(`${origin}/oauth/mcp/authorize`);
    expect(decisionInit?.method).toBe('POST');
    expect(new Headers(decisionInit?.headers).get('authorization')).toBe(new Headers(requestInit?.headers).get('authorization'));
    expect(JSON.parse(String(decisionInit?.body))).toEqual({
        decision: 'approve',
        consent_token: resumedConsent.consentToken,
        grant: expect.objectContaining({ actions: null, approve: true }),
    });
    expect(route.replace).not.toHaveBeenCalled();
});

it('releases the Welcome cover into consent after signing in', async () => {
    const authorize = `${homeOrigin}/oauth/mcp/authorize?response_type=code`;
    await openBrowser(`${homeOrigin}/?returnTo=${encodeURIComponent(authorize)}`);
    beginHomeArrival({ onButton: true });
    const screen = await renderRoot(() => Response.json(resumedConsent));
    await vi.waitFor(() => expect(screen.findByTestId('mcp-oauth-consent-connect')).not.toBeNull());
    expect(readHomeArrival().phase).toBe('moving');
});

it('asks a signed-out person to sign in for the request before Welcome', async () => {
    const authorize = `${homeOrigin}/oauth/mcp/authorize?response_type=code`;
    await openBrowser(`${homeOrigin}/?returnTo=${encodeURIComponent(authorize)}`);
    raiseLaunchCurtain();
    const request = vi.fn(() => Response.json(resumedConsent));
    const screen = await renderRoot(request, undefined, <Home />, true);
    expect(launchBody.mounted).toBe(true);
    expect(screen.findAllByType(WelcomeRoute)).toHaveLength(0);
    // The page the question stands over is Welcome, seen and never reached; its own route has not taken over.
    const behind = screen.findByTestId('mcp-oauth-consent-page-behind');
    // The curtain waits for the question alone.
    expect(behind!.children).toHaveLength(0);
    act(finishLaunchCurtain);
    await vi.waitFor(() => expect(behind!.findAll((node) => node.props.testID === 'welcome-decision-panel').length).toBeGreaterThan(0), { timeout: 20_000 });
    expect(behind!.props).toMatchObject({ inert: true, accessibilityElementsHidden: true, importantForAccessibility: 'no-hide-descendants' });
    expect(behind!.findAll((node) => node.props.testID === 'mcp-oauth-consent-sign-in')).toHaveLength(0);

    await screen.pressByTestIdAsync('mcp-oauth-consent-sign-in');
    // Welcome takes over with the request still in the address, so signing in returns to it.
    expect(screen.findAllByType(WelcomeRoute)).toHaveLength(1);
    expect(screen.findByTestId('mcp-oauth-consent-page-behind')).toBeNull();
    expect(new URL(resolveWizardAuthReturnToRoute(), homeOrigin).searchParams.get('returnTo')).toBe(authorize);
    expect(request).not.toHaveBeenCalled();
});

it('drops the consent token when the Home retires its browser transport during the request', async () => {
    const authorize = `${homeOrigin}/oauth/mcp/authorize?response_type=code`;
    await openBrowser(`${homeOrigin}/?returnTo=${encodeURIComponent(authorize)}`);
    const request = vi.fn(() => {
        const target = captureActiveServerRuntimeTarget();
        expect(publishActiveServerRuntimeOrigin({ target, leaseId: 'native-carrier', runtimeOrigin: homeOrigin, carrier: 'iroh' })).toBe(true);
        return Response.json({ ...resumedConsent, consentToken: 'retired-transport-consent' });
    });
    const screen = await renderRoot(request);
    await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
    await flushHookEffects();
    expect(getActiveServerSnapshot().carrier).toBe('iroh');
    expect(screen.findByTestId('mcp-oauth-consent-connect')).toBeNull();
});

it('does not send Home credentials or submit consent to another origin', async () => {
    const authorize = 'https://other-home.test/oauth/mcp/authorize?response_type=code';
    await openBrowser(`https://root-route-params.test/?returnTo=${encodeURIComponent(authorize)}`);
    const request = vi.fn(() => Response.json(resumedConsent));
    const screen = await renderRoot(request);
    await vi.waitFor(() => expect(screen.findByTestId('mcp-oauth-consent-problem')).not.toBeNull());
    expect(request).not.toHaveBeenCalled();
    expect(screen.findByTestId('mcp-oauth-consent-connect')).toBeNull();
});

it('does not reinterpret another destination global id as a root Session deep link', async () => {
    route.global = { id: 'machine-a', serverId: 'other-home' };
    await renderRoot();
    expect(route.replace).not.toHaveBeenCalled();
});

it.each(['awaiting_auth', 'post_auth'] as const)('lands on Home after consuming an old local setup ticket in %s', async phase => {
    await openBrowser(`${homeOrigin}/`);
    const screen = await renderRoot(undefined, async () => {
        setPendingSetupIntent({ branch: 'thisComputer', phase, relayUrl: homeOrigin });
    });

    expect(route.replace).not.toHaveBeenCalled();
    expect(getPendingSetupIntent()).toBeNull();
    // The landing owner hands off to Home before its independent inventory is ready.
    expect(screen.findAllByType(HomeHub)).toHaveLength(1);
});

it.each([
    ['draws Home beside the focused pane after a reload', true, 1],
    ['draws nothing in a hidden tab', false, 0],
])('%s', async (_label, visible, hubs) => {
    await openBrowser(`${homeOrigin}/settings/appearance`);
    const screen = await renderRoot(undefined, undefined, <DestinationInstanceHost tabId="home-tab"
        ref={{ kind: 'home', params: {} }} pathname="/" focused={false} visible={visible}
        navigation={{ push: vi.fn(), replace: route.replace, back: vi.fn() }}><Home /></DestinationInstanceHost>);
    expect(screen.findAllByType(HomeHub)).toHaveLength(hubs);
    expect(route.replace).not.toHaveBeenCalled();
});

it('still resumes a stored remote-machine setup after sign-in', async () => {
    await openBrowser(`${homeOrigin}/`);
    await renderRoot(undefined, async () => {
        setPendingSetupIntent({ branch: 'remoteMachine', phase: 'awaiting_auth', relayUrl: homeOrigin,
            machineId: null, remoteSetupIntent: 'remoteMachine' });
    });

    expect(route.replace).toHaveBeenCalledWith('/settings/machines/add?path=ssh');
    expect(getPendingSetupIntent()).toBeNull();
});

it('still follows the root own legacy Session/message link with its exact Home and child', async () => {
    route.local = { id: 'session-a', serverId: 'named-home', messageId: 'message-a', jumpChildId: 'child-a' };
    route.global = { ...route.local };
    await renderRoot();
    expect(route.replace).toHaveBeenCalledWith('/session/session-a/message/message-a?serverId=named-home&jumpChildId=child-a');
});

it.each([
    ['follows it from the web root', '/', ['/session/session-a']],
    ['does not collapse it from a non-root web path', '/session/session-a/message/message-a', []],
])('%s for a legacy Session deep link', async (_label, pathname, expectedReplaces) => {
    // The browser location is the boundary that tells a Root link from a deeper web route.
    await openBrowser(`https://root-route-params.test${pathname}`);
    route.local = { id: 'session-a' };
    route.global = { ...route.local };
    await renderRoot();
    expect(route.replace.mock.calls.map(([href]) => href)).toEqual(expectedReplaces);
});
