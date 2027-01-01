import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import * as React from 'react';
import 'fake-indexeddb/auto';
// Step 1's choices are their own chunk; its module graph takes far longer to transform than any wait in a case.
import '@/components/onboarding/personalize/PersonalizeStepBody';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';

import { createMachineFixture, flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { publishMachineActivityForTest } from '@/dev/testkit/harness/machinePresence';
import { selectActiveTestHomeForTests } from '@/dev/testkit/fixtures/persistedHomeProfiles';
import { HubSetupSection } from './HubSetupSection';
import { AddPhoneSettingsView } from '@/components/settings/account/AddPhoneSettingsView';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { discardMachineAddFlowDraft } from '@/components/machines/add/machineAddFlowStore';
import { getActiveServerId, removeServerProfile, resolveServerProfileScopeIdForIdentifier, setActiveServerId, upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import type { HomeHubLayoutValue } from './layout/homeHubLayout';
import { getHomeHubDefaultLayoutV1 } from '@happier-dev/protocol/home';
import type { getServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { storage } from '@/sync/domains/state/storage';
import { personalizeProgressState } from '@/sync/domains/state/onboardingUiState';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { createHomeHubArtifactHttpBoundary } from '@/dev/testkit/harness/homeHubArtifactHttpBoundary';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { AppShellPluginUiProjectionValueProvider } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { EMPTY_PLUGIN_UI_PROJECTION } from '@/sync/domains/plugins/ui/projection';
import { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';
import type { FetchedMachineRow } from '@/sync/engine/machines/syncMachines';
import { WorkspaceNavigationProvider, type WorkspaceNavigationContextValue } from '@/components/appShell/workspace/WorkspaceNavigationContext';
import { createWorkspaceState } from '@/components/appShell/workspace/workspaceState';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { useHomeSetupDismissals, type HomeSetupDismissals } from './layout/useHomeSetupDismissals';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({
    machines: [] as Machine[],
    machineListSettled: true,
    dismissed: false,
    show: null as null | ((options: unknown) => void),
    /** The person's answer to a confirmation dialog, and the titles they were asked. */
    confirmAnswer: false,
    confirmed: [] as string[],
    window: { width: 1600, height: 900 },
    phone: false,
    push: null as null | ((href: unknown) => void),
    params: {} as { setupStep?: string },
    layout: { order: [], hidden: [] } as Pick<HomeHubLayoutValue, 'order' | 'hidden'> & Partial<Pick<HomeHubLayoutValue, 'sections' | 'items'>>,
    authenticated: true,
    /** The active Account's synced name; `undefined` leaves the profile unknown (not yet in sync). */
    profileName: 'Alex Morgan' as undefined | string | null,
    featureSnapshot: vi.fn<typeof getServerFeaturesSnapshot>(async () => ({ status: 'error', reason: 'network' })),
    request: vi.fn<(path: string, init?: RequestInit) => Promise<Response>>(),
    /** Whether the connected-services owner offers its "Connect Claude or ChatGPT" block. */
    servicesOffered: false,
}));
// The section's static graph reaches the transport owner, so the Socket.IO boundary is hoisted above it.
vi.mock('socket.io-client', async (importOriginal) => (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();
let artifact = createHomeHubArtifactHttpBoundary('account-setup');
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
let restoreActionLoader: (() => void) | undefined;

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    // The window size decides computer vs phone-sized web.
    return createReactNativeWebMock({
        useWindowDimensions: () => ({ ...state.window, scale: 2, fontScale: 1 }),
    });
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    const router = createExpoRouterMock({ params: () => state.params });
    router.spies.push.mockImplementation((href: unknown) => { state.push?.(href); });
    return router.module;
});
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    // The modal boundary: the test captures what the step asked it to show.
    const show = ((options: unknown) => {
        state.show?.(options);
        return 'modal-id';
    }) as never;
    const confirm = (async (title: string) => {
        state.confirmed.push(title);
        return state.confirmAnswer;
    }) as never;
    return createModalModuleMock({ spies: { show, confirm } }).module;
});
// Device storage for the recovery-key flag, and the server's feature answer (HTTP).
vi.mock('@/auth/storage/tokenStorage', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/auth/storage/tokenStorage')>();
    return {
        ...actual,
        TokenStorage: {
            ...actual.TokenStorage,
            getRecoveryKeyReminderDismissed: async () => state.dismissed,
            setRecoveryKeyReminderDismissed: async (value: boolean) => { state.dismissed = value; return true; },
            getCachedRecoveryKeyReminderDismissed: () => null,
        },
    };
});
// The plugins machine's cached answer (none in this launch).
vi.mock('@/components/settings/plugins/model/pluginAdministrationSummary', () => ({
    usePluginAdministrationSummary: () => ({ known: false, awaitingDecision: 0, userInstalled: 0 }),
}));
// The Homes journeys' steps (their own owner and suite, `components/homes/journeys/**`) lead this row
// through the same morph; their account-service discovery is network-backed, so this suite leaves them
// out and covers Get set up's own items.
vi.mock('@/components/homes/journeys/useHomesJourneySetupItems', () => ({
    useHomesJourneySetupItems: () => [],
}));
// Connected services own their block (its suite is theirs); this suite covers Get set up's own items.
vi.mock('@/components/settings/connectedServices/home/useConnectServicesSetupItem', () => ({
    useConnectServicesSetupItem: () => state.servicesOffered
        ? { id: 'connectServices', renderTile: () => 'tile:connectServices' }
        : null,
}));
vi.mock('@/hooks/session/useConnectTerminal', () => ({
    useConnectTerminal: () => ({ connectTerminal: vi.fn(), isLoading: false }),
}));
vi.mock('@/hooks/auth/useScannedAuthUrlProcessor', () => ({
    useScannedAuthUrlProcessor: () => ({ processAuthUrl: vi.fn() }),
}));

