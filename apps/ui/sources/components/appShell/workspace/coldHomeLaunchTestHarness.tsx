import * as React from 'react';
import { act } from 'react-test-renderer';
import tweetnacl from 'tweetnacl';
import { expect, vi } from 'vitest';
import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { createDeferred, findAllHostTestInstances, pressTestInstanceAsync, renderScreen } from '@/dev/testkit';
import { MainAppTabStateProvider } from '@/components/navigation/mobile/chrome/MainAppTabStateProvider';
import { initializeRealAppRuntimeForTests } from '@/dev/testkit/harness/realAppRuntimeHarness';
import { configureConnectedServerSocketBoundary, deliverServerSocketUpdate, restoreServerAccountForTest, setSocketInitialCurrentnessBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { ACCOUNT_TOKEN_FOR_TESTS_EXPIRES_AT_SECONDS, createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createAccountEncryptionCurrentnessFixtureForCredentials, createLegacyAccountEncryptionCurrentnessFixture, createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import type { BrowserIrohHomeCarrier, BrowserIrohHomeCarrierRequest } from '@/sync/runtime/browserIroh/homeCarrier/browserHomeCarrier';
import { createMachineFixture, createMachineMetadataFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createHomeHubArtifactHttpBoundary } from '@/dev/testkit/harness/homeHubArtifactHttpBoundary';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { getHomeHubDefaultLayoutV1, homeHubDefaultWidgetInstanceId } from '@happier-dev/protocol/home';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';

const route = vi.hoisted(() => ({ pathname: '/' }));
const browserCarrierBoundary = vi.hoisted(() => ({ acquire: vi.fn() }));
vi.mock('@/sync/runtime/browserIroh/homeCarrier/browserHomeCarrierRuntime', () => ({
    browserIrohHomeCarrierOwner: () => ({ acquire: browserCarrierBoundary.acquire }),
}));
installTokenStorageWebPlatformMocks();
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
    Dimensions: { get: () => ({ width: 1440, height: 900, scale: 1, fontScale: 1 }) },
    useWindowDimensions: () => ({ width: 1440, height: 900, scale: 1, fontScale: 1 }),
}));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('expo-router', async () => ({
    ...(await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module,
    usePathname: () => route.pathname,
    useSegments: () => route.pathname === '/' ? ['(app)'] : ['(app)', 'session', '[id]'],
    useLocalSearchParams: () => route.pathname === '/' ? {} : { id: 'uncached-session' },
}));
vi.mock('expo-router/build/react-navigation/native/index', async () =>
    (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock());
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
    splitStreamingRevealTextParts: () => { throw new Error('Markdown is outside cold launch'); },
}));

await initializeRealAppRuntimeForTests();
// Load the Session graph during collection: on a cold worker its transform alone outlasts a test's time limit.
await import('@/components/sessions/shell/SessionDestinationBody');

type ColdRenewal = 'cold-recovery-key' | 'cold-refresh-credential' | 'cold-renewal-refused' | 'cold-renewal-policy-refused' | 'cold-renewal-offline' | 'cold-token-only';

type RefusalFixture = Readonly<{
    title: string;
    tokenOnly?: true;
    /** The saved Account key still counts as current, as 0.2 left it on every device. */
    activeKey?: true;
    respond?: () => Response;
    retire?: 'clear' | 'replace';
    signsOut?: true;
    /** A saved Account key whose renewal fails: the sign-in and its stored credential stay. */
    keepsSignIn?: true;
    signOutDuringRecovery?: true;
    retryPending?: true;
    carrier?: Readonly<{
        code: 'unavailable' | 'identity_mismatch';
        held?: true;
        stalePoolEntry?: true;
        selected?: true;
    }>;
    code: string;
    action: 'retry' | 'restore' | 'update' | 'keep-keys' | 'none';
    status?: number;
    guidanceUrl?: string;
}>;

