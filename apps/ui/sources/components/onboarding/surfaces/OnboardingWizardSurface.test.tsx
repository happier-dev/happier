import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { HomeConnectionDescriptorV1Schema } from '@happier-dev/protocol/auth/accountDirectory';
import { parseRelayAccessConfig, readBuiltinRelayAccessProviderId, type RelayAccessConfig } from '@happier-dev/cli-common/relayAccess/catalog';
import React from 'react';
import { act, type ReactTestInstance } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// These scenarios exercise the Cloud distributor; an unconfigured build has no hosted defaults.
vi.hoisted(() => {
    // Global setup may preload cli-common before this build fixture exists. Reload once at
    // collection so its captured Cloud URL and the runtime profile parser use the same build.
    vi.resetModules();
    vi.stubEnv('EXPO_PUBLIC_HAPPIER_BUILD_DEFAULT_PROFILE_JSON', JSON.stringify({
        home: { url: 'https://api.happier.dev' },
        accountService: { url: 'https://api.happier.dev' },
    }));
});

import type { IModal } from '@/modal';
import type { ServerProfile } from '@/sync/domains/server/serverProfiles';
import type { AuthEntryOptions } from '@/components/account/auth/useAuthEntryOptions';
import type { HomeAuthenticationAction } from '@/auth/capabilities/authMethodCapabilities';
import { PersonalHomeBootstrapRequestContext } from '@/components/personalHome/bootstrap/personalHomeBootstrapRequest';

import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { seedPersistedHomeProfilesForTests } from '@/dev/testkit/fixtures/persistedHomeProfiles';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';
import { createDesktopSecureStorageBoundary } from '@/dev/testkit/mocks/desktopSecureStorage';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createdSshHomeDescriptor } from '@/dev/testkit/harness/personalHomeOverSshHost';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('@/utils/web/reactDomCjs', async () =>
    (await import('@/dev/testkit/mocks/reactDomCjs')).createReactDomCjsRendererMock());
installDisconnectedServerSocketBoundary();

const reactNativeMockState = vi.hoisted(() => ({
    os: 'web' as 'web' | 'ios' | 'android',
    // The window is a platform boundary: a phone-sized one unless a case says otherwise.
    window: { width: 390, height: 844, scale: 1, fontScale: 1 },
}));



const desktopHostMockState = vi.hoisted(() => ({
    kind: 'tauri' as 'tauri' | 'electron' | null,
}));

function findAllInCurrentWizardBodyByType(screen: Readonly<{
    findByTestId: (testID: string) => ReactTestInstance | null;
    findAllByType: (type: never) => ReactTestInstance[];
}>, type: never): ReactTestInstance[] {
    const layer = screen.findByTestId('onboarding-wizard-body-transition-current-layer');
    if (!layer) return screen.findAllByType(type);
    // React collapses a simple memo wrapper to its inner component fiber, as the screen queries do.
    const exact = layer.findAllByType(type);
    const memo = type as { $$typeof?: symbol; type?: unknown } | null;
    return exact.length === 0 && memo?.$$typeof === Symbol.for('react.memo') && memo.type
        ? layer.findAllByType(memo.type as never)
        : exact;
}

const expoRouterSpies = vi.hoisted(() => ({
    push: vi.fn(),
    replace: vi.fn(),
}));

const modalConfirmMock = vi.hoisted(() => vi.fn(async (_title?: string, _message?: string, _options?: unknown) => true));
const runtimeFetchMock = vi.hoisted(() => vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>());
const nativeTaskScene = vi.hoisted(() => ({
    nextResult: null as import('@happier-dev/protocol/system/tasks/spec').SystemTaskResult | null,
    inspectionResult: null as import('@happier-dev/protocol/system/tasks/spec').SystemTaskResult | null,
    specs: [] as Array<import('@happier-dev/protocol/system/tasks/spec').SystemTaskSpec & { taskId: string }>,
    /** The relay access provider the fixture's OS has been configured with (what a configure task persists). */
    relayAccessSelection: null as RelayAccessConfig | null,
}));
const nativeSecureStore = vi.hoisted(() => new Map<string, string>());

// The real production singleton constructs its runner over the canonical native process boundary.
vi.mock('@/components/systemTasks/createSystemTaskBridge', () => ({ createSystemTaskBridge: () => nativeTasks.bridge }));

installTokenStorageWebPlatformMocks({
    // This file switches to iOS as well as exercising the browser credential port.
    secureStore: () => ({
        getItemAsync: async (key: string) => nativeSecureStore.get(key) ?? null,
        setItemAsync: async (key: string, value: string) => { nativeSecureStore.set(key, value); },
        deleteItemAsync: async (key: string) => { nativeSecureStore.delete(key); },
    }),
});

// Replace the cached setup boundary after resetModules, before loading the UI graph.
vi.doMock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        useWindowDimensions: () => reactNativeMockState.window,
        Platform: {
            get OS() {
                return reactNativeMockState.os;
            },
        },
        AppState: {
            currentState: 'active',
            addEventListener: vi.fn(() => ({ remove: vi.fn() })),
        },
    });
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({
        params: () => Object.fromEntries(new URLSearchParams(globalThis.location?.search)),
        router: expoRouterSpies,
    }).module;
});
vi.mock('@/utils/platform/desktopHost', async importOriginal => ({
    ...await importOriginal<typeof import('@/utils/platform/desktopHost')>(),
    desktopHostKind: () => desktopHostMockState.kind,
    isDesktopHost: () => desktopHostMockState.kind !== null,
}));
vi.mock('@expo/vector-icons', () => ({
    Ionicons: 'Ionicons',
}));
vi.mock('@expo/vector-icons/Ionicons', () => ({
    default: 'Ionicons',
    Ionicons: 'Ionicons',
}));
const modalShowMock = vi.hoisted(() => vi.fn<IModal['show']>((config) => {
    queueMicrotask(() => config.onRequestClose?.());
    return 'wizard-modal';
}));
const modalAlertAsyncMock = vi.hoisted(() => vi.fn<IModal['alertAsync']>());

vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({
        spies: {
            show: modalShowMock,
            confirm: (title, message, options) => modalConfirmMock(title, message, options),
            alert: () => undefined,
            alertAsync: modalAlertAsyncMock,
        },
    }).module;
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({
        translate: (key: string, params?: Record<string, unknown>) => {
            if (!params) return key;
            const values = Object.values(params)
                .map((value) => String(value))
                .join(' ');
            return values ? `${key} ${values}` : key;
        },
    });
});
vi.mock('@/text/i18n', () => ({
    DEFAULT_LANGUAGE: 'en',
    SUPPORTED_LANGUAGE_CODES: ['en'],
    SUPPORTED_LANGUAGES: { en: { code: 'en', nativeName: 'English', englishName: 'English' } },
    getAllTranslationKeys: () => [],
    getLanguageEnglishName: () => 'English',
    getLanguageNativeName: () => 'English',
    getPreferredLanguage: () => 'en',
    getTranslationValue: () => undefined,
    hasTranslation: () => false,
    setPreferredLanguageFromSettings: () => undefined,
    t: (key: string, params?: Record<string, unknown>) => {
        if (!params) return key;
        const values = Object.values(params)
            .map((value) => String(value))
            .join(' ');
        return values ? `${key} ${values}` : key;
    },
    tLoose: (key: string) => key,
}));

const configuredServerEnvKeys = [
    'EXPO_PUBLIC_HAPPIER_SERVER_URL', 'EXPO_PUBLIC_HAPPY_SERVER_URL', 'EXPO_PUBLIC_SERVER_URL',
    'EXPO_PUBLIC_HAPPY_PRECONFIGURED_SERVERS', 'EXPO_PUBLIC_HAPPY_SERVER_CONTEXT',
] as const;
const originalServerEnvironment = new Map(configuredServerEnvKeys.map(key => [key, process.env[key]]));
for (const key of configuredServerEnvKeys) process.env[key] = '';

const { createManualSystemTaskBridge } = await import('@/dev/testkit/harness/manualSystemTaskRunner');
const nativeTasks = createManualSystemTaskBridge();
const startNativeTask = nativeTasks.bridge.start.getMockImplementation()!;
const subscribeNativeTask = nativeTasks.bridge.subscribe.getMockImplementation()!;
nativeTasks.bridge.start.mockImplementation(async (spec) => {
    const taskId = await startNativeTask(spec);
    nativeTaskScene.specs.push({ ...spec, taskId });
    return taskId;
});
const relayAccessSnapshot = (selection: RelayAccessConfig | null): import('@happier-dev/protocol/system/tasks/spec').SystemTaskJsonValue => selection
    ? { configured: true, providerId: readBuiltinRelayAccessProviderId(selection.provider), selection,
        status: { state: 'enabled', shareUrl: null, details: null } }
    : { configured: false, providerId: null, selection: null, status: { state: 'disabled', shareUrl: null, details: null } };
nativeTasks.bridge.subscribe.mockImplementation(async (taskId, listener) => {
    const dispose = await subscribeNativeTask(taskId, listener);
    const spec = nativeTaskScene.specs.find(entry => entry.taskId === taskId);
    const data: import('@happier-dev/protocol/system/tasks/spec').SystemTaskJsonValue = spec?.kind === 'relay.runtime.status.v1' ? {
        installed: true, dataPresent: true, healthy: true, relayUrl: 'http://localhost:31337',
        service: { active: true, enabled: true },
    } : spec?.kind === 'daemon.service.status.v1' ? {
        serviceInstalled: false, daemonRunning: false, needsAuth: false, machineId: null,
    } : spec?.kind === 'daemon.service.relay.disconnect.v1' ? { outcome: 'no_service' }
        : spec?.kind === 'relay.access.configure.v1' && spec.params && typeof spec.params === 'object' && 'config' in spec.params
            ? relayAccessSnapshot(nativeTaskScene.relayAccessSelection = parseRelayAccessConfig(spec.params.config))
        : spec?.kind === 'relay.access.status.v1' ? relayAccessSnapshot(nativeTaskScene.relayAccessSelection)
        : spec?.kind === 'local.ssh.discoverConfiguredHosts.v1' ? { hosts: [] }
        : null;
    const inspection = spec?.params && typeof spec.params === 'object'
        && 'installPolicy' in spec.params && spec.params.installPolicy === 'skip';
    const result = spec?.kind === 'tailscale.ensureReady.v1'
        ? inspection ? nativeTaskScene.inspectionResult : nativeTaskScene.nextResult
        : null;
    if (result || data) queueMicrotask(() => nativeTasks.emitResult(taskId,
        result ? { ...result, taskId } : { protocolVersion: 1, taskId, ok: true, data },
    ));
    return dispose;
});

// Install transport/platform ports before evaluating the actual Home and UI graph.
const { createRootLayoutFeaturesResponse, flushHookEffects, renderHook, renderScreen: renderScreenWithProviders, standardCleanup } = await import('@/dev/testkit');
const { collectNodeText } = await import('@/dev/testkit/harness/toolViewTestHelpers');
const { createHomeGovernanceHarness, installHomeGovernanceBoundaries } = await import('@/dev/testkit/harness/homeGovernanceHarness');
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const profiles = await import('@/sync/domains/server/serverProfiles');
const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
const { storage } = await import('@/sync/domains/state/storageStore');
const { WizardModalShell } = await import('../ui/WizardModalShell');
const { clearPendingSetupIntent, getPendingSetupIntent } = await import('@/sync/domains/pending/pendingSetupIntent');
const { AuthProvider } = await import('@/auth/context/AuthContext');
const { RestoreIndexEmbedded } = await import('@/components/onboarding/restore/RestoreIndexEmbedded');
const { SecretKeyLoginEmbedded } = await import('@/components/onboarding/restore/SecretKeyLoginEmbedded');
const { RelayHostLocalChecklistStep } = await import('../checklists/relayHostLocal/RelayHostLocalChecklistStep');
const { RemoteSshChecklistStep } = await import('../checklists/remoteSsh/RemoteSshChecklistStep');
const { LocalRelayAccessControlSection } = await import('@/components/settings/server/localControl/LocalRelayAccessControlSection');
const { RelayAccessConfigFieldsStep } = await import('@/components/onboarding/steps/relayAccess/RelayAccessConfigFieldsStep');
const { RelayAccessTailscalePrerequisitesStep } = await import('@/components/onboarding/steps/relayAccess/RelayAccessTailscalePrerequisitesStep');
await import('./OnboardingWizardSurface');
const initialStorageState = storage.getState();

function SignedOutAuth({ children }: React.PropsWithChildren) {
    return <AuthProvider initialCredentials={null}>{children}</AuthProvider>;
}

function renderScreen(element: React.ReactElement) {
    const props = element.props;
    if (props && typeof props === 'object' && 'isDesktopShell' in props && props.isDesktopShell === false) desktopHostMockState.kind = null;
    return renderScreenWithProviders(element, { wrapper: SignedOutAuth });
}

let browser: Awaited<ReturnType<typeof installBrowserRuntimeForTests>> | null = null;
const savedHomes = new Map<string, ServerProfile>();
const originalStorageScope = process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE;

async function saveHomeProfiles(fixtures: readonly ServerProfile[]) {
    for (const fixture of fixtures) {
        const id = await homes.addHome({ name: fixture.name, serverUrl: fixture.serverUrl, accountId: null, active: false });
        const profile = profiles.getServerProfileById(id);
        if (!profile) throw new Error('The real profile owner did not save the Home');
        savedHomes.set(fixture.id, profile);
    }
}

function homeProfileRef(alias: string): string {
    if (alias === 'active') return profiles.getActiveServerSnapshot().serverId;
    return savedHomes.get(alias)?.id ?? alias;
}

function homeRowTestId(alias: string): string {
    return `onboarding-wizard-relay:profile:${homeProfileRef(alias)}`;
}

type RelayTileScreen = Readonly<{
    findByTestId(testID: string): ReactTestInstance | null;
    findAllByTestId(testID: string): ReactTestInstance[];
    pressByTestIdAsync(testID: string): Promise<void>;
}>;

/** A Home choice's SelectionTiles card: the actionable host that carries its checked and disabled state. */
function relayTile(screen: RelayTileScreen, testID: string): ReactTestInstance {
    const tile = screen.findAllByTestId(testID).reverse().find((node) => (
        typeof node.type === 'string' && node.props.accessibilityState != null
    ));
    if (!tile) throw new Error(`Home choice "${testID}" is not rendered as a tile`);
    return tile;
}

function isRelayTileChecked(screen: RelayTileScreen, testID: string): boolean {
    return relayTile(screen, testID).props.accessibilityState.checked === true;
}

function isRelayTileDisabled(screen: RelayTileScreen, testID: string): boolean {
    return relayTile(screen, testID).props.accessibilityState.disabled === true;
}

function relayTileText(screen: RelayTileScreen, testID: string): string[] {
    return relayTile(screen, testID).findAllByType('Text' as never).flatMap(collectNodeText);
}

async function pressRelayTile(screen: RelayTileScreen, testID: string): Promise<void> {
    const tile = relayTile(screen, testID);
    await act(async () => {
        await tile.props.onPress?.();
    });
}

async function focusHomeAtAddress(serverUrl: string, name: string = serverUrl) {
    if (!serverUrl) return;
    let profile = profiles.resolveUniqueServerProfileByUrl(serverUrl);
    if (!profile) {
        const id = await homes.addHome({ name, serverUrl, accountId: null, active: false });
        profile = profiles.getServerProfileById(id);
    }
    if (!profile) throw new Error('The real profile owner did not save the focused Home');
    await profiles.setActiveServerId(profile.id, { scope: 'device' });
}

function expectFocusedHome(serverUrl: string) {
    expect(profiles.getActiveServerSnapshot().serverUrl).toBe(serverUrl);
    expect(profiles.resolveUniqueServerProfileByUrl(serverUrl)).not.toBeNull();
}

const baseHomeTarget = { kind: 'saved_profile', profileRef: 'relay-profile' } as const;
const generatedKeyAuthenticationAction = {
    method: { id: 'key_challenge', enabledActions: [{ id: 'provision', mode: 'keyed' }] },
    action: { id: 'provision', mode: 'keyed' },
    execution: { kind: 'generated_key' },
} satisfies HomeAuthenticationAction;
const baseAuthOptions = {
    authenticationCatalog: {
        provenance: 'structured',
        methods: [generatedKeyAuthenticationAction.method],
    },
    authenticationActions: [generatedKeyAuthenticationAction],
    homePairingAvailable: true,
    authEntryUnavailable: false,
    homeTarget: baseHomeTarget,
    requestedHomeTarget: baseHomeTarget,
    homeLabel: 'Relay Home',
    observedHomeServerIdentityId: 'relay-profile',
    serverAvailability: 'ready' as const,
    serverUrlForCopy: 'https://relay.example.test',
    showAuthActions: true,
    retryServerCheck: vi.fn(),
} satisfies AuthEntryOptions;

const implicitHomeAuthOptions = { ...baseAuthOptions, requestedHomeTarget: undefined };