beforeEach(async () => { await selectActiveTestHomeForTests(); });

afterEach(async () => {
    standardCleanup();
    vi.useRealTimers();
    await connection?.dispose();
    connection = undefined;
    restoreActionLoader?.();
    restoreActionLoader = undefined;
    artifact = createHomeHubArtifactHttpBoundary('account-setup');
    discardMachineAddFlowDraft();
    state.authenticated = true;
    state.profileName = 'Alex Morgan';
    state.confirmAnswer = false;
    state.confirmed = [];
    state.machines = [];
    state.machineListSettled = true;
    state.dismissed = false;
    state.window = { width: 1600, height: 900 };
    state.phone = false;
    state.push = null;
    state.params = {};
    state.layout = { order: [], hidden: [] };
    state.servicesOffered = false;
    state.featureSnapshot.mockReset();
    state.featureSnapshot.mockResolvedValue({ status: 'error', reason: 'network' });
    state.request.mockReset();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    // No `vi.resetModules()`: re-importing the section's module graph for every case kept each
    // previous graph alive and ran the worker out of memory (about 1 GB per case). The device facts
    // it depended on are read at call time (window size, `navigator`), and the recovery-key reminder's
    // one shared state is driven through its storage boundary (`state.dismissed`) in case order.
});

async function renderSection(presentation?: 'tiles' | 'checklist', children?: React.ReactNode, onCommit?: () => void, machineStopped?: boolean, noSessionsYet?: boolean) {
    if (!connection) {
        artifact.seed({ v: 1, items: [], ...state.layout });
        await loadSyncSingletonForTests();
        const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
        await prepareSessionDraftPersistenceStorage();
        restoreActionLoader = await installRealActionExecutorModuleLoader();
        const snapshot = getActiveServerSnapshot();
        connection = await restoreServerAccountForTest({ serverUrl: snapshot.serverUrl || 'https://setup-layout.test', accountId: 'account-setup', request: async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/features' || path === '/v1/features/authenticated') {
                const features = await state.featureSnapshot({});
                return features.status === 'ready' ? Response.json(features.features) : Response.json({ error: 'unavailable' }, { status: 503 });
            }
            if (path.startsWith('/v1/auth/pairing/') || path === '/v1/auth/account/response' || path === '/v1/account/profile') return state.request(`${path}${new URL(String(url)).search}`, init);
            if (path === '/v1/machines') return Response.json(state.machines.map(machine => ({
                ...machine, metadata: encodePlainMachineStoredContent(machine.metadata), daemonState: encodePlainMachineStoredContent(machine.daemonState),
                dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
            } satisfies FetchedMachineRow)));
            return artifact.request(url, init);
        } });
    }
    const scope = { serverId: resolveServerProfileScopeIdForIdentifier(connection.home.id), accountId: 'account-setup' };
    const profile = { ...storage.getState().profile, ...(state.profileName === undefined ? { id: '', name: null } : { id: 'account-setup', name: state.profileName }) };
    storage.setState({ isDataReady: true, profile, profileScope: scope, settingsScope: scope, machines: Object.fromEntries(state.machines.map(machine => [machine.id, machine])),
        machineListByServerId: { [scope.serverId]: state.machines }, machineListStatusByServerId: { [scope.serverId]: state.machineListSettled ? 'idle' : 'loading' } });
    // Both hubs are pages: the checklist's progress lives in the page section header.
    const section = <HubSetupSection presentation={presentation} machineStopped={machineStopped} noSessionsYet={noSessionsYet} />;
    const screen = await renderScreen(
        <AccountShell><ListPresentationProvider value="page">
            {onCommit ? <React.Profiler id="home-setup" onRender={onCommit}>{section}</React.Profiler> : section}
            {children}
        </ListPresentationProvider></AccountShell>,
    );
    await flushHookEffects({ cycles: 3 });
    return screen;
}

function AccountShell({ children }: React.PropsWithChildren) {
    const workspace: WorkspaceNavigationContextValue = {
        active: true,
        state: createWorkspaceState({ id: 'home', target: { kind: 'home', params: {} }, pinned: false, preview: true }),
        phone: state.phone ? { catalog: [], onTab: true, openHref: () => true, activateTab: () => {}, closeTab: () => {} } : null,
        canGoBack: false, canGoForward: false, openHref: (href) => { state.push?.(href); return true; },
        activateTab: () => {}, closeTab: () => {}, closeTabs: () => {}, dispatch: () => {},
        navigationForTab: () => { throw new Error('Unexpected tab navigation'); },
        registerBackStep: () => () => {}, back: () => {}, forward: () => {},
    };
    return <InjectedAuthProvider credentials={state.authenticated ? connection!.credentials : null}>
        <AppShellPluginUiProjectionValueProvider value={{ pluginUiProjection: EMPTY_PLUGIN_UI_PROJECTION, pluginBrowserProjection: null,
            phase: 'current', interactionEnabled: true, machineId: null, serverId: resolveServerProfileScopeIdForIdentifier(connection!.home.id), platform: 'web',
            accountLifetime: captureActiveServerAccountScopeLifetime(), clientExecutableActivation: { status: 'ready' }, reloadClientExecutables: () => {}, reloadConnectedAccountProjection: () => {} }}>
            <WorkspaceNavigationProvider value={workspace}>{children}</WorkspaceNavigationProvider>
        </AppShellPluginUiProjectionValueProvider>
    </InjectedAuthProvider>;
}

/** A Home that answers and declares the CLI its machines install, so every way to add one is offered. */
const homeOffersMachineSetup = () => {
    state.featureSnapshot.mockResolvedValue({ status: 'ready', features: FeaturesResponseSchema.parse({
        features: {}, capabilities: { guestCli: { source: 'public-release', line: '0.3', channel: 'stable' } },
    }) });
};

