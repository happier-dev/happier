// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://issued-link-home.example.test/"}
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { installLocalStorageMock, installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { createSignInServiceFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { HomeConnectionDescriptorV1Schema } from '@happier-dev/protocol/auth/accountDirectory';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import { initializeAuthRouteRuntimeForTests } from '@/dev/testkit/harness/authRouteRuntimeHarness';

installTokenStorageWebPlatformMocks();
vi.mock('expo-constants', async (importOriginal) => {
    const actual = await importOriginal<typeof import('expo-constants')>();
    return { ...actual, default: { ...actual.default, expoConfig: {
        ...actual.default.expoConfig,
        extra: { ...actual.default.expoConfig?.extra, app: { postHogKey: 'ph_home_entry_test' } },
    } } };
});
// PostHog is an external SDK; keep selection and feature discovery real.
vi.mock('posthog-react-native', () => ({
    default: class PostHogBoundary {
        optIn = vi.fn(async () => {});
        optOut = vi.fn(async () => {});
        identify = vi.fn();
        group = vi.fn();
        capture = vi.fn();
        reset = vi.fn();
        flush = vi.fn(async () => {});
    },
}));
const navigation = vi.hoisted(() => ({ pathname: '/', segments: ['index'], params: {} as Record<string, string>, replace: vi.fn() }));
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({
        pathname: () => navigation.pathname,
        params: () => navigation.params,
        segments: () => navigation.segments,
        router: { replace: (href) => {
            navigation.replace(href);
            navigation.pathname = String(href).split('?')[0];
            navigation.params = {};
        } },
    }).module;
});
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ confirmResult: false }).module;
});
const runtimeFetch = vi.hoisted(() => vi.fn(async (_url: unknown, _options: unknown) => new Response('', { status: 503 })));
vi.mock('@/utils/system/runtimeFetch', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/utils/system/runtimeFetch')>(),
    runtimeFetch,
    runtimeFetchManualResponse: (input: unknown, init: unknown, onIssued?: () => void) => {
        onIssued?.();
        return runtimeFetch(input, init);
    },
}));

// Warm the real graph during collection; individual cases still reset domain state.
await initializeAuthRouteRuntimeForTests();
await import('./RootLayoutRedirectGate');