describe('OnboardingWizardSurface', () => {
    beforeEach(async () => {
        nativeSecureStore.clear();
        browser = await installBrowserRuntimeForTests({ url: 'https://app.happier.dev' });
        // The desktop credential owner uses OS-protected storage even in a web renderer.
        vi.stubGlobal('__TAURI_INTERNALS__', { invoke: createDesktopSecureStorageBoundary().invoke });
        process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = `wizard_${Date.now()}_${Math.random()}`;
        reactNativeMockState.os = 'web';
        for (const key of configuredServerEnvKeys) process.env[key] = '';

        desktopHostMockState.kind = 'tauri';
        // The real connection singleton survives each fixture browser/storage replacement.
        profiles.resetServerProfilesRuntimeForTests({ preserveGenerations: true });
        savedHomes.clear();
        await homes.reset();
        installHomeGovernanceBoundaries(homes);
        setRuntimeFetch((input, init) => runtimeFetchMock(input, init));
        runtimeFetchMock.mockReset().mockImplementation(async (input, init) => {
            const url = String(input);
            if (url.includes('https://unreachable-relay.example.test') && url.endsWith('/health')) return new Response(null, { status: 404 });
            if (url.endsWith('/health') || url.endsWith('/v1/auth/ping')) return Response.json({ status: 'ok' });
            if (url.endsWith('/v1/features') || url.endsWith('/v1/features/authenticated')) return Response.json(createRootLayoutFeaturesResponse());
            return homes.request(input, init);
        });
        await loadSyncSingletonForTests();
        clearPendingSetupIntent();
        nativeTaskScene.nextResult = null;
        nativeTaskScene.inspectionResult = null;
        nativeTaskScene.relayAccessSelection = null;
        nativeTaskScene.specs.length = 0;
        nativeTasks.bridge.start.mockClear();
        nativeTasks.bridge.cancel.mockClear();
        nativeTasks.bridge.respond.mockClear();
        expoRouterSpies.push.mockReset();
        expoRouterSpies.replace.mockReset();



        modalConfirmMock.mockReset().mockResolvedValue(true);
        modalAlertAsyncMock.mockReset().mockResolvedValue();
        modalShowMock.mockClear();
        storage.setState(initialStorageState, true);
    });

    it('exposes wizard state and navigation through the controller hook', async () => {
        const { useOnboardingWizardController } = await import('./useOnboardingWizardController');
        const hook = await renderHook(() => useOnboardingWizardController({
            layout: 'portrait',
            isDesktopShell: true,
            authEntryOptions: baseAuthOptions,
            accountContinuationIntent: { kind: 'enter', target: { kind: 'automatic' } },
            onAccountDirectoryKeyResult: vi.fn(),
        }));

        let controller = hook.getCurrent();
        expect(controller.stepId).toBe('welcome');
        expect(controller.currentStepIndex).toBe(0);
        expect(controller.stepCount).toBeGreaterThan(1);
        expect(controller.title).toBe('setupOnboarding.welcomeTitle');
        expect(controller.showBack).toBe(false);
        expect(controller.onBack).toBeNull();
        expect(controller.skipLabel).toBe('common.start');
        expect(controller.body).toBeTruthy();

        await act(async () => {
            controller.goToStep('relay_select');
        });
        await flushHookEffects({ cycles: 2, turns: 2 });

        controller = hook.getCurrent();
        expect(controller.stepId).toBe('relay_select');
        expect(controller.showBack).toBe(true);
        expect(controller.onBack).toEqual(expect.any(Function));
        expect(controller.skipLabel).toBe('common.skip');

        await act(async () => {
            controller.onBack?.();
        });
        await flushHookEffects({ cycles: 2, turns: 2 });

        controller = hook.getCurrent();
        expect(controller.stepId).toBe('welcome');
    });

    it('keeps the shared Open {Home} card when a Home sign-in from the wizard continuation enrolls the Home', async () => {
        const { useOnboardingWizardController } = await import('./useOnboardingWizardController');
        const { WelcomeDecisionPanel } = await import('../preAuth/WelcomeDecisionPanel');
        const { AccountDirectoryKeyLoginForm } = await import('@/components/account/auth/AccountDirectoryKeyLoginForm');
        const { AccountServiceHomeAuthenticationAdapter } = await import('@/components/account/auth/AccountServiceHomeAuthenticationAdapter');
        const { AccountServiceContinuation } = await import('@/components/account/auth/AccountServiceContinuation');
        type ElementWithProps = React.ReactElement<Record<string, unknown>>;
        const findElement = (node: React.ReactNode, type: unknown): ElementWithProps | null => {
            if (Array.isArray(node)) {
                for (const child of node) {
                    const found = findElement(child, type);
                    if (found) return found;
                }
                return null;
            }
            if (!React.isValidElement(node)) return null;
            const element = node as ElementWithProps;
            if (element.type === type) return element;
            return findElement(element.props.children as React.ReactNode, type);
        };
        const onAccountDirectoryKeyResult = vi.fn();
        const hook = await renderHook(() => useOnboardingWizardController({
            layout: 'portrait',
            isDesktopShell: true,
            authEntryOptions: baseAuthOptions,
            accountContinuationIntent: { kind: 'enter', target: { kind: 'automatic' } },
            onAccountDirectoryKeyResult,
        }));
        const welcome = findElement(hook.getCurrent().body, WelcomeDecisionPanel);
        await act(async () => {
            (welcome?.props.onContinueWithAccountServiceKey as (request: unknown) => void)({
                authority: { purpose: 'account_service', service: { endpointUrl: 'https://api.happier.dev', serverIdentityId: 'srv_cloud' } },
                execution: { kind: 'key_challenge' },
            });
        });
        await flushHookEffects({ cycles: 2, turns: 2 });
        const keyForm = findElement(hook.getCurrent().body, AccountDirectoryKeyLoginForm);
        const input = { intent: { kind: 'enter', target: { kind: 'automatic' } } };
        await act(async () => {
            (keyForm?.props.onOpenHomeAuthentication as (input: unknown, homeId: string, previous: unknown) => void)(
                input, 'home-b', { kind: 'explicit_target_not_linked', homeServerIdentityId: 'home-b' },
            );
        });
        await flushHookEffects({ cycles: 2, turns: 2 });
        const adapter = findElement(hook.getCurrent().body, AccountServiceHomeAuthenticationAdapter);
        expect(adapter).not.toBeNull();
        const result = { kind: 'home_enrolled', homeServerIdentityId: 'home-b' };
        await act(async () => {
            await (adapter?.props.onResult as (result: unknown, input?: unknown) => Promise<void>)(result, input);
        });
        await flushHookEffects({ cycles: 2, turns: 2 });

        expect(onAccountDirectoryKeyResult).toHaveBeenCalledWith(result);
        // Shared host rule (shouldDismissAccountPostAuthContinuation): the wizard keeps the same
        // Open {Home} / Done card the account-entry route shows for this result.
        expect(findElement(hook.getCurrent().body, AccountServiceContinuation)?.props.result).toEqual(result);
        await hook.unmount();
    });

    it('keeps Start for the implicit Cloud default and opens Where through Run your own Home', async () => {
        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(
            React.createElement(OnboardingWizardSurface, {
                layout: 'portrait',
                isDesktopShell: true,
                authEntryOptions: implicitHomeAuthOptions,
            }),
        );

        expect(screen.findByType(WizardModalShell as never).props.skipLabel).toBe('common.start');

        await pressOnboarding(screen, 'welcome-self-hosting');
        await flushHookEffects({ cycles: 2, turns: 2 });

        expect(screen.findByType(WizardModalShell as never).props.skipLabel).toBe('common.skip');
        expect(screen.findByTestId('onboarding-wizard-skip')).toBeNull();
    });

    it('passes backward transition direction when returning to an earlier wizard step', async () => {
        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(
            React.createElement(OnboardingWizardSurface, {
                layout: 'portrait',
                isDesktopShell: true,
                authEntryOptions: implicitHomeAuthOptions,
            }),
        );

        await pressOnboarding(screen, 'welcome-self-hosting');
        await flushHookEffects({ cycles: 2, turns: 2 });

        expect(screen.findByType(WizardModalShell as never).props.contentTransitionKey).toBe('relay_select');

        const backButton = screen.findByTestId('onboarding-wizard-back')!;
        await act(async () => {
            await backButton.props.onPress?.();
        });
        await flushHookEffects({ cycles: 2, turns: 2 });

        expect(screen.findByType(WizardModalShell as never).props.contentTransitionKey).toBe('welcome');
    });

    it('renders the current body without WizardModalShell in bare chrome mode', async () => {
        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(
            React.createElement(OnboardingWizardSurface, {
                layout: 'portrait',
                isDesktopShell: true,
                wizardChromeMode: 'bare',
                authEntryOptions: baseAuthOptions,
            }),
        );

        expect(screen.findAllByType(WizardModalShell as never)).toHaveLength(0);
        expect(screen.findByTestId('welcome-decision-panel')).toBeTruthy();
    });

    it('keeps non-welcome bare steps inside the workflow pane with heading plus primary action', async () => {
        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(
            React.createElement(OnboardingWizardSurface, {
                layout: 'portrait',
                isDesktopShell: true,
                wizardChromeMode: 'bare',
                initialStepId: 'relay_select',
                authEntryOptions: baseAuthOptions,
            }),
        );

        expect(screen.findAllByType(WizardModalShell as never)).toHaveLength(0);
        expect(screen.findByTestId('onboarding-wizard-bare-title')).toBeTruthy();
        expect(screen.getTextContent()).toContain('setupOnboarding.preAuthTitle');
        expect(screen.findByTestId('onboarding-wizard-primary')).toBeTruthy();
    });

    it('keeps the primary action as the only relay-selection advance affordance in bare mode', async () => {
        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(
            React.createElement(OnboardingWizardSurface, {
                layout: 'portrait',
                isDesktopShell: true,
                wizardChromeMode: 'bare',
                initialStepId: 'relay_select',
                authEntryOptions: baseAuthOptions,
            }),
        );

        expect(screen.findByTestId('onboarding-wizard-primary')).toBeTruthy();
        expect(screen.findByTestId('onboarding-wizard-skip')).toBeNull();
    });

    it('starts Login on the camera only on a phone that can scan; a computer opens Login\'s one screen', async () => {
        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const { WelcomeDecisionPanel } = await import('../preAuth/WelcomeDecisionPanel');
        // The camera is a platform boundary (getUserMedia).
        Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: vi.fn() } });
        const render = (initialStepId: 'auth' | 'auth_restore') => renderScreen(React.createElement(OnboardingWizardSurface, {
            layout: 'portrait', isDesktopShell: false, initialStepId, authEntryOptions: baseAuthOptions,
        }));
        try {
            for (const [window, scans, initialView] of [
                [{ width: 390, height: 844, scale: 1, fontScale: 1 }, true, 'scanner'],
                [{ width: 1440, height: 900, scale: 1, fontScale: 1 }, false, 'qr'],
            ] as const) {
                reactNativeMockState.window = window;
                const welcome = await render('auth');
                expect(welcome.findByType(WelcomeDecisionPanel as never).props.canScanQr).toBe(scans);
                await welcome.unmount();
                const restore = await render('auth_restore');
                expect((restore.findByType(RestoreIndexEmbedded as never) as unknown as ReactTestInstance).props.initialView).toBe(initialView);
                await restore.unmount();
            }
        } finally {
            reactNativeMockState.window = { width: 390, height: 844, scale: 1, fontScale: 1 };
            Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: undefined });
        }
    });

    it('starts desktop approval with the exact Home selected on Welcome', async () => {
        const homeUrl = 'https://pairing-welcome.example.test';
        const homeServerIdentityId = 'srv_pairing_welcome';
        const selected = await profiles.adoptHomeProfile({
            descriptor: {
                v: 1, homeServerIdentityId, canonicalServerUrl: homeUrl, revision: 1,
                endpoints: [{ kind: 'https', url: homeUrl }],
            },
            source: 'url',
            descriptorAuthority: 'current_connection_observation',
        });
        await profiles.setActiveServerId(selected.id, { scope: 'device' });
        reactNativeMockState.window = { width: 1440, height: 900, scale: 1, fontScale: 1 };

        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(React.createElement(OnboardingWizardSurface, {
            layout: 'portrait', isDesktopShell: false, initialStepId: 'auth_restore', authEntryOptions: baseAuthOptions,
        }));
        try {
            const restore = screen.findByType(RestoreIndexEmbedded as never);
            expect(restore.props.initialView).toBe('qr');
            expect(restore.props.reverseTargetProfileId).toBe(selected.id);
        } finally {
            await screen.unmount();
            reactNativeMockState.window = { width: 390, height: 844, scale: 1, fontScale: 1 };
        }
    });

    it('shows a computer the approval code while the Home has not answered, and the link once it answers without a secure address', async () => {
        await profiles.adoptHomeProfile({
            descriptor: {
                v: 1, homeServerIdentityId: 'srv_other_pairing_home', revision: 1,
                canonicalServerUrl: 'https://other-pairing-home.example.test',
                endpoints: [{ kind: 'https', url: 'https://other-pairing-home.example.test' }],
            },
            source: 'url',
            descriptorAuthority: 'current_connection_observation',
        });
        await focusHomeAtAddress('http://busy-home.example.test');
        const serverId = profiles.getActiveServerId();
        reactNativeMockState.window = { width: 1440, height: 900, scale: 1, fontScale: 1 };
        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
        const openLogin = async () => {
            const screen = await renderScreen(React.createElement(OnboardingWizardSurface, {
                layout: 'portrait', isDesktopShell: false, initialStepId: 'auth_restore', authEntryOptions: baseAuthOptions,
            }));
            const { initialView, reverseTargetProfileId } = screen.findByType(RestoreIndexEmbedded as never).props;
            const canShowQr = screen.findByTestId('restore-sign-in-show-qr') !== null;
            await screen.unmount();
            return { initialView, reverseTargetProfileId, canShowQr };
        };
        try {
            expect(await openLogin()).toEqual({ initialView: 'qr', reverseTargetProfileId: serverId, canShowQr: false });
            primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features: createRootLayoutFeaturesResponse() } });
            expect(await openLogin()).toEqual({ initialView: 'paste', reverseTargetProfileId: null, canShowQr: false });
        } finally {
            reactNativeMockState.window = { width: 390, height: 844, scale: 1, fontScale: 1 };
        }
    });

    it('opens the sign-in service address from the approval step for a chosen Home', async () => {
        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(React.createElement(OnboardingWizardSurface, {
            layout: 'portrait',
            isDesktopShell: false,
            initialStepId: 'auth_restore',
            authEntryOptions: baseAuthOptions,
            onSelectAccountService: async () => ({ kind: 'unavailable' as const }),
        }));
        try {
            await pressOnboarding(screen, 'welcome-account-service-choose');
            expect(screen.findByTestId('account-service-selection-form')).toBeTruthy();
            // The step's Back is the shell's (the corner's on a phone); it abandons the check first.
            await pressOnboarding(screen, 'unauth-shell-back-chevron');
            expect(getOnboardingStepId(screen)).toBe('auth_restore');
        } finally {
            await screen.unmount();
        }
    });

    it('returns to Welcome after choosing a service with a pending sign-in destination', async () => {
        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(React.createElement(OnboardingWizardSurface, {
            layout: 'portrait',
            isDesktopShell: false,
            initialStepId: 'auth_restore',
            authEntryOptions: baseAuthOptions,
            hasPendingDestination: true,
            onSelectAccountService: async () => ({ kind: 'selected' as const }),
        }));
        try {
            await pressOnboarding(screen, 'welcome-account-service-choose');
            await act(async () => {
                screen.changeTextByTestId('account-service-url-input', 'https://service.example.test');
            });
            await pressOnboarding(screen, 'account-service-url-submit');
            expect(getOnboardingStepId(screen)).toBe('welcome');
        } finally {
            await screen.unmount();
        }
    });

    const enterRemoteRelayAccess = async (
        screen: Awaited<ReturnType<typeof renderScreen>>,
        runWithRelayAccessTarget?: import('../checklists/remoteSsh/RemoteSshChecklistStep').RemoteSshCompletion['runWithRelayAccessTarget'],
    ) => {
        await pressOnboarding(screen, 'onboarding-wizard-relay:remoteComputer');
        await pressOnboarding(screen, 'onboarding-wizard-primary');
        const home = await profiles.adoptHomeProfile({ descriptor: HomeConnectionDescriptorV1Schema.parse(createdSshHomeDescriptor), source: 'manual', descriptorAuthority: 'current_connection_observation' });
        const checklist = screen.findByType(RemoteSshChecklistStep as never);
        const props = checklist.props as React.ComponentProps<typeof RemoteSshChecklistStep>;
        await act(async () => {
            await props.onCompleted?.({
                machineId: 'remote-machine',
                home,
                savedHostNotice: null,
                relayAccessTarget: { kind: 'ssh', ssh: { target: 'root@remote.example.test', auth: 'agent' } },
                runWithRelayAccessTarget,
                mode: 'remoteRelayHost',
            });
        });
        await act(async () => { props.onRequestAdvance?.(); });
        await flushHookEffects({ cycles: 2, turns: 2 });
    };

    it('routes relay access LAN choice to the shared prereqs step', async () => {




        await focusHomeAtAddress('http://127.0.0.1:3005');
        {
            const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
            const screen = await renderScreen(
                React.createElement(OnboardingWizardSurface, {
                    layout: 'portrait',
                    isDesktopShell: true,
                    initialStepId: 'relay_select',
                    authEntryOptions: baseAuthOptions,
                }),
            );

            await enterRemoteRelayAccess(screen);
            expect(screen.findByType(WizardModalShell as never).props.title).toBe('setupOnboarding.relayAccessWizardTitle');
            expect(screen.findByType(LocalRelayAccessControlSection as never)?.props).toBeTruthy();
            expect(typeof (screen.findByType(LocalRelayAccessControlSection as never)?.props as any)?.onWizardRequestProviderDetails).toBe('function');

            await act(async () => {
                (screen.findByType(LocalRelayAccessControlSection as never)?.props as any)?.onWizardRequestProviderDetails?.('lan');
            });
            await flushHookEffects({ cycles: 2, turns: 2 });

            expect(screen.findByType(WizardModalShell as never).props.title).toBe('setupOnboarding.relayAccessWizardTitle');
            expect(screen.findAllByType(RelayAccessConfigFieldsStep as never).filter(node => node.props.definition.providerId === 'lan')).toHaveLength(1);
        }
    });

    it('keeps relay access wizard callbacks stable across parent rerenders', async () => {
        await focusHomeAtAddress('https://api.happier.dev');
        browser?.reconfigureUrl('http://localhost:53288');

        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(
            React.createElement(OnboardingWizardSurface, {
                layout: 'portrait',
                isDesktopShell: true,
                initialStepId: 'relay_select',
                authEntryOptions: baseAuthOptions,
            }),
        );
        await enterRemoteRelayAccess(screen);

        const firstProps = screen.findByType(LocalRelayAccessControlSection as never)?.props as {
            onWizardSelectedProviderIdChange: unknown;
            onWizardRequestProviderDetails: unknown;
        } | null;
        expect(firstProps).toBeTruthy();

        await act(async () => {
            (firstProps?.onWizardSelectedProviderIdChange as ((providerId: 'lan') => void) | undefined)?.('lan');
        });
        await flushHookEffects({ cycles: 1, turns: 1 });

        const nextProps = screen.findByType(LocalRelayAccessControlSection as never)?.props as {
            onWizardSelectedProviderIdChange: unknown;
            onWizardRequestProviderDetails: unknown;
        } | null;
        expect(nextProps).toBeTruthy();
        expect(nextProps?.onWizardSelectedProviderIdChange).toBe(firstProps?.onWizardSelectedProviderIdChange);
        expect(nextProps?.onWizardRequestProviderDetails).toBe(firstProps?.onWizardRequestProviderDetails);
        expect(screen.findByType(LocalRelayAccessControlSection as never).props.wizardSelectedProviderId).toBe('lan');
        expect(nextProps).toMatchObject({ serverProfileId: expect.any(String) });

        const localRelayAccessSection = screen.findByType(LocalRelayAccessControlSection as never) as unknown as {
            props: React.ComponentProps<typeof LocalRelayAccessControlSection>;
        };
        expect(localRelayAccessSection).toBeTruthy();
        expect(localRelayAccessSection.props.target).toMatchObject({ kind: 'ssh' });
    });

    it('settles after a single relay access provider sync effect', async () => {
        await focusHomeAtAddress('https://api.happier.dev');
        browser?.reconfigureUrl('http://localhost:53288');



        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(
            React.createElement(OnboardingWizardSurface, {
                layout: 'portrait',
                isDesktopShell: true,
                initialStepId: 'relay_select',
                authEntryOptions: baseAuthOptions,
            }),
        );
        await enterRemoteRelayAccess(screen);

        const localRelayAccessSection = screen.findByType(LocalRelayAccessControlSection as never) as unknown as {
            props: React.ComponentProps<typeof LocalRelayAccessControlSection>;
        };
        expect(localRelayAccessSection).toBeTruthy();
        expect(localRelayAccessSection.props.target).toMatchObject({ kind: 'ssh' });
        const selectedProvider = localRelayAccessSection.props.wizardSelectedProviderId;
        expect(selectedProvider).toBe('localOnly');
        await flushHookEffects({ cycles: 2, turns: 2 });
        expect(screen.findByType(LocalRelayAccessControlSection as never).props.wizardSelectedProviderId).toBe(selectedProvider);
    });

    it('offers signed-out setup public access methods that do not require a connected Account', async () => {
        await focusHomeAtAddress('http://127.0.0.1:3005');
        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(
            <OnboardingWizardSurface layout="portrait" isDesktopShell initialStepId="relay_select" authEntryOptions={baseAuthOptions} />,
        );
        await enterRemoteRelayAccess(screen);

        expect(screen.findAllByTestId('settings.server.relayAccess.choice:cloudflareNamed')).toHaveLength(0);
        await pressOnboarding(screen, 'settings.server.relayAccess.choice:tailscaleFunnel');
        await pressOnboarding(screen, 'onboarding-wizard-primary');
        expect(getOnboardingStepId(screen)).toBe('relay_access_prereqs');
    });

    it('configures Named Tunnel with a connected Account from the matching Home', async () => {
        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const { getDefaultSystemTaskRunner } = await import('@/components/systemTasks');
        const { connectedAccountPurposeTargetChoiceId } = await import('@/sync/domains/connectedServices/connectedAccountPurposeTargetChoices');
        const accountId = 'account-a';
        const features = createRootLayoutFeaturesResponse({
            features: { connectedServices: { enabled: true } },
            capabilities: { connectedServices: { credentialDelete: { revisionGuard: false }, qualifiedAccounts: { protocolVersion: 4 } } },
        });
        const serverUrl = 'http://127.0.0.1:3005';
        const fetchHome = runtimeFetchMock.getMockImplementation()!;
        runtimeFetchMock.mockImplementation((input, init) => {
            const url = String(input);
            if (url === `${serverUrl}/v1/features` || url === `${serverUrl}/v1/features/authenticated`) {
                return Promise.resolve(Response.json(features));
            }
            return fetchHome(input, init);
        });
        const serverId = await homes.addHome({ name: 'Relay Home', serverUrl, accountId });
        const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
        const account = {
            service: { pluginId: 'happier.deploy.cloudflare', localId: 'cloudflare' },
            accountId: '35f1d8ec-633c-4bda-9e0d-7055ac95b8af',
        };
        storage.setState({
            profileScope: { serverId, accountId },
            profile: AccountProfileSchema.parse({
                ...storage.getState().profile,
                id: accountId,
                connectedAccountsV4: [{
                    ref: account,
                    status: 'connected',
                    authenticationModeId: 'token',
                    revisionSemantics: 'revisioned',
                    credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa',
                    configurationReady: true,
                    configurationRevision: null,
                    displayName: 'Team tunnels',
                    scopes: [],
                }],
            }),
        });

        const screen = await renderScreen(
            <OnboardingWizardSurface layout="portrait" isDesktopShell initialStepId="relay_select" authEntryOptions={baseAuthOptions} />,
        );
        await enterRemoteRelayAccess(screen, (run) => run(
            { kind: 'ssh', ssh: { target: 'root@remote.example.test', auth: 'agent' } },
            (spec) => getDefaultSystemTaskRunner().start(spec),
        ));
        await pressOnboarding(screen, 'settings.server.relayAccess.choice:cloudflareNamed');
        await pressOnboarding(screen, 'onboarding-wizard-primary');
        expect(getOnboardingStepId(screen)).toBe('relay_access_prereqs');
        await act(async () => {
            screen.findByTestId('onboarding-wizard-relay-access-prereqs-hostname')?.props.onChangeText('relay.example.test');
        });
        const chooser = 'onboarding-wizard-relay-access-prereqs:credential:tunnel.manage';
        await pressOnboarding(screen, chooser);
        const choiceId = connectedAccountPurposeTargetChoiceId({ kind: 'account', account });
        await pressOnboarding(screen, `${chooser}:choice:${choiceId}`);
        await pressOnboarding(screen, 'onboarding-wizard-primary');

        expect(nativeTaskScene.relayAccessSelection).toMatchObject({
            credentialRefs: [{ purpose: 'tunnel.manage', credentialRef: { kind: 'connectedAccount', account } }],
        });
    });

    it.each([
        'tailscaleServe',
        'tailscaleFunnel',
    ] as const)('routes relay access %s choice to the shared prereqs step', async (providerId) => {




        await focusHomeAtAddress('http://127.0.0.1:3005');
        {
            const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
            const screen = await renderScreen(
                React.createElement(OnboardingWizardSurface, {
                    layout: 'portrait',
                    isDesktopShell: true,
                    initialStepId: 'relay_select',
                    authEntryOptions: baseAuthOptions,
                }),
            );
            await enterRemoteRelayAccess(screen);

            expect(screen.findByType(WizardModalShell as never).props.title).toBe('setupOnboarding.relayAccessWizardTitle');
            expect(screen.findByType(LocalRelayAccessControlSection as never)?.props).toBeTruthy();
            expect(typeof (screen.findByType(LocalRelayAccessControlSection as never)?.props as any)?.onWizardRequestProviderDetails).toBe('function');

            await act(async () => {
                (screen.findByType(LocalRelayAccessControlSection as never)?.props as any)?.onWizardRequestProviderDetails?.(providerId);
            });
            await flushHookEffects({ cycles: 2, turns: 2 });

            expect(screen.findByType(WizardModalShell as never).props.title).toBe('setupOnboarding.relayAccessWizardTitle');
            expect(screen.findByType(RelayAccessTailscalePrerequisitesStep as never).props.providerId).toBe(providerId);
        }
    });

    it('offers Happier Cloud without a recommendation badge', async () => {
        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(
            React.createElement(OnboardingWizardSurface, {
                layout: 'portrait',
                isDesktopShell: true,
                authEntryOptions: implicitHomeAuthOptions,
            }),
        );

        await pressOnboarding(screen, 'welcome-self-hosting');
        await flushHookEffects({ cycles: 2, turns: 2 });

        const recommended = 'setupOnboarding.recommendedBadge';
        expect(relayTileText(screen, 'onboarding-wizard-relay:cloud')).not.toContain(recommended);
        expect(relayTileText(screen, 'onboarding-wizard-relay:remoteComputer')).not.toContain(recommended);
        expect(relayTileText(screen, 'onboarding-wizard-relay:customUrl')).not.toContain(recommended);
    });

    it('keeps a direct Home chooser request on Welcome when Home selection is denied', async () => {
        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        vi.stubEnv('EXPO_PUBLIC_HAPPIER_BUILD_FEATURES_DENY', 'setup.relay.allowRelaySelection');
        try {
            const screen = await renderScreen(<OnboardingWizardSurface
                layout="portrait" isDesktopShell initialStepId="relay_select" authEntryOptions={baseAuthOptions} />);
            try {
                expect(getOnboardingStepId(screen)).toBe('welcome');
                expect(screen.findByTestId('onboarding-wizard-relay:remoteComputer')).toBeNull();
            } finally {
                await screen.unmount();
            }
        } finally {
            vi.unstubAllEnvs();
        }
    });

    it.each([
        { entry: 'legacy', denied: true },
        { entry: 'direct', denied: true },
        { entry: 'legacy', denied: false },
    ])('applies Home selection policy at the $entry signed-out route (denied: $denied)', async ({ entry, denied }) => {
        if (denied) vi.stubEnv('EXPO_PUBLIC_HAPPIER_BUILD_FEATURES_DENY', 'setup.relay.allowRelaySelection');
        try {
            if (entry === 'legacy') {
                browser!.reconfigureUrl('https://app.happier.dev/setup/wizard?scope=relay');
                const { default: SetupWizardRoute } = await import('@/app/(app)/setup/wizard');
                const legacy = await renderScreen(<SetupWizardRoute />);
                await vi.waitFor(() => expect(expoRouterSpies.replace).toHaveBeenCalledWith('/?step=home'));
                await legacy.unmount();
            }
            browser!.reconfigureUrl('https://app.happier.dev/?step=home');
            const { WelcomeHost, WelcomeRoute } = await import('../preAuth/WelcomeHost');
            const screen = await renderScreen(<WelcomeHost><WelcomeRoute /></WelcomeHost>);
            await vi.waitFor(() => expect(screen.findByTestId(
                denied ? 'welcome-decision-panel' : 'onboarding-wizard-relay:remoteComputer',
            )).not.toBeNull());
            if (denied) expect(screen.findByTestId('onboarding-wizard-relay:remoteComputer')).toBeNull();
            await screen.unmount();
        } finally {
            vi.unstubAllEnvs();
        }
    });

    it('hides Happier Cloud when setup surface policy denies it (no implicit profile creation)', async () => {
        const storageBeforeRender = { ...browser!.storage };
        const previousDeny = process.env.EXPO_PUBLIC_HAPPIER_BUILD_FEATURES_DENY;
        process.env.EXPO_PUBLIC_HAPPIER_BUILD_FEATURES_DENY = 'setup.relay.allowHappierCloud';
        try {
            const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
            const screen = await renderScreen(
                React.createElement(OnboardingWizardSurface, {
                    layout: 'portrait',
                    isDesktopShell: true,
                    initialStepId: 'relay_select',
                    authEntryOptions: baseAuthOptions,
                }),
            );

            expect({ ...browser!.storage }).toEqual(storageBeforeRender);
            expect(screen.findByTestId('onboarding-wizard-relay:cloud')).toBeNull();
        } finally {
            if (previousDeny === undefined) delete process.env.EXPO_PUBLIC_HAPPIER_BUILD_FEATURES_DENY;
            else process.env.EXPO_PUBLIC_HAPPIER_BUILD_FEATURES_DENY = previousDeny;
        }
    });

    it('shows Happier Cloud when allowed without creating a server profile during render', async () => {
        const storageBeforeRender = { ...browser!.storage };
        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(
            React.createElement(OnboardingWizardSurface, {
                layout: 'portrait',
                isDesktopShell: true,
                initialStepId: 'relay_select',
                authEntryOptions: baseAuthOptions,
            }),
        );

        expect(screen.findByTestId('onboarding-wizard-relay:cloud')).toBeTruthy();
        expect({ ...browser!.storage }).toEqual(storageBeforeRender);
    });

    it('reuses the configured cloud profile when opening restore without duplicates', async () => {
        const storageBeforeRender = { ...browser!.storage };
        await saveHomeProfiles([]);
        await focusHomeAtAddress('');

        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(
            React.createElement(OnboardingWizardSurface, {
                layout: 'portrait',
                isDesktopShell: true,
                authEntryOptions: implicitHomeAuthOptions,
            }),
        );

        expect({ ...browser!.storage }).toEqual(storageBeforeRender);

        await act(async () => {
            await screen.findByTestId('welcome-self-hosting')!.props.onPress?.();
        });
        await flushHookEffects({ cycles: 1, turns: 1 });

        await act(async () => {
            await screen.findByTestId('onboarding-wizard-relay:cloud')!.props.onPress?.();
        });
        await flushHookEffects({ cycles: 1, turns: 1 });

        await act(async () => {
            await screen.findByTestId('onboarding-wizard-back')!.props.onPress?.();
        });
        await flushHookEffects({ cycles: 1, turns: 1 });

        expect(screen.findByTestId('welcome-decision-panel')).toBeTruthy();

        await act(async () => {
            await screen.findByTestId('welcome-scan-existing-home')!.props.onPress?.();
        });
        await flushHookEffects({ cycles: 1, turns: 1 });

        expect(profiles.resolveUniqueServerProfileByUrl('https://api.happier.dev')).not.toBeNull();
        expectFocusedHome('https://api.happier.dev');
        const cloud = profiles.resolveUniqueServerProfileByUrl('https://api.happier.dev');
        expect(cloud).not.toBeNull();
        expect(profiles.getActiveServerSnapshot().serverId).toBe(profiles.resolveServerProfileScopeId(cloud!));
        expect(profiles.listServerProfiles().filter(profile => profile.serverUrl === 'https://api.happier.dev')).toHaveLength(1);
    });

    it('hides manual relay URL entry when setup surface policy denies it', async () => {
        const previousDeny = process.env.EXPO_PUBLIC_HAPPIER_BUILD_FEATURES_DENY;
        process.env.EXPO_PUBLIC_HAPPIER_BUILD_FEATURES_DENY = 'setup.relay.allowCustomRelayUrl';
        try {
            const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
            const screen = await renderScreen(
                React.createElement(OnboardingWizardSurface, {
                    layout: 'portrait',
                    isDesktopShell: true,
                    initialStepId: 'relay_select',
                    authEntryOptions: baseAuthOptions,
                }),
            );

            expect(screen.findByTestId('onboarding-wizard-relay:customUrl')).toBeNull();
        } finally {
            if (previousDeny === undefined) delete process.env.EXPO_PUBLIC_HAPPIER_BUILD_FEATURES_DENY;
            else process.env.EXPO_PUBLIC_HAPPIER_BUILD_FEATURES_DENY = previousDeny;
        }
    });

    it('hides "This computer" relay hosting when setup surface policy denies local relay host', async () => {
        const previousDeny = process.env.EXPO_PUBLIC_HAPPIER_BUILD_FEATURES_DENY;
        process.env.EXPO_PUBLIC_HAPPIER_BUILD_FEATURES_DENY = 'setup.relay.allowLocalRelayHost';
        try {
            const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
            const screen = await renderScreen(
                React.createElement(OnboardingWizardSurface, {
                    layout: 'portrait',
                    isDesktopShell: true,
                    initialStepId: 'relay_select',
                    authEntryOptions: baseAuthOptions,
                }),
            );

            expect(screen.findByTestId('onboarding-wizard-relay:thisComputer')).toBeNull();

            const authScreen = await renderScreen(
                React.createElement(OnboardingWizardSurface, {
                    layout: 'portrait',
                    isDesktopShell: true,
                    initialStepId: 'auth',
                    authEntryOptions: baseAuthOptions,
                }),
            );
            expect(authScreen.findByTestId('welcome-create-personal-home')).toBeNull();
        } finally {
            if (previousDeny === undefined) delete process.env.EXPO_PUBLIC_HAPPIER_BUILD_FEATURES_DENY;
            else process.env.EXPO_PUBLIC_HAPPIER_BUILD_FEATURES_DENY = previousDeny;
        }
    });

    it('navigates back to the auth step from the restore step', async () => {
        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(
            React.createElement(OnboardingWizardSurface, {
                layout: 'portrait',
                isDesktopShell: true,
                initialStepId: 'auth_restore',
                authEntryOptions: baseAuthOptions,
            }),
        );

        expect(screen.findAllByType(RestoreIndexEmbedded as never)).toHaveLength(1);

        const backButton = screen.findByTestId('onboarding-wizard-back')!;
        await act(async () => {
            await backButton.props.onPress?.();
        });
        await flushHookEffects({ cycles: 1, turns: 1 });

        expect(findAllInCurrentWizardBodyByType(screen, RestoreIndexEmbedded as never)).toHaveLength(0);
        expect(screen.findByTestId('welcome-decision-panel')).toBeTruthy();
        expect(screen.findByTestId('onboarding-wizard-lost-access')).toBeTruthy();
    });

    it('disables every onboarding escape after the restore request crosses its authority boundary', async () => {
        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(
            React.createElement(OnboardingWizardSurface, {
                layout: 'portrait',
                isDesktopShell: true,
                initialStepId: 'auth_restore',
                authEntryOptions: baseAuthOptions,
            }),
        );

        const restoreStep = screen.findByType(RestoreIndexEmbedded as never) as unknown as ReactTestInstance;
        await act(async () => {
            (restoreStep.props as any).onNavigationLockChange?.(true);
        });

        expect(screen.findByTestId('onboarding-wizard-back')?.props.disabled).toBe(true);
        expect(screen.findByTestId('onboarding-wizard-skip')).toBeNull();
    });

    it('opens the restore step on link entry when this device cannot scan (the welcome promised "Enter URL manually")', async () => {
        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(
            React.createElement(OnboardingWizardSurface, {
                layout: 'portrait',
                isDesktopShell: true,
                initialStepId: 'auth_restore',
                authEntryOptions: baseAuthOptions,
            }),
        );

        expect((screen.findByType(RestoreIndexEmbedded as never) as unknown as ReactTestInstance).props.initialView).toBe('paste');
    });

    it('leaves a recovery step by Back alone: another way in is not an optional step to skip', async () => {
        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(
            React.createElement(OnboardingWizardSurface, {
                layout: 'portrait',
                isDesktopShell: true,
                initialStepId: 'auth_restore',
                authEntryOptions: baseAuthOptions,
            }),
        );

        expect(screen.findAllByType(RestoreIndexEmbedded as never)).toHaveLength(1);
        expect(screen.findByTestId('onboarding-wizard-skip')).toBeNull();

        const backButton = screen.findByTestId('onboarding-wizard-back')!;
        await act(async () => {
            await backButton.props.onPress?.();
        });
        await flushHookEffects({ cycles: 1, turns: 1 });

        expect(findAllInCurrentWizardBodyByType(screen, RestoreIndexEmbedded as never)).toHaveLength(0);
        expect(findAllInCurrentWizardBodyByType(screen, SecretKeyLoginEmbedded as never)).toHaveLength(0);
        expect(screen.findByTestId('welcome-decision-panel')).toBeTruthy();
    });

    it('dispatches the exact selected Home authority without switching ambient focus', async () => {
        await focusHomeAtAddress('https://api.happier.dev');

        await saveHomeProfiles([
            {
                id: 'relay-b',
                name: 'Relay B',
                serverUrl: 'https://relay-b.example.test',
                createdAt: 0,
                updatedAt: 0,
                lastUsedAt: 0,
                source: 'manual',
            },
        ]);

        const selectedHomeTarget = { kind: 'saved_profile', profileRef: homeProfileRef('relay-b') } as const;
        const onContinueWithHomeAuthentication = vi.fn(async () => undefined);

        const focusBeforeAction = profiles.getActiveServerSnapshot();
        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(
            React.createElement(OnboardingWizardSurface, {
                layout: 'portrait',
                isDesktopShell: true,
                authEntryOptions: {
                    ...baseAuthOptions,
                    requestedHomeTarget: undefined,
                    homeTarget: selectedHomeTarget,
                    observedHomeServerIdentityId: homeProfileRef('relay-b'),
                },
                onContinueWithHomeAuthentication,
            }),
        );

        expect(screen.findByTestId('welcome-decision-panel')).toBeTruthy();

        await pressOnboarding(screen, 'welcome-primary-start');

        expect(profiles.getActiveServerSnapshot()).toMatchObject(focusBeforeAction);
        expect(onContinueWithHomeAuthentication).toHaveBeenCalledWith(
            expect.objectContaining({
                method: generatedKeyAuthenticationAction.method,
                action: generatedKeyAuthenticationAction.action,
                execution: generatedKeyAuthenticationAction.execution,
                authority: { purpose: 'home', target: selectedHomeTarget },
                intendedHome: selectedHomeTarget,
            }),
            expect.objectContaining({
                signal: expect.objectContaining({ aborted: false }),
            }),
        );
    });

    it('keeps welcome auth actions pinned to the explicit active relay instead of the configured default relay', async () => {
        process.env.EXPO_PUBLIC_HAPPIER_SERVER_URL = 'http://127.0.0.1:3009';

        await focusHomeAtAddress('https://relay-override.example.test', 'Override Home');
        browser?.reconfigureUrl('https://app.happier.dev');

        const onContinueWithHomeAuthentication = vi.fn(async () => undefined);

        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(
            React.createElement(OnboardingWizardSurface, {
                layout: 'portrait',
                isDesktopShell: true,
                authEntryOptions: baseAuthOptions,
                onContinueWithHomeAuthentication,
            }),
        );

        const relayLine = screen.findByTestId('onboarding-wizard-relay-hint-line')!;
        expect(String(relayLine.props.children)).toContain('Override Home');
        expect(String(relayLine.props.children)).not.toContain('127.0.0.1:3009');

        await act(async () => {
            await screen.findByTestId('welcome-primary-start')?.props.onPress?.();
        });
        await flushHookEffects({ cycles: 1, turns: 1 });

        expectFocusedHome('https://relay-override.example.test');
        expect(onContinueWithHomeAuthentication).toHaveBeenCalledWith(
            expect.objectContaining({
                execution: { kind: 'generated_key' },
                authority: { purpose: 'home', target: baseHomeTarget },
            }),
            expect.objectContaining({
                signal: expect.objectContaining({ aborted: false }),
            }),
        );
    });

    it('updates the active relay footer hint when the active server snapshot changes', async () => {
        await focusHomeAtAddress('https://relay.example.test', 'First Home');

        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(
            React.createElement(OnboardingWizardSurface, {
                layout: 'portrait',
                isDesktopShell: true,
                authEntryOptions: baseAuthOptions,
            }),
        );
        await flushHookEffects({ cycles: 1, turns: 1 });
        expect(profiles.getActiveServerSnapshot().serverUrl).toBe('https://relay.example.test');

        const relayLine = screen.findByTestId('onboarding-wizard-relay-hint-line')!;
        expect(String(relayLine.props.children)).toContain('First Home');

        await focusHomeAtAddress('https://relay-other.example.test', 'Other Home');
        await act(async () => {
            // The real profile write above published its subscription.
        });
        await flushHookEffects({ cycles: 1, turns: 1 });

        const updatedRelayLine = screen.findByTestId('onboarding-wizard-relay-hint-line')!;
        expect(String(updatedRelayLine.props.children)).toContain('Other Home');
    });

    afterEach(async () => {
        standardCleanup();
        await (await import('@/sync/runtime/orchestration/connectionManager')).disconnectActiveServerConnection();
        clearPendingSetupIntent();
        await homes.reset();
        storage.setState(initialStorageState, true);
        browser?.restore();
        browser = null;
        vi.unstubAllGlobals();
        for (const [key, value] of originalServerEnvironment) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
        if (originalStorageScope === undefined) delete process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE;
        else process.env.EXPO_PUBLIC_HAPPY_STORAGE_SCOPE = originalStorageScope;
    });

    it('continues past relay selection without scheduling Machine Setup after sign-in', async () => {
        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(
            React.createElement(OnboardingWizardSurface, {
                layout: 'portrait',
                isDesktopShell: true,
                authEntryOptions: baseAuthOptions,
                initialStepId: 'relay_select',
            }),
        );

        await screen.pressByTestIdAsync('onboarding-wizard-primary');

        expect(getPendingSetupIntent()).toBeNull();
    });

    it('treats the header start action as an alias for the primary welcome action', async () => {
        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(
            React.createElement(OnboardingWizardSurface, {
                layout: 'portrait',
                isDesktopShell: true,
                authEntryOptions: baseAuthOptions,
            }),
        );

        const skipButton = screen.findByTestId('onboarding-wizard-skip')!;

        await act(async () => {
            await skipButton.props.onPress?.();
        });

        expect(getPendingSetupIntent()).toBeNull();
        expect(screen.findByTestId('onboarding-wizard-relay:cloud')).toBeTruthy();
    });

    it('opens restore for a selected Home without scheduling machine setup after sign-in', async () => {
        await focusHomeAtAddress('https://relay.example.test');

        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(
            React.createElement(OnboardingWizardSurface, {
                layout: 'portrait',
                isDesktopShell: true,
                authEntryOptions: baseAuthOptions,
            }),
        );

        expect(screen.findAllByTestId('onboarding-wizard-primary')).toHaveLength(0);
        expect(screen.findByTestId('onboarding-wizard-relay-hint')).toBeTruthy();
        expect(screen.findByType(WizardModalShell as never).props.skipLabel).toBe('common.login');

        const loginButton = screen.findByTestId('onboarding-wizard-skip')!;
        await act(async () => {
            await loginButton.props.onPress?.();
        });

        expect(screen.findAllByType(RestoreIndexEmbedded as never)).toHaveLength(1);
        expect(getPendingSetupIntent()).toBeNull();

        const backButton = screen.findByTestId('onboarding-wizard-back')!;
        await act(async () => {
            await backButton.props.onPress?.();
        });
        await flushHookEffects({ cycles: 1, turns: 1 });

        expect(findAllInCurrentWizardBodyByType(screen, RestoreIndexEmbedded as never)).toHaveLength(0);
        expect(screen.findByTestId('welcome-decision-panel')).toBeTruthy();
        expect(screen.findByTestId('onboarding-wizard-relay-hint')).toBeTruthy();
    });

    it('hides duplicate relay escape-hatch actions when the selected relay is unreachable on the welcome step', async () => {
        await focusHomeAtAddress('https://relay.example.test');

        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(
            React.createElement(OnboardingWizardSurface, {
                layout: 'portrait',
                isDesktopShell: true,
                authEntryOptions: {
                    ...baseAuthOptions,
                    serverAvailability: 'unavailable',
                    serverUrlForCopy: 'https://relay.example.test',
                },
            }),
        );

        expect(screen.findAllByTestId('onboarding-wizard-primary')).toHaveLength(0);
        expect(screen.findByTestId('welcome-auth-blocked')).toBeTruthy();
    });

    it('renders the welcome body block and selected server hint with clear back navigation', async () => {
        await focusHomeAtAddress('http://localhost:31337');
        browser?.reconfigureUrl('http://localhost:31337');
        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(
            <PersonalHomeBootstrapRequestContext.Provider value={vi.fn()}>
                <OnboardingWizardSurface layout="portrait" isDesktopShell authEntryOptions={implicitHomeAuthOptions} />
            </PersonalHomeBootstrapRequestContext.Provider>,
        );

        expect(screen.findByTestId('welcome-decision-panel')).toBeTruthy();
        expect(screen.findByTestId('onboarding-wizard-logotype')).toBeTruthy();

        await pressOnboarding(screen, 'welcome-self-hosting');
        await flushHookEffects({ cycles: 1, turns: 1 });

        const onThisComputerRow = screen.findByTestId('onboarding-wizard-relay:thisComputer')!;
        await act(async () => {
            await onThisComputerRow.props.onPress?.();
        });
        await flushHookEffects({ cycles: 1, turns: 1 });

        expect(screen.findByTestId('onboarding-wizard-relay-hint')).toBeTruthy();

        const continueToChecklistButton = screen.findByTestId('onboarding-wizard-primary')!;
        await act(async () => {
            await continueToChecklistButton.props.onPress?.();
        });
        await flushHookEffects({ cycles: 1, turns: 1 });

        expect(screen.findByTestId('onboarding-wizard-back')).toBeTruthy();
    });

    it('aborts an admitted Welcome authentication action when the journey leaves', async () => {
        const onContinueWithHomeAuthentication = vi.fn((_request, context: { signal: AbortSignal }) => {
            return new Promise<void>(() => {});
        });
        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(React.createElement(OnboardingWizardSurface, {
            layout: 'portrait',
            isDesktopShell: true,
            authEntryOptions: baseAuthOptions,
            onContinueWithHomeAuthentication,
        }));

        await act(async () => {
            void screen.findByTestId('welcome-primary-start')?.props.onPress?.();
            await Promise.resolve();
        });
        const actionSignal = onContinueWithHomeAuthentication.mock.calls[0]?.[1].signal;
        expect(actionSignal?.aborted).toBe(false);

        await screen.unmount();

        expect(actionSignal?.aborted).toBe(true);
    });

    /** A saved Home the App is on, offering these ways in; `automatic` is the one it starts by itself. */
    async function openAutomaticHome(methodIds: readonly string[], automatic: string | null) {
        desktopHostMockState.kind = null;
        reactNativeMockState.os = 'ios';
        vi.stubGlobal('__TAURI_INTERNALS__', undefined);
        const serverUrl = 'https://relay.example.test';
        const serverIdentityId = 'srv_automatic_home';
        await focusHomeAtAddress(serverUrl);
        const profile = await profiles.setServerProfileIdentityForUrl(serverUrl, serverIdentityId);
        if (!profile) throw new Error('Expected the saved Home identity');
        await profiles.setActiveServerId(profile.id, { scope: 'device' });
        expect(profiles.getActiveServerSnapshot().serverId).toBe(serverIdentityId);
        expect(profiles.getServerProfileById(serverIdentityId)?.id).toBe(profile.id);
        const homeTarget = { kind: 'saved_profile', profileRef: profile.id } as const;
        const { createUsableAuthEntryObservation } = await import('@/components/account/auth/useAuthEntryOptions');
        const operation = (methodId: string) => ({ methodId, action: 'login', mode: 'keyless' }) as const;
        const observation = createUsableAuthEntryObservation({
            features: createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId } } }),
            entryProjection: {
                v: 1, state: 'ready', scope: { kind: 'home' },
                actions: methodIds.map((methodId) => ({ kind: 'authenticate', ...operation(methodId), origin: 'home', presentation: { displayName: methodId } })),
                autoRedirect: automatic ? operation(automatic) : null,
            },
            authEntryUnavailable: false,
        });
        return { serverUrl, profileId: profile.id, homeTarget, authEntryOptions: {
            ...baseAuthOptions, ...observation.options, serverAvailability: observation.serverAvailability,
            homeTarget, requestedHomeTarget: homeTarget,
        } };
    }

    it.each([
        { home: 'configured', serverUrl: 'http://127.0.0.1:53288', startsAutomatically: true },
        { home: 'other', serverUrl: 'http://127.0.0.1:53289', startsAutomatically: false },
    ])('only starts OAuth for the configured web Home without a selection ($home)', async ({ serverUrl, startsAutomatically }) => {
        desktopHostMockState.kind = null;
        vi.stubGlobal('__TAURI_INTERNALS__', undefined);
        process.env.EXPO_PUBLIC_HAPPY_SERVER_URL = 'http://127.0.0.1:53288';
        const serverIdentityId = 'srv_automatic_home';
        const saved = await profiles.upsertServerProfile({ serverUrl, name: 'Example Home' });
        const profile = await profiles.setServerProfileIdentityForUrl(serverUrl, serverIdentityId, saved.id);
        if (!profile) throw new Error('Expected the saved Home identity');
        await seedPersistedHomeProfilesForTests({
            profiles: [profile], activeServerId: profile.id, activeServerIdIsExplicit: false,
            browserStorage: window.localStorage,
        });
        expect(profiles.getActiveServerSnapshot()).toMatchObject({
            serverId: serverIdentityId, serverUrl, isSelectionExplicit: false,
        });

        const operation = { methodId: 'github', action: 'login', mode: 'keyless' } as const;
        const { createUsableAuthEntryObservation } = await import('@/components/account/auth/useAuthEntryOptions');
        const observation = createUsableAuthEntryObservation({
            features: createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId } } }),
            entryProjection: {
                v: 1, state: 'ready', scope: { kind: 'home' },
                actions: [{ kind: 'authenticate', ...operation, origin: 'home', presentation: { displayName: 'GitHub' } }],
                autoRedirect: operation,
            },
            authEntryUnavailable: false,
        });
        const homeTarget = { kind: 'saved_profile', profileRef: serverIdentityId } as const;
        const onContinueWithHomeAuthentication = vi.fn();
        const { useOnboardingWizardController } = await import('./useOnboardingWizardController');
        const authEntryOptions = {
            ...implicitHomeAuthOptions, ...observation.options,
            serverAvailability: observation.serverAvailability, serverUrlForCopy: serverUrl, homeTarget,
        };
        const hook = await renderHook(() => useOnboardingWizardController({
            layout: 'portrait', isDesktopShell: false, isHomeAuthenticated: false,
            authEntryOptions, onContinueWithHomeAuthentication,
        }));
        try {
            await flushHookEffects({ cycles: 2, turns: 2 });
            await hook.rerender();
            await flushHookEffects({ cycles: 2, turns: 2 });
            if (startsAutomatically) {
                expect(onContinueWithHomeAuthentication).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
                    authority: { purpose: 'home', target: homeTarget },
                    execution: { kind: 'oauth', providerId: 'github', mode: 'keyless' },
                }), expect.objectContaining({ automatic: true }));
            } else {
                expect(onContinueWithHomeAuthentication).not.toHaveBeenCalled();
            }
        } finally {
            await hook.unmount();
        }
    });

    it.each([
        { methodId: 'github', savedSession: false, admitted: true },
        { methodId: 'github', savedSession: true, admitted: true },
        { methodId: 'mtls', savedSession: false, admitted: true },
        { methodId: 'mtls', savedSession: true, admitted: true },
        { methodId: 'mtls', savedSession: false, admitted: false },
        // Another signed-out page (Restore) stands over Welcome: the person is signing in there.
        { methodId: 'mtls', savedSession: false, admitted: true, covered: true },
    ])('consumes an admitted $methodId automatic action once (saved session: $savedSession, admitted: $admitted, covered: $covered)', async ({ methodId, savedSession, admitted, covered = false }) => {
        const { serverUrl, profileId, homeTarget, authEntryOptions } = await openAutomaticHome([methodId], admitted ? methodId : null);
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        if (savedSession) {
            expect(await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId: profileId }, { token: 'returning-session' })).toBe(true);
        }
        const credentialRead = vi.spyOn(TokenStorage, 'getCredentialsForServerUrl');
        const onContinueWithHomeAuthentication = vi.fn((_request, { signal }: { signal: AbortSignal }) => (
            new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }))
        ));
        const { useOnboardingWizardController } = await import('./useOnboardingWizardController');
        let presented = !covered;
        const hook = await renderHook(() => useOnboardingWizardController({
            layout: 'portrait', isDesktopShell: false, isHomeAuthenticated: false, presented,
            authEntryOptions,
            onContinueWithHomeAuthentication,
        }));
        try {
            await hook.rerender();
            await flushHookEffects({ cycles: 2, turns: 2 });
            if (covered) {
                expect(onContinueWithHomeAuthentication).not.toHaveBeenCalled();
                presented = true;
                await hook.rerender();
                await flushHookEffects({ cycles: 2, turns: 2 });
            }
            if (savedSession) {
                expect(credentialRead).toHaveBeenCalledWith(
                    serverUrl, expect.objectContaining({ requireConfirmedAbsence: true }),
                );
                await expect(credentialRead.mock.results[0]?.value).resolves.toEqual({ token: 'returning-session' });
            }
            if (!admitted || savedSession) {
                expect(onContinueWithHomeAuthentication).not.toHaveBeenCalled();
            } else {
                const execution = methodId === 'mtls'
                    ? { kind: 'mtls' }
                    : { kind: 'oauth', providerId: methodId, mode: 'keyless' };
                expect(onContinueWithHomeAuthentication).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
                    authority: { purpose: 'home', target: homeTarget }, execution,
                }), expect.objectContaining({
                    signal: expect.any(AbortSignal),
                    ...(methodId === 'mtls' ? { automatic: true } : {}),
                }));
                expect(onContinueWithHomeAuthentication.mock.calls[0]?.[1].signal.aborted).toBe(false);
            }
        } finally {
            await hook.unmount();
            credentialRead.mockRestore();
        }
        if (admitted && !savedSession) {
            expect(onContinueWithHomeAuthentication.mock.calls[0]?.[1].signal.aborted).toBe(true);
        }
    });

    it('lets a manual Welcome method replace a pending automatic attempt', async () => {
        const { authEntryOptions } = await openAutomaticHome(['github', 'mtls'], 'mtls');
        const started: string[] = [];
        let automaticSignal: AbortSignal | undefined;
        let releaseAutomatic!: () => void;
        const pending = new Promise<void>(resolve => { releaseAutomatic = resolve; });
        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(React.createElement(OnboardingWizardSurface, {
            layout: 'portrait', isDesktopShell: false, isHomeAuthenticated: false, authEntryOptions,
            onContinueWithHomeAuthentication: async (request, context) => {
                started.push(request.method.id);
                if (context.automatic) {
                    automaticSignal = context.signal;
                    await pending;
                    context.presentAuthenticationProblem?.({ kind: 'certificate_failed', reason: 'certificate_required' });
                }
            },
        }));
        try {
            await vi.waitFor(() => expect(started).toEqual(['mtls']));
            await act(async () => { void screen.findByTestId('welcome-provider-primary')?.props.onPress?.(); });
            expect(started).toEqual(['mtls', 'github']);
            expect(automaticSignal?.aborted).toBe(true);
            await act(async () => { releaseAutomatic(); });
            expect(getOnboardingStepId(screen)).toBe('welcome');
        } finally {
            releaseAutomatic();
            await screen.unmount();
        }
    });

    it.each([
        { home: 'asked for', signedOut: false },
        { home: 'asked for', signedOut: true },
        { home: 'selected', signedOut: false },
        { home: 'selected', signedOut: true },
    ] as const)(
        'starts the Account Service certificate by itself unless the person signed out of the Home $home (signed out: $signedOut)',
        async ({ home, signedOut }) => {
            const { serverUrl, profileId, authEntryOptions } = await openAutomaticHome(['mtls'], 'mtls');
            const { TokenStorage } = await import('@/auth/storage/tokenStorage');
            if (signedOut) {
                const credential = { token: 'previous-session' };
                await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId: profileId }, credential);
                expect(await TokenStorage.removeCredentialsForServerUrl(serverUrl, {
                    serverId: profileId, expectedCredentials: credential, deliberateSignOut: true,
                })).toBe(true);
            }
            const certificate = authEntryOptions.automaticAuthenticationAction;
            if (certificate?.execution.kind !== 'mtls' || !authEntryOptions.authenticationCatalog) {
                throw new Error('Expected the projected certificate action');
            }
            const serviceCertificate = { method: certificate.method, action: certificate.action, execution: certificate.execution };
            const endpointUrl = 'https://accounts.example.test';
            const serverIdentityId = 'srv_accounts';
            const onContinueWithAccountServiceProvider = vi.fn();
            const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
            const screen = await renderScreen(React.createElement(OnboardingWizardSurface, {
                layout: 'portrait', isDesktopShell: false, isHomeAuthenticated: false,
                authEntryOptions: home === 'selected'
                    ? { ...authEntryOptions, requestedHomeTarget: undefined } : authEntryOptions,
                accountServiceEntry: {
                    effectiveSignInService: { kind: 'external', endpoint: endpointUrl },
                    endpoint: { url: endpointUrl, source: 'default' }, status: 'ready', transport: {}, retry: () => {},
                    discovery: {
                        endpointUrl, serverIdentityId, canonicalServerUrl: endpointUrl,
                        capability: { version: 1, homeDirectory: true, homeEnrollment: true,
                            homeLoginAssertion: { keyId: 'a'.repeat(64), publicKeyBase64Url: 'A'.repeat(2603) } },
                        authenticationCatalog: authEntryOptions.authenticationCatalog,
                        authenticationActions: [serviceCertificate], automaticAuthenticationAction: serviceCertificate,
                        keyLoginAvailable: false, oauthProviderIds: [], preferredProvisionProviderId: null,
                        accountServiceDisplayName: 'Acme',
                        snapshot: { status: 'ready', features: createRootLayoutFeaturesResponse(), serverIdentityId },
                    },
                },
                onContinueWithAccountServiceProvider,
            }));

            await flushHookEffects({ cycles: 3, turns: 3 });
            if (signedOut) {
                expect(onContinueWithAccountServiceProvider).not.toHaveBeenCalled();
                const panel = screen.find(node => typeof node.props.onContinueWithAccountServiceProvider === 'function'
                    && typeof node.props.onContinueWithHomeAuthentication === 'function' && typeof node.props.onOpenRestore === 'function');
                await act(async () => { await panel!.props.onContinueWithAccountServiceProvider({
                    ...certificate, authority: { purpose: 'account_service', service: { endpointUrl, serverIdentityId } },
                    intendedHome: authEntryOptions.requestedHomeTarget,
                }); });
                expect(onContinueWithAccountServiceProvider).toHaveBeenCalledExactlyOnceWith(
                    expect.objectContaining({ intendedHome: authEntryOptions.requestedHomeTarget }),
                    expect.not.objectContaining({ automatic: true }),
                );
            } else {
                expect(onContinueWithAccountServiceProvider).toHaveBeenCalledExactlyOnceWith(
                    expect.objectContaining({ authority: expect.objectContaining({ purpose: 'account_service' }) }),
                    expect.objectContaining({ automatic: true }),
                );
            }
        },
    );

    it('does not start the certificate by itself after a signed-out person goes back from another way in', async () => {
        const { serverUrl, profileId, authEntryOptions } = await openAutomaticHome(['github', 'mtls'], 'mtls');
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const credential = { token: 'previous-session' };
        await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId: profileId }, credential);
        expect(await TokenStorage.removeCredentialsForServerUrl(serverUrl, {
            serverId: profileId, expectedCredentials: credential, deliberateSignOut: true,
        })).toBe(true);
        const started: string[] = [];
        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(React.createElement(OnboardingWizardSurface, {
            layout: 'portrait', isDesktopShell: false, isHomeAuthenticated: false, authEntryOptions,
            onContinueWithHomeAuthentication: (request, context) => {
                started.push(request.method.id);
                context.presentOAuthBrowserWait?.({ providerName: 'GitHub', cancel: async () => {}, destination: { kind: 'home', label: 'My Home' } });
                return new Promise<void>((resolve) => context.signal.addEventListener('abort', () => resolve(), { once: true }));
            },
        }));
        await flushHookEffects({ cycles: 2, turns: 2 });
        expect(started).toEqual([]);

        await act(async () => { void screen.findByTestId('welcome-provider-primary')?.props.onPress?.(); });
        await flushHookEffects({ cycles: 2, turns: 2 });
        expect(started).toEqual(['github']);
        await pressOnboarding(screen, 'onboarding-wizard-back');
        await flushHookEffects({ cycles: 3, turns: 3 });

        expect(started).toEqual(['github']);
        expect(screen.findByTestId('welcome-provider-primary')).not.toBeNull();
        // Only a finished sign-in ends the sign-out, so a reload doesn't start the certificate either.
        expect(await TokenStorage.readHomeAutomaticSignInIntent({ serverUrl, serverId: profileId })).toBe('signed_out');
    });

    it('uses the provider execution tuple for the New here primary action', async () => {
        await focusHomeAtAddress('https://relay.example.test');
        const onContinueWithHomeAuthentication = vi.fn();
        const providerAction = {
            method: { id: 'github', enabledActions: [{ id: 'provision', mode: 'keyed' }] },
            action: { id: 'provision', mode: 'keyed' },
            execution: { kind: 'oauth', providerId: 'github', mode: 'keyed' },
        } satisfies HomeAuthenticationAction;

        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(
            React.createElement(OnboardingWizardSurface, {
                layout: 'portrait',
                isDesktopShell: true,
                authEntryOptions: {
                    ...baseAuthOptions,
                    authenticationCatalog: { provenance: 'structured', methods: [providerAction.method] },
                    authenticationActions: [providerAction],
                },
                onContinueWithHomeAuthentication,
            }),
        );

        await pressOnboarding(screen, 'welcome-primary-start');

        expect(onContinueWithHomeAuthentication).toHaveBeenCalledWith(
            expect.objectContaining({
                method: providerAction.method,
                action: providerAction.action,
                execution: providerAction.execution,
                authority: { purpose: 'home', target: baseHomeTarget },
            }),
            expect.objectContaining({
                signal: expect.objectContaining({ aborted: false }),
            }),
        );
    });

    it('opens the GitHub browser wait from Approve and returns to Approve on Back', async () => {
        await focusHomeAtAddress('https://relay.example.test');
        const cancel = vi.fn(async () => {});
        const github = {
            method: { id: 'github', enabledActions: [{ id: 'login', mode: 'keyless' }] },
            action: { id: 'login', mode: 'keyless' },
            execution: { kind: 'oauth', providerId: 'github', mode: 'keyless' },
        } satisfies HomeAuthenticationAction;
        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(React.createElement(OnboardingWizardSurface, {
            layout: 'portrait',
            isDesktopShell: false,
            initialStepId: 'auth_restore',
            authEntryOptions: {
                ...baseAuthOptions,
                authenticationCatalog: { provenance: 'structured', methods: [github.method] },
                authenticationActions: [github],
            },
            onContinueWithHomeAuthentication: async (_request, context) => {
                context.presentOAuthBrowserWait?.({ providerName: 'GitHub', cancel, destination: { kind: 'home', label: 'My Home' } });
            },
        }));

        await pressOnboarding(screen, 'welcome-provider-primary');
        expect(getOnboardingStepId(screen)).toBe('auth_oauth_browser_wait');
        expect(screen.findByTestId('oauth-browser-wait-title')).toBeTruthy();
        expect(screen.findByTestId('welcome-provider-primary')).toBeNull();
        await pressOnboarding(screen, 'onboarding-wizard-back');
        expect(cancel).toHaveBeenCalledOnce();
        expect(getOnboardingStepId(screen)).toBe('auth_restore');
        expect(screen.findByTestId('welcome-provider-primary')).toBeTruthy();
    });

    it('shows the typed certificate failure as a step and retries the same action', async () => {
        await focusHomeAtAddress('https://relay.example.test');
        const onContinueWithHomeAuthentication = vi.fn<NonNullable<import('./useOnboardingWizardController').OnboardingWizardSurfaceProps['onContinueWithHomeAuthentication']>>(
            async (_request, context) => context.presentAuthenticationProblem?.({ kind: 'certificate_failed', reason: 'certificate_required' }),
        );
        const mtlsAction = {
            method: { id: 'mtls', enabledActions: [{ id: 'login', mode: 'keyless' }] },
            action: { id: 'login', mode: 'keyless' },
            execution: { kind: 'mtls' },
        } satisfies HomeAuthenticationAction;

        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(
            React.createElement(OnboardingWizardSurface, {
                layout: 'portrait',
                isDesktopShell: true,
                authEntryOptions: {
                    ...baseAuthOptions,
                    authenticationCatalog: { provenance: 'structured', methods: [mtlsAction.method] },
                    authenticationActions: [mtlsAction],
                },
                onContinueWithHomeAuthentication,
            }),
        );

        expect(screen.findAllByTestId('welcome-primary-start')).toHaveLength(0);
        await act(async () => {
            await screen.findByTestId('welcome-mtls-primary')?.props.onPress?.();
        });
        await flushHookEffects({ cycles: 1, turns: 1 });

        expect(onContinueWithHomeAuthentication).toHaveBeenCalledWith(
            expect.objectContaining({
                method: mtlsAction.method,
                action: mtlsAction.action,
                execution: mtlsAction.execution,
                authority: { purpose: 'home', target: baseHomeTarget },
            }),
            expect.objectContaining({
                signal: expect.objectContaining({ aborted: false }),
            }),
        );
        expect(getOnboardingStepId(screen)).toBe('auth_problem');
        expect(screen.findByTestId('home-auth-certificate-outcome')).toBeTruthy();
        await pressOnboarding(screen, 'home-auth-certificate-retry');
        expect(onContinueWithHomeAuthentication).toHaveBeenCalledTimes(2);
        await pressOnboarding(screen, 'onboarding-wizard-back');
        expect(getOnboardingStepId(screen)).toBe('welcome');
    });

    it.each([false, true])('offers a different certificate after account refusal with other login methods available (%s)', async hasOtherLogin => {
        await focusHomeAtAddress('https://relay.example.test');
        const mtls = {
            method: { id: 'mtls', enabledActions: [{ id: 'login', mode: 'keyless' }] },
            action: { id: 'login', mode: 'keyless' },
            execution: { kind: 'mtls' },
        } satisfies HomeAuthenticationAction;
        const key = {
            method: { id: 'key_challenge', enabledActions: [{ id: 'login', mode: 'keyed' }] },
            action: { id: 'login', mode: 'keyed' },
            execution: { kind: 'key_entry' },
        } satisfies HomeAuthenticationAction;
        const actions = hasOtherLogin ? [mtls, key] : [mtls];
        const continueWithHome = vi.fn<NonNullable<import('./useOnboardingWizardController').OnboardingWizardSurfaceProps['onContinueWithHomeAuthentication']>>(
            async (_request, context) => {
                const refusal = { kind: 'certificate_failed', reason: 'account_not_eligible', canChooseAnotherCertificate: true } as const;
                context.presentAuthenticationProblem?.(refusal);
            },
        );
        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(React.createElement(OnboardingWizardSurface, {
            layout: 'portrait',
            isDesktopShell: true,
            authEntryOptions: {
                ...baseAuthOptions,
                authenticationCatalog: { provenance: 'structured', methods: actions.map(action => action.method) },
                authenticationActions: actions,
            },
            onContinueWithHomeAuthentication: continueWithHome,
        }));
        const panel = screen.find((node) => typeof node.props.onContinueWithAccountServiceProvider === 'function'
            && typeof node.props.onContinueWithHomeAuthentication === 'function' && typeof node.props.onOpenRestore === 'function');
        await act(async () => { await panel!.props.onContinueWithHomeAuthentication({
            ...mtls,
            authority: { purpose: 'home', target: baseHomeTarget },
            intendedHome: baseHomeTarget,
        }); });
        expect(getOnboardingStepId(screen)).toBe('auth_problem');
        await pressOnboarding(screen, 'home-auth-certificate-choose-another');
        expect(continueWithHome).toHaveBeenLastCalledWith(
            expect.objectContaining({ action: mtls.action, authority: { purpose: 'home', target: baseHomeTarget } }),
            expect.objectContaining({ chooseAnotherCertificate: true }),
        );
    });

    it('shows why a sign-in-service sign-in did not start as a step and retries that sign-in', async () => {
        await focusHomeAtAddress('https://relay.example.test');
        const onContinueWithAccountServiceProvider = vi.fn<NonNullable<import('./useOnboardingWizardController').OnboardingWizardSurfaceProps['onContinueWithAccountServiceProvider']>>(
            async (_request, context) => context.presentAuthenticationProblem?.({
                kind: 'sign_in_failed', title: 'The service is unavailable', body: 'Check the service.',
            }),
        );
        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(React.createElement(OnboardingWizardSurface, {
            layout: 'portrait', isDesktopShell: false, authEntryOptions: baseAuthOptions, onContinueWithAccountServiceProvider,
        }));
        const panel = screen.find((node) => typeof node.props.onContinueWithAccountServiceProvider === 'function'
            && typeof node.props.onContinueWithHomeAuthentication === 'function' && typeof node.props.onOpenRestore === 'function');
        const request = {
            method: { id: 'github', enabledActions: [{ id: 'login', mode: 'keyless' }] },
            action: { id: 'login', mode: 'keyless' },
            execution: { kind: 'oauth', providerId: 'github', mode: 'keyless' },
            authority: { purpose: 'account_service', service: { endpointUrl: 'https://accounts.example.test' } },
            intendedHome: null,
        };
        await act(async () => { await panel!.props.onContinueWithAccountServiceProvider(request); });

        expect(getOnboardingStepId(screen)).toBe('auth_problem');
        expect(screen.getTextContent()).toContain('The service is unavailable');
        expect(screen.getTextContent()).toContain('Check the service.');
        await pressOnboarding(screen, 'home-auth-certificate-retry');
        expect(onContinueWithAccountServiceProvider).toHaveBeenCalledTimes(2);
        expect(onContinueWithAccountServiceProvider.mock.calls[1]?.[0]).toBe(request);
    });

    it('opens existing Home recovery when certificate sign-in requires restoring the Account', async () => {
        const serverUrl = 'https://relay.example.test';
        const serverIdentityId = 'srv_certificate_recovery_home';
        await focusHomeAtAddress(serverUrl);
        const profile = await profiles.setServerProfileIdentityForUrl(serverUrl, serverIdentityId);
        if (!profile) throw new Error('Expected the saved Home identity');
        await profiles.setActiveServerId(profile.id, { scope: 'device' });
        expect(profiles.getActiveServerSnapshot().serverId).toBe(serverIdentityId);
        const homeTarget = { kind: 'saved_profile', profileRef: profile.id } as const;
        const outcome = { kind: 'certificate_failed', reason: 'restore_required' } as const;
        const onContinueWithHomeAuthentication = vi.fn<NonNullable<import('./useOnboardingWizardController').OnboardingWizardSurfaceProps['onContinueWithHomeAuthentication']>>(
            async (_request, context) => context.presentAuthenticationProblem?.(outcome),
        );
        const mtlsAction = {
            method: { id: 'mtls', enabledActions: [{ id: 'login', mode: 'keyless' }] },
            action: { id: 'login', mode: 'keyless' },
            execution: { kind: 'mtls' },
        } satisfies HomeAuthenticationAction;
        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(React.createElement(OnboardingWizardSurface, {
            layout: 'portrait',
            isDesktopShell: true,
            authEntryOptions: {
                ...baseAuthOptions,
                homeTarget,
                requestedHomeTarget: homeTarget,
                observedHomeServerIdentityId: serverIdentityId,
                authenticationCatalog: { provenance: 'structured', methods: [mtlsAction.method] },
                authenticationActions: [mtlsAction],
            },
            onContinueWithHomeAuthentication,
        }));

        await pressOnboarding(screen, 'welcome-mtls-primary');
        expect(getOnboardingStepId(screen)).toBe('auth_problem');
        await pressOnboarding(screen, 'home-auth-certificate-retry');
        expect(getOnboardingStepId(screen)).toBe('auth_restore');
        expect(onContinueWithHomeAuthentication).toHaveBeenCalledOnce();
    });

    it('keeps restore navigation available while auth capability loading is unresolved', async () => {
        await focusHomeAtAddress('https://relay.example.test');

        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(
            React.createElement(OnboardingWizardSurface, {
                layout: 'portrait',
                isDesktopShell: true,
                authEntryOptions: {
                    ...baseAuthOptions,
                    serverAvailability: 'loading',
                    showAuthActions: false,
                },
            }),
        );

        expect(screen.findByTestId('welcome-auth-loading')).toBeTruthy();
        expect(screen.findAllByTestId('welcome-primary-start')).toHaveLength(0);
        expect(screen.findAllByTestId('welcome-scan-existing-home').length).toBeGreaterThan(0);
    });

    it('shows welcome decision actions when the relay is already known', async () => {
        await focusHomeAtAddress('https://relay.example.test');
        await saveHomeProfiles([
            {
                id: 'cloud-profile',
                name: 'Happier Cloud',
                serverUrl: 'https://api.happier.dev',
                createdAt: 0,
                updatedAt: 0,
                lastUsedAt: 0,
                source: 'preconfigured',
            },
        ]);

        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(
            React.createElement(OnboardingWizardSurface, {
                layout: 'portrait',
                isDesktopShell: true,
                authEntryOptions: baseAuthOptions,
            }),
        );

        expect(screen.findByTestId('welcome-decision-panel')).toBeTruthy();
        expect(screen.findByType(WizardModalShell as never).props.skipLabel).toBe('common.login');
        expect(screen.findAllByTestId('onboarding-wizard-primary')).toHaveLength(0);
        expect(screen.findByTestId('onboarding-wizard-relay-hint')).toBeTruthy();
    });

    it('returns to Welcome without changing the active Home after visiting Where', async () => {
        await focusHomeAtAddress('https://relay-b.example.test');

        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(
            React.createElement(OnboardingWizardSurface, {
                layout: 'portrait',
                isDesktopShell: true,
                authEntryOptions: implicitHomeAuthOptions,
            }),
        );

        await pressOnboarding(screen, 'welcome-self-hosting');
        await pressOnboarding(screen, 'onboarding-wizard-back');

        expect(screen.findByTestId('welcome-decision-panel')).toBeTruthy();
        expectFocusedHome('https://relay-b.example.test');
    });

    it('opens secret key login without waiting for a redundant active-server switch, then returns to restore and welcome', async () => {
        await focusHomeAtAddress('https://relay-b.example.test');

        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(
            React.createElement(OnboardingWizardSurface, {
                layout: 'portrait',
                isDesktopShell: true,
                authEntryOptions: implicitHomeAuthOptions,
            }),
        );

        expect(screen.findByTestId('welcome-decision-panel')).toBeTruthy();

        await act(async () => {
            await screen.findByTestId('welcome-scan-existing-home')?.props.onPress?.();
        });
        await flushHookEffects({ cycles: 1, turns: 1 });

        const restoreStep = screen.findByType(RestoreIndexEmbedded as never) as unknown as ReactTestInstance;
        act(() => {
            void (restoreStep.props as any).onOpenSecretKeyLogin?.();
        });
        expect(screen.findAllByType(SecretKeyLoginEmbedded as never)).toHaveLength(1);

        const backFromSecretKey = screen.findByTestId('onboarding-wizard-back')!;
        await act(async () => {
            await backFromSecretKey.props.onPress?.();
        });
        await flushHookEffects({ cycles: 1, turns: 1 });

        expect(findAllInCurrentWizardBodyByType(screen, SecretKeyLoginEmbedded as never)).toHaveLength(0);
        await vi.waitFor(() => expect(findAllInCurrentWizardBodyByType(screen, RestoreIndexEmbedded as never)).toHaveLength(1));

        const backFromRestore = screen.findByTestId('onboarding-wizard-back')!;
        await act(async () => {
            await backFromRestore.props.onPress?.();
        });
        await flushHookEffects({ cycles: 1, turns: 1 });

        expect(findAllInCurrentWizardBodyByType(screen, RestoreIndexEmbedded as never)).toHaveLength(0);
        expect(screen.findByTestId('welcome-decision-panel')).toBeTruthy();
    });

    it('opens lost access without waiting for a redundant active-server switch', async () => {
        await focusHomeAtAddress('https://relay-b.example.test');

        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(
            React.createElement(OnboardingWizardSurface, {
                layout: 'portrait',
                isDesktopShell: true,
                initialStepId: 'auth',
                authEntryOptions: implicitHomeAuthOptions,
            }),
        );

        expect(getOnboardingStepId(screen)).toBe('auth');
        const lostAccess = screen.findByTestId('onboarding-wizard-lost-access')!;
        act(() => {
            void lostAccess.props.onPress?.();
        });

        expect(getOnboardingStepId(screen)).toBe('auth_lost_access');
    });

    it('opens lost access from the exact Home recovery-key form', async () => {
        const { homeTarget, authEntryOptions } = await openAutomaticHome([], null);
        const keyLogin = {
            method: { id: 'key_challenge', enabledActions: [{ id: 'login', mode: 'keyed' }] },
            action: { id: 'login', mode: 'keyed' },
            execution: { kind: 'key_entry' },
        } satisfies HomeAuthenticationAction;
        const { WelcomeDecisionPanel } = await import('../preAuth/WelcomeDecisionPanel');
        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(React.createElement(OnboardingWizardSurface, {
            layout: 'portrait',
            isDesktopShell: false,
            authEntryOptions,
        }));
        await act(async () => {
            await screen.findByType(WelcomeDecisionPanel as never).props.onContinueWithHomeAuthentication({
                ...keyLogin, authority: { purpose: 'home', target: homeTarget }, intendedHome: homeTarget,
            });
        });
        expect(getOnboardingStepId(screen)).toBe('auth_secret_key');
        expect(findAllInCurrentWizardBodyByType(screen, SecretKeyLoginEmbedded as never)).toHaveLength(0);

        await pressOnboarding(screen, 'restore-open-lost-access');

        expect(getOnboardingStepId(screen)).toBe('auth_lost_access');
    });

    it('returns to Welcome from a direct Home address with Back', async () => {
        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(<OnboardingWizardSurface
            layout="portrait" isDesktopShell={false} initialStepId="connect_home"
            initialServerUrl="https://another-home.example.test" authEntryOptions={baseAuthOptions} />);
        expect(screen.findByTestId('already-use-happier.home-address')).toBeTruthy();

        await pressOnboarding(screen, 'onboarding-wizard-back');

        expect(getOnboardingStepId(screen)).toBe('welcome');
    });

    it('returns to the signed-out Welcome from a supplied Home address with Escape', async () => {
        browser!.reconfigureUrl('https://app.happier.dev/?server=https%3A%2F%2Fanother-home.example.test');
        const { WelcomeHost, WelcomeRoute } = await import('../preAuth/WelcomeHost');
        const screen = await renderScreen(<WelcomeHost><WelcomeRoute /></WelcomeHost>);
        await vi.waitFor(() => expect(screen.findByTestId('already-use-happier.home-address')).not.toBeNull());

        await act(async () => {
            browser!.window.dispatchEvent(new browser!.window.KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
        });

        await vi.waitFor(() => expect(screen.findByTestId('welcome-decision-panel')).not.toBeNull());
    });

    it('only opens the connect step after pressing Continue when selecting the custom Home address option', async () => {
        await focusHomeAtAddress('https://api.happier.dev');

        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(
            React.createElement(OnboardingWizardSurface, {
                layout: 'portrait',
                isDesktopShell: true,
                authEntryOptions: baseAuthOptions,
                initialStepId: 'relay_select',
            }),
        );
        await flushHookEffects({ cycles: 1, turns: 1 });

        const customRelayRow = screen.findByTestId('onboarding-wizard-relay:customUrl')!;

        await act(async () => {
            await customRelayRow.props.onPress?.();
        });
        await flushHookEffects({ cycles: 1, turns: 1 });

        expect(screen.findByTestId('already-use-happier.home-address')).toBeNull();

        const continueButton = screen.findByTestId('onboarding-wizard-primary')!;
        await act(async () => {
            await continueButton.props.onPress?.();
        });
        await flushHookEffects({ cycles: 1, turns: 1 });

        expect(getOnboardingStepId(screen)).toBe('connect_home');
        expect(screen.findByTestId('already-use-happier.home-address')).not.toBeNull();
        await pressOnboarding(screen, 'onboarding-wizard-back');
        expect(getOnboardingStepId(screen)).toBe('relay_select');
    });

    it('routes the auth view change-relay action back to the wizard relay selection step', async () => {
        await focusHomeAtAddress('https://relay.example.test');

        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(
            React.createElement(OnboardingWizardSurface, {
                layout: 'portrait',
                isDesktopShell: true,
                initialStepId: 'auth',
                authEntryOptions: implicitHomeAuthOptions,
            }),
        );

        await pressOnboarding(screen, 'welcome-self-hosting');

        expect(screen.findByTestId('onboarding-wizard-relay:cloud')).toBeTruthy();
    });

    it('keeps one-tap creation and Login on the first auth step when local setup is available', async () => {
        await focusHomeAtAddress('https://relay.example.test');
        const requestBootstrap = vi.fn();
        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(
            <PersonalHomeBootstrapRequestContext.Provider value={requestBootstrap}>
                <OnboardingWizardSurface layout="portrait" isDesktopShell initialStepId="auth" authEntryOptions={baseAuthOptions} />
            </PersonalHomeBootstrapRequestContext.Provider>,
        );
        expect(screen.findByTestId('welcome-primary-start')).not.toBeNull();
        expect(screen.findByTestId('welcome-scan-existing-home')).not.toBeNull();
        expect(screen.findByTestId('welcome-create-personal-home')).toBeNull();
        await pressOnboarding(screen, 'welcome-scan-existing-home');
        expect(getOnboardingStepId(screen)).toBe('auth_restore');
        expect(requestBootstrap).not.toHaveBeenCalled();
        expect(expoRouterSpies.push).not.toHaveBeenCalledWith('/setup');
    });

    it('does not advertise Personal Home hosting in the non-hosting Electron desktop shell', async () => {
        desktopHostMockState.kind = 'electron';
        await focusHomeAtAddress('https://relay.example.test');

        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(
            React.createElement(OnboardingWizardSurface, {
                layout: 'portrait',
                isDesktopShell: true,
                initialStepId: 'auth',
                authEntryOptions: baseAuthOptions,
            }),
        );

        expect(screen.findByTestId('welcome-create-personal-home')).toBeNull();
    });

    type PreAuthMatrixPlatform = 'desktop' | 'web' | 'native';
    type RenderedOnboardingScreen = Awaited<ReturnType<typeof renderScreen>>;

    const setPreAuthMatrixPlatform = async (platform: PreAuthMatrixPlatform) => {
        desktopHostMockState.kind = platform === 'desktop' ? 'tauri' : null;
        reactNativeMockState.os = platform === 'native' ? 'ios' : 'web';
        await focusHomeAtAddress('https://api.happier.dev');
        browser?.reconfigureUrl('https://app.happier.dev');
    };

    const renderPreAuthRelayMatrix = async (platform: PreAuthMatrixPlatform, localAdmission = platform === 'desktop') => {
        await setPreAuthMatrixPlatform(platform);
        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        return renderScreen(
            <PersonalHomeBootstrapRequestContext.Provider value={localAdmission ? vi.fn() : null}>
                <OnboardingWizardSurface layout="portrait" isDesktopShell={platform === 'desktop'}
                    authEntryOptions={baseAuthOptions} initialStepId="relay_select" />
            </PersonalHomeBootstrapRequestContext.Provider>,
        );
    };

    const pressOnboarding = async (screen: RenderedOnboardingScreen, testID: string) => {
        await vi.waitFor(() => {
            const node = screen.findByTestId(testID);
            expect(node).toBeTruthy();
            expect(node?.props.disabled === true || node?.props.accessibilityState?.disabled === true).toBe(false);
        });
        await screen.pressByTestIdAsync(testID);
        await flushHookEffects({ cycles: 2, turns: 2 });
    };

    const getOnboardingStepId = (screen: RenderedOnboardingScreen) => (
        screen.findByType(WizardModalShell as never).props.contentTransitionKey
    );

    it('offers admitted local setup from retained desktop Welcome', async () => {
        await setPreAuthMatrixPlatform('desktop');
        const { WelcomeHost, WelcomeRoute } = await import('../preAuth/WelcomeHost');
        const screen = await renderScreen(
            <WelcomeHost>
                <PersonalHomeBootstrapRequestContext.Provider value={vi.fn()}>
                    <WelcomeRoute />
                </PersonalHomeBootstrapRequestContext.Provider>
            </WelcomeHost>,
        );

        await vi.waitFor(() => expect(screen.findByTestId('welcome-self-hosting')).not.toBeNull());
        await screen.pressByTestIdAsync('welcome-self-hosting');
        await vi.waitFor(() => expect(screen.findByTestId('onboarding-wizard-relay:remoteComputer')).not.toBeNull());
        expect(screen.findByTestId('onboarding-wizard-relay:thisComputer')).not.toBeNull();
    });

    it('offers SSH and an existing address while local Home creation is unavailable', async () => {
        const screen = await renderPreAuthRelayMatrix('desktop', false);
        expect(screen.findByTestId('onboarding-wizard-relay:thisComputer')).toBeNull();
        expect(screen.findByTestId('onboarding-wizard-relay:remoteComputer')).not.toBeNull();
        expect(screen.findByTestId('onboarding-wizard-relay:customUrl')).not.toBeNull();
    });

    it.each([
        { branch: 'cloud', platform: 'desktop', rowTestID: 'onboarding-wizard-relay:cloud', expectedStepId: 'auth' },
        { branch: 'cloud', platform: 'web', rowTestID: 'onboarding-wizard-relay:cloud', expectedStepId: 'welcome' },
        { branch: 'cloud', platform: 'native', rowTestID: 'onboarding-wizard-relay:cloud', expectedStepId: 'welcome' },
        { branch: 'local', platform: 'desktop', rowTestID: 'onboarding-wizard-relay:thisComputer', expectedStepId: 'host_relay_local' },
        { branch: 'local', platform: 'web', rowTestID: 'onboarding-wizard-relay:thisComputer', expectedStepId: 'desktop_handoff' },
        { branch: 'local', platform: 'native', rowTestID: 'onboarding-wizard-relay:thisComputer', expectedStepId: 'desktop_handoff' },
        { branch: 'remote', platform: 'desktop', rowTestID: 'onboarding-wizard-relay:remoteComputer', expectedStepId: 'host_relay_remote' },
    ] as const)('characterizes pre-auth relay advance: $branch on $platform', async (row) => {
        const screen = await renderPreAuthRelayMatrix(row.platform);

        await pressOnboarding(screen, row.rowTestID);
        await pressOnboarding(screen, 'onboarding-wizard-primary');

        expect(getOnboardingStepId(screen)).toBe(row.expectedStepId);
    });

    it.each([
        ['web', 'web'],
        ['native', 'native'],
    ] as const)('characterizes pre-auth remote relay hosting as unavailable on %s', async (_label, platform) => {
        const screen = await renderPreAuthRelayMatrix(platform);

        expect(screen.findByTestId('onboarding-wizard-relay:remoteComputer')).toBeNull();
        expect(getOnboardingStepId(screen)).toBe('relay_select');
    });

    it.each([
        ['desktop', 'desktop'],
        ['web', 'web'],
        ['native', 'native'],
    ] as const)('sends the manual Home address choice to the Welcome connect step on %s', async (_label, platform) => {
        const screen = await renderPreAuthRelayMatrix(platform);

        await pressOnboarding(screen, 'onboarding-wizard-relay:customUrl');
        await pressOnboarding(screen, 'onboarding-wizard-primary');
        // One address flow on every width and platform (owner 11-13): the connect step, not a second URL step.
        expect(getOnboardingStepId(screen)).toBe('connect_home');
        expect(screen.findByTestId('already-use-happier.home-address')).toBeTruthy();
    });

    it('keeps Continue off on Where while only the Home in use is selected', async () => {
        const activeRelayUrl = 'http://happier-repo-dev-a1cc5e0671.localhost:53288';
        await setPreAuthMatrixPlatform('web');
        await focusHomeAtAddress(activeRelayUrl);
        browser?.reconfigureUrl(activeRelayUrl);
        await saveHomeProfiles([
            {
                id: 'active-local-relay',
                name: 'happier-repo-dev-a1cc5e0671',
                serverUrl: activeRelayUrl,
                createdAt: 0,
                updatedAt: 0,
                lastUsedAt: 0,
                source: 'manual',
            },
        ]);

        const focusBeforeAction = profiles.getActiveServerSnapshot();
        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(
            <OnboardingWizardSurface
                layout="portrait"
                isDesktopShell={false}
                authEntryOptions={baseAuthOptions}
                initialStepId="relay_select"
            />,
        );

        // Plan 03 U6: the Home already in use has no card on Where, so it is not a choice to continue with.
        expect(screen.findAllByTestId(homeRowTestId('active-local-relay'))).toHaveLength(0);
        expect(screen.findByTestId('onboarding-wizard-primary')!.props.disabled).toBe(true);
        expect(getOnboardingStepId(screen)).toBe('relay_select');
        expect(profiles.getActiveServerSnapshot()).toMatchObject(focusBeforeAction);
    });

    it.each([
        ['web', 'web'],
        ['native', 'native'],
    ] as const)('opens the one Home address step from the %s this-computer handoff', async (_label, platform) => {
        const screen = await renderPreAuthRelayMatrix(platform);

        await pressOnboarding(screen, 'onboarding-wizard-relay:thisComputer');
        await pressOnboarding(screen, 'onboarding-wizard-primary');
        expect(getOnboardingStepId(screen)).toBe('desktop_handoff');

        await vi.waitFor(() => expect(screen.findByTestId('onboarding-wizard-desktop-handoff-address')).toBeTruthy());
        await pressOnboarding(screen, 'onboarding-wizard-desktop-handoff-address');
        expect(getOnboardingStepId(screen)).toBe('connect_home');
        expect(screen.findByTestId('already-use-happier.home-address')?.props.value).toBe('');
    });

    it('still routes desktop users to the local relay hosting checklist when selecting "On this computer" and the local relay bind URL is reachable', async () => {
        await focusHomeAtAddress('https://api.happier.dev');
        browser?.reconfigureUrl('http://localhost:53288');

        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        // A desktop shell offers "On this computer" only while a Personal Home admission is mounted.
        const requestBootstrap = vi.fn();
        const screen = await renderScreen(
            <PersonalHomeBootstrapRequestContext.Provider value={requestBootstrap}>
                <OnboardingWizardSurface layout="portrait" isDesktopShell initialStepId="relay_select" authEntryOptions={baseAuthOptions} />
            </PersonalHomeBootstrapRequestContext.Provider>,
        );

        await flushHookEffects({ cycles: 2, turns: 2 });

        await pressRelayTile(screen, 'onboarding-wizard-relay:thisComputer');
        await flushHookEffects({ cycles: 2, turns: 2 });

        const continueButton = screen.findByTestId('onboarding-wizard-primary')!;
        await act(async () => {
            await continueButton.props.onPress?.();
        });
        await flushHookEffects({ cycles: 1, turns: 1 });

        expect(screen.findByTestId('onboarding-wizard-server-home.thisComputer')).toBeTruthy();
        expect(screen.findAllByType(LocalRelayAccessControlSection as never)).toHaveLength(0);

        // The first start's own bootstrap: it returns here, and the wizard asks about phone reach next.
        await act(async () => { await screen.findByTestId('onboarding-wizard-primary')!.props.onPress?.(); });
        expect(requestBootstrap).toHaveBeenCalledWith('first-run');
    });

    it('treats native as a handoff flow: enables "On your computer" and routes to the handoff step', async () => {
        reactNativeMockState.os = 'ios';

        await focusHomeAtAddress('https://api.happier.dev');
        browser?.reconfigureUrl('https://app.happier.dev');

        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(
            React.createElement(OnboardingWizardSurface, {
                layout: 'portrait',
                isDesktopShell: false,
                authEntryOptions: baseAuthOptions,
                initialStepId: 'relay_select',
            }),
        );

        expect(isRelayTileDisabled(screen, 'onboarding-wizard-relay:thisComputer')).toBe(false);
        expect(relayTileText(screen, 'onboarding-wizard-relay:thisComputer')).toContain('setupOnboarding.relayOnYourComputerTitle');

        await pressRelayTile(screen, 'onboarding-wizard-relay:thisComputer');
        await flushHookEffects({ cycles: 1, turns: 1 });

        const continueButton = screen.findByTestId('onboarding-wizard-primary')!;
        await act(async () => {
            await continueButton.props.onPress?.();
        });
        await flushHookEffects({ cycles: 1, turns: 1 });

        expect(screen.findByTestId('onboarding-wizard-desktop-handoff')).toBeTruthy();
    });

    it('delegates local Home creation to the mounted Personal Home bootstrap without switching focus', async () => {
        const requestBootstrap = vi.fn();
        const focusBeforeAction = profiles.getActiveServerSnapshot();
        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(
            <PersonalHomeBootstrapRequestContext.Provider value={requestBootstrap}>
                <OnboardingWizardSurface layout="portrait" isDesktopShell initialStepId="relay_select" authEntryOptions={baseAuthOptions} />
            </PersonalHomeBootstrapRequestContext.Provider>,
        );
        await pressOnboarding(screen, 'onboarding-wizard-relay:thisComputer');
        await pressOnboarding(screen, 'onboarding-wizard-primary');
        expect(screen.findByType(RelayHostLocalChecklistStep as never)).toBeTruthy();
        await pressOnboarding(screen, 'onboarding-wizard-primary');
        expect(requestBootstrap).toHaveBeenCalledTimes(1);
        expect(profiles.getActiveServerSnapshot()).toMatchObject(focusBeforeAction);
    });

    it('routes web users selecting "On this computer" to the desktop handoff guidance step', async () => {
        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(
            React.createElement(OnboardingWizardSurface, {
                layout: 'portrait',
                isDesktopShell: false,
                authEntryOptions: implicitHomeAuthOptions,
            }),
        );

        await pressOnboarding(screen, 'welcome-self-hosting');
        await flushHookEffects({ cycles: 1, turns: 1 });

        const onThisComputerRow = screen.findByTestId('onboarding-wizard-relay:thisComputer')!;
        expect(onThisComputerRow.props.disabled).toBe(false);

        await act(async () => {
            await onThisComputerRow.props.onPress?.();
        });
        await flushHookEffects({ cycles: 1, turns: 1 });

        const continueToChecklistButton = screen.findByTestId('onboarding-wizard-primary')!;
        await act(async () => {
            await continueToChecklistButton.props.onPress?.();
        });
        await flushHookEffects({ cycles: 1, turns: 1 });

        expect(screen.findByTestId('onboarding-wizard-desktop-handoff')).toBeTruthy();
    });

    it('lets the remote relay host step override the wizard primary CTA via the wizard chrome (no embedded buttons)', async () => {
        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(
            React.createElement(OnboardingWizardSurface, {
                layout: 'portrait',
                isDesktopShell: true,
                authEntryOptions: implicitHomeAuthOptions,
            }),
        );

        await pressOnboarding(screen, 'welcome-self-hosting');
        await flushHookEffects({ cycles: 1, turns: 1 });

        const remoteRow = screen.findByTestId('onboarding-wizard-relay:remoteComputer')!;
        await act(async () => {
            await remoteRow.props.onPress?.();
        });
        await flushHookEffects({ cycles: 1, turns: 1 });

        const continueToPlanButton = screen.findByTestId('onboarding-wizard-primary')!;
        await act(async () => {
            await continueToPlanButton.props.onPress?.();
        });
        await flushHookEffects({ cycles: 1, turns: 1 });

        // The real remote step publishes its primary through the wizard chrome: Continue stays disabled
        // until the SSH credentials are ready, which the wizard's own default primary would not do.
        expect(screen.findByType(RemoteSshChecklistStep as never)).toBeTruthy();
        await vi.waitFor(() => {
            const primaryOnRemote = screen.findByTestId('onboarding-wizard-primary');
            expect(primaryOnRemote?.props.disabled === true || primaryOnRemote?.props.accessibilityState?.disabled === true).toBe(true);
        });
    });

    it('retries local Home provisioning, then opens reachability and the selected Home welcome', async () => {
        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const { PersonalHomeBootstrapAdmission } = await import('@/components/personalHome/bootstrap/PersonalHomeBootstrapAdmission');
        const { PersonalHomeBootstrapContent, PersonalHomeBootstrapGateRuntime } = await import('@/components/personalHome/bootstrap/PersonalHomeBootstrapGate');
        const homeUrl = 'http://127.0.0.1:43124';
        const homeId = await homes.addHome({ name: 'Provisioned Home', serverUrl: homeUrl, accountId: null, active: false });
        const profile = profiles.getServerProfileById(homeId)!;
        let attempts = 0;
        const readFacts = async (): Promise<import('@/components/personalHome/bootstrap/personalHomeBootstrapTypes').PersonalHomeFacts> => ({
            hostIsDesktop: true,
            isDesktopMainWindow: true,
            explicitlySelectedOtherHome: false,
            completedPersonalHomeProfile: attempts === 2 ? profile : null,
            candidateLocalProfile: null,
            relayRuntime: null,
            localHomeReachability: 'unknown',
            localHomeIdentity: null,
            localHomeAuth: 'unknown',
            anonymousSignup: 'unknown',
            daemon: attempts === 2 ? { serviceInstalled: true, daemonRunning: true, needsAuth: false, machineId: 'local-machine', servesPersonalHome: true } : null,
            activeTask: null,
        });
        const operations = {
            'ensure-home-ready': async () => {
                if (++attempts === 1) throw new Error('Local runtime setup failed');
            },
        };
        const Runtime: React.ComponentProps<typeof PersonalHomeBootstrapAdmission>['runtime'] = ({ onSettled }) => (
            <PersonalHomeBootstrapGateRuntime isDesktopHost isDesktopMainWindow readFacts={readFacts} operations={operations} onReady={onSettled} />
        );
        const screen = await renderScreen(
            <PersonalHomeBootstrapAdmission admission="offer" runtime={Runtime}>
                <PersonalHomeBootstrapContent>
                    <OnboardingWizardSurface layout="portrait" isDesktopShell isHomeAuthenticated initialStepId="relay_select" authEntryOptions={baseAuthOptions} />
                </PersonalHomeBootstrapContent>
            </PersonalHomeBootstrapAdmission>,
        );
        await pressOnboarding(screen, 'onboarding-wizard-relay:thisComputer');
        await pressOnboarding(screen, 'onboarding-wizard-primary');
        await pressOnboarding(screen, 'onboarding-wizard-primary');
        await vi.waitFor(() => expect(screen.findByTestId('personal-home-bootstrap-retry')).toBeTruthy());
        await screen.pressByTestIdAsync('personal-home-bootstrap-retry');
        await vi.waitFor(() => expect(screen.findByType(LocalRelayAccessControlSection as never)).toBeTruthy());
        expect(getOnboardingStepId(screen)).toBe('relay_access');
        await pressOnboarding(screen, 'settings.server.relayAccess.choice:localOnly');
        await pressOnboarding(screen, 'onboarding-wizard-primary');
        await vi.waitFor(() => expect(screen.findByTestId('add-home.open-home')).toBeTruthy());
        expectFocusedHome(homeUrl);
        expect(attempts).toBe(2);
    });

    it('shows the relay footer hint when Happier Cloud is selected', async () => {
        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(
            React.createElement(OnboardingWizardSurface, {
                layout: 'portrait',
                isDesktopShell: true,
                authEntryOptions: implicitHomeAuthOptions,
            }),
        );

        await pressOnboarding(screen, 'welcome-self-hosting');
        await flushHookEffects({ cycles: 1, turns: 1 });

        await screen.pressByTestIdAsync('onboarding-wizard-relay:cloud');
        await flushHookEffects({ cycles: 1, turns: 1 });

        const continueButton = screen.findByTestId('onboarding-wizard-primary')!;
        await act(async () => {
            await continueButton.props.onPress?.();
        });
        await flushHookEffects({ cycles: 1, turns: 1 });

        expect(screen.findAllByTestId('onboarding-wizard-relay-hint')).toHaveLength(1);
    });

    it('keeps saved Homes off Where while leaving the address choice available', async () => {
        await focusHomeAtAddress('https://relay-b.example.test');
        await saveHomeProfiles([
            {
                id: 'relay-a',
                name: 'Relay A',
                serverUrl: 'https://relay-a.example.test',
                createdAt: 0,
                updatedAt: 0,
                lastUsedAt: 0,
                source: 'manual',
            },
            {
                id: 'relay-b',
                name: 'Relay B',
                serverUrl: 'https://relay-b.example.test',
                createdAt: 0,
                updatedAt: 0,
                lastUsedAt: 0,
                source: 'manual',
            },
        ]);

        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(
            React.createElement(OnboardingWizardSurface, {
                layout: 'portrait',
                isDesktopShell: true,
                initialStepId: 'relay_select',
                authEntryOptions: baseAuthOptions,
            }),
        );
        await flushHookEffects({ cycles: 1, turns: 1 });

        expect(screen.findAllByTestId(homeRowTestId('relay-a'))).toHaveLength(0);
        expect(screen.findAllByTestId(homeRowTestId('relay-b'))).toHaveLength(0);
        expect(screen.findByTestId('onboarding-wizard-relay:customUrl')).toBeTruthy();
        expect(isRelayTileChecked(screen, 'onboarding-wizard-relay:cloud')).toBe(false);
    });

    it('shows only the local creation choice when selecting “On this computer” on a Home with the same address', async () => {
        browser?.reconfigureUrl('http://localhost:53288');
        await saveHomeProfiles([
            {
                id: 'local-relay',
                name: 'Local Relay',
                serverUrl: 'http://localhost:53288',
                createdAt: 0,
                updatedAt: 0,
                lastUsedAt: 0,
                source: 'manual',
            },
        ]);

        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        // A desktop shell offers "On this computer" only while a Personal Home admission is mounted.
        const screen = await renderScreen(
            <PersonalHomeBootstrapRequestContext.Provider value={vi.fn()}>
                <OnboardingWizardSurface layout="portrait" isDesktopShell initialStepId="relay_select" authEntryOptions={baseAuthOptions} />
            </PersonalHomeBootstrapRequestContext.Provider>,
        );

        await flushHookEffects({ cycles: 2, turns: 2 });

        await pressRelayTile(screen, 'onboarding-wizard-relay:thisComputer');
        await flushHookEffects({ cycles: 1, turns: 1 });

        expect(isRelayTileChecked(screen, 'onboarding-wizard-relay:thisComputer')).toBe(true);
        expect(screen.findAllByTestId(homeRowTestId('local-relay'))).toHaveLength(0);
    });

    it('renders a single-line relay footer and keeps Cloud from showing a custom URL footer', async () => {
        await focusHomeAtAddress('https://relay-b.example.test');
        await saveHomeProfiles([
            {
                id: 'relay-b',
                name: 'Relay B',
                serverUrl: 'https://relay-b.example.test',
                createdAt: 0,
                updatedAt: 0,
                lastUsedAt: 0,
                source: 'manual',
            },
        ]);

        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(
            React.createElement(OnboardingWizardSurface, {
                layout: 'portrait',
                isDesktopShell: true,
                initialStepId: 'relay_select',
                authEntryOptions: baseAuthOptions,
            }),
        );

        await screen.pressByTestIdAsync('onboarding-wizard-relay:cloud');
        await flushHookEffects({ cycles: 1, turns: 1 });

        expect(screen.findByTestId('onboarding-wizard-relay-hint')).toBeTruthy();
        expect(screen.findByTestId('onboarding-wizard-relay-hint-line')).toBeTruthy();
        expect(screen.findByTestId('onboarding-wizard-relay-hint-label')).toBeTruthy();
        expect(screen.findAllHostsByTestId('onboarding-wizard-relay-hint-line')).toHaveLength(1);
    });

    it('keeps a manually entered unreachable Home address in the connect step without saving it', async () => {
        const previousFetchImpl = runtimeFetchMock.getMockImplementation();
        runtimeFetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = String(input);
            if (
                url.includes('https://typed-unreachable-relay.example.test')
                && url.endsWith('/health')
            ) {
                return new Response(JSON.stringify({ ok: false }), { status: 404, headers: { 'content-type': 'application/json' } });
            }
            return previousFetchImpl
                ? previousFetchImpl(input, init)
                : new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
        });

        await focusHomeAtAddress('');
        browser?.reconfigureUrl('https://app.happier.dev');
        await saveHomeProfiles([]);

        const focusBeforeAction = profiles.getActiveServerSnapshot();
        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(
            React.createElement(OnboardingWizardSurface, {
                layout: 'portrait',
                isDesktopShell: true,
                initialStepId: 'relay_select',
                authEntryOptions: baseAuthOptions,
            }),
        );

        await flushHookEffects({ cycles: 1, turns: 1 });

        const customRelayRow = screen.findByTestId('onboarding-wizard-relay:customUrl')!;
        await act(async () => {
            await customRelayRow.props.onPress?.();
        });
        await flushHookEffects({ cycles: 1, turns: 1 });

        const continueToConnect = screen.findByTestId('onboarding-wizard-primary')!;
        await act(async () => {
            await continueToConnect.props.onPress?.();
        });
        await flushHookEffects({ cycles: 1, turns: 1 });

        await act(async () => {
            screen.findByTestId('already-use-happier.home-address')!.props.onChangeText?.('https://typed-unreachable-relay.example.test');
        });
        await pressOnboarding(screen, 'already-use-happier.home-connect');
        await vi.waitFor(() => expect(screen.findByTestId('already-use-happier.home-address-error')).toBeTruthy());

        expect(getOnboardingStepId(screen)).toBe('connect_home');
        expect(screen.findByTestId('already-use-happier.home-address')?.props.value).toBe('https://typed-unreachable-relay.example.test');
        expect(profiles.getActiveServerSnapshot()).toMatchObject(focusBeforeAction);

        runtimeFetchMock.mockImplementation(previousFetchImpl ?? (async (input: RequestInfo | URL, init?: RequestInit) => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } })));
    });

    it('keeps the Home failure when local Tailscale is already ready', async () => {
        nativeTaskScene.inspectionResult = {
            protocolVersion: 1,
            taskId: 'inspect_tailscale',
            ok: true,
            data: { tailscaleInstalled: true, tailscaleLoggedIn: true, authUrl: null },
        };
        const previousFetchImpl = runtimeFetchMock.getMockImplementation();
        runtimeFetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = String(input);
            if (
                url.includes('https://typed-relay.example.ts.net')
                && url.endsWith('/health')
            ) {
                return new Response(JSON.stringify({ ok: false }), { status: 404, headers: { 'content-type': 'application/json' } });
            }
            return previousFetchImpl
                ? previousFetchImpl(input, init)
                : new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
        });

        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(
            React.createElement(OnboardingWizardSurface, {
                layout: 'portrait',
                isDesktopShell: true,
                initialStepId: 'relay_select',
                authEntryOptions: baseAuthOptions,
            }),
        );

        await flushHookEffects({ cycles: 1, turns: 1 });

        const customRelayRow = screen.findByTestId('onboarding-wizard-relay:customUrl')!;
        await act(async () => {
            await customRelayRow.props.onPress?.();
        });
        await flushHookEffects({ cycles: 1, turns: 1 });

        const continueToUrlEntry = screen.findByTestId('onboarding-wizard-primary')!;
        await act(async () => {
            await continueToUrlEntry.props.onPress?.();
        });
        await flushHookEffects({ cycles: 1, turns: 1 });

        await act(async () => {
            screen.findByTestId('already-use-happier.home-address')!.props.onChangeText?.('https://typed-relay.example.ts.net');
        });
        await pressOnboarding(screen, 'already-use-happier.home-connect');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('homesJourneys.homeUnreachable'));
        expect(screen.findByTestId('server-settings-add-remediation-action-prepare_tailscale')).toBeFalsy();
        expect(nativeTaskScene.specs).toContainEqual(expect.objectContaining({
            kind: 'tailscale.ensureReady.v1',
            params: { installPolicy: 'skip', loginPolicy: 'skip', mode: 'normalUser' },
        }));

        runtimeFetchMock.mockImplementation(previousFetchImpl ?? (async (input: RequestInfo | URL, init?: RequestInit) => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } })));
    });

    it('reports the unreachable Home on web without local Tailscale evidence', async () => {
        reactNativeMockState.os = 'web';

        const previousFetchImpl = runtimeFetchMock.getMockImplementation();
        runtimeFetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = String(input);
            if (
                url.includes('https://typed-relay.example.ts.net')
                && url.endsWith('/health')
            ) {
                return new Response(JSON.stringify({ ok: false }), { status: 404, headers: { 'content-type': 'application/json' } });
            }
            return previousFetchImpl
                ? previousFetchImpl(input, init)
                : new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
        });

        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(
            React.createElement(OnboardingWizardSurface, {
                layout: 'portrait',
                isDesktopShell: false,
                initialStepId: 'relay_select',
                authEntryOptions: baseAuthOptions,
            }),
        );

        await flushHookEffects({ cycles: 1, turns: 1 });

        const customRelayRow = screen.findByTestId('onboarding-wizard-relay:customUrl')!;
        await act(async () => {
            await customRelayRow.props.onPress?.();
        });
        await flushHookEffects({ cycles: 1, turns: 1 });

        const continueToUrlEntry = screen.findByTestId('onboarding-wizard-primary')!;
        await act(async () => {
            await continueToUrlEntry.props.onPress?.();
        });
        await flushHookEffects({ cycles: 1, turns: 1 });

        await act(async () => {
            screen.findByTestId('already-use-happier.home-address')!.props.onChangeText?.('https://typed-relay.example.ts.net');
        });
        await pressOnboarding(screen, 'already-use-happier.home-connect');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('homesJourneys.homeUnreachable'));
        expect(screen.findByTestId('server-settings-add-reachability-remediation')).toBeFalsy();

        runtimeFetchMock.mockImplementation(previousFetchImpl ?? (async (input: RequestInfo | URL, init?: RequestInit) => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } })));
    });

    it('reports the unreachable Home on native without local Tailscale evidence', async () => {
        reactNativeMockState.os = 'ios';

        const previousFetchImpl = runtimeFetchMock.getMockImplementation();
        runtimeFetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = String(input);
            if (
                url.includes('https://typed-relay.example.ts.net')
                && url.endsWith('/health')
            ) {
                return new Response(JSON.stringify({ ok: false }), { status: 404, headers: { 'content-type': 'application/json' } });
            }
            return previousFetchImpl
                ? previousFetchImpl(input, init)
                : new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
        });

        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(
            React.createElement(OnboardingWizardSurface, {
                layout: 'portrait',
                isDesktopShell: false,
                initialStepId: 'relay_select',
                authEntryOptions: baseAuthOptions,
            }),
        );

        await flushHookEffects({ cycles: 1, turns: 1 });

        const customRelayRow = screen.findByTestId('onboarding-wizard-relay:customUrl')!;
        await act(async () => {
            await customRelayRow.props.onPress?.();
        });
        await flushHookEffects({ cycles: 1, turns: 1 });

        const continueToUrlEntry = screen.findByTestId('onboarding-wizard-primary')!;
        await act(async () => {
            await continueToUrlEntry.props.onPress?.();
        });
        await flushHookEffects({ cycles: 1, turns: 1 });

        await act(async () => {
            screen.findByTestId('already-use-happier.home-address')!.props.onChangeText?.('https://typed-relay.example.ts.net');
        });
        await pressOnboarding(screen, 'already-use-happier.home-connect');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('homesJourneys.homeUnreachable'));
        expect(screen.findByTestId('server-settings-add-reachability-remediation')).toBeFalsy();

        runtimeFetchMock.mockImplementation(previousFetchImpl ?? (async (input: RequestInfo | URL, init?: RequestInit) => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } })));
    });

    it('names the unreachable local Home in use without offering it or switching to This computer', async () => {
        await focusHomeAtAddress('http://localhost:53288');
        browser?.reconfigureUrl('http://localhost:53288');
        const previousFetchImpl = runtimeFetchMock.getMockImplementation();
        runtimeFetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = String(input);
            if (
                url.includes('http://localhost:53288')
                && url.endsWith('/health')
            ) {
                return new Response(JSON.stringify({ ok: false }), { status: 404, headers: { 'content-type': 'application/json' } });
            }
            return previousFetchImpl
                ? previousFetchImpl(input, init)
                : new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
        });
        await saveHomeProfiles([]);

        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(
            React.createElement(OnboardingWizardSurface, {
                layout: 'portrait',
                isDesktopShell: true,
                initialStepId: 'relay_select',
                authEntryOptions: baseAuthOptions,
            }),
        );

        await flushHookEffects({ cycles: 2, turns: 2 });

        expect(screen.findAllByTestId(homeRowTestId('active'))).toHaveLength(0);
        expect(screen.findAllByTestId('onboarding-wizard-relay:thisComputer').some((node) => (
            node.props.accessibilityState?.checked === true
        ))).toBe(false);
        expect(screen.findByTestId('onboarding-wizard-primary')?.props.disabled).toBe(true);
        expect(screen.getTextContent()).toContain('setupOnboarding.activeRelaySummaryTitle');

        runtimeFetchMock.mockImplementation(previousFetchImpl ?? (async (input: RequestInfo | URL, init?: RequestInit) => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } })));
    });

    it('does not switch Where to This computer when the local Home in use is unreachable', async () => {
        await focusHomeAtAddress('http://localhost:53288');
        browser?.reconfigureUrl('http://localhost:53288');
        await saveHomeProfiles([
            {
                id: 'local-relay',
                name: 'Local Relay',
                serverUrl: 'http://localhost:53288',
                createdAt: 0,
                updatedAt: 0,
                lastUsedAt: 0,
                source: 'manual',
            },
            {
                id: 'relay-ok',
                name: 'Online Relay',
                serverUrl: 'https://relay-ok.example.test',
                createdAt: 0,
                updatedAt: 0,
                lastUsedAt: 0,
                source: 'manual',
            },
        ]);

        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(
            React.createElement(OnboardingWizardSurface, {
                layout: 'portrait',
                isDesktopShell: true,
                initialStepId: 'relay_select',
                authEntryOptions: baseAuthOptions,
            }),
        );

        await flushHookEffects({ cycles: 2, turns: 2 });

        expect(screen.findAllByTestId(homeRowTestId('local-relay'))).toHaveLength(0);
        expect(screen.findAllByTestId('onboarding-wizard-relay:thisComputer').some((node) => (
            node.props.accessibilityState?.checked === true
        ))).toBe(false);
    });

    it('disables continuing when the canonical cloud relay is unreachable and offers a retry affordance', async () => {
        const previousFetchImpl = runtimeFetchMock.getMockImplementation();
        runtimeFetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = String(input);
            if (
                url.includes('https://api.happier.dev')
                && url.endsWith('/health')
            ) {
                return new Response(JSON.stringify({ ok: false }), { status: 404, headers: { 'content-type': 'application/json' } });
            }
            return previousFetchImpl
                ? previousFetchImpl(input, init)
                : new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
        });

        await focusHomeAtAddress('https://api.happier.dev');
        await saveHomeProfiles([]);

        // Earlier fixture setup can already have observed this endpoint as healthy.
        await (await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool')).resetServerReachabilitySupervisors();
        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(
            React.createElement(OnboardingWizardSurface, {
                layout: 'portrait',
                isDesktopShell: true,
                initialStepId: 'relay_select',
                authEntryOptions: baseAuthOptions,
            }),
        );

        await flushHookEffects({ cycles: 2, turns: 2 });

        await screen.pressByTestIdAsync('onboarding-wizard-relay:cloud');
        expect(isRelayTileChecked(screen, 'onboarding-wizard-relay:cloud')).toBe(true);
        await flushHookEffects({ cycles: 2, turns: 2 });

        await vi.waitFor(() => expect(screen.findByTestId('onboarding-wizard-primary')?.props.disabled).toBe(true));
        expect(screen.findByTestId('onboarding-wizard-skip')).toBeNull();

        expect(relayTileText(screen, 'onboarding-wizard-relay:cloud')).toContain('common.unreachable');
        // The chosen unreachable Cloud stays chosen and selectable; its Retry probes the endpoint again.
        expect(isRelayTileChecked(screen, 'onboarding-wizard-relay:cloud')).toBe(true);
        expect(isRelayTileDisabled(screen, 'onboarding-wizard-relay:cloud')).toBe(false);
        const probesBeforeRetry = runtimeFetchMock.mock.calls.length;
        await screen.pressByTestIdAsync('onboarding-wizard-relay:cloud-retry');
        await vi.waitFor(() => expect(runtimeFetchMock.mock.calls.length).toBeGreaterThan(probesBeforeRetry));

        runtimeFetchMock.mockImplementation(
            previousFetchImpl
                ?? (async (input: RequestInfo | URL) => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } })),
        );
    });

    it('allows continuing to the web desktop handoff when hosting a relay on this computer, even if the current relay is unreachable', async () => {
        const previousFetchImpl = runtimeFetchMock.getMockImplementation();
        runtimeFetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
            const url = String(input);
            if (
                url.includes('http://localhost:59331')
                && url.endsWith('/health')
            ) {
                return new Response(JSON.stringify({ ok: false }), { status: 404, headers: { 'content-type': 'application/json' } });
            }
            return previousFetchImpl ? previousFetchImpl(input, init) : new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
        });

        await focusHomeAtAddress('http://localhost:59331');
        await saveHomeProfiles([]);

        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        // A desktop shell offers "On this computer" only while a Personal Home admission is mounted.
        const screen = await renderScreen(
            <PersonalHomeBootstrapRequestContext.Provider value={vi.fn()}>
                <OnboardingWizardSurface layout="portrait" isDesktopShell initialStepId="relay_select" authEntryOptions={baseAuthOptions} />
            </PersonalHomeBootstrapRequestContext.Provider>,
        );

        await flushHookEffects({ cycles: 2, turns: 2 });

        await pressRelayTile(screen, 'onboarding-wizard-relay:thisComputer');
        await flushHookEffects({ cycles: 1, turns: 1 });

        const continueButtonAfter = screen.findByTestId('onboarding-wizard-primary')!;
        expect(continueButtonAfter.props.disabled).toBe(false);

        runtimeFetchMock.mockImplementation(previousFetchImpl ?? (async (input: RequestInfo | URL, init?: RequestInit) => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } })));
    });

    it('switches to the canonical Happier Cloud profile before continuing to auth', async () => {
        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(
            React.createElement(OnboardingWizardSurface, {
                layout: 'portrait',
                isDesktopShell: true,
                authEntryOptions: implicitHomeAuthOptions,
            }),
        );

        await pressOnboarding(screen, 'welcome-self-hosting');
        await flushHookEffects({ cycles: 1, turns: 1 });

        await screen.pressByTestIdAsync('onboarding-wizard-relay:cloud');
        await flushHookEffects({ cycles: 1, turns: 1 });

        const primaryButton = screen.findByTestId('onboarding-wizard-primary')!;
        expect(primaryButton.props.disabled).toBe(false);

        await act(async () => {
            await primaryButton.props.onPress?.();
        });

        expectFocusedHome('https://api.happier.dev');
        const cloud = profiles.resolveUniqueServerProfileByUrl('https://api.happier.dev');
        expect(cloud).not.toBeNull();
        expect(profiles.getActiveServerSnapshot().serverId).toBe(profiles.resolveServerProfileScopeId(cloud!));
        expect(profiles.listServerProfiles().filter(profile => profile.serverUrl === 'https://api.happier.dev')).toHaveLength(1);
        expect(screen.findByTestId('onboarding-wizard-lost-access')).not.toBeNull();
    });

    it('treats Happier Cloud as https://api.happier.dev even when the reset-to-default server differs', async () => {
        await focusHomeAtAddress('https://selfhosted.example.test');

        const { OnboardingWizardSurface } = await import('@/dev/testkit/harness/onboardingWizardHarness');
        const screen = await renderScreen(
            React.createElement(OnboardingWizardSurface, {
                layout: 'portrait',
                isDesktopShell: true,
                authEntryOptions: baseAuthOptions,
                initialStepId: 'relay_select',
            }),
        );
        await flushHookEffects({ cycles: 1, turns: 1 });

        await screen.pressByTestIdAsync('onboarding-wizard-relay:cloud');
        expect(isRelayTileChecked(screen, 'onboarding-wizard-relay:cloud')).toBe(true);
        await flushHookEffects({ cycles: 1, turns: 1 });

        const nextButton = screen.findByTestId('onboarding-wizard-primary')!;
        await act(async () => {
            await nextButton.props.onPress?.();
        });
        await flushHookEffects({ cycles: 1, turns: 1 });

        expectFocusedHome('https://api.happier.dev');
    });

});