const phoneWindow = () => {
    state.phone = true;
    state.window = { width: 360, height: 800 };
    vi.stubGlobal('navigator', { maxTouchPoints: 5, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)' });
};

describe('HubSetupSection on Home (tiles)', () => {
    it('keeps the hosted first-agent form on its original Machine through installation and sign-in', async () => {
        phoneWindow();
        const original = createMachineFixture({ id: 'first-agent-original', activeAt: Date.now() });
        const next = createMachineFixture({ id: 'first-agent-next', activeAt: Date.now() });
        state.machines = [original, next];
        const screen = await renderSection();
        try {
            const { machineAgentInventoryStore } = await import('@/agents/machineAgents/machineAgentInventoryStore');
            const { serverAccountScopedResourceKey } = await import('@/sync/domains/scope/serverAccountScope');
            const { writeNewSessionDraft } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
            const { readNewSessionDraftProjectionFromRepository } = await import('@/components/sessions/composer/newSessionDraftRepositoryAdapter');
            const { AgentSetupForm } = await import('@/components/machines/agents/AgentSetupForm');
            const { HOME_COMPOSER_DRAFT_ID } = await import('@/components/machines/agents/useFirstAgentSetupItem');
            const scope = captureActiveServerAccountScopeLifetime()!.scope;
            const chooseDraftMachine = (machineId: string) => {
                writeNewSessionDraft({ scope, draftId: HOME_COMPOSER_DRAFT_ID,
                    patch: { text: 'Start a session', authoring: { executionTarget: { kind: 'machine', target: { serverId: scope.serverId, machineId } } } },
                    materializationIntent: 'userEdit' });
                expect(readNewSessionDraftProjectionFromRepository({ scope, draftId: HOME_COMPOSER_DRAFT_ID })?.draft.selectedMachineId).toBe(machineId);
            };
            const publish = (machineId: string, installed: boolean, status: 'unknown' | 'signedOut' | 'signedIn', checkedAt: number) =>
                machineAgentInventoryStore.publish(serverAccountScopedResourceKey(scope, 'machine-agents', machineId), {
                    status: 'ready', lastCheckedAt: checkedAt, items: [{
                        agentId: 'codex', title: 'Codex', installed, version: installed ? '1' : null, latestVersion: null,
                        update: { supported: false, command: null }, signIn: { status, required: true, loginSupport: 'login_terminal' },
                        platform: { supported: true }, install: { available: true, mode: 'managed', sizeBytes: null, guideUrl: null }, dependencies: [],
                    }],
                });
            const tile = 'hub-setup.firstAgent';
            await act(async () => { chooseDraftMachine(original.id); });
            await act(async () => { publish(original.id, true, 'signedOut', 1); });
            expect(screen.findByTestId(tile)).toBeNull();
            await act(async () => { publish(original.id, false, 'unknown', 2); });
            await vi.waitFor(() => expect(screen.findByTestId(`${tile}.choice.codex.setUp`)).not.toBeNull());
            await screen.pressByTestIdAsync(`${tile}.choice.codex.setUp`);
            await act(async () => { publish(original.id, true, 'signedOut', 3); });
            await vi.waitFor(() => expect(screen.findByType(AgentSetupForm)?.props).toMatchObject({
                serverId: scope.serverId, machineId: original.id, agentId: 'codex',
            }));
            await act(async () => { chooseDraftMachine(next.id); });
            expect(screen.findByType(AgentSetupForm)?.props.machineId).toBe(original.id);
            await act(async () => { publish(original.id, true, 'signedIn', 5); });
            await vi.waitFor(() => expect(screen.findAllByType(AgentSetupForm)).toHaveLength(0));
            await act(async () => { publish(next.id, false, 'unknown', 4); });
            await vi.waitFor(() => expect(screen.findByTestId(`${tile}.choice.codex.setUp`)).not.toBeNull());
            await screen.pressByTestIdAsync(`${tile}.choice.codex.setUp`);
            await vi.waitFor(() => expect(screen.findByType(AgentSetupForm)?.props.machineId).toBe(next.id));
            await screen.pressByTestIdAsync(`${tile}.back`);
            expect(screen.findAllByType(AgentSetupForm)).toHaveLength(0);
            await act(async () => { publish(next.id, false, 'unknown', 6); });
            await vi.waitFor(() => expect(screen.findByTestId(`${tile}.choice.codex.setUp`)).not.toBeNull());
            await screen.pressByTestIdAsync(`${tile}.choice.codex.setUp`);
            await vi.waitFor(() => expect(screen.findByType(AgentSetupForm)?.props.machineId).toBe(next.id));
            await screen.pressByTestIdAsync(`${tile}.dismiss`);
            await vi.waitFor(() => expect(screen.findByTestId(tile)).toBeNull());
        } finally { await screen.unmount(); }
    });

    it('exposes settled Account offer visibility and acknowledges Ask Happier dismissal through the real Home Action', async () => {
        const observations: HomeSetupDismissals[] = [];
        function Probe() {
            const value = useHomeSetupDismissals();
            observations.push(value);
            return null;
        }
        await renderSection(undefined, <Probe />);
        const current = () => observations.at(-1)!;
        expect(current().hasSnapshot).toBe(true);
        expect(current().hidden.has('askHappier')).toBe(false);
        await act(async () => { await current().dismiss('askHappier'); });
        await flushHookEffects({ cycles: 3 });
        expect(current().hidden.has('askHappier')).toBe(true);
        expect(artifact.writes).not.toHaveLength(0);
    });
    it('asks an unnamed Account for its name, and never a named or not-yet-known one', async () => {
        state.dismissed = true;
        state.profileName = undefined;
        expect((await renderSection()).findByTestId('hub-setup.addName')).toBeNull();
        state.profileName = 'Maya Chen';
        expect((await renderSection()).findByTestId('hub-setup.addName')).toBeNull();
        state.profileName = '  ';
        expect((await renderSection()).findByTestId('hub-setup.addName')).toBeTruthy();
    });
    it('saves the name in place through the Account writer, and the block leaves once the name is set', async () => {
        state.dismissed = true;
        state.profileName = null;
        // The Home's Action policy may ask the person to confirm their own name; they confirm.
        state.confirmAnswer = true;
        const saved: unknown[] = [];
        state.request.mockImplementation(async (path, init) => {
            if (path !== '/v1/account/profile') throw new Error(`Unexpected request: ${path}`);
            // Cold Sync reads before renderSection publishes its view fixture. The HTTP
            // boundary must serve the Account, not echo that not-yet-hydrated store.
            if (init?.method !== 'POST') return Response.json(AccountProfileSchema.parse({ id: 'account-setup', name: state.profileName }));
            const body = JSON.parse(String(init?.body)) as { name: string };
            saved.push(body);
            return Response.json({ name: body.name, firstName: body.name, lastName: null, timestamp: Date.now() });
        });
        const screen = await renderSection();
        await act(async () => { screen.pressByTestId('hub-setup.addName.action'); });
        await flushHookEffects({ cycles: 3 });
        await act(async () => screen.changeTextByTestId('hub-setup.addName-panel.field', 'Priya Raman'));
        await screen.pressByTestIdAsync('hub-setup.addName-panel.save');
        await flushHookEffects({ cycles: 3 });

        expect(saved).toEqual([{ name: 'Priya Raman' }]);
        expect(storage.getState().profile.name).toBe('Priya Raman');
        expect(screen.findByTestId('hub-setup.addName')).toBeNull();
        expect(artifact.layout().hidden).not.toContain('setup:addName');
    });
    it('Not now hides the name ask for good on the Account layout', async () => {
        state.dismissed = true;
        state.profileName = null;
        const screen = await renderSection();
        await act(async () => { screen.pressByTestId('hub-setup.addName.action'); });
        await flushHookEffects({ cycles: 3 });
        await act(async () => { screen.pressByTestId('hub-setup.addName-panel.not-now'); });
        await flushHookEffects({ cycles: 3 });

        expect(artifact.layout().hidden).toContain('setup:addName');
        expect(screen.findByTestId('hub-setup.addName')).toBeNull();
        expect((await renderSection()).findByTestId('hub-setup.addName')).toBeNull();
    });
    it('starts Voice setup after the ready Home presentation and retains it on focus changes', async () => {
        const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        const { presentReadyHome } = await import('./homeArrival');
        const queryPermission = vi.fn(async () => ({ state: 'prompt' as const }));
        vi.stubGlobal('navigator', { permissions: { query: queryPermission } });
        const snapshot = {
            status: 'ready' as const,
            features: FeaturesResponseSchema.parse({ features: { voice: { enabled: true } } }),
        };
        state.featureSnapshot.mockResolvedValue(snapshot);
        const screen = await renderSection();
        await act(async () => { primeServerFeaturesSnapshot({ snapshot }); });
        expect(queryPermission).not.toHaveBeenCalledWith({ name: 'microphone' });
        expect(screen.findByTestId('hub-setup.voice.action')).toBeNull();

        let withdraw: (() => void) | undefined;
        try {
            await act(async () => { withdraw = presentReadyHome(); });
            await vi.waitFor(async () => {
                await flushHookEffects();
                expect(queryPermission).toHaveBeenCalledWith({ name: 'microphone' });
                expect(screen.findByTestId('hub-setup.voice.action')).not.toBeNull();
            }, { timeout: 10_000 });
        } finally {
            await act(async () => { withdraw?.(); });
        }
        expect(screen.findByTestId('hub-setup.voice.action')).not.toBeNull();
    });
    it('does not invent a recovery key for a plaintext Account', async () => {
        const screen = await renderSection();
        expect(screen.findByTestId('hub-setup.recoveryKey')).toBeNull();
        expect(artifact.writes).toEqual([]);
    });
    it.each(['tiles', 'checklist'] as const)('completes phone setup only after successful pairing from %s and keeps completion in the existing synced layout', async (presentation) => {
        const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
        const { generateAuthKeyPair } = await import('@/auth/flows/qrStart');
        const profiles = await import('@/sync/domains/server/serverProfiles');
        const { computeHomeQrBindingProofV2 } = await import('@happier-dev/protocol/crypto/qrProvisioningV2');
        const { parseHomeQrInviteDeepLink } = await import('@/auth/pairing/pairingUrl');
        const { decodeBase64, encodeBase64 } = await import('@/encryption/base64');
        const previousServerId = getActiveServerId();
        const descriptor = {
            v: 1 as const, homeServerIdentityId: 'srv_phone_setup', canonicalServerUrl: 'https://phone-setup.test',
            revision: 1, endpoints: [{ kind: 'https' as const, url: 'https://phone-setup.test' }],
        };
        const home = await profiles.adoptHomeProfile({ descriptor, source: 'qr', descriptorAuthority: 'current_connection_observation' });
        state.featureSnapshot.mockResolvedValue({
            status: 'ready', serverIdentityId: descriptor.homeServerIdentityId,
            features: FeaturesResponseSchema.parse({ features: { auth: { pairing: { boundQrV2: { enabled: true } } } }, capabilities: { serverIdentity: { serverIdentityId: descriptor.homeServerIdentityId } }, homeConnectionDescriptor: descriptor }),
        });
        state.dismissed = true;
        state.layout = { order: ['setup', 'future-section'], hidden: ['usage-copy'], sections: { setup: { frameStyle: 'plain' } },
            items: [{ kind: 'widget', instance: { v: 1, id: 'usage-copy', definition: { kind: 'builtin', id: 'usage_capacity' }, bindings: {} } }] };
        const expiresAt = new Date(Date.now() + 60_000).toISOString();
        let requested: Record<string, unknown> | null = null;
        state.request.mockImplementation(async (path) => {
            const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
            if (path === '/v1/auth/pairing/start') return json({ pairId: 'setup-pair', expiresAt });
            if (path.startsWith('/v1/auth/pairing/status?')) return json(requested ?? { state: 'pending', pairId: 'setup-pair', expiresAt });
            if (path === '/v1/auth/account/response' || path === '/v1/auth/pairing/consume') return json({ success: true });
            throw new Error(`Unexpected pairing request: ${path}`);
        });
        try {
            await setActiveServerId(home.id);
            let screen = await renderSection(presentation);
            // Observe the static QR payload; the moment canvas owns animated painting.
            await act(async () => storage.setState(current => ({ settings: { ...current.settings, homeAtmosphere: {
                ...current.settings.homeAtmosphere,
                moments: { ...current.settings.homeAtmosphere.moments, qr: false, pairing: false },
            } } })));
            state.push = (href) => {
                state.params = { setupStep: new URL(String(href), 'https://app.test').searchParams.get('setupStep') ?? undefined };
            };
            await act(async () => { screen.pressByTestId('settings-add-your-phone-shortcut.action'); });
            if (presentation === 'checklist') {
                await screen.unmount();
                screen = await renderScreen(<AccountShell><ListPresentationProvider value="page"><AddPhoneSettingsView /></ListPresentationProvider></AccountShell>);
            }
            await flushHookEffects({ cycles: 3 });
            const code = screen.tree.root.find((node) => typeof node.props.data === 'string' && parseHomeQrInviteDeepLink(node.props.data) !== null);
            const parsed = parseHomeQrInviteDeepLink(code.props.data);
            if (!parsed) throw new Error('Expected the real pairing invite');
            expect(artifact.layout().hidden).toEqual(['usage-copy']);
            // An Account layout update while pairing is pending must not be overwritten by success.
            await act(async () => {
                const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
                const result = await createDefaultActionExecutor().execute('home.hub.layout.update', { intent: { kind: 'visibility', sectionId: 'automations', hidden: true } }, {
                    surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: connection!.home.id, expectedAccountId: 'account-setup',
                });
                expect(result.ok, JSON.stringify(result)).toBe(true);
            });
            const approvals = () => state.request.mock.calls.filter(([path]) => path === '/v1/auth/account/response');
            expect(approvals()).toEqual([]);
            const { publicKey } = await generateAuthKeyPair();
            requested = {
                state: 'requested', pairId: parsed.invite.pairId, expiresAt, requestedPublicKey: encodeBase64(publicKey),
                // Completion does not infer a device type from the label.
                requestedDeviceLabel: 'Another device', homeServerIdentityId: descriptor.homeServerIdentityId,
                bindingProof: computeHomeQrBindingProofV2({
                    direction: parsed.invite.direction, qrSecret: decodeBase64(parsed.invite.qrSecretBase64Url, 'base64url'),
                    pairId: parsed.invite.pairId, homeServerIdentityId: descriptor.homeServerIdentityId,
                    requesterPublicKey: publicKey, expiresAtMs: parsed.invite.expiresAtMs,
                }),
            };
            await waitForHomeGovernance(() => expect(approvals()).toHaveLength(1));
            await waitForHomeGovernance(() => expect([...artifact.layout().hidden].sort())
                .toEqual(['automations', 'setup:addPhone', 'usage-copy']));
            expect(artifact.layout().order.slice(0, 2)).toEqual(['setup', 'future-section']);
            expect(artifact.layout().sections).toEqual({ setup: { frameStyle: 'plain' } });
            expect(screen.findByTestId('settings-add-your-phone-shortcut')).toBeNull();
            await act(async () => { screen.tree.unmount(); });
            const reopened = await renderSection();
            expect(reopened.findByTestId('settings-add-your-phone-shortcut')).toBeNull();
            const checklist = await renderSection('checklist');
            expect(checklist.findByTestId('settings-add-your-phone-shortcut')).toBeNull();
        } finally {
            await act(async () => {
                await setActiveServerId(previousServerId);
                await removeServerProfile(home.id);
            });
        }
    });
    it('removes the first-machine step once the Home has a machine, keeping phone setup available', async () => {
        state.dismissed = true;
        state.machines = [createMachineFixture({ id: 'm1', metadata: null })];
        const screen = await renderSection();

        expect(screen.findByTestId('settings-add-your-phone-shortcut')).toBeTruthy();
        expect(Boolean(screen.findByTestId('hub-setup.installComputer'))).toBe(false);
        expect(screen.findByTestId('hub-setup.addMachine')).toBeNull();
        state.machineListSettled = false;
        const unknown = await renderSection();
        expect(unknown.findByTestId('hub-setup.addMachine')).toBeTruthy();
    });

    it('opens the enrolled computer’s service controls from Get set up', async () => {
        const { getSystemTasksRunner } = await import('@/components/systemTasks/systemTasksRuntime');
        const { publishLocalDaemonStatus, readLocalDaemonSharedState } = await import('@/components/settings/machines/localControl/localDaemonSharedState');
        const runner = getSystemTasksRunner();
        const previous = readLocalDaemonSharedState(runner).status;
        try {
            state.dismissed = true;
            state.machines = [createMachineFixture({ id: 'm1', active: false, daemonStateVersion: 3 })];
            publishLocalDaemonStatus(runner, { machineId: 'm1', serviceInstalled: true, daemonRunning: false });
            const pushed: unknown[] = [];
            state.push = href => pushed.push(href);
            const screen = await renderSection(undefined, undefined, undefined, true);
            await screen.pressByTestIdAsync('hub-setup.startMachine.action');
            expect(pushed).toEqual(['/settings/machines/this-computer']);
        } finally {
            publishLocalDaemonStatus(runner, previous ?? { serviceInstalled: false, daemonRunning: false });
        }
    });

    it('says the one step left on a computer that signed in but never ran, and how to start one that is off', async () => {
        state.dismissed = true;
        const computer = createMachineFixture({ id: 'm1', active: false, daemonState: null, daemonStateVersion: 0 });
        state.machines = [computer];
        const fresh = await renderSection(undefined, undefined, undefined, true);
        expect(fresh.findByTestId('hub-setup.startMachine')).toBeTruthy();
        expect(fresh.getTextContent()).toContain('sessionGettingStarted.title.oneMoreStep');
        expect(fresh.findByTestId('hub-setup.startMachine.action')).toBeTruthy();
        expect(fresh.findByTestId('hub-setup.addMachine')).toBeNull();

        state.machines = [{ ...computer, daemonStateVersion: 3 }];
        const stopped = await renderSection(undefined, undefined, undefined, true);
        expect(stopped.getTextContent()).toContain('sessionGettingStarted.title.machinesStopped');

        // A created computer that is asleep wakes on its own: there is no command to run on it.
        state.machines = [{ ...computer, managedInputRuntime: { nativeReady: false, wakeState: null, state: 'asleep' } }];
        const asleep = await renderSection(undefined, undefined, undefined, true);
        expect(asleep.findByTestId('hub-setup.startMachine')).toBeNull();
    });

    it('drops its machine and agent sign-in items while Home places the Machines and Capacity widgets (58d AF1)', async () => {
        state.dismissed = true;
        state.servicesOffered = true;
        // The default places Capacity and the person added Machines: their empty states carry these steps.
        const { order, hidden, items } = getHomeHubDefaultLayoutV1();
        state.layout = { order: [...order, 'machines-widget'], hidden, items: [...items,
            { kind: 'widget', instance: { v: 1, id: 'machines-widget', definition: { kind: 'builtin', id: 'machine_fleet' }, bindings: {} } }] };
        const computer = await renderSection();
        expect(computer.findByTestId('hub-setup.addMachine')).toBeNull();
        expect(computer.getTextContent()).not.toContain('tile:connectServices');
        expect(computer.findByTestId('settings-add-your-phone-shortcut')).toBeTruthy();
        standardCleanup();
        phoneWindow();
        const phone = await renderSection();
        expect(phone.findByTestId('hub-setup.connectComputer')).toBeNull();
        expect(phone.findByTestId('hub-setup.addMachine')).toBeNull();
    });

    it('brings its machine and agent sign-in items back once those widgets are removed from Home', async () => {
        state.dismissed = true;
        state.servicesOffered = true;
        // Get set up keeps only what no widget covers.
        const removed = await renderSection();
        expect(removed.findByTestId('hub-setup.addMachine')).toBeTruthy();
        expect(removed.getTextContent()).toContain('tile:connectServices');
    });

    it('"Show QR code" grows the pairing panel in place instead of leaving Home', async () => {
        state.dismissed = true;
        const pushed: unknown[] = [];
        state.push = (href) => { pushed.push(href); };
        const screen = await renderSection();
        expect(screen.findByTestId('hub-setup.pairing-panel')).toBeNull();

        await act(async () => { screen.pressByTestId('settings-add-your-phone-shortcut.action'); });
        await flushHookEffects({ cycles: 3 });

        expect(pushed).toEqual([]);
        expect(screen.findByTestId('hub-setup.pairing-panel')).toBeTruthy();
        // This fixture's Home probe fails; opening or closing an unsuccessful flow is not completion.
        expect(artifact.layout().hidden).toEqual([]);
        await screen.unmount();
        expect(artifact.layout().hidden).toEqual([]);
    });

    it('keeps the open machine setup through first-Machine arrival until the person closes it', async () => {
        state.dismissed = true;
        const screen = await renderSection();
        await act(async () => { screen.pressByTestId('hub-setup.addMachine.action'); });
        await vi.waitFor(() => {
            expect(screen.findByTestId('hub-setup.add-machine-panel')).toBeTruthy();
        });

        const machine = createMachineFixture({ id: 'first-machine', metadata: null });
        const serverId = resolveServerProfileScopeIdForIdentifier(connection!.home.id);
        await act(async () => {
            storage.setState({ machines: { [machine.id]: machine },
                machineListByServerId: { [serverId]: [machine] }, machineListStatusByServerId: { [serverId]: 'idle' } });
        });
        await flushHookEffects({ cycles: 3 });

        // Completion removes a closed invitation, but must not unmount the flow's success/next step.
        expect(screen.findByTestId('hub-setup.add-machine-panel')).toBeTruthy();
        await act(async () => { screen.pressByTestId('hub-setup.add-machine-panel.close'); });
        await flushHookEffects({ cycles: 3 });
        expect(screen.findByTestId('hub-setup.add-machine-panel')).toBeNull();
        expect(screen.findByTestId('hub-setup.addMachine')).toBeNull();
    });

    it('Another computer offers a Home pairing link first and keeps the terminal as an alternative', async () => {
        state.dismissed = true;
        homeOffersMachineSetup();
        const screen = await renderSection();
        await act(async () => { screen.pressByTestId('hub-setup.addMachine.action'); });
        await vi.waitFor(() => {
            expect(screen.findByTestId('hub-setup.add-machine-panel.path.anotherComputer')).toBeTruthy();
        });
        await act(async () => { screen.pressByTestId('hub-setup.add-machine-panel.path.anotherComputer'); });
        await flushHookEffects({ cycles: 2 });
        expect(screen.findByTestId('hub-setup.add-machine-panel.pane.pairing-panel')).toBeTruthy();
        expect(screen.findByTestId('hub-setup.add-machine-panel.pane.command')).toBeNull();
        await act(async () => { screen.pressByTestId('hub-setup.add-machine-panel.pane.terminal'); });
        expect(screen.findByTestId('hub-setup.add-machine-panel.pane.command')).toBeTruthy();
    });

    it('keeps pairing admission scoped to the draft Home after focus moves to a signed-out Home', async () => {
        const previousServerId = getActiveServerId();
        const home = await upsertServerProfile({ serverUrl: 'https://machine-draft.test', name: 'Draft Home' });
        const other = await upsertServerProfile({ serverUrl: 'https://machine-other.test', name: 'Other Home' });
        state.dismissed = true;
        homeOffersMachineSetup();
        try {
            await setActiveServerId(home.id);
            const screen = await renderSection();
            await act(async () => { screen.pressByTestId('hub-setup.addMachine.action'); });
            await vi.waitFor(() => {
                expect(screen.findByTestId('hub-setup.add-machine-panel.path.anotherComputer')).toBeTruthy();
            });
            await act(async () => { await setActiveServerId(other.id); });
            state.authenticated = false;
            await act(async () => { screen.pressByTestId('hub-setup.add-machine-panel.path.anotherComputer'); });
            await flushHookEffects({ cycles: 3 });
            // The real pairing owner reports this retained Home's failed HTTP probe, rather than
            // spinning forever because the different, focused Home is signed out.
            expect(screen.findByTestId('hub-setup.add-machine-panel.pane.pairing-invalid-request')).toBeTruthy();
        } finally {
            await setActiveServerId(previousServerId);
            await removeServerProfile(home.id);
            await removeServerProfile(other.id);
        }
    });

    it('a dismissed step leaves Home and is kept on the Account layout', async () => {
        state.dismissed = true;
        const screen = await renderSection();

        await act(async () => { screen.pressByTestId('hub-setup.addMachine.dismiss'); });
        await flushHookEffects({ cycles: 2 });

        expect(screen.findByTestId('hub-setup.addMachine')).toBeNull();
        expect(artifact.layout().hidden).toEqual(['setup:addMachine']);
        expect(screen.findByTestId('settings-add-your-phone-shortcut')).toBeTruthy();
        await act(async () => { screen.pressByTestId('settings-add-your-phone-shortcut.dismiss'); });
        await flushHookEffects({ cycles: 3 });
        expect(artifact.layout().hidden).toEqual(['setup:addMachine', 'setup:addPhone']);
        expect(screen.findByTestId('settings-add-your-phone-shortcut')).toBeNull();
    });

    it('offers Ask Happier: Not now hides it for this run without a write; Don\'t show again keeps it hidden Account-wide', async () => {
        state.dismissed = true;
        const { resetAskHappierOfferSnoozeForTests } = await import('@/components/sessions/bots/useAskHappierOffer');
        resetAskHappierOfferSnoozeForTests();
        // Happier's guide runs on a computer: with none, or none reachable, there is nothing to start.
        expect((await renderSection()).findByTestId('hub-setup.askHappier')).toBeNull();
        const machineHome = async (online: boolean) => {
            state.machines = [createMachineFixture({ id: 'm1', active: online, activeAt: online ? Date.now() : 1 })];
            const home = await renderSection();
            await act(async () => { publishMachineActivityForTest(state.machines); });
            await flushHookEffects({ cycles: 2 });
            return home;
        };
        expect((await machineHome(false)).findByTestId('hub-setup.askHappier')).toBeNull();
        const screen = await machineHome(true);
        expect(screen.findByTestId('hub-setup.askHappier')).toBeTruthy();
        await act(async () => { screen.pressByTestId('hub-setup.askHappier.notNow'); });
        await flushHookEffects({ cycles: 2 });
        expect(screen.findByTestId('hub-setup.askHappier')).toBeNull();
        expect(artifact.layout().hidden).not.toContain('setup:askHappier');

        resetAskHappierOfferSnoozeForTests();
        const reopened = await renderSection();
        expect(reopened.findByTestId('hub-setup.askHappier')).toBeTruthy();
        await act(async () => { reopened.pressByTestId('hub-setup.askHappier.dismiss'); });
        await flushHookEffects({ cycles: 3 });
        expect(artifact.layout().hidden).toContain('setup:askHappier');
        expect(reopened.findByTestId('hub-setup.askHappier')).toBeNull();
    });

    it('leads with Add a machine until the Home has one', async () => {
        state.dismissed = false;
        state.profileName = null;
        const screen = await renderSection();
        const tiles = screen.findAll((node) => typeof node.type === 'string' && ['hub-setup.addMachine', 'hub-setup.addName', 'settings-add-your-phone-shortcut'].includes(node.props?.testID))
            .map((node) => node.props.testID as string);
        expect([...new Set(tiles)]).toEqual(['hub-setup.addMachine', 'hub-setup.addName', 'settings-add-your-phone-shortcut']);
    });

    it('offers starters in the Store while a Home with a machine has no sessions yet', async () => {
        state.dismissed = true;
        const pushed: unknown[] = [];
        state.push = (href) => { pushed.push(href); };
        // Without a machine nothing can run a starter yet: adding one leads.
        expect((await renderSection(undefined, undefined, undefined, false, true)).findByTestId('hub-setup.startFromTemplate')).toBeNull();

        state.machines = [createMachineFixture({ id: 'desk', activeAt: Date.now() })];
        expect((await renderSection(undefined, undefined, undefined, false, false)).findByTestId('hub-setup.startFromTemplate')).toBeNull();
        const screen = await renderSection(undefined, undefined, undefined, false, true);
        expect(screen.findByTestId('hub-setup.startFromTemplate')).toBeTruthy();
        await act(async () => { screen.pressByTestId('hub-setup.startFromTemplate.action'); });
        expect(pushed).toHaveLength(1);
        expect(new URL(String(pushed[0]), 'https://app.test').searchParams.get('kind')).toBe('starter');
    });

    it('leaves Home once every step is done or dismissed', async () => {
        state.dismissed = true;
        state.layout = { order: [], hidden: ['setup:addPhone', 'setup:addMachine', 'setup:installComputer', 'setup:personalize', 'setup:askHappier'] };
        const screen = await renderSection();

        expect(screen.findByTestId('hub-setup.grid')).toBeNull();
        expect(screen.findByTestId('settings-add-your-phone-shortcut')).toBeNull();
    });

    it('on a phone offers connecting a computer (opening in place) and adding a machine, not the phone QR', async () => {
        state.dismissed = true;
        phoneWindow();
        const screen = await renderSection();

        expect(screen.findByTestId('settings-add-your-phone-shortcut')).toBeNull();
        expect(screen.findByTestId('hub-setup.addMachine')).toBeTruthy();
        expect(screen.findByTestId('hub-setup.connect-computer-panel')).toBeNull();

        await act(async () => { screen.pressByTestId('hub-setup.connectComputer.action'); });
        await vi.waitFor(() => {
            expect(screen.findByTestId('hub-setup.connect-computer-panel')).toBeTruthy();
        });
    });

    describe('Personalize Happier', () => {
        const SETUP_TILE_IDS = ['settings-add-your-phone-shortcut', 'hub-setup.connectComputer', 'hub-setup.addMachine', 'hub-setup.personalize'];
        const tileOrder = (screen: Awaited<ReturnType<typeof renderSection>>) => screen
            .findAll((node) => typeof node.type === 'string' && SETUP_TILE_IDS.includes(node.props?.testID))
            .map((node) => node.props.testID as string)
            .filter((id, index, ids) => ids.indexOf(id) === index);

        afterEach(() => {
            personalizeProgressState.set('progress', { savedSteps: [], resumeAt: null });
        });

        it('comes after the machine and phone steps on a computer and opens step 1 in place', async () => {
            state.dismissed = true;
            const screen = await renderSection();
            expect(tileOrder(screen)).toEqual(['hub-setup.addMachine', 'settings-add-your-phone-shortcut', 'hub-setup.personalize']);

            await act(async () => { screen.pressByTestId('hub-setup.personalize.action'); });
            await flushHookEffects({ cycles: 2 });
            // Theme and the glass presets, then the rest of the flow: nothing is completed by opening it.
            expect(screen.findByTestId('hub-setup.personalize-panel')).toBeTruthy();
            // Step 1's choices are their own chunk, loaded by the press that opened the panel.
            await vi.waitFor(async () => {
                await act(async () => {});
                expect(screen.findByTestId('hub-setup.personalize-panel-theme:dark')).toBeTruthy();
            }, { timeout: 15_000 });
            expect(screen.findByTestId('hub-setup.personalize-panel-glass:everywhere')).toBeTruthy();
            expect(artifact.layout().hidden).toEqual([]);

            await act(async () => { screen.pressByTestId('hub-setup.personalize-panel.not-now'); });
            await flushHookEffects({ cycles: 2 });
            expect(artifact.layout().hidden).toEqual([]);
        });

        it('comes right after Add a machine on a phone and opens the flow sheet', async () => {
            state.dismissed = true;
            phoneWindow();
            const shown: unknown[] = [];
            state.show = (options) => { shown.push(options); };
            const screen = await renderSection();
            expect(tileOrder(screen).slice(0, 2)).toEqual(['hub-setup.addMachine', 'hub-setup.personalize']);

            await act(async () => { screen.pressByTestId('hub-setup.personalize.action'); });
            expect(shown).toEqual([expect.objectContaining({ chrome: expect.objectContaining({ phonePresentation: 'sheet' }) })]);
        });

        it('shows saved progress and picks up where this device left off', async () => {
            state.dismissed = true;
            const pushed: unknown[] = [];
            state.push = (href) => { pushed.push(href); };
            personalizeProgressState.set('progress', { savedSteps: ['look', 'conversation', 'tools'], resumeAt: 'work' });
            const screen = await renderSection();

            // "3 of 6 choices saved. Pick up at Find your work." and Continue.
            const texts = screen.findAll((node) => typeof node.props?.children === 'string').map((node) => node.props.children as string);
            expect(texts).toContain('personalize.cardProgress(saved=3,total=6,step=personalize.workName)');
            expect(texts).toContain('personalize.cardContinue');
            await act(async () => { screen.pressByTestId('hub-setup.personalize.action'); });
            expect(pushed).toEqual(['/personalize']);
            expect(screen.findByTestId('hub-setup.personalize-panel')).toBeNull();
        });

        it('releases Personalize progress demand after dismissing the Home tile', async () => {
            state.dismissed = true;
            let commits = 0;
            const screen = await renderSection('tiles', undefined, () => { commits += 1; });
            expect(screen.findByTestId('hub-setup.personalize')).toBeTruthy();
            await act(async () => { screen.pressByTestId('hub-setup.personalize.dismiss'); });
            await flushHookEffects({ cycles: 2 });
            expect(artifact.layout().hidden).toEqual(['setup:personalize']);
            expect(screen.findByTestId('hub-setup.personalize')).toBeNull();

            const settledCommits = commits;
            expect(settledCommits).toBeGreaterThan(0);
            await act(async () => {
                personalizeProgressState.set('progress', { savedSteps: ['look'], resumeAt: 'conversation' });
            });
            expect(commits - settledCommits).toBe(0);
        });
    });
});