describe('supplied Home admission before shell mount', () => {
    let storage: ReturnType<typeof installLocalStorageMock>;
    let locks: ReturnType<typeof installWebLockManagerMock>;

    beforeEach(async () => {
        // The real connection owner stays live across cases; retain its generation lifetime.
        storage = installLocalStorageMock();
        locks = installWebLockManagerMock();
        const { resetServerProfilesRuntimeForTests } = await import('@/sync/domains/server/serverProfiles');
        resetServerProfilesRuntimeForTests({ preserveGenerations: true });
        runtimeFetch.mockReset();
        runtimeFetch.mockImplementation(async () => new Response('', { status: 503 }));
        navigation.pathname = '/';
        navigation.segments = ['index'];
        navigation.params = {};
        navigation.replace.mockReset();
    });
    afterEach(() => {
        vi.restoreAllMocks();
        locks.restore();
        storage.restore();
        vi.unstubAllGlobals();
    });

    // The probe reads the page's protocol from `location`, not `window.location`: an HTTP page must not keep the
    // suite's HTTPS one, or its plain-HTTP Home is refused as mixed content.
    function openPage(href: string): URL {
        const page = new URL(href);
        vi.stubGlobal('location', page);
        return page;
    }

    async function mountFor(address: string, onMount: (serverUrl: string) => void, withNavigation = false, historyState: unknown = null, fragment = '', source: 'location' | 'route' = 'location') {
        // Match the app entry: the real Sync runtime must be registered before
        // Router admission can switch a Home. resetModules retires that runtime.
        await import('@/sync/syncEngine');
        const location = { href: `https://app.example.test${navigation.pathname}?${source === 'location' ? `server=${encodeURIComponent(address)}&` : ''}tab=work${fragment}` };
        // Browser history is the external boundary. Apply writes so assertions
        // observe the retained URL/state rather than only an incidental call.
        const history = {
            state: historyState,
            replaceState: vi.fn((state: unknown, _title: string, relativeUrl: string) => {
                history.state = state;
                location.href = new URL(relativeUrl, location.href).href;
            }),
        };
        const replaceRelativeUrl = history.replaceState;
        vi.stubGlobal('window', {
            localStorage: globalThis.localStorage,
            location,
            history,
        });
        const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
        const profiles = await import('@/sync/domains/server/serverProfiles');
        await upsertAndActivateServer({ serverUrl: 'https://retained.example.test', source: 'manual', scope: 'device' });
        const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
        const { RootLayoutRedirectGate, WebServerOverrideGate } = await import('./RootLayoutRedirectGate');
        function ShellProbe(): null {
            React.useEffect(() => onMount(profiles.getActiveServerSnapshot().serverUrl), []);
            return null;
        }
        const shell = withNavigation ? <RootLayoutRedirectGate><ShellProbe /></RootLayoutRedirectGate> : <ShellProbe />;
        const screen = await renderScreen(<InjectedAuthProvider credentials={null}><WebServerOverrideGate
            {...(source === 'route' ? { serverUrlOverride: address } : {})}>{shell}</WebServerOverrideGate></InjectedAuthProvider>);
        return { screen, replaceRelativeUrl, profiles, location, history };
    }

    it('verifies and selects the supplied Home before the unauthenticated shell mounts', async () => {
        const address = 'https://verified-first-load.example.test';
        let releaseHealth!: () => void;
        const healthPending = new Promise<void>((resolve) => { releaseHealth = resolve; });
        runtimeFetch.mockImplementation(async (rawUrl) => {
            const url = String(rawUrl);
            if (url.endsWith('/health')) await healthPending;
            return new Response(JSON.stringify(url.endsWith('/health') ? { status: 'ok' } : createSignInServiceFeaturesResponse(address)), {
                status: 200, headers: { 'content-type': 'application/json' },
            });
        });
        const mountedHomes: string[] = [];
        const { screen, profiles } = await mountFor(address, (serverUrl) => { mountedHomes.push(serverUrl); });
        try {
            expect(mountedHomes).toEqual([]);
            await vi.waitFor(() => expect(runtimeFetch).toHaveBeenCalledWith(`${address}/health`, expect.any(Object)));
            expect(profiles.listServerProfiles().some((profile) => profile.serverUrl === address)).toBe(false);
            await act(async () => { releaseHealth(); });
            const { Modal } = await import('@/modal');
            await vi.waitFor(() => expect(mountedHomes).toHaveLength(1));
            expect(Modal.confirm).not.toHaveBeenCalled();
            await vi.waitFor(() => expect(mountedHomes).toEqual([address]));
        } finally {
            releaseHealth();
            await screen.unmount();
        }
    });

    it('says that a public address needs HTTPS instead of offering a Retry that cannot help', async () => {
        const mountedHomes: string[] = [];
        const { screen } = await mountFor('http://home.example.test', (serverUrl) => { mountedHomes.push(serverUrl); });
        try {
            const { Modal } = await import('@/modal');
            const { t } = await import('@/text');
            await vi.waitFor(() => expect(Modal.alertAsync).toHaveBeenCalledWith(t('common.error'), t('homeAdd.publicHttp')));
            expect(Modal.confirm).not.toHaveBeenCalled();
            expect(runtimeFetch).not.toHaveBeenCalled();
            await vi.waitFor(() => expect(mountedHomes).toEqual(['https://retained.example.test']));
        } finally {
            await screen.unmount();
        }
    });

    it('opens the supplied path on a shared gateway in its own tab and retains the signed-in Home', async () => {
        await import('@/sync/syncEngine');
        const profiles = await import('@/sync/domains/server/serverProfiles');
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const { resolveBootCredentials } = await import('@/boot/resolveBootCredentials');
        const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
        const { WebServerOverrideGate } = await import('./RootLayoutRedirectGate');
        profiles.clearTabActiveServerId();
        const retainedAddress = new URL('/a', window.location.href).href;
        const suppliedAddress = new URL('/b', window.location.href).href;
        const retained = await profiles.adoptHomeProfile({ descriptor: {
            serverUrl: retainedAddress, canonicalServerUrl: retainedAddress, homeServerIdentityId: 'srv_gateway_a',
        }, source: 'manual' });
        await profiles.setActiveServerId(retained.id, { scope: 'device' });
        const credentials = { token: 'eyJhbGciOiJub25lIn0.eyJzdWIiOiJhY2NvdW50X2EifQ.sig' };
        expect(await TokenStorage.setCredentialsForServerUrl(retainedAddress, { serverId: retained.id }, credentials)).toBe(true);
        runtimeFetch.mockImplementation(async (rawUrl) => {
            const url = String(rawUrl);
            if (url === `${suppliedAddress}/health`) return Response.json({ status: 'ok' });
            if (url === `${suppliedAddress}/v1/features`) return Response.json(createSignInServiceFeaturesResponse(suppliedAddress));
            return new Response(null, { status: 503 });
        });

        const previousHref = window.location.href;
        const previousState = window.history.state;
        window.history.replaceState(null, '', `/?server=${encodeURIComponent(suppliedAddress)}`);
        function ShellProbe() {
            return profiles.getActiveServerSnapshot().serverUrl;
        }
        try {
            const initialCredentials = await resolveBootCredentials('web');
            const screen = await renderScreen(<InjectedAuthProvider credentials={initialCredentials}>
                <WebServerOverrideGate><ShellProbe /></WebServerOverrideGate>
            </InjectedAuthProvider>);
            try {
                await act(async () => {
                    await vi.waitFor(() => expect(profiles.getActiveServerSnapshot().serverUrl).toBe(suppliedAddress));
                });
                expect(screen.getTextContent()).toContain(suppliedAddress);
                expect(initialCredentials).toBeNull();
                expect(profiles.resolveUniqueServerProfileByUrl(suppliedAddress)).toMatchObject({
                    canonicalServerUrl: suppliedAddress, serverIdentityId: 'srv_accounts_entry',
                });
                expect(profiles.getDeviceDefaultServerId()).toBe(retained.id);
            } finally { await screen.unmount(); }
        } finally {
            window.history.replaceState(previousState, '', previousHref);
            // Return to the original tab's device selection using the same persisted Home and Account data.
            profiles.clearTabActiveServerId();
            profiles.resetServerProfilesRuntimeForTests({ preserveGenerations: true });
        }
        await expect(resolveBootCredentials('web')).resolves.toEqual(credentials);
    });

    it('reveals Loading before a hidden desktop main window can verify its supplied Home', async () => {
        const address = 'https://desktop-home.example.test:3041';
        const mounted = vi.fn();
        const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
        const invoke = vi.fn(async (command: string) => {
            if (command === 'desktop_main_window_content_rendered') {
                visibility.mockReturnValue('visible');
                document.dispatchEvent(new Event('visibilitychange'));
                return true;
            }
            return null;
        });
        vi.stubGlobal('__TAURI_INTERNALS__', { invoke, metadata: { currentWindow: { label: 'main' } } });
        const { screen } = await mountFor(address, mounted);
        try {
            expect(runtimeFetch).not.toHaveBeenCalled();
            expect(mounted).not.toHaveBeenCalled();
            const loading = screen.findByTestId('app-boot-home-admission');
            expect(loading).not.toBeNull();
            await act(async () => {
                loading?.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 1500, height: 918 } } });
            });
            await vi.waitFor(() => expect(runtimeFetch).toHaveBeenCalledWith(`${address}/health`, expect.any(Object)));
        } finally {
            await screen.unmount();
        }
    });

    it.each(['location', 'route'] as const)('selects the signed-in Artifact link Home from %s before mounting its signed-out landing and preserves the fragment for capture', async source => {
        const address = 'https://signed-link-destination.test';
        navigation.pathname = '/share/artifact/invite';
        navigation.segments = ['(app)', 'share', 'artifact', '[lookupId]'];
        runtimeFetch.mockImplementation(async rawUrl => Response.json(String(rawUrl).endsWith('/health')
            ? { status: 'ok' } : createSignInServiceFeaturesResponse(address)));
        const mountedHomes: string[] = [];
        const secret = 'c'.repeat(43);
        const { screen, location } = await mountFor(address, serverUrl => { mountedHomes.push(serverUrl); }, true, null, `#k=${secret}`, source);
        try {
            await vi.waitFor(() => expect(mountedHomes).toEqual([address]));
            expect(navigation.replace).not.toHaveBeenCalled();
            expect(new URL(location.href).hash).toBe(`#k=${secret}`);
            expect(new URL(location.href).searchParams.has('server')).toBe(false);
        } finally { await screen.unmount(); }
    });

    it('selects the people-share Home from a native preview link and carries it into sign-in', async () => {
        const address = 'https://preview-link-destination.test';
        const { Platform } = await import('react-native');
        const originalPlatform = Platform.OS;
        Platform.OS = 'ios';
        try {
            await import('@/sync/syncEngine');
            const profiles = await import('@/sync/domains/server/serverProfiles');
            const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
            await upsertAndActivateServer({ serverUrl: 'https://retained.example.test', source: 'manual', scope: 'device' });
            navigation.pathname = '/preview-link/exposure-1';
            navigation.segments = ['(app)', 'preview-link', '[exposureId]'];
            navigation.params = { exposureId: 'exposure-1', server: address };
            runtimeFetch.mockImplementation(async url => Response.json(String(url).endsWith('/health')
                ? { status: 'ok' } : createSignInServiceFeaturesResponse(address)));
            const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
            const { WorkspaceRouteBody } = await import('@/app/(app)/preview-link/[exposureId]');
            const screen = await renderScreen(<InjectedAuthProvider credentials={null}><WorkspaceRouteBody /></InjectedAuthProvider>);
            try {
                await vi.waitFor(() => expect(profiles.getActiveServerSnapshot().serverUrl).toBe(address));
                await vi.waitFor(() => expect(screen.findByTestId('local-service-preview-landing-sign-in-cta')).not.toBeNull());
                await screen.pressByTestIdAsync('local-service-preview-landing-sign-in-cta');
                const route = new URL(String(navigation.replace.mock.calls.at(-1)?.[0]), 'https://app.test');
                expect(JSON.parse(route.searchParams.get('onboardingDestination')!)).toEqual([
                    '/preview-link/exposure-1', profiles.getActiveServerId(), false, null,
                ]);
            } finally { await screen.unmount(); }
        } finally { Platform.OS = originalPlatform; }
    });

    it('opens a native-issued link on the signed-in Home through the browser route', async () => {
        const { createArtifactPublicLinkActionsV1 } = await import('@happier-dev/protocol/actions');
        const { ArtifactActionOutputSchemasV1 } = await import('@happier-dev/protocol/artifacts/artifactActionsV1');
        const { encodePlainArtifactStoredContent } = await import('@happier-dev/protocol/storage/artifactStoredContent');
        const { createPlainArtifactHomeFixture } = await import('@/dev/testkit/harness/artifactStoreBoundary');
        const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const { getActiveServerUrl } = await import('@/sync/domains/server/serverProfiles');
        const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
        const { RootLayoutRedirectGate, WebServerOverrideGate } = await import('./RootLayoutRedirectGate');
        const { WorkspaceRouteBody } = await import('@/app/(app)/share/artifact/[lookupId]');
        const { createWorkspaceBrowserTransport, installWorkspaceBrowserHistory } = await import('@/components/appShell/workspace/workspaceBrowserTransport');
        const { setAdmittedWorkspaceEntryHref } = await import('@/components/appShell/workspace/workspaceBrowserHistory');
        const transportFetch = await vi.importActual<typeof import('@/utils/system/runtimeFetch')>('@/utils/system/runtimeFetch');
        runtimeFetch.mockImplementation((input, init) => transportFetch.runtimeFetch(input as RequestInfo | URL, init as RequestInit));

        const address = window.location.origin;
        const artifactId = 'issued-document';
        const accountId = 'link-recipient';
        const create = createArtifactPublicLinkActionsV1({
            shareableServerUrl: address,
            read: async () => ({ artifactId, access: 'owner', header: {}, encryptionMode: 'plain', dataKey: null }),
            randomBytes: length => new Uint8Array(length).fill(2),
            request: async () => ({ viewerOrigin: window.location.origin, publicShare: {
                id: 'issued-link', subject: { kind: 'artifact', id: artifactId }, audience: 'signed_in', keyDerivation: 'fragment_v1',
                expiresAt: null, maxUses: null, useCount: 0, isConsentRequired: false, networkOff: false, createdAt: 1, updatedAt: 1,
            } }),
        });
        const issued = ArtifactActionOutputSchemasV1['artifact.public_link.create'].parse(await create({
            actionId: 'artifact.public_link.create', input: { artifactId, audience: 'signed_in' },
        }));
        if (!issued.url) throw new Error('The native issuer did not deliver the link');
        const url = new URL(issued.url);
        expect(url.searchParams.get('server')).toBe(address);
        const lookupId = url.pathname.split('/').at(-1)!;
        const joinPath = `/v1/artifact-signed-in-links/${lookupId}/join`;
        const fixture = await createPlainArtifactHomeFixture(address, { currentAccount: true, accountId,
            handleRequest: async (path, init) => {
                if (path !== joinPath) return null;
                if (init?.method === 'POST') return Response.json({ artifactId, ownerAccountId: 'link-author', access: 'view' });
                return Response.json({ artifactId, authorAccountId: 'link-author', recipientAccountId: accountId,
                    recipientContentKey: { status: 'unavailable', reason: 'plain_account' }, subject: { kind: 'artifact', id: artifactId },
                    encryptionMode: 'plain', encryptedDataKey: null, keyDerivation: 'fragment_v1', isConsentRequired: false, networkOff: false,
                    content: { kind: 'artifact', headerVersion: 1, bodyVersion: 1,
                        header: encodePlainArtifactStoredContent({ title: 'Issued document' }),
                        body: encodePlainArtifactStoredContent({ body: 'Open from the original link' }) } });
            },
        });
        try {
            const credentials = await TokenStorage.getCredentialsForServerUrl(address, { serverId: fixture.home.id });
            expect(credentials).not.toBeNull();
            expect(getActiveServerUrl()).toBe(address);
            installWorkspaceBrowserHistory();
            window.history.pushState(null, '', url.href);
            const browser = createWorkspaceBrowserTransport({ history: window.history, getHref: () =>
                window.location.pathname + window.location.search + window.location.hash, createId: () => 'issued-link',
                mirror: () => {}, accept: () => true,
            });
            const releaseEntry = browser.retainCurrentHref();
            navigation.pathname = url.pathname;
            navigation.segments = ['(app)', 'share', 'artifact', '[lookupId]'];
            navigation.params = { lookupId, server: address };
            expect(getActiveServerUrl()).toBe(address);
            const app = (arrived: boolean) => <InjectedAuthProvider credentials={credentials}>
                <WebServerOverrideGate><RootLayoutRedirectGate>{arrived ? <WorkspaceRouteBody /> : null}</RootLayoutRedirectGate></WebServerOverrideGate>
            </InjectedAuthProvider>;
            const screen = await renderScreen(app(false));
            try {
                // Expo can briefly mirror an ancestor while the route chunk mounts.
                // The admitted entry must still own its one-use fragment then.
                window.history.replaceState(window.history.state, '', '/share');
                await screen.update(app(true));
                // Open is offered at once and can be pressed as soon as the sign-in of this Home is read.
                await waitForHomeGovernance(() => expect(screen.findByTestId('artifact-signed-in-link-open')?.props.disabled).toBe(false));
                await screen.pressByTestIdAsync('artifact-signed-in-link-open');
                await vi.waitFor(() => expect(fixture.requests.filter(request => request.path === joinPath).map(request => request.method))
                    .toEqual(['GET', 'POST']));
                expect(window.location.hash).toBe('');
            } finally {
                await screen.unmount();
                releaseEntry?.();
            }
        } finally {
            setAdmittedWorkspaceEntryHref(null);
            window.history.replaceState(null, '', '/');
            await fixture.dispose();
        }
    });

    it('mounts the real sign-in surface with the admitted entry after query cleanup and zero requests to other Homes', async () => {
        const address = 'http://happier-entry.localhost:3033';
        const bakedDefault = 'https://owner-entry.example.test:8443';
        const previousDefault = process.env.EXPO_PUBLIC_HAPPIER_SERVER_URL;
        process.env.EXPO_PUBLIC_HAPPIER_SERVER_URL = bakedDefault;
        const profiles = await import('@/sync/domains/server/serverProfiles');
        profiles.resetServerProfilesRuntimeForTests({ preserveGenerations: true });
        const { resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');
        resetServerFeaturesClientForTests();
        const location = openPage(`http://happier-entry.localhost:19364/?server=${encodeURIComponent(address)}`);
        vi.stubGlobal('window', { localStorage: globalThis.localStorage, location,
            history: { state: null, replaceState: (_state: unknown, _title: string, url: string) => {
                location.href = new URL(url, location.href).href;
            } } });
        runtimeFetch.mockImplementation(async (rawUrl) => {
            const url = new URL(String(rawUrl));
            if (url.pathname === '/health') return Response.json({ status: 'ok' });
            if (url.pathname === '/v1/auth/entry') return new Response('', { status: 404 });
            return Response.json(createSignInServiceFeaturesResponse(address));
        });
        const { AuthProvider } = await import('@/auth/context/AuthContext');
        const { AppPaneModalProvider } = await import('@/components/appShell/providers/AppPaneModalProvider');
        const { WebServerOverrideGate } = await import('./RootLayoutRedirectGate');
        const { PreAuthOnboardingWizardEntry } = await import('@/components/onboarding/preAuth/PreAuthOnboardingWizardEntry');
        const screen = await renderScreen(<AuthProvider initialCredentials={null}><AppPaneModalProvider>
            <WebServerOverrideGate><PreAuthOnboardingWizardEntry /></WebServerOverrideGate>
        </AppPaneModalProvider></AuthProvider>);
        try {
            await vi.waitFor(async () => {
                await act(async () => {});
                const urls = runtimeFetch.mock.calls.map(([url]) => String(url));
                expect(urls, JSON.stringify({ urls, snapshot: profiles.getActiveServerSnapshot(), href: location.href })).toContain(`${address}/v1/auth/entry`);
            });
            expect(new URL(location.href).searchParams.has('server')).toBe(false);
            expect(profiles.readWebServerEntry()).toEqual({ serverUrl: address, isAdmitted: true });
            expect(screen.findHostByTestId('unauth-shell-route-welcome')).not.toBeNull();
            expect(runtimeFetch.mock.calls.filter(([url]) => new URL(String(url)).origin !== address)).toEqual([]);
        } finally {
            await screen.unmount();
            if (previousDefault === undefined) delete process.env.EXPO_PUBLIC_HAPPIER_SERVER_URL;
            else process.env.EXPO_PUBLIC_HAPPIER_SERVER_URL = previousDefault;
            profiles.resetServerProfilesRuntimeForTests({ preserveGenerations: true });
        }
    });

    // Every way to sign in asks the address that was opened; the one the Home names hears nothing.
    it.each([
        { surface: 'sign-in options' }, { surface: 'own sign-in service' }, { surface: 'QR code' }, { surface: 'provider reset' },
    ] as const)('sends no requests to the baked or advertised Home with analytics mounted ($surface)', async ({ surface }) => {
        const address = 'http://happier-qa.localhost:3033';
        const bakedDefault = 'https://baked-default.example.test';
        const previousDefault = process.env.EXPO_PUBLIC_HAPPY_SERVER_URL;
        const previousCurrentDefault = process.env.EXPO_PUBLIC_HAPPIER_SERVER_URL;
        process.env.EXPO_PUBLIC_HAPPY_SERVER_URL = bakedDefault;
        process.env.EXPO_PUBLIC_HAPPIER_SERVER_URL = bakedDefault;
        const profiles = await import('@/sync/domains/server/serverProfiles');
        profiles.resetServerProfilesRuntimeForTests({ preserveGenerations: true });
        const { resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');
        resetServerFeaturesClientForTests();
        const location = openPage(`http://happier-qa.localhost:19364/?server=${encodeURIComponent(address)}`);
        vi.stubGlobal('window', {
            localStorage: globalThis.localStorage,
            location,
            history: { state: null, replaceState: vi.fn() },
        });
        let features = createSignInServiceFeaturesResponse(bakedDefault);
        if (surface === 'own sign-in service') features = { ...features, signInService: { v: 1, mode: 'self' } };
        if (surface === 'QR code') {
            tryWriteServerEnabledBitInPlace(features, 'auth.pairing.desktopQrMobileScan', true);
            tryWriteServerEnabledBitInPlace(features, 'auth.pairing.boundQrV2', true);
            features = { ...features, homeConnectionDescriptor: HomeConnectionDescriptorV1Schema.parse({ v: 1, revision: 1,
                homeServerIdentityId: 'srv_accounts_entry', canonicalServerUrl: bakedDefault, endpoints: [{ kind: 'https', url: bakedDefault }] }) };
        }
        if (surface === 'provider reset') {
            tryWriteServerEnabledBitInPlace(features, 'auth.recovery.providerReset', true);
            features.capabilities.auth.recovery.providerReset.providers = ['github'];
        }
        const { Modal } = await import('@/modal');
        vi.spyOn(Modal, 'confirm').mockResolvedValue(true);
        runtimeFetch.mockImplementation(async (rawUrl) => {
            const url = new URL(String(rawUrl));
            if (url.pathname === '/health') return Response.json({ status: 'ok' });
            if (url.pathname === '/v1/auth/entry') return new Response('', { status: 404 });
            if (url.pathname.startsWith('/v1/auth/external/github/params')) return Response.json({ url: 'https://github.com/login/oauth/authorize' });
            return url.pathname.startsWith('/v1/features') ? Response.json(features) : new Response('{}', { status: 404 });
        });
        const { AuthProvider } = await import('@/auth/context/AuthContext');
        const { useAuthEntryOptions, useWelcomeAuthEntryOptions } = await import('@/components/account/auth/useAuthEntryOptions');
        const { RestoreQrView } = await import('@/components/account/restore/RestoreQrView');
        const { LostAccessView } = await import('@/components/account/restore/LostAccessView');
        const { WebServerOverrideGate } = await import('./RootLayoutRedirectGate');
        const { AppPaneModalProvider } = await import('@/components/appShell/providers/AppPaneModalProvider');
        const { SettingsAnalyticsRuntime } = await import('@/track/settingsAnalytics/SettingsAnalyticsRuntime');
        const { config } = await import('@/config');
        const { tracking } = await import('@/track/tracking');
        expect(config.postHogKey).toBe('ph_home_entry_test');
        expect(tracking).not.toBeNull();
        function SignInOptions(): null {
            useAuthEntryOptions();
            return null;
        }
        function OwnSignInService(): null {
            useWelcomeAuthEntryOptions();
            return null;
        }
        function SignIn(): React.ReactElement {
            if (surface === 'own sign-in service') return <OwnSignInService />;
            if (surface === 'QR code') return <RestoreQrView embedded entryIntent="enter_home" targetProfileId={profiles.getActiveServerId()} />;
            if (surface === 'provider reset') return <LostAccessView returnTo="/restore" onStartNew={() => {}} />;
            return <SignInOptions />;
        }
        /** The request that shows this way to sign in has reached its Home. */
        const asked = (address: string) => runtimeFetch.mock.calls.filter(([url, init]) => {
            const { origin, pathname } = new URL(String(url));
            if (origin !== address) return false;
            if (surface === 'QR code') return pathname === '/v2/auth/account/request';
            if (surface === 'provider reset') return pathname === '/v1/auth/external/github/params';
            return pathname === '/v1/auth/entry' && (surface !== 'own sign-in service'
                || String((init as RequestInit | undefined)?.body).includes('account_service'));
        });
        const screen = await renderScreen(<>
            {tracking ? <SettingsAnalyticsRuntime /> : null}
            <AuthProvider initialCredentials={null}><AppPaneModalProvider><WebServerOverrideGate><SignIn /></WebServerOverrideGate></AppPaneModalProvider></AuthProvider>
        </>);
        try {
            await vi.waitFor(async () => {
                await act(async () => {});
                if (surface === 'provider reset' && asked(address).length === 0 && screen.findByTestId('lost-access-provider-github')) {
                    await screen.pressByTestIdAsync('lost-access-provider-github');
                }
                const urls = runtimeFetch.mock.calls.map(([url]) => String(url));
                expect(urls, JSON.stringify({ urls, snapshot: profiles.getActiveServerSnapshot(), href: location.href })).toSatisfy(() => asked(address).length > 0);
            });
            expect(runtimeFetch.mock.calls.map(([url]) => new URL(String(url)).origin)).not.toContain(bakedDefault);
        } finally {
            await screen.unmount();
            if (previousDefault === undefined) delete process.env.EXPO_PUBLIC_HAPPY_SERVER_URL;
            else process.env.EXPO_PUBLIC_HAPPY_SERVER_URL = previousDefault;
            if (previousCurrentDefault === undefined) delete process.env.EXPO_PUBLIC_HAPPIER_SERVER_URL;
            else process.env.EXPO_PUBLIC_HAPPIER_SERVER_URL = previousCurrentDefault;
            profiles.resetServerProfilesRuntimeForTests({ preserveGenerations: true });
        }
    });

    // HOME-UNREACHABLE-UI-1211: a supplied Home that does not answer shows the same page as a signed-in one, never a dialog.
    it('holds the shell behind the unreachable Home page until the person chooses another Home, then drops the link', async () => {
        runtimeFetch.mockRejectedValue(new TypeError('Failed to fetch'));
        const { Modal } = await import('@/modal');
        const confirm = vi.spyOn(Modal, 'confirm');
        const mounted = vi.fn();
        const { screen, replaceRelativeUrl } = await mountFor('https://failed-first-load.example.test', mounted, true);
        try {
            await vi.waitFor(() => expect(screen.findAllByTestId('home-unreachable-use-another').length).toBeGreaterThan(0));
            // Unsaved, so named by its host: never its whole address, never the transport's error.
            const { HomeUnreachablePane } = await import('@/components/navigation/connectionStatus/HomeUnreachablePane');
            expect(screen.findAllByType(HomeUnreachablePane as never).map((node) => node.props.home)).toEqual(['failed-first-load.example.test']);
            expect(screen.getTextContent()).not.toContain('Failed to fetch');
            // Nothing of theirs was ever on this Home, so the page says to check the address, not that it comes back.
            const { t } = await import('@/text');
            expect(screen.getTextContent()).toContain(t('homesJourneys.homeUnreachable'));
            expect(screen.getTextContent()).not.toContain(t('sidebarFooter.homeUnreachableBody'));
            expect(confirm).not.toHaveBeenCalled();
            expect(mounted).not.toHaveBeenCalled();
            expect(replaceRelativeUrl).not.toHaveBeenCalled();

            await screen.pressByTestIdAsync('home-unreachable-use-another');
            await vi.waitFor(() => expect(mounted).toHaveBeenCalled());
            expect(replaceRelativeUrl).toHaveBeenCalledWith(null, '', '/?tab=work');
            expect(screen.findAllByTestId('home-unreachable')).toHaveLength(0);
            await vi.waitFor(() => expect(navigation.replace).toHaveBeenCalledWith('/'));
            expect(navigation.replace.mock.calls.map(([href]) => String(href)))
                .not.toContainEqual(expect.stringContaining('failed-first-load'));
            expect(confirm).not.toHaveBeenCalled();
        } finally {
            await screen.unmount();
        }
    });

    it.each([
        { platform: 'web', signedIn: false }, { platform: 'ios', signedIn: false }, { platform: 'web', signedIn: true },
    ] as const)('leaves the unreachable invitation when choosing another Home ($platform, signed in: $signedIn)', async ({ platform, signedIn }) => {
        const address = 'https://unreachable-invitation.test';
        const { Platform } = await import('react-native');
        const originalPlatform = Platform.OS;
        Platform.OS = platform;
        navigation.pathname = '/share/artifact/invite';
        navigation.segments = ['(app)', 'share', 'artifact', '[lookupId]'];
        navigation.params = { lookupId: 'invite', server: address };
        runtimeFetch.mockRejectedValue(new TypeError('Failed to fetch'));
        const { Modal } = await import('@/modal');
        vi.mocked(Modal.show).mockClear();
        const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
        const { WorkspaceRouteBody } = await import('@/app/(app)/share/artifact/[lookupId]');
        const { RootLayoutRedirectGate, WebServerOverrideGate } = await import('./RootLayoutRedirectGate');
        const { createAccountTokenForTests } = await import('@/dev/testkit/fixtures/accountToken');
        const credentials = signedIn ? { token: createAccountTokenForTests('retained-account') } : null;
        const previousHref = window.location.href;
        const previousState = window.history.state;
        window.history.replaceState(null, '', `${navigation.pathname}?server=${encodeURIComponent(address)}#k=${'c'.repeat(43)}`);
        try {
            const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}>
                {platform === 'web' ? <WebServerOverrideGate><RootLayoutRedirectGate><WorkspaceRouteBody /></RootLayoutRedirectGate></WebServerOverrideGate>
                    : <WorkspaceRouteBody />}
            </InjectedAuthProvider>);
            try {
                await vi.waitFor(() => expect(screen.findByTestId('home-unreachable-use-another')).not.toBeNull());
                await screen.pressByTestIdAsync('home-unreachable-use-another');
                if (signedIn) {
                    await vi.waitFor(() => expect(Modal.show).toHaveBeenCalledWith(expect.objectContaining({
                        chrome: expect.objectContaining({ testID: 'homes-chooser-sheet' }),
                    })));
                    expect(navigation.replace.mock.calls).toEqual([['/share/artifact/invite']]);
                } else {
                    await vi.waitFor(() => expect(navigation.replace.mock.calls).toEqual([['/']]));
                    expect(screen.findByTestId('artifact-signed-in-link-sign-in')).toBeNull();
                    expect(Modal.show).not.toHaveBeenCalled();
                }
                if (platform === 'web') expect(new URL(window.location.href).searchParams.has('server')).toBe(false);
            } finally { await screen.unmount(); }
        } finally {
            Platform.OS = originalPlatform;
            window.history.replaceState(previousState, '', previousHref);
        }
    });

    it('keeps the unreachable Home page through Retry and admits the Home once it answers', async () => {
        const address = 'https://recovering-first-load.example.test';
        let up = false;
        runtimeFetch.mockImplementation(async (rawUrl) => {
            if (!up) throw new TypeError('Failed to fetch');
            const url = String(rawUrl);
            return new Response(JSON.stringify(url.endsWith('/health') ? { status: 'ok' } : createSignInServiceFeaturesResponse(address)), {
                status: 200, headers: { 'content-type': 'application/json' },
            });
        });
        const mountedHomes: string[] = [];
        const { screen } = await mountFor(address, (serverUrl) => { mountedHomes.push(serverUrl); });
        try {
            await vi.waitFor(() => expect(screen.findAllByTestId('home-unreachable-retry').length).toBeGreaterThan(0));
            up = true;
            await screen.pressByTestIdAsync('home-unreachable-retry');
            // The page stays while the retry runs; it never flashes back to a blank hold.
            expect(screen.findAllByTestId('home-unreachable').length).toBeGreaterThan(0);
            await vi.waitFor(() => expect(mountedHomes).toEqual([address]), { timeout: 30000 });
            expect(screen.findAllByTestId('home-unreachable')).toHaveLength(0);
        } finally {
            await screen.unmount();
        }
    });

    it('keeps an explicitly dismissed Home draft ahead of session auth-recovery navigation', async () => {
        navigation.pathname = '/session/session-cancel/settings';
        navigation.params = { id: 'session-cancel' };
        const { Modal } = await import('@/modal');
        let dismiss!: () => void;
        const choice = new Promise<void>((resolve) => { dismiss = resolve; });
        // Closing the refusal of the plain-HTTP address keeps the supplied Home as an unsaved draft.
        const alert = vi.spyOn(Modal, 'alertAsync').mockReturnValue(choice);
        const { screen, profiles } = await mountFor('http://failed-session-home.example.test', () => {}, true);
        try {
            await vi.waitFor(() => expect(alert).toHaveBeenCalled());
            const { storage } = await import('@/sync/domains/state/storage');
            await act(async () => {
                storage.getState().setSyncError({ kind: 'auth', message: 'Authentication required', retryable: false, at: 1, serverId: profiles.getActiveServerSnapshot().serverId });
                dismiss();
            });
            const draft = '/settings/server/add?address=http%3A%2F%2Ffailed-session-home.example.test&source=url';
            await vi.waitFor(() => expect(navigation.replace).toHaveBeenCalledWith(draft));
            // Auth recovery never navigated ahead of the dismissed Home draft.
            expect(navigation.replace).toHaveBeenNthCalledWith(1, draft);
        } finally {
            dismiss();
            await screen.unmount();
        }
    });

    it('preserves newer navigation and its history entry after a same-Home auth refresh succeeds', async () => {
        const address = 'https://retained.example.test';
        navigation.pathname = '/settings/actions/session.spawn_new';
        const retainedEntry = { key: 'expo-entry', workspace: { position: 4 } };
        // Same-Home refresh leaves the shell live. Queue genuine browser
        // navigation while the real injected auth provider completes its await.
        const { screen, location, history } = await mountFor(address, () => {
            queueMicrotask(() => {
                window.location.href = `https://app.example.test/settings/sub-agent?server=${encodeURIComponent(address)}&panel=delegation#report-back`;
            });
        }, false, retainedEntry);
        try {
            await vi.waitFor(() => expect(history.replaceState).toHaveBeenCalled(), { timeout: 300000 });
            const current = new URL(location.href);
            expect({ pathname: current.pathname, search: current.search, hash: current.hash, state: history.state }).toEqual({
                pathname: '/settings/sub-agent', search: '?panel=delegation', hash: '#report-back', state: retainedEntry,
            });
        } finally {
            await screen.unmount();
        }
    });

    it('preserves newer navigation and its history entry when the supplied Home is dismissed', async () => {
        const address = 'https://navigation-dismissed.example.test';
        navigation.pathname = '/settings/actions/session.spawn_new';
        let completeHealth!: () => void;
        const healthPending = new Promise<void>((resolve) => { completeHealth = resolve; });
        runtimeFetch.mockImplementation(async (rawUrl) => {
            const url = String(rawUrl);
            if (url.endsWith('/health')) await healthPending;
            return new Response('', { status: 503 });
        });
        const retainedEntry = { key: 'expo-entry', workspace: { position: 4 } };
        const { screen, location, history } = await mountFor(address, () => {}, false, retainedEntry);
        try {
            await vi.waitFor(() => expect(runtimeFetch).toHaveBeenCalledWith(`${address}/health`, expect.any(Object)));
            location.href = `https://app.example.test/settings/sub-agent?server=${encodeURIComponent(address)}&panel=delegation#report-back`;
            await act(async () => { completeHealth(); });
            await vi.waitFor(() => expect(screen.findAllByTestId('home-unreachable-use-another').length).toBeGreaterThan(0), { timeout: 300000 });
            await screen.pressByTestIdAsync('home-unreachable-use-another');
            await vi.waitFor(() => expect(history.replaceState).toHaveBeenCalled(), { timeout: 300000 });

            const current = new URL(location.href);
            expect({ pathname: current.pathname, search: current.search, hash: current.hash, state: history.state }).toEqual({
                pathname: '/settings/sub-agent', search: '?panel=delegation', hash: '#report-back', state: retainedEntry,
            });
        } finally {
            completeHealth();
            await screen.unmount();
        }
    });
});