export async function expectColdHomeLaunch(
    destination: 'session' | 'home',
    connection: 'blocked' | 'reachable' | 'slow' | 'held-settings-machines' | 'dual-carrier' | 'dual-carrier-other-home' | 'dual-carrier-unreadable' | 'token-only-live-opt-in' | 'interrupted-first-key' | 'interrupted-first-key-unanswered' | 'second-tab-key' | 'second-tab-key-revoked' | 'second-tab-home-list' | 'refused-paired' | 'refused-0.2' | 'refused-key' | 'refused-key-request' | 'refused-key-login-off' | 'refused-no-challenge' | ColdRenewal | RefusalFixture = 'blocked',
    transport?: 'native-iroh',
    renewalUnavailable?: 429 | 503 | 'network' | 'gateway',
) {
    const coldRenewal = typeof connection === 'string' && (
        connection === 'cold-recovery-key' || connection === 'cold-refresh-credential' || connection === 'cold-renewal-refused'
        || connection === 'cold-renewal-policy-refused' || connection === 'cold-renewal-offline' || connection === 'cold-token-only'
    );
    const isInterruptedFirstKey = connection === 'interrupted-first-key' || connection === 'interrupted-first-key-unanswered';
    const isSecondTabKey = connection === 'second-tab-key' || connection === 'second-tab-key-revoked';
    const isRefusedKey = connection === 'refused-key' || connection === 'refused-key-request';
    // App boot prepares local draft persistence before it draws anything (`runAppBootSequence`).
    await import('fake-indexeddb/auto');
    const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
    await prepareSessionDraftPersistenceStorage();
    const previousHref = window.location.href;
    route.pathname = destination === 'home' ? '/' : '/session/uncached-session';
    window.history.replaceState(null, '', route.pathname);
    vi.stubGlobal('matchMedia', (media: string) => ({
        media, matches: media === '(prefers-reduced-motion: reduce)',
        addEventListener() {}, removeEventListener() {},
    }));
    const { useLaunchCurtainState, finishLaunchCurtain } = await import('@/boot/launchCurtain');
    const { AuthProvider, getCurrentAuth } = await import('@/auth/context/AuthContext');
    const { AppShellPluginUiProjectionProvider } = await import('../plugins/AppShellPluginUiProjection');
    const { AppLaunchState, LaunchCurtain } = await import('./AppLaunchState');
    const { WorkspaceAppShellProvider } = await import('./WorkspaceAppShellProvider');
    const { registerWorkspaceRouteContext } = await import('./workspaceRouteContext');
    registerWorkspaceRouteContext(key => {
        if (key === './(app)/index.tsx') return import('@/app/(app)/index');
        throw new Error(`Unexpected workspace route in cold launch test: ${key}`);
    });
    const { WorkspaceDestinationBody } = await import('./WorkspaceDestinationBody');
    const { useUnsavedChangesBeforeRemoveGuard } = await import('@/utils/navigation/useUnsavedChangesBeforeRemoveGuard');
    const { promptUnsavedChangesAlert } = await import('@/utils/ui/promptUnsavedChangesAlert');
    const { Modal } = await import('@/modal');
    const { DestinationInstanceHost } = await import('./DestinationInstanceHost');
    const { InboxSummaryBoundary } = await import('@/hooks/inbox/useInboxSummary');
    const { MachineFleetWidget } = await import('@/components/machines/widgets/MachineFleetWidget');
    const { sync } = await import('@/sync/sync');
    const { AccountEncryptionSettingsSection } = await import('@/components/settings/account/AccountEncryptionSettingsSection');
    const { SessionDestinationBody } = await import('@/components/sessions/shell/SessionDestinationBody');
    const { storage } = await import('@/sync/domains/state/storage');
    const { isAppliedActiveServerRuntimeAvailable } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
    const { peekServerReachabilityState } = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
    const { readHomeShownUnavailable } = await import('@/components/navigation/connectionStatus/HomeReachabilityGate');
    const { profileDefaults } = await import('@/sync/domains/profiles/profile');

    const scenarioName = (typeof connection === 'string' ? connection : connection.title)
        + (renewalUnavailable ? '-renewal-' + renewalUnavailable : '');
    const scenario = transport === 'native-iroh' ? scenarioName + '-native' : scenarioName;
    const dualCarrier = typeof connection === 'string' && connection.startsWith('dual-carrier');
    const serverUrl = dualCarrier ? window.location.origin : `https://cold-${scenario}-${destination}.example.test`;
    if (connection === 'held-settings-machines') {
        window.history.replaceState(null, '', `/?${new URLSearchParams({ server: serverUrl })}`);
    }
    // Every dual-carrier case saves the same Home at this document's origin.
    const descriptorIdentity = dualCarrier ? 'srv_cold_dual_carrier' : 'srv_cold_' + scenario.replaceAll('-', '_');
    const accountId = `cold-${scenario}-${destination}`;
    const machineId = 'cold-home-machine';
    const machineName = 'Cold Home workstation';
    const machineWidgetId = homeHubDefaultWidgetInstanceId('builtin:machine_fleet');
    const machineBoundary = connection === 'held-settings-machines' ? createHomeHubArtifactHttpBoundary(accountId, undefined, {
        // The live fixture has two installations. With only one, Fleet invites a second instead of drawing rows.
        machines: [
            createPlainMachineRowFixture({ id: machineId, accountId,
                machine: createMachineFixture({ id: machineId, activeAt: Date.now(), installationId: 'cold-home-installation',
                    metadata: createMachineMetadataFixture({ host: machineName, displayName: machineName }) }) }),
            createPlainMachineRowFixture({ id: 'cold-home-review-desk', accountId,
                machine: createMachineFixture({ id: 'cold-home-review-desk', activeAt: Date.now(), installationId: 'cold-review-installation',
                    metadata: createMachineMetadataFixture({ host: 'Cold Home review desk' }) }) }),
        ],
    }) : null;
    if (machineBoundary) {
        const layout = getHomeHubDefaultLayoutV1();
        machineBoundary.seed({ ...layout, order: [machineWidgetId, ...layout.order.filter(id => id !== machineWidgetId)],
            items: [{ kind: 'widget', size: 'medium', instance: { v: 1, id: machineWidgetId, definition: { kind: 'builtin', id: 'machine_fleet' }, bindings: {} } },
                ...layout.items.filter(item => item.kind !== 'widget' || item.instance.id !== machineWidgetId)] });
    }
    let machineResponses = 0;
    // Both tabs share one named sign-in, so a renewed bearer still belongs to it.
    const secondTabSignIn = { currentAccount: true, signInId: 'this-browser' } as const;
    const token = createAccountTokenForTests(accountId, isSecondTabKey ? secondTabSignIn : undefined);
    const liveOptIn = connection === 'token-only-live-opt-in';
    const renewalSignIn = { currentAccount: true, signInId: 'cold-device' } as const;
    const renewable = {
        token: createAccountTokenForTests(accountId, renewalSignIn),
        ...(connection === 'cold-token-only' ? {} : {
            secret: Buffer.alloc(32, 7).toString('base64url'), encryptionOffAtMs: 1, custody: 'historical' as const,
        }),
        ...(connection === 'cold-refresh-credential' ? { refreshCredential: `hpr1.cold-device.${'a'.repeat(43)}` } : {}),
    };
    const successorToken = createAccountTokenForTests(accountId, {
        ...renewalSignIn, expiresAtSeconds: ACCOUNT_TOKEN_FOR_TESTS_EXPIRES_AT_SECONDS + 1,
    });
    const firstKey = isInterruptedFirstKey
        ? await (await import('@/dev/testkit/fixtures/accountEncryptionFirstKey')).createAccountEncryptionFirstKeyFixture({ accountId }) : null;
    const credentials = coldRenewal ? renewable : firstKey ? { token: firstKey.currentCredentials.token } : liveOptIn || isSecondTabKey || (typeof connection === 'object' && connection.tokenOnly)
        ? { token }
        : connection === 'refused-paired' ? {
            token: createAccountTokenForTests(accountId, { currentAccount: true, signInId: 'paired-device' }), refreshCredential: 'hpr1.paired-device.secret',
            encryption: { publicKey: Buffer.from(tweetnacl.box.keyPair.fromSecretKey(new Uint8Array(32).fill(7)).publicKey).toString('base64'),
                machineKey: Buffer.alloc(32, 7).toString('base64') }, custody: 'historical' as const }
        : { token: isRefusedKey || connection === 'refused-key-login-off' || connection === 'refused-no-challenge'
                ? createAccountTokenForTests(accountId, { currentAccount: true, signInId: 'recovery-key-device' }) : token,
            secret: Buffer.alloc(32, 7).toString('base64url'),
            ...(typeof connection === 'object' && connection.activeKey ? {} : { custody: 'historical' as const }) };
    const target: Readonly<{ kind: 'home' | 'session'; params: Readonly<Record<string, string>> }> = destination === 'home'
        ? { kind: 'home', params: {} } : { kind: 'session', params: { id: 'uncached-session' } };
    // This Home offers no sign-in with a recovery key, so a refused one can't be renewed.
    const keySignInUnavailable = connection === 'refused-key-login-off' || connection === 'refused-no-challenge';
    const refusedSignIn = connection === 'refused-paired' || connection === 'refused-0.2' || isRefusedKey || keySignInUnavailable;
    let identityReadStarted = false;
    const carrierAcquisitionStarted = createDeferred<void>();
    const carrierVerification = createDeferred<void>();
    const carrierRetryStarted = createDeferred<void>();
    const releaseBlockedRead = createDeferred<void>();
    const authenticatedRequests: string[] = [];
    const publicIdentityStarted = createDeferred<void>();
    const releasePublicIdentity = createDeferred<void>();
    if (dualCarrier) {
        expect(new URL(serverUrl).protocol).toBe('http:');
        vi.stubGlobal('SharedWorker', undefined);
    }
    const selectedIdentityRead = createDeferred<void>();
    const carrierFailure = typeof connection === 'object' ? connection.carrier : undefined;
    const releaseRenewal = createDeferred<void>();
    let renewalAttempts = 0;
    let refusedPings = 0;
    let renewalLostNetwork = false;
    const nativeOrigin = transport === 'native-iroh' ? 'http://127.0.0.1:49189' : null;
    let nativeListening = false;
    let successorPings = 0;
    let refuseSuccessor = false;
    if (nativeOrigin) {
        const nativeVault = new Map<string, string>();
        vi.stubGlobal('__TAURI_INTERNALS__', {
            async invoke(command: string, args: { key: string; value: string }) {
                switch (command) {
                    case 'desktop_secure_storage_read':
                        return nativeVault.get(args.key) ?? null;
                    case 'desktop_secure_storage_write':
                        nativeVault.set(args.key, args.value);
                        return null;
                    case 'desktop_secure_storage_remove':
                        nativeVault.delete(args.key);
                        return null;
                    case 'iroh_ensure_home_tunnel':
                        nativeListening = true;
                        return {
                            leaseId: 'native-cold-home',
                            homeServerIdentityId: descriptorIdentity,
                            homeEndpointId: 'a'.repeat(64),
                            runtimeOrigin: nativeOrigin,
                            carrier: 'iroh',
                            observedPath: 'relay',
                            startedAtMs: Date.now(),
                        };
                    case 'iroh_release_home_tunnel':
                        nativeListening = false;
                        return;
                    case 'iroh_get_tunnel_status':
                        return { active: nativeListening, connectionActive: nativeListening, observedPath: 'relay' };
                    default:
                        throw new Error(`Unexpected desktop command: ${command}`);
                }
            },
        });
    }
    const renewalDescriptor = {
        v: 1 as const, homeServerIdentityId: descriptorIdentity, canonicalServerUrl: serverUrl, revision: 1,
        endpoints: [
            { kind: 'iroh' as const, endpointId: 'a'.repeat(64), relayUrls: ['https://relay.example.test/'] },
            ...(!nativeOrigin ? [{ kind: 'https' as const, url: serverUrl }] : []),
        ],
    };
    if (coldRenewal) vi.stubGlobal('SharedWorker', undefined);
    let keepNextReadPending = false;
    if (carrierFailure) {
        vi.stubGlobal('SharedWorker', class TestSharedWorker {});
        const { IrohError } = await import('@happier-dev/iroh-native');
        browserCarrierBoundary.acquire.mockImplementation(async (input: BrowserIrohHomeCarrierRequest) => {
            if (keepNextReadPending) {
                carrierRetryStarted.resolve();
                await carrierVerification.promise;
            }
            carrierAcquisitionStarted.resolve();
            if (carrierFailure.held) await carrierVerification.promise;

            if (!carrierFailure.selected) throw new IrohError(carrierFailure.code, carrierFailure.code);
            return {
                leaseId: 'review-selected-transport', endpointId: input.endpoint.endpointId,
                homeServerIdentityId: input.homeServerIdentityId,
                appliedRelayUrls: [],
                readObservedPath: () => 'relay',
                async request(url, init) {
                    const path = new URL(url).pathname;
                    if (path === '/v1/account/encryption/currentness') {
                        expect(new Headers(init.headers).get('Authorization')).toBe('Bearer ' + credentials.token);
                        selectedIdentityRead.resolve();
                        return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                    }
                    if (path === '/v1/auth/ping') return Response.json({ ok: true });
                    if (path === '/v1/features' || path === '/v1/features/authenticated') {
                        return Response.json(createRootLayoutFeaturesResponse());
                    }
                    const bootstrap = createEmptyAccountBootstrapHttpResponse(path, init);
                    if (!bootstrap) throw new Error(`The fixture Home has no answer for ${path}`);
                    return bootstrap;
                },
                createWebSocket() { throw new Error('The test ends at the first identity read'); },
                release: async () => {},
            } satisfies BrowserIrohHomeCarrier;
        });
    }
    const accountReadStarted = createDeferred<void>();
    const accountRead = createDeferred<void>();
    const releaseRetiredRead = createDeferred<void>();
    const fade = createDeferred<void>();
    function CurtainProbe() {
        const state = useLaunchCurtainState();
        return React.createElement('CurtainProbe', { state });
    }
    function AdmittedDestination() {
        return React.createElement('AdmittedDestination');
    }
    /** An open editor with typed text, on the guard every settings and file editor uses. */
    function Editor() {
        const [text, setText] = React.useState('');
        const isDirtyRef = React.useRef(false);
        isDirtyRef.current = text !== '';
        useUnsavedChangesBeforeRemoveGuard({ isDirty: text !== '', isDirtyRef, tag: 'second tab editor', onContinue() {},
            onDiscard: () => setText(''),
            requestDecision: () => promptUnsavedChangesAlert((...args) => Modal.alert(...args), {
                title: 'Unsaved', message: 'Unsaved', discardText: 'Discard', keepEditingText: 'Keep editing' }) });
        return React.createElement('Editor', { text, onChangeText: setText });
    }
    function Destination() {
        const renderSession = () => <SessionDestinationBody />;
        return <>
            <AdmittedDestination />
            <DestinationInstanceHost tabId="cold" ref={target} pathname={route.pathname} focused visible
                navigation={{ push() {}, replace() {}, back() {} }}>
                <WorkspaceDestinationBody target={target} pathname={route.pathname}
                    renderSession={renderSession} renderSessionDetails={() => null} />
                {isSecondTabKey || connection === 'second-tab-home-list' || refusedSignIn ? <Editor /> : null}
                {connection === 'interrupted-first-key-unanswered' ? <AccountEncryptionSettingsSection /> : null}
            </DestinationInstanceHost>
        </>;
    }
    function App({ boot }: { boot: boolean }) {
        return <>
            {boot ? <AppLaunchState testID="app-boot-loading" />
                : <AuthProvider initialCredentials={credentials}>
                    <AppShellPluginUiProjectionProvider>
                        <WorkspaceAppShellProvider>
                            <MainAppTabStateProvider>
                                <InboxSummaryBoundary><Destination /></InboxSummaryBoundary>
                            </MainAppTabStateProvider>
                        </WorkspaceAppShellProvider>
                    </AppShellPluginUiProjectionProvider>
                </AuthProvider>}
            <CurtainProbe />
            <LaunchCurtain />
        </>;
    }

    document.documentElement.classList.add('launch-planet');
    const machineWidgetFrame = `home-hub.section.${machineWidgetId}`;
    const homeViewport = { width: 1080, height: 900 };
    const screen = await renderScreen(<App boot />, {
        createNodeMock: element => {
            const { testID } = element.props as { testID?: string };
            if (testID === 'launch-curtain') return { animate: () => ({ finished: fade.promise, cancel() {} }) };
            if (!machineBoundary) return null;
            if (testID === 'home-hub') {
                const content = { getBoundingClientRect: () => ({ left: 0, top: 0, ...homeViewport }) };
                return { getInnerViewNode: () => content, scrollTo() {}, ...content };
            }
            if (testID === machineWidgetFrame) {
                return { getBoundingClientRect: () => ({ left: 0, top: 320, width: 600, height: 200 }) };
            }
            return null;
        },
    });
    const curtain = () => screen.root.findByType('CurtainProbe').props.state;
    const retry = () => screen.findHostByTestId('home-unreachable-retry');
    const admit = () => screen.root.findAllByType(AdmittedDestination).length;
    const paint = () => act(async () => {
        for (let frame = 0; frame < 3; frame++) {
            await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
        }
    });
    // The live document's curtain runs once. Later fixture rows share this test document
    // and verify each card and action with the initial curtain already gone.
    const coldDocument = curtain() === 'up';
    let unmounted = false;
    let activeSocket: Parameters<typeof configureConnectedServerSocketBoundary>[0] | undefined;
    // What the Home answers after opt-in, the same as the change it announces.
    let encryptedCurrentness: Record<string, unknown> | null = null;
    let socketDials = 0;
    let liveAnswer: ((path: string, authorization: string | null) => Response | Promise<Response> | undefined) | null = null;
    let publicFeatures: unknown = null;
    let socketRefused = false;
    if (firstKey) {
        const { computeAccountEncryptionMigrateKeyFingerprintV1 } = await import('@happier-dev/protocol/account/encryptionMigrate');
        encryptedCurrentness = { ...createAccountEncryptionCurrentnessFixtureForCredentials(firstKey.proposedCredentials),
            signingKeyFingerprint: computeAccountEncryptionMigrateKeyFingerprintV1(new Uint8Array(Buffer.from(firstKey.request.keyProof!.publicKey, 'base64url'))) };
    }
    // Every connected socket first receives the Home's current answer.
    let firstMessageLost = false;
    setSocketInitialCurrentnessBoundary(() => firstMessageLost ? null : encryptedCurrentness);
    const shownDialogs = vi.spyOn(Modal, 'show');
    const shownErrors = vi.spyOn(Modal, 'alertAsync');
    if (connection === 'interrupted-first-key-unanswered') {
        storage.getState().applySettingsLocal({ experiments: true, featureToggles: { 'encryption.accountOptOut': true } });
    }
    const inventoryDemand = machineBoundary ? vi.spyOn(sync, 'acquireAccountInventories') : null;
    const restore = await restoreServerAccountForTest({
        serverUrl, accountId, credentials, retainFailedColdRestore: true, requestOwnsReachabilityProbes: true,
        ...(nativeOrigin ? { additionalRequestOrigins: [nativeOrigin] } : {}),
        ...(keySignInUnavailable || isRefusedKey ? { serverIdentityId: renewalUnavailable ? descriptorIdentity : `srv_cold_${connection}` } : {}),
        ...(firstKey ? { prepareHome: async (home: Readonly<{ serverUrl: string; id: string }>) => {
            const { TokenStorage, ACCOUNT_ENCRYPTION_FIRST_KEY_PENDING_TTL_MS } = await import('@/auth/storage/tokenStorage');
            const { createAccountEncryptionMigrateRequestBindingDigestV1 } = await import('@happier-dev/protocol/account/encryptionMigrate');
            const now = Date.now();
            expect(await TokenStorage.setPendingExternalAuth({ serverId: home.id, serverUrl: home.serverUrl,
                provider: 'email_password', proof: 'first-key-step-up-proof', secret: firstKey.proposedCredentials.secret, returnTo: '/settings/account',
                accountEncryptionFirstKey: { accountId, pending: 'first-key-step-up-pending', migrationSubmissionAttempted: true,
                    requestJson: JSON.stringify(firstKey.request), requestDigest: createAccountEncryptionMigrateRequestBindingDigestV1({
                        request: firstKey.request, accountId, sourceMode: 'plain' }),
                    createdAt: now, expiresAt: now + ACCOUNT_ENCRYPTION_FIRST_KEY_PENDING_TTL_MS },
            }, { serverId: home.id, serverUrl: home.serverUrl })).toBe(true);
        } } : {}),
        ...(connection === 'second-tab-home-list' ? { serverIdentityId: descriptorIdentity, prepareHome: async (home: Readonly<{ serverUrl: string }>) => {
            const { adoptHomeProfile } = await import('@/sync/domains/server/serverProfiles');
            await adoptHomeProfile({ source: 'manual', descriptorAuthority: 'current_connection_observation', descriptor: { v: 1,
                homeServerIdentityId: descriptorIdentity, canonicalServerUrl: home.serverUrl, revision: 1, endpoints: [{ kind: 'https', url: home.serverUrl }] } });
        } } : {}),
        ...(coldRenewal ? { prepareHome: async () => {
            const { adoptHomeProfile } = await import('@/sync/domains/server/serverProfiles');
            await adoptHomeProfile({ source: 'manual', descriptorAuthority: 'current_connection_observation', descriptor: renewalDescriptor });
        } } : {}),
        ...(carrierFailure || dualCarrier ? { prepareHome: async (home: Readonly<{ serverUrl: string }>) => {
            const { adoptHomeProfile } = await import('@/sync/domains/server/serverProfiles');
            await adoptHomeProfile({
                source: 'manual', descriptorAuthority: 'current_connection_observation',
                descriptor: { v: 1, homeServerIdentityId: descriptorIdentity,
                    canonicalServerUrl: home.serverUrl, revision: 1,
                    endpoints: [
                        { kind: 'iroh', endpointId: 'a'.repeat(64), relayUrls: ['https://relay.example.test/'] },
                        ...(dualCarrier ? [{ kind: 'https' as const, url: home.serverUrl }] : []),
                    ] },
            });
        } } : {}),
        configureSocket: connection === 'blocked' || (typeof connection === 'object' && !connection.tokenOnly)
            ? socket => { socket.connect = vi.fn<typeof socket.connect>(() => { socketDials += 1; return socket; }); }
            : socket => {
                configureConnectedServerSocketBoundary(socket);
                activeSocket = socket;
                if (!socketRefused) return;
                // How a Home refuses the connection of a revoked sign-in.
                socket.connect = vi.fn<typeof socket.connect>(() => {
                    queueMicrotask(() => { for (const listener of socket.listeners('connect_error')) {
                        listener(Object.assign(new Error('invalid-token'), { data: { statusCode: 401, error: 'invalid-token' } }));
                    } });
                    return socket;
                });
            },
        request: async (input, init) => {
            const url = new URL(String(input));
            const { pathname: path, origin } = url;
            if (nativeOrigin && origin === nativeOrigin && !nativeListening) throw new TypeError('Listener closed');
            if (new Headers(init?.headers).has('Authorization')) authenticatedRequests.push(String(input));
            if (coldRenewal) {
                if (renewalLostNetwork) throw new TypeError('Failed to fetch');
                if (path === '/v1/features' || path === '/v1/features/authenticated') {
                    const features = createRootLayoutFeaturesResponse({
                        capabilities: { serverIdentity: { serverIdentityId: descriptorIdentity }, auth: { keyChallenge: { v2: true } } },
                    });
                    return Response.json({ ...features, homeConnectionDescriptor: renewalDescriptor });
                }
                if (path === '/v1/auth/challenge') {
                    return Response.json({ challengeId: 'cmcoldrenewal000000000001', nonce: Buffer.alloc(32, 1).toString('base64'),
                        issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
                        audience: { origin: serverUrl, serverIdentityId: descriptorIdentity } });
                }
                if (path === '/v1/auth' || path === '/v1/auth/refresh-credential') {
                    if (nativeOrigin && origin !== nativeOrigin) throw new Error('Renewal left the native listener');
                    renewalAttempts++;
                    await releaseRenewal.promise;
                    if (nativeOrigin && !nativeListening) throw new TypeError('Listener closed during renewal');
                    if (connection === 'cold-renewal-refused') return Response.json({ error: 'invalid_token' }, { status: 401 });
                    if (connection === 'cold-renewal-policy-refused') return Response.json({ error: 'method_not_available' }, { status: 403 });
                    if (connection === 'cold-renewal-offline') {
                        renewalLostNetwork = true;
                        throw new TypeError('Failed to fetch');
                    }
                    return Response.json({ token: successorToken,
                        ...(path === '/v1/auth/refresh-credential' ? { refreshCredential: `hpr1.cold-device.${'b'.repeat(43)}` } : {}) });
                }
                const authorization = new Headers(init?.headers).get('Authorization');
                if (nativeOrigin && origin === nativeOrigin && path === '/v1/auth/ping'
                    && authorization === `Bearer ${successorToken}`) {
                    successorPings++;
                    if (refuseSuccessor) return Response.json({ error: 'invalid_token' }, { status: 401 });
                }
                if (authorization === `Bearer ${credentials.token}`) {
                    if (path === '/v1/auth/ping' && (!nativeOrigin || origin === nativeOrigin)) refusedPings++;
                    return Response.json({ error: 'invalid_token' }, { status: 401 });
                }
            }
            if (liveAnswer && (new Headers(init?.headers).has('Authorization') || path === '/v1/auth/refresh-credential' || path === '/v1/auth/challenge' || path === '/v1/auth')) {
                const answer = await liveAnswer(path, new Headers(init?.headers).get('Authorization'));
                if (answer) return answer;
            }
            if (publicFeatures && path === '/v1/features') return Response.json(publicFeatures);
            const identityRead = path === '/v1/account/encryption/currentness' || path === '/v1/account/encryption';
            if (typeof connection === 'object' && connection.keepsSignIn && path === '/v1/auth/challenge') {
                return Response.json({ error: 'unavailable' }, { status: 503 });
            }
            if (connection === 'blocked') {
                if (identityRead) {
                    identityReadStarted = true;
                    await releaseBlockedRead.promise;
                }
                throw new TypeError('Failed to fetch');
            }
            if (typeof connection === 'object' && identityRead && (connection.respond || connection.retire || connection.retryPending)) {
                identityReadStarted = true;
                if (connection.retire && new Headers(init?.headers).get('Authorization') === `Bearer ${credentials.token}`) {
                    await releaseRetiredRead.promise;
                    throw new TypeError('Failed to fetch');
                }
                if (keepNextReadPending) {
                    accountReadStarted.resolve();
                    await accountRead.promise;
                }
                if (connection.respond) return connection.respond();
                throw new TypeError('Failed to fetch');
            }
            if (path === '/v1/auth/ping') {
                if (typeof connection === 'object' && connection.signOutDuringRecovery && connection.respond) {
                    return connection.respond();
                }
                return Response.json({ ok: true });
            }
            if (path === '/health') return Response.json({});
            if (path === '/v1/account/encryption') return Response.json({ mode: encryptedCurrentness ? 'e2ee' : 'plain', updatedAt: 0 });
            if (firstKey && path === '/v1/account/encryption/migrate') {
                if (connection === 'interrupted-first-key-unanswered') throw new TypeError('Failed to fetch');
                return Response.json({ error: 'migration_inventory_changed' }, { status: 400 });
            }
            // A lost answer is lost however the App asks: a read that got through would bring the card back by itself.
            if (firstMessageLost && path === '/v1/account/encryption/currentness') throw new TypeError('Failed to fetch');
            if (path === '/v1/account/encryption/currentness') {
                if (connection === 'slow') {
                    accountReadStarted.resolve();
                    await accountRead.promise;
                }
                return Response.json(encryptedCurrentness ?? createPlainAccountEncryptionCurrentnessFixture());
            }
            if (path === '/v1/features' || path === '/v1/features/authenticated') {
                if (dualCarrier && path === '/v1/features') {
                    publicIdentityStarted.resolve();
                    await releasePublicIdentity.promise;
                    if (connection === 'dual-carrier-unreadable') return new Response(null, { status: 503 });
                }
                return Response.json(createRootLayoutFeaturesResponse(dualCarrier
                    ? { capabilities: { serverIdentity: { serverIdentityId: connection === 'dual-carrier-other-home' ? 'srv_another_home' : descriptorIdentity } } }
                    : connection === 'interrupted-first-key-unanswered' ? { features: { encryption: { plaintextStorage: { enabled: true }, accountOptOut: { enabled: true } } } }
                    : undefined));
            }
            if (path === '/v2/account/settings') {
                if (connection === 'held-settings-machines') {
                    accountReadStarted.resolve();
                    await accountRead.promise;
                }
                return Response.json({ content: null, version: 0 });
            }
            if (path === '/v1/account/profile') return Response.json({ ...profileDefaults, id: accountId });
            if (machineBoundary && (path === '/v1/machines' || path.startsWith('/v1/artifacts'))) {
                const response = await machineBoundary.request(input, init);
                if (path === '/v1/machines' && response.status === 200) machineResponses++;
                return response;
            }
            return createEmptyAccountBootstrapHttpResponse(path, init);
        },
    });
    try {
        expect(storage.getState().sessions['uncached-session']).toBeUndefined();
        if (coldDocument) expect(curtain()).toBe('up');
        await screen.update(<App boot={false} />);
        if (coldRenewal) {
            const signIn = () => screen.findHostByTestId('home-admission-restore');
            const { areCredentialsEqual, TokenStorage } = await import('@/auth/storage/tokenStorage');
            const readStored = () => TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId: restore.serverId });
            await vi.waitFor(() => expect(refusedPings).toBeGreaterThan(0));
            if (connection !== 'cold-token-only') {
                await vi.waitFor(() => expect(renewalAttempts, 'renew the refused sign-in before settling launch').toBe(1));
                await paint();
                expect(signIn()).toBeNull();
                expect(admit()).toBe(0);
                await act(async () => { releaseRenewal.resolve(); });
            }
            if (connection === 'cold-renewal-refused' || connection === 'cold-renewal-policy-refused' || connection === 'cold-token-only') {
                await vi.waitFor(() => expect(signIn()).not.toBeNull());
                expect(admit()).toBe(0);
            } else if (connection === 'cold-renewal-offline') {
                await vi.waitFor(() => expect(retry()).not.toBeNull());
                expect(signIn()).toBeNull();
                expect(admit()).toBe(0);
            } else {
                await vi.waitFor(() => expect(admit()).toBe(1), { timeout: 8000 });
                expect(signIn()).toBeNull();
            }
            await paint();
            expect(renewalAttempts).toBe(connection === 'cold-token-only' ? 0 : 1);
            const stored = await readStored();
            if (connection === 'cold-recovery-key' || connection === 'cold-refresh-credential') {
                expect(stored?.token === successorToken).toBe(true);
                expect(stored && 'secret' in stored && stored.secret === renewable.secret).toBe(true);
                if (connection === 'cold-refresh-credential') {
                    expect(stored?.refreshCredential === `hpr1.cold-device.${'b'.repeat(43)}`).toBe(true);
                }
            } else {
                expect(areCredentialsEqual(stored, credentials)).toBe(true);
            }
            expect(stored && 'encryptionOffAtMs' in stored ? stored.encryptionOffAtMs : undefined)
                .toBe(connection === 'cold-token-only' ? undefined : renewable.encryptionOffAtMs);
            if (nativeOrigin) {
                const { getIrohHomeTunnelRuntime } = await import('@/sync/runtime/nativeIrohTunnels/runtime');
                const runtime = getIrohHomeTunnelRuntime();
                const beforeForeground = { refusedPings, successorPings };
                await act(async () => {
                    runtime.markSuspended();
                    await runtime.markForeground();
                });
                expect(renewalAttempts).toBe(1);
                expect(refusedPings).toBe(beforeForeground.refusedPings);
                if (connection === 'cold-refresh-credential') {
                    expect(successorPings).toBeGreaterThan(beforeForeground.successorPings);
                    expect(admit()).toBe(1);
                    expect(signIn()).toBeNull();
                    const beforeRefusal = successorPings;
                    refuseSuccessor = true;
                    await act(async () => {
                        runtime.markSuspended();
                        await runtime.markForeground();
                    });
                    expect(successorPings).toBeGreaterThan(beforeRefusal);
                    expect(renewalAttempts).toBe(1);
                } else {
                    expect(nativeListening).toBe(false);
                    expect(findAllHostTestInstances(screen.root, node => node.props.testID === 'home-admission-restore')).toHaveLength(1);
                }
            }
            return;
        }
        if (typeof connection === 'object' && connection.tokenOnly) {
            await vi.waitFor(() => expect(screen.findHostByTestId('home-admission-restore')).not.toBeNull());
            expect(admit()).toBe(0);
            expect(getCurrentAuth()?.isAuthenticated).toBe(true);
            return;
        }
        if (connection === 'blocked' || typeof connection === 'object') {
            if (carrierFailure) {
                await carrierAcquisitionStarted.promise;
                if (carrierFailure.selected) {
                    await paint();
                    expect(authenticatedRequests).toEqual([]);
                    carrierVerification.resolve();
                    await selectedIdentityRead.promise;
                    expect(authenticatedRequests).toEqual([]);
                    return;
                }
                if (carrierFailure.held) {
                    const reachability = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
                    const { retryActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
                    const releaseStaleEntry = carrierFailure.stalePoolEntry
                        ? reachability.subscribeServerReachabilityState(serverUrl, () => {}, credentials.token)
                        : undefined;
                    window.dispatchEvent(new Event('online'));
                    await reachability.invalidateAllServerReachabilitySupervisors();
                    const retryOperation = retryActiveServerConnection().catch(() => undefined);
                    await paint();
                    expect(authenticatedRequests).toEqual([]);
                    expect(reachability.peekServerReachabilityState(serverUrl, credentials.token)?.phase ?? null)
                        .toBe(releaseStaleEntry ? 'idle' : null);
                    expect(retry()).toBeNull();
                    expect(screen.findHostByTestId('home-unreachable')).toBeNull();
                    if (coldDocument) expect(curtain()).toBe('up');
                    await screen.unmount();
                    unmounted = true;
                    releaseStaleEntry?.();
                    if (releaseStaleEntry) await reachability.stopServerReachabilitySupervisor(serverUrl, credentials.token);
                    expect(reachability.peekServerReachabilityState(serverUrl, credentials.token)).toBeNull();
                    carrierVerification.resolve();
                    await retryOperation;
                    expect(authenticatedRequests).toEqual([]);
                    expect(reachability.peekServerReachabilityState(serverUrl, credentials.token)).toBeNull();
                    return;
                }
            } else {
                await vi.waitFor(() => expect(identityReadStarted).toBe(true));
                if (connection === 'blocked') {
                    // The launch asks who this is, what the Home offers and where its changes stand, and no content yet.
                    expect(authenticatedRequests.map(url => new URL(url).pathname).sort())
                        .toEqual(['/v1/account/encryption/currentness', '/v1/features/authenticated', '/v2/cursor']);
                    expect(peekServerReachabilityState(serverUrl, credentials.token)).toBeNull();
                    expect(screen.findHostByTestId('home-unreachable')).toBeNull();
                    await act(async () => { releaseBlockedRead.resolve(); });
                }
                if (typeof connection === 'object' && connection.retire) {
                    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
                    await act(async () => {
                        if (connection.retire === 'clear') {
                            expect(await TokenStorage.removeCredentialsForServerUrl(serverUrl, { serverId: restore.serverId })).toBe(true);
                        } else {
                            const replacementToken = createAccountTokenForTests(accountId, {
                                expiresAtSeconds: ACCOUNT_TOKEN_FOR_TESTS_EXPIRES_AT_SECONDS - 1,
                            });
                            expect(await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId: restore.serverId },
                                { ...credentials, token: replacementToken })).toBe(true);
                        }
                        // A replacement starts its own admission at once, while the retired attempt's read is still held.
                        if (connection.retire === 'clear') releaseRetiredRead.resolve();
                    });
                }
            }
            // Both the detailed recovery card and the outage pane use this host.
            await vi.waitFor(() => expect(screen.findHostByTestId('home-unreachable')).not.toBeNull());
            await paint();
            if (coldDocument) expect(curtain()).toBe('leaving');
            if (connection === 'blocked') {
                expect(retry()).not.toBeNull();
            } else {
                if (carrierFailure) {
                    expect(authenticatedRequests).toEqual([]);
                    expect(peekServerReachabilityState(serverUrl, credentials.token)).toBeNull();
                }
                const code = connection.code;
                expect(Boolean(retry())).toBe(connection.action === 'retry');
                const { readHomeAdmission } = await import('@/sync/runtime/connectivity/homeAdmissionReadiness');
                const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
                const readVerdict = () => readHomeAdmission(getActiveServerSnapshot())?.verdict;
                const verdict = readVerdict();
                const usesOutagePane = verdict?.kind === 'offline' || verdict?.kind === 'unavailable' || verdict?.kind === 'transient';
                if (usesOutagePane) {
                    // The shared outage pane exposes Retry and the Home chooser. The
                    // admission record retains the specific connectivity failure.
                    expect(verdict).toMatchObject({ code, ...(connection.status === undefined ? {} : { status: connection.status }) });
                    expect(screen.findHostByTestId('home-unreachable-use-another')).not.toBeNull();
                } else {
                    const { t } = await import('@/text');
                    const detailsName = t('approvals.technicalDetails');
                    const [details] = findAllHostTestInstances(screen.root, node =>
                        (node.props.role ?? node.props.accessibilityRole) === 'button'
                        && (node.props['aria-label'] ?? node.props.accessibilityLabel) === detailsName);
                    expect(details, 'Recovery card must expose its Technical details button').toBeDefined();
                    await pressTestInstanceAsync(details, detailsName);
                    expect(screen.getTextContent()).toContain(code);
                    if (connection.status) expect(screen.getTextContent()).toContain(`HTTP ${connection.status}`);
                }
                if (connection.keepsSignIn) {
                    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
                    expect(getCurrentAuth()?.isAuthenticated).toBe(true);
                    expect((await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId: restore.serverId }))?.token)
                        .toBe(credentials.token);
                    expect(screen.findHostByTestId('home-admission-restore')).not.toBeNull();
                    // The Home refused this sign-in. The launch settles, and then nothing keeps sending it.
                    const signed = () => authenticatedRequests.map(url => new URL(url).pathname);
                    const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 3000)); });
                    await settle();
                    const launch = signed();
                    const { invalidateAllServerReachabilitySupervisors } = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
                    await settle();
                    expect(signed(), 'while it waits').toEqual(launch);
                    await act(async () => {
                        window.dispatchEvent(new Event('online'));
                        await invalidateAllServerReachabilitySupervisors();
                    });
                    await settle();
                    expect(signed(), 'when the network returns').toEqual(launch);
                    // Another launch asks again, and no more than the first one did.
                    await screen.update(<App boot={false} key="relaunched" />);
                    await settle();
                    expect(screen.findHostByTestId('home-admission-restore')).not.toBeNull();
                    const relaunch = signed().slice(launch.length);
                    expect(relaunch.length, relaunch.join(' ')).toBeGreaterThan(0);
                    expect(relaunch.length, relaunch.join(' ')).toBeLessThanOrEqual(launch.length);
                    expect(socketDials).toBe(0);
                }
                if (connection.retire === 'replace') {
                    // The retired attempt's late failure must not replace the new attempt's answer.
                    await act(async () => { releaseRetiredRead.resolve(); });
                    await paint();
                    expect(screen.getTextContent()).toContain(code);
                    expect(retry()).toBeNull();
                }
                for (const action of ['restore', 'update', 'keep-keys'] as const) {
                    expect(Boolean(screen.findHostByTestId(`home-admission-${action}`))).toBe(connection.action === action);
                }
                if (connection.action === 'keep-keys') {
                    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
                    const stored = () => TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId: restore.serverId });
                    expect(await stored()).not.toHaveProperty('custody');
                    await pressTestInstanceAsync(screen.findHostByTestId('home-admission-keep-keys'));
                    await vi.waitFor(() => expect(isAppliedActiveServerRuntimeAvailable()).toBe(true));
                    await paint();
                    expect(screen.findHostByTestId('home-unreachable')).toBeNull();
                    expect(await stored()).toMatchObject({ ...credentials, custody: 'historical' });
                    // The answer is kept: the next launch opens without asking.
                    await screen.update(<App boot={false} key="relaunched" />);
                    await paint();
                    expect(screen.findHostByTestId('home-admission-keep-keys')).toBeNull();
                    return;
                }
                if (connection.guidanceUrl) {
                    expect(getCurrentAuth()?.isAuthenticated).toBe(true);
                    expect(isAppliedActiveServerRuntimeAvailable()).toBe(false);
                    const open = vi.fn();
                    vi.stubGlobal('open', open);
                    const pressUpdates = () => pressTestInstanceAsync(screen.findHostByTestId('home-admission-update'));
                    await pressUpdates();
                    expect(open).toHaveBeenCalledExactlyOnceWith(connection.guidanceUrl, '_blank', 'noopener,noreferrer');

                    const { settings } = storage.getState();
                    try {
                        await act(async () => {
                            storage.setState({ settings: { ...settings, actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1,
                                actions: { 'links.openExternal': { enabled: false } } }) } });
                        });
                        open.mockClear();
                        await pressUpdates();
                        expect(open).not.toHaveBeenCalled();
                    } finally {
                        await act(async () => { storage.setState({ settings }); });
                    }
                }
                if (connection.retryPending) {
                    keepNextReadPending = true;
                    void retry()?.props.onPress();
                    await (carrierFailure ? carrierRetryStarted.promise : accountReadStarted.promise);
                    await paint();
                    expect(retry()).not.toBeNull();
                    if (usesOutagePane) {
                        expect(readVerdict()).toMatchObject({ code });
                        expect(screen.findHostByTestId('home-unreachable-use-another')).not.toBeNull();
                    } else {
                        expect(screen.getTextContent()).toContain(code);
                    }
                    expect(screen.findHostByTestId('workspace-account-restoring')).toBeNull();
                    if (carrierFailure) expect(authenticatedRequests).toEqual([]);
                    carrierVerification.resolve();
                    accountRead.resolve();
                }
                if (connection.signOutDuringRecovery) {
                    const reachability = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
                    await vi.waitFor(() => expect(peekServerReachabilityState(serverUrl, credentials.token)?.phase).toBe('offline'));
                    await act(async () => { expect(await getCurrentAuth()?.logout()).toEqual({ kind: 'completed', homeSignOut: 'unconfirmed' }); });
                    expect(getCurrentAuth()?.isAuthenticated).toBe(false);
                    expect(isAppliedActiveServerRuntimeAvailable()).toBe(true);
                    expect(peekServerReachabilityState(serverUrl, credentials.token)).toBeNull();
                    const requestsAfterLogout = authenticatedRequests.length;
                    window.dispatchEvent(new Event('online'));
                    await reachability.invalidateAllServerReachabilitySupervisors();
                    await paint();
                    expect(authenticatedRequests).toHaveLength(requestsAfterLogout);
                    return;
                }
            }
            expect(admit()).toBe(0);
            const signsOut = typeof connection === 'object' && connection.signsOut;
            if (signsOut) {
                expect(getCurrentAuth()?.isAuthenticated).toBe(false);
            } else {
                expect(isAppliedActiveServerRuntimeAvailable()).toBe(false);
            }
            await act(async () => { fade.resolve(); });
            expect(curtain()).toBe('gone');
            if (connection === 'blocked') expect(retry()).not.toBeNull();
            if (signsOut) {
                expect(admit()).toBe(0);
                expect(screen.findHostByTestId('home-admission-restore')).not.toBeNull();
                expect(retry()).toBeNull();
            }
            return;
        }

        if (dualCarrier) {
            await publicIdentityStarted.promise;
            await paint();
            const reachability = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
            window.dispatchEvent(new Event('online'));
            await reachability.invalidateAllServerReachabilitySupervisors();
            expect(authenticatedRequests).toEqual([]);
            expect(reachability.peekServerReachabilityState(serverUrl, credentials.token)).toBeNull();
            expect(screen.findHostByTestId('home-unreachable')).toBeNull();
            expect(admit()).toBe(0);
            await act(async () => { releasePublicIdentity.resolve(); });
            if (connection !== 'dual-carrier') {
                // The address answered, but not as this Home: it settles as unavailable, never signed in.
                await vi.waitFor(() => expect(screen.findHostByTestId('home-unreachable')).not.toBeNull(), { timeout: 5000 });
                window.dispatchEvent(new Event('online'));
                await reachability.invalidateAllServerReachabilitySupervisors();
                await paint();
                expect(authenticatedRequests).toEqual([]);
                expect(admit()).toBe(0);
                return;
            }
        }
        if (connection === 'held-settings-machines') {
            await accountReadStarted.promise;
            let measuredHome = false;
            await vi.waitFor(async () => {
                // Both the Home route and the Fleet body load lazily. Let React commit
                // the ready tree before inspecting it, while Settings is still held.
                await act(async () => { await vi.dynamicImportSettled(); });
                if (!measuredHome) {
                    const home = screen.findHostByTestId('home-hub');
                    const frame = screen.findHostByTestId(machineWidgetFrame);
                    if (home && frame) {
                        measuredHome = true;
                        // The renderer has no browser layout engine. Report the visible viewport and widget frame.
                        await act(async () => {
                            home.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, ...homeViewport } } });
                            frame.props.onLayout({ nativeEvent: { layout: { x: 0, y: 320, width: 600, height: 200 } } });
                        });
                    }
                }
                const demand = inventoryDemand?.mock.calls.filter(([inventories]) => inventories.includes('machines')).length ?? 0;
                const fleet = screen.root.findAllByType(MachineFleetWidget).length;
                const frame = Boolean(screen.findHostByTestId(machineWidgetFrame));
                const body = Boolean(screen.findHostByTestId(`${machineWidgetFrame}.body`));
                const phase = `frame=${frame}, measured=${measuredHome}, body=${body}, fleet=${fleet}, demand=${demand}`;
                expect(machineResponses, `Machines response while Settings are held (${phase})`).toBe(1);
                expect(fleet, `Machine Fleet retained after the response (${phase})`).toBe(1);
                // Home's shared computer reader and the Fleet widget each name the roster once; one response serves both.
                expect(demand).toBe(2);
                const [row] = findAllHostTestInstances(screen.root, node => typeof node.props.testID === 'string'
                    && node.props.testID.endsWith(`.machine.${machineId}`));
                expect(row, `Machine Fleet row while Settings are held (${phase})`).toBeDefined();
                // Web middle ellipsis renders a machine's name as adjacent text runs.
                const visibleText = row ? findAllHostTestInstances(row, node => !node.props['aria-hidden'])
                    .flatMap(node => node.children.filter(child => typeof child === 'string'))
                    .join('').replace(/\u00a0/g, ' ') : '';
                expect(visibleText).toContain(machineName);
            }, { timeout: 5000 });
            expect(storage.getState().isDataReady).toBe(false);
            expect(machineResponses).toBe(1);
            return;
        }
        if (connection === 'slow') {
            await accountReadStarted.promise;
            await paint();
            expect(curtain()).toBe('up');
            expect(admit()).toBe(0);
            expect(retry()).toBeNull();
            expect(readHomeShownUnavailable(null)).toBe(false);
            expect(screen.findAllByTestId('workspace-account-restoring')).not.toHaveLength(0);
            await act(async () => { accountRead.resolve(); });
        }
        if (connection === 'interrupted-first-key-unanswered') {
            // The replay fails again while the encryption settings are on screen. One answer: the Finish dialog.
            const finishDialogs = () => shownDialogs.mock.calls.filter(([dialog]) => 'abandon' in (dialog.props ?? {}));
            await vi.waitFor(() => expect(finishDialogs()).toHaveLength(1), { timeout: 8000 });
            await vi.waitFor(() => expect(screen.findByTestId('settings-account-encryption-mode-switch')).not.toBeNull(), { timeout: 8000 });
            await act(async () => { await new Promise(resolve => setTimeout(resolve, 1500)); });
            expect(shownErrors).not.toHaveBeenCalled();
            expect(finishDialogs()).toHaveLength(1);
            return;
        }
        if (firstKey) {
            const { TokenStorage } = await import('@/auth/storage/tokenStorage');
            // The reloaded page saves the key its Home already uses, without asking the person to sign in.
            await vi.waitFor(async () => expect(await TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId: restore.serverId }))
                .toMatchObject({ secret: firstKey.proposedCredentials.secret }), { timeout: 8000 });
            // The record goes only after the key is saved.
            await vi.waitFor(async () => expect((await TokenStorage.readPendingExternalAuthStateForServerUrl(serverUrl, { serverId: restore.serverId })).value).toBeNull(), { timeout: 8000 });
            await vi.waitFor(() => expect(admit()).toBe(1), { timeout: 8000 });
            expect(screen.findHostByTestId('home-admission-restore')).toBeNull();
            return;
        }
        await vi.waitFor(() => expect(admit()).toBe(1), { timeout: 5000 });
        if (dualCarrier) {
            expect(browserCarrierBoundary.acquire).not.toHaveBeenCalled();
            expect(authenticatedRequests.some(url => new URL(url).pathname === '/v1/auth/ping')).toBe(true);
            expect(authenticatedRequests.some(url => new URL(url).pathname === '/v1/account/encryption/currentness')).toBe(true);
            expect(authenticatedRequests.every(url => new URL(url).origin === serverUrl)).toBe(true);
            expect(screen.findHostByTestId('home-unreachable')).toBeNull();
        }
        await vi.waitFor(() => expect(storage.getState().isDataReady).toBe(true));
        expect(retry()).toBeNull();
        if (renewalUnavailable) {
            const { invalidateAllServerReachabilitySupervisors } = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
            const { areCredentialsEqual, TokenStorage } = await import('@/auth/storage/tokenStorage');
            const state = () => peekServerReachabilityState(serverUrl, credentials.token);
            const stored = () => TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId: restore.serverId });
            const key = connection === 'refused-key';
            const serverIdentityId = descriptorIdentity;
            const features = createRootLayoutFeaturesResponse({ capabilities: {
                serverIdentity: { serverIdentityId }, auth: { keyChallenge: { v2: true } },
            } });
            if (key) publicFeatures = features;
            const renewalPath = key ? '/v1/auth/challenge' : '/v1/auth/refresh-credential';
            const renewedToken = createAccountTokenForTests(accountId, {
                currentAccount: true, signInId: key ? 'recovery-key-device' : 'paired-device',
                expiresAtSeconds: ACCOUNT_TOKEN_FOR_TESTS_EXPIRES_AT_SECONDS + 1,
            });
            let outage = true;
            let limitUntil: number | undefined;
            let renewalCount = 0;
            let announcedRetryAt: number | undefined;
            let liftLimit = false;
            liveAnswer = (path, authorization) => {
                if (outage) throw new TypeError('Failed to fetch');
                if (path === renewalPath) {
                    renewalCount++;
                    limitUntil ??= Date.now() + 2000;
                    if (!liftLimit && Date.now() < (announcedRetryAt ?? limitUntil)) {
                        if (renewalUnavailable === 'network') throw new TypeError('Failed to fetch');
                        if (renewalUnavailable === 'gateway') {
                            return Response.json({ error: 'invalid_refresh_credential', gateway: true }, { status: 401 });
                        }
                        const retryAfterSeconds = !key && renewalUnavailable === 429 && renewalCount > 1 ? 30 : 2;
                        announcedRetryAt = Date.now() + retryAfterSeconds * 1_000;
                        return new Response(null, { status: renewalUnavailable, headers: { 'Retry-After': String(retryAfterSeconds) } });
                    }
                    if (!key) return Response.json({ token: renewedToken, refreshCredential: 'hpr1.paired-device.next' });
                    return Response.json({ challengeId: 'cmrenewalsignin00000000001', nonce: Buffer.alloc(32, 1).toString('base64'),
                        issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
                        audience: { origin: serverUrl, serverIdentityId } });
                }
                if (path === '/v1/auth') return Response.json({ success: true, token: renewedToken });
                if (authorization === `Bearer ${credentials.token}`) {
                    return Response.json({ error: 'invalid_token' }, { status: 401 });
                }
                return undefined;
            };
            await act(async () => { await invalidateAllServerReachabilitySupervisors(); });
            await vi.waitFor(() => expect(retry()).not.toBeNull(), { timeout: 8000 });
            outage = false;
            await act(async () => { window.dispatchEvent(new Event('online')); });
            await vi.waitFor(() => expect(renewalCount).toBeGreaterThan(0));
            try {
                await vi.waitFor(() => {
                    expect(state()?.phase).toBe('offline');
                    expect(state()?.nextRetryAt).toEqual(expect.any(Number));
                    if (renewalUnavailable === 429 || renewalUnavailable === 503) {
                        expect(state()?.nextRetryAt).toBeGreaterThanOrEqual(limitUntil!);
                    }
                }, { timeout: 1000 });
                expect(areCredentialsEqual(await stored(), credentials)).toBe(true);
                expect(screen.findHostByTestId('home-admission-restore')).toBeNull();
                expect(retry()).not.toBeNull();
                const countAtWait = renewalCount;
                if (renewalUnavailable === 429 && !key) {
                    const firstRetryAt = state()!.nextRetryAt!;
                    await act(async () => { await pressTestInstanceAsync(retry()); });
                    await vi.waitFor(() => {
                        expect(renewalCount).toBe(countAtWait + 1);
                        expect(state()?.phase).toBe('offline');
                        expect(state()?.nextRetryAt).toBeGreaterThan(firstRetryAt);
                        expect(state()?.nextRetryAt).toBeGreaterThanOrEqual(announcedRetryAt!);
                    }, { timeout: 1_000 });
                    expect(areCredentialsEqual(await stored(), credentials)).toBe(true);
                    const secondRetryAt = state()!.nextRetryAt!;
                    liftLimit = true;
                    await act(async () => { await pressTestInstanceAsync(retry()); });
                    await vi.waitFor(async () => expect((await stored())?.token).toBe(renewedToken));
                    expect(renewalCount).toBe(countAtWait + 2);
                    expect(Date.now()).toBeLessThan(secondRetryAt);
                } else if (renewalUnavailable === 429) {
                    // The Home stands in for the network boundary and records every request before its wait expires.
                    expect(countAtWait).toBe(1);
                }
                await vi.waitFor(async () => {
                    expect((await stored())?.token === renewedToken).toBe(true);
                    expect(peekServerReachabilityState(serverUrl, renewedToken)?.phase ?? state()?.phase).toBe('online');
                }, { timeout: 12000 });
                expect(admit()).toBe(1);
                if (renewalUnavailable === 429 && key) expect(renewalCount).toBe(2);
            } finally {
                liftLimit = true;
            }
            return;
        }
        if (refusedSignIn) {
            const { invalidateAllServerReachabilitySupervisors } = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
            const { registerMountedTabUnsavedChangesGuard } = await import('@/utils/navigation/runGuardedNavigation');
            const { loadMachineDisplayWarmCacheEntries, saveMachineDisplayWarmCacheEntries } = await import('@/sync/domains/state/warmCachePersistence');
            const { TokenStorage } = await import('@/auth/storage/tokenStorage');
            const phase = () => peekServerReachabilityState(serverUrl, credentials.token)?.phase;
            const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 1500)); });
            const recheck = async (answer: typeof liveAnswer) => {
                liveAnswer = answer;
                await act(async () => { await invalidateAllServerReachabilitySupervisors(); });
            };
            const card = () => screen.findHostByTestId('home-admission-restore');
            const stored = () => TokenStorage.getCredentialsForServerUrl(serverUrl, { serverId: restore.serverId });
            const cached = () => Object.keys(loadMachineDisplayWarmCacheEntries(restore.serverId, accountId));
            saveMachineDisplayWarmCacheEntries(restore.serverId, accountId, { 'machine-seen-before': {
                machineId: 'machine-seen-before', updatedAt: 1, active: true, activeAt: 1, revokedAt: null, metadataVersion: 1,
                displayName: 'Seen before', host: 'seen-before', homeDir: '/home/seen' } });
            expect(cached()).toEqual(['machine-seen-before']);
            const asked = vi.spyOn(Modal, 'alert').mockImplementation(() => 'unsaved');
            // A dialog drawn above the workspace, such as a transcript table.
            const dialogs = new Set<string>();
            const releaseDialogs = Modal.registerProvider({ isRoot: true, showModal: () => { dialogs.add('table'); return 'table'; },
                hideModal: id => { dialogs.delete(id); }, hideAllModals: () => { dialogs.clear(); }, updateCustomModalProps: () => {} });
            Modal.show({ component: () => null });
            const draft = { saved: 0 };
            const releaseDraft = registerMountedTabUnsavedChangesGuard('cold', { isDirtyRef: { current: true }, tag: 'draft',
                requestDecision: async () => 'keepEditing', preparePresentationTransfer: () => { draft.saved += 1; return true; } });
            await act(async () => { screen.root.findByType('Editor').props.onChangeText('unsaved'); });
            const staysOpen = async (why: string) => {
                await settle();
                expect(card(), why).toBeNull();
                expect(admit(), why).toBe(1);
                expect(dialogs.size, why).toBe(1);
                expect(screen.root.findByType('Editor').props.text, why).toBe('unsaved');
            };
            try {
                await recheck(() => { throw new TypeError('Failed to fetch'); });
                await vi.waitFor(() => expect(phase()).toBe('offline'), { timeout: 8000 });
                await staysOpen('an unreachable Home');
                await recheck(() => new Response(null, { status: 503 }));
                await staysOpen('a failing Home');
                if (connection === 'refused-paired') {
                    // The bearer is refused, but its renewal only failed: the Home hasn't ended this sign-in.
                    await recheck(path => path === '/v1/auth/refresh-credential' ? new Response(null, { status: 503 })
                        : Response.json({ error: 'invalid_token' }, { status: 401 }));
                    await staysOpen('a renewal that failed');
                    await recheck(() => Response.json({ ok: true }));
                }
                if (keySignInUnavailable) {
                    const describe = (serverIdentityId: string, enabled: boolean) => {
                        const features = createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId } } });
                        return { ...features, features: { ...features.features, auth: { ...features.features.auth,
                            login: { ...features.features.auth.login, keyChallenge: { enabled } } } },
                        capabilities: { ...features.capabilities, auth: { ...features.capabilities.auth, keyChallenge: { v2: false } } } };
                    };
                    // A Home that is still starting doesn't know itself yet, and offers this sign-in a moment later.
                    // The connection fixture fills in a missing identity, so this answer names one no Home can have.
                    publicFeatures = describe('still-starting', true);
                    await recheck(() => Response.json({ error: 'invalid_token' }, { status: 401 }));
                    await staysOpen('a Home that is still starting');
                    await recheck(() => Response.json({ ok: true }));
                    publicFeatures = describe(`srv_cold_${connection}`, connection === 'refused-no-challenge');
                }
                // Another device revoked this one: the bearer and its renewal are both refused.
                if (connection === 'refused-0.2') {
                    publicFeatures = createRootLayoutFeaturesResponse({
                        features: { auth: { login: { keyChallenge: { enabled: false } } } },
                    });
                }
                if (isRefusedKey) {
                    // Signing in again with the key is refused as well, because the revoked sign-in can't be replaced.
                    const serverIdentityId = `srv_cold_${connection}`;
                    const features = createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId } } });
                    publicFeatures = { ...features, capabilities: { ...features.capabilities, auth: { ...features.capabilities.auth, keyChallenge: { v2: true } } } };
                    await recheck(() => Response.json({ ok: true }));
                    await vi.waitFor(() => expect(phase()).toBe('online'), { timeout: 8000 });
                    await staysOpen('a Home that is back');
                    let keyExchanges = 0;
                    let failsExchange = connection === 'refused-key-request';
                    liveAnswer = path => {
                        if (path === '/v1/auth/challenge') return Response.json({ challengeId: 'cmrevokedsignin00000000001', nonce: Buffer.alloc(32, 1).toString('base64'),
                            issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
                            audience: { origin: serverUrl, serverIdentityId } });
                        if (path === '/v1/auth') { keyExchanges += 1; return failsExchange ? new Response(null, { status: 503 }) : Response.json({ error: 'Invalid token' }, { status: 401 }); }
                        // While the person is idle the live connection alone tells: no other request gets an answer.
                        return connection === 'refused-key' ? new Promise<Response>(() => {}) : Response.json({ error: 'invalid_token' }, { status: 401 });
                    };
                    if (connection === 'refused-key') {
                        // Idle: the Home closes the socket and refuses the next one, and nothing else is sent.
                        socketRefused = true;
                        const closed = activeSocket!;
                        await act(async () => {
                            closed.connected = false;
                            for (const listener of closed.listeners('disconnect')) listener('io server disconnect');
                        });
                    } else {
                        // The live connection didn't tell: the person's next click is what the Home refuses.
                        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
                        const click = () => act(async () => {
                            const account = await captureLazyActionAccountContext(restore.serverId);
                            try {
                                if (failsExchange) {
                                    const { HomeSignInRenewalUnavailableError } = await import('@/sync/runtime/connectivity/transientConnectivityErrors');
                                    await expect(account.request('/v1/projects/sources')).rejects.toBeInstanceOf(HomeSignInRenewalUnavailableError);
                                } else {
                                    expect((await account.request('/v1/projects/sources')).status).toBe(401);
                                }
                            } finally {
                                account.dispose();
                            }
                        });
                        await click();
                        expect(keyExchanges).toBeGreaterThan(0);
                        // The live connection can also hit the refused bearer while a request is recovering it.
                        socketRefused = true;
                        const closed = activeSocket!;
                        await act(async () => {
                            closed.connected = false;
                            for (const listener of closed.listeners('disconnect')) listener('io server disconnect');
                        });
                        await vi.waitFor(() => expect(phase()).toBe('offline'), { timeout: 8000 });
                        await staysOpen('a renewal the Home could not answer');
                        failsExchange = false;
                    }
                    await vi.waitFor(() => expect(card()).not.toBeNull(), { timeout: 8000 });
                    expect(keyExchanges).toBeGreaterThan(0);
                    liveAnswer = () => Response.json({ error: 'invalid_token' }, { status: 401 });
                } else await recheck(path => {
                    const error = path === '/v1/auth/refresh-credential' ? 'invalid_refresh_credential'
                        : connection === 'refused-0.2' ? 'Invalid token' : 'invalid_token';
                    return Response.json({ error }, { status: 401 });
                });
                await vi.waitFor(() => expect(card()).not.toBeNull(), { timeout: 8000 });
                expect(admit()).toBe(0);
                expect(dialogs.size, 'an open dialog leaves with the workspace').toBe(0);
                expect(screen.root.findAllByType('Editor')).toHaveLength(0);
                expect(asked).not.toHaveBeenCalled();
                expect(draft.saved).toBeGreaterThan(0);
                expect(await stored()).toEqual(credentials);
                expect(cached()).toEqual([]);
                const sent = authenticatedRequests.length;
                const sinceRefused = () => authenticatedRequests.slice(sent).map(url => new URL(url).pathname);
                await settle();
                expect(sinceRefused(), 'nothing keeps sending it').toEqual([]);
                await act(async () => { window.dispatchEvent(new Event('online')); });
                await settle();
                expect(sinceRefused(), 'a returning network asks once').toEqual(['/v1/auth/ping']);
                // The next launch goes to the card. The workspace never shows on the way.
                let shown = 0;
                const watch = setInterval(() => { shown += admit(); }, 5);
                try {
                    await screen.update(<App boot={false} key="relaunched" />);
                    await settle();
                } finally { clearInterval(watch); }
                expect(card()).not.toBeNull();
                expect(admit() + shown).toBe(0);
                expect(await stored()).toEqual(credentials);
            } finally { releaseDraft(); releaseDialogs(); asked.mockRestore(); }
            return;
        }
        if (connection === 'second-tab-home-list') {
            const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
            const editor = () => screen.root.findByType('Editor');
            await act(async () => { editor().props.onChangeText('half a sentence'); });
            // Another tab read the Home again and saved what it announced: the same address under a newer revision.
            const area = window.localStorage;
            const homes = JSON.parse(area.getItem('server-profiles:server-state-v1')!) as { servers: Record<string, { createdAt: number; serverIdentityId?: string }> };
            const [profileId, profile] = Object.entries(homes.servers).find(([, home]) => home.serverIdentityId === descriptorIdentity)!;
            const key = 'server-profiles:home-descriptor-cache-v1';
            const newValue = JSON.stringify({ [profileId]: { profileCreatedAt: profile.createdAt, descriptor: { v: 1, homeServerIdentityId: descriptorIdentity,
                canonicalServerUrl: serverUrl, revision: 2, endpoints: [{ kind: 'https', url: serverUrl }] } } });
            await act(async () => {
                area.setItem(key, newValue);
                window.dispatchEvent(Object.assign(new Event('storage'), { key, oldValue: null, newValue, storageArea: area }));
                await new Promise(resolve => setTimeout(resolve, 2500));
            });
            expect(getActiveServerSnapshot().connectionDescriptorRevision, 'this tab learned of the revision').toBe(2);
            expect(editor().props.text).toBe('half a sentence');
            expect(admit()).toBe(1);
            return;
        }
        if (isSecondTabKey) {
            const secret = Buffer.alloc(32, 7).toString('base64url');
            const answers = vi.spyOn(Modal, 'alert').mockImplementation(() => 'unsaved');
            const editor = () => screen.root.findByType('Editor');
            const type = (text: string) => act(async () => { editor().props.onChangeText(text); });
            const answer = (text: string) => act(async () => {
                await answers.mock.calls.at(-1)![2]!.find(button => button.text === text)!.onPress!();
            });
            // Both tabs keep this Home's sign-in in the browser's shared storage.
            const area = window.localStorage;
            const key = `auth_credentials__srv_${restore.serverId}`;
            expect(JSON.parse(area.getItem(key) ?? 'null'), 'the sign-in as this tab saved it').toMatchObject({ token });
            const { resolveServerCredentialAccountScope } = await import('@/sync/domains/scope/serverCredentialAccountScope');
            /** What any reader of this Home does, such as a list or an Action. */
            const readSignIn = async () => {
                await act(async () => { await resolveServerCredentialAccountScope(restore.serverId); });
                await paint();
                await act(async () => { await new Promise(resolve => setTimeout(resolve, 500)); });
            };
            // Another tab finished the setup: the shared storage now holds this Account's sign-in with its key.
            // This tab's own reads can meet the key before the browser tells it that the storage changed.
            const gainKey = () => act(async () => {
                const newValue = JSON.stringify({ token, secret });
                encryptedCurrentness = createAccountEncryptionCurrentnessFixtureForCredentials({ token, secret });
                area.setItem(key, newValue);
            });
            const hearOfKey = () => act(async () => {
                window.dispatchEvent(Object.assign(new Event('storage'), { key, oldValue: JSON.stringify({ token }), newValue: area.getItem(key), storageArea: area }));
            });
            await type('half a sentence');
            await readSignIn();
            await gainKey();
            await readSignIn();
            expect(editor().props.text, 'a read that meets the key first').toBe('half a sentence');
            await hearOfKey();
            await vi.waitFor(() => expect(answers).toHaveBeenCalledTimes(1), { timeout: 8000 });
            expect(editor().props.text).toBe('half a sentence');
            // While the question is open the Home announces the change, the socket reconnects and the sign-in is applied again.
            const socket = activeSocket;
            if (!socket) throw new Error('The open workspace must have a socket');
            const { switchConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
            for (const [event, happens] of [
                ['the Home announces encryption', async () => { deliverServerSocketUpdate(socket, { id: 'encryption-on', seq: 2, createdAt: Date.now(),
                    body: { t: 'update-account', id: accountId, encryptionCurrentness: encryptedCurrentness } }); }],
                ['the socket reconnects', async () => {
                    socket.connected = false;
                    for (const listener of socket.listeners('disconnect')) listener('transport close');
                    socket.connect();
                }],
                ['the sign-in is applied again', async () => { await switchConnectionToActiveServer(); await getCurrentAuth()?.refreshFromActiveServer(); }],
            ] as const) {
                await act(happens);
                await readSignIn();
                expect(editor().props.text, event).toBe('half a sentence');
                expect(answers, event).toHaveBeenCalledTimes(1);
            }
            await answer('Keep editing');
            await paint();
            // The tab stays usable with everything typed.
            expect(admit()).toBe(1);
            await type('half a sentence, and more');
            expect(editor().props.text).toBe('half a sentence, and more');
            expect(getCurrentAuth()?.credentials).toEqual({ token });
            await readSignIn();
            expect(editor().props.text, 'a read after Keep editing').toBe('half a sentence, and more');
            // Saving needs the key this tab has not loaded, so the person is told how to keep the text.
            const { createArtifactActionsClient } = await import('@/components/artifacts/artifactActionsClient');
            const { presentArtifactActionFailure } = await import('@/components/artifacts/artifactActionFailure');
            const { t } = await import('@/text');
            const saved = await createArtifactActionsClient({ serverId: restore.serverId, accountId })
                .createArtifact({ header: { title: 'Draft' }, body: 'half a sentence, and more' });
            if (!('failure' in saved)) throw new Error('A tab without the key must not save');
            expect(presentArtifactActionFailure(saved.failure, 'generic').reason).toBe(t('settingsAccount.keyAddedInAnotherTab'));
            // This tab knows of no key, so signing out here must not take the saved one with it.
            await act(async () => {
                await expect(getCurrentAuth()!.logout({ target: { serverId: restore.serverId, serverUrl }, expectedCredentials: { token } }))
                    .rejects.toThrow('Failed to remove active Home credentials');
            });
            expect(JSON.parse(area.getItem(key) ?? 'null')).toMatchObject({ token, secret });
            const { invalidateAllServerReachabilitySupervisors, peekServerReachabilityState } = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
            const recheck = async (answer: typeof liveAnswer) => {
                liveAnswer = answer;
                await act(async () => { await invalidateAllServerReachabilitySupervisors(); });
                await act(async () => { await new Promise(resolve => setTimeout(resolve, 1500)); });
            };
            const refusesAll = () => Response.json({ error: 'invalid_token' }, { status: 401 });
            const signInCard = () => screen.findHostByTestId('home-admission-restore');
            if (connection === 'second-tab-key-revoked') {
                await recheck(refusesAll);
                await vi.waitFor(() => expect(signInCard()).not.toBeNull(), { timeout: 8000 });
                expect(admit()).toBe(0);
                expect(JSON.parse(area.getItem(key) ?? 'null')).toMatchObject({ token, secret });
                answers.mockRestore();
                return;
            }
            // Only the other tab renews. A sign-in that expired first closes nothing here.
            const { parseTokenPayload } = await import('@/utils/auth/parseToken');
            const expired = vi.spyOn(Date, 'now').mockReturnValue(Number(parseTokenPayload(token).exp) * 1000 + 1);
            try {
                await recheck(refusesAll);
                expect(peekServerReachabilityState(serverUrl, token)?.phase).toBe('auth_failed');
                expect(signInCard(), 'an expired sign-in').toBeNull();
                expect(editor().props.text, 'an expired sign-in').toBe('half a sentence, and more');
            } finally { expired.mockRestore(); }
            // Then the other tab renews: this one goes on with the renewed sign-in, still without the key.
            const renewedToken = createAccountTokenForTests(accountId, { ...secondTabSignIn, expiresAtSeconds: Number(parseTokenPayload(token).exp) + 60 });
            area.setItem(key, JSON.stringify({ token: renewedToken, secret }));
            await recheck((_path, authorization) => authorization === `Bearer ${renewedToken}` ? Response.json({ ok: true }) : refusesAll());
            await vi.waitFor(() => expect(getCurrentAuth()?.credentials).toEqual({ token: renewedToken }), { timeout: 8000 });
            await vi.waitFor(() => expect(peekServerReachabilityState(serverUrl, token)?.phase).toBe('online'), { timeout: 8000 });
            expect(signInCard(), 'a renewed sign-in').toBeNull();
            expect(editor().props.text, 'a renewed sign-in').toBe('half a sentence, and more');
            liveAnswer = null;

            await hearOfKey();
            await vi.waitFor(() => expect(answers).toHaveBeenCalledTimes(2), { timeout: 8000 });
            await answer('Discard');
            await vi.waitFor(() => expect(getCurrentAuth()?.credentials).toMatchObject({ secret }), { timeout: 8000 });
            await vi.waitFor(() => expect(admit()).toBe(1), { timeout: 8000 });
            expect(screen.findHostByTestId('home-admission-restore')).toBeNull();
            answers.mockRestore();
            return;
        }
        if (liveOptIn) {
            const socket = activeSocket;
            if (!socket?.connected) throw new Error('The rendered Plain workspace must have an active user socket');
            const { registerMountedTabUnsavedChangesGuard } = await import('@/utils/navigation/runGuardedNavigation');
            const { HomeStartupReachabilityGate } = await import('@/components/navigation/connectionStatus/HomeReachabilityGate');
            const { TokenStorage } = await import('@/auth/storage/tokenStorage');
            const now = Date.now();
            let seq = 1;
            const publishMode = (id: string, version: number) => act(async () => {
                const encryptionCurrentness = { ...createLegacyAccountEncryptionCurrentnessFixture({ secret: new Uint8Array(32).fill(17) }),
                    version, updatedAt: now + version };
                if (id === accountId) encryptedCurrentness = encryptionCurrentness;
                deliverServerSocketUpdate(socket, { id: `mode-change-${++seq}`, seq, createdAt: now, body: { t: 'update-account', id, encryptionCurrentness } });
            });
            window.history.replaceState(null, '', '/?panel=notes');
            const isDirtyRef = { current: true };
            const requestDecision = vi.fn(async () => 'keepEditing' as const);
            const releaseEditor = registerMountedTabUnsavedChangesGuard('cold', { isDirtyRef, requestDecision, tag: 'live opt-in editor' });
            try {
                await publishMode('another-account', 2);
                await paint();
                expect(requestDecision).not.toHaveBeenCalled();
                expect(admit()).toBe(1);
                // An unsaved editor keeps its page until the person lets it go.
                await publishMode(accountId, 2);
                await vi.waitFor(() => expect(requestDecision).toHaveBeenCalledTimes(1));
                await paint();
                expect(screen.findHostByTestId('home-admission-restore')).toBeNull();
                expect(admit()).toBe(1);
                isDirtyRef.current = false;
                await publishMode(accountId, 3);
                await vi.waitFor(() => expect(screen.findHostByTestId('home-admission-restore')).not.toBeNull(), { timeout: 8000 });
                expect(admit()).toBe(0);
                expect(getCurrentAuth()?.isAuthenticated).toBe(true);
                expect(screen.root.findByType(HomeStartupReachabilityGate).props.returnTo).toBe('/?panel=notes');
                // Native draws the same answer over its mounted navigator, in the open app and after a restart.
                const { Platform } = await import('react-native');
                const { router } = await import('expo-router');
                const push = vi.spyOn(router, 'push').mockImplementation(() => {});
                const web = Platform.OS;
                try {
                    Platform.OS = 'ios';
                    const { switchConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
                    const reapply = () => act(async () => { await switchConnectionToActiveServer(); });
                    for (const launch of ['open', 'restarted']) {
                        await screen.update(<App boot={false} key={launch === 'open' ? undefined : launch} />);
                        // The previous card can outlive the launch for a moment. Judge what the reapplied sign-in shows.
                        if (launch === 'restarted') await reapply();
                        await vi.waitFor(() => expect(screen.findHostByTestId('home-admission-restore'), launch).not.toBeNull(), { timeout: 8000 });
                        expect(admit(), launch).toBe(1);
                        push.mockClear();
                        await screen.pressByTestIdAsync('home-admission-restore');
                        expect(push, launch).toHaveBeenCalledWith(expect.objectContaining({
                            params: expect.objectContaining({ recoveryProfile: restore.serverId }) }));
                    }
                    // The Home's first message is lost. The next connection still brings the card back.
                    firstMessageLost = true;
                    await reapply();
                    await paint();
                    expect(screen.findHostByTestId('home-admission-restore'), 'first message lost').toBeNull();
                    firstMessageLost = false;
                    const dropped = activeSocket;
                    if (!dropped) throw new Error('The reapplied sign-in must open a socket');
                    await act(async () => {
                        dropped.connected = false;
                        for (const listener of dropped.listeners('disconnect')) listener('transport close');
                        dropped.connect();
                    });
                    await vi.waitFor(() => expect(screen.findHostByTestId('home-admission-restore'), 'reconnected').not.toBeNull(), { timeout: 8000 });
                } finally {
                    Platform.OS = web;
                    push.mockRestore();
                }
                await screen.update(<App boot={false} key="restarted" />);
                // The same Home, signed out: its public page shows no Account verdict.
                await act(async () => {
                    expect(await TokenStorage.removeCredentialsForServerUrl(serverUrl, { serverId: restore.serverId })).toBe(true);
                });
                await vi.waitFor(() => expect(getCurrentAuth()?.isAuthenticated).toBe(false), { timeout: 8000 });
                await paint();
                expect(screen.findHostByTestId('home-admission-restore')).toBeNull();
                expect(admit()).toBe(1);
            } finally { releaseEditor(); }
        }
    } finally {
        accountRead.resolve();
        releaseRetiredRead.resolve();
        releaseBlockedRead.resolve();
        releasePublicIdentity.resolve();
        carrierVerification.resolve();
        releaseRenewal.resolve();
        fade.resolve();
        browserCarrierBoundary.acquire.mockReset();
        inventoryDemand?.mockRestore();
        if (!unmounted) await screen.unmount();
        finishLaunchCurtain();
        await restore.dispose();
        window.history.replaceState(null, '', previousHref);
        vi.unstubAllGlobals();
    }
}
