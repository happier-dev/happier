import React from 'react';
import 'fake-indexeddb/auto';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    const phone = { width: 390, height: 844, scale: 2, fontScale: 1 };
    return createReactNativeWebMock({
        useWindowDimensions: () => phone,
        Dimensions: { get: () => phone, addEventListener: () => ({ remove: () => {} }) },
    });
});
vi.mock('react-native-unistyles', async () =>
    (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () =>
    (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('expo-router', async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ pathname: '/' }).module);
vi.mock('expo-router/build/react-navigation/native/index', async () =>
    (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock());
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({ splitStreamingRevealTextParts: () => [] }));
const { legendListMock } = await vi.hoisted(async () => {
    const { createCapturingLegendListMock } = await import('@/dev/testkit/mocks/legendList');
    return { legendListMock: createCapturingLegendListMock({ renderItems: true }) };
});
vi.mock('@legendapp/list/react-native', async (importOriginal) => ({
    ...await importOriginal<typeof import('@legendapp/list/react-native')>(),
    ...legendListMock.module,
}));
// The pages either side of the hand-over have their own suites; which of them stands, and what ends the arrival, is real.
vi.mock('@/components/onboarding/preAuth/PreAuthOnboardingWizardEntry', () => ({
    PreAuthOnboardingWizardEntry: () => React.createElement('WelcomePage'),
}));
vi.mock('@/components/projects/ProjectsListView', () => ({ ProjectsListView: () => React.createElement('ProjectsPage') }));
vi.mock('@/components/navigation/shell/InboxView', () => ({ InboxView: () => React.createElement('InboxPage') }));
// The phone line's own controls and the Bots rail take no part in the arrival.
vi.mock('@/components/navigation/ConnectionStatusControl', () => ({ ConnectionStatusControl: () => null }));
vi.mock('@/components/navigation/shell/PhoneAccountAvatarButton', () => ({ PhoneAccountAvatarButton: () => null }));
vi.mock('@/components/inbox/actionOperations/ActionOperationActivityButton', () => ({ ActionOperationActivityButton: () => null }));
vi.mock('@/components/hub/HomeBotFaces', () => ({ HomeBotFaces: () => null }));
// A Home feature answer.
vi.mock('@/hooks/inbox/useInboxAvailable', () => ({ useInboxAvailable: () => true }));

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const singleton = await loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storageStore');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { publishAppliedActiveServerRuntimeAvailability, publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { primeServerFeaturesSnapshot, resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');
const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit');
const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');
const { mainAppTabState, MAIN_APP_TAB_UI_KEY } = await import('@/sync/domains/state/navigationUiState');
const { resetWorkflowLibraryReadsForTests } = await import('@/components/workflows/library/workflowLibraryReads');
const { clearSessionListViewFilterRetentionForTests } = await import('@/components/sessions/shell/search/useSessionListViewFilters');
const { resetSessionListPaneRetentionForTests } = await import('@/components/sessions/shell/sessionListPaneRetention');
const { getActiveServerAccountScope, retireActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { UniversalSearchRuntimeProvider } = await import('@/components/appShell/search/UniversalSearchRuntimeContext');
const { MainAppTabStateProvider } = await import('@/components/navigation/mobile/chrome/MainAppTabStateProvider');
const { WelcomeHost, WelcomeRoute } = await import('@/components/onboarding/preAuth/WelcomeHost');
const { cancelHomeArrival, finishHomeArrival, readHomeArrival } = await import('@/components/hub/homeArrival');
const { readHomeShownUnavailable } = await import('@/components/navigation/connectionStatus/HomeReachabilityGate');
const { MainView } = await import('./MainView');
const { HomeHub } = await import('@/components/hub/HomeHub');

const serverUrl = 'http://phone-arrival.test';
const accountId = 'phone-account';
let serverId = '';
const initialStorageState = storage.getState();

/** The Session list this Home answered with, as Sync writes it. `null`: it has not answered. */
function answerSessions(ids: readonly string[] | null) {
    if (ids === null) {
        storage.setState({ sessionListIndexByServerId: { [serverId]: null }, sessionListRowsByServerId: {}, isDataReady: false });
        return;
    }
    storage.getState().applyServerScopedSessionListRows(serverId, ids.map(id =>
        createSessionListRenderableSessionFixture({ id, metadata: { path: '/repo' } })), { source: 'ordinary', mode: 'replace' });
    storage.setState({ isDataReady: true });
}

/** Signing in on Welcome: the same commit that admits the Account swaps the signed-out route for the phone's shell. */
async function signInOnWelcome() {
    const compositor = { onfinish: null as (() => void) | null, cancel: () => {} };
    class WelcomeElement { animate() { return compositor; } }
    vi.stubGlobal('HTMLElement', WelcomeElement);
    await prepareSessionDraftPersistenceStorage();
    const app = (signedIn: boolean) => (
        <InjectedAuthProvider credentials={signedIn ? { token: 'test' } as never : null}>
            <UniversalSearchRuntimeProvider value={{ open: () => {}, buildCommands: () => [] }}>
                <WelcomeHost>
                    {signedIn ? <MainAppTabStateProvider><MainView variant="phone" /></MainAppTabStateProvider> : <WelcomeRoute />}
                </WelcomeHost>
            </UniversalSearchRuntimeProvider>
        </InjectedAuthProvider>
    );
    const screen = await renderScreen(app(false), {
        createNodeMock: element => element.props.testID === 'welcome-host' ? new WelcomeElement() : null,
    });
    expect(screen.findByTestId('welcome-host')?.props.pointerEvents).toBe('auto');
    await screen.update(app(true));
    await flushHookEffects();
    return {
        screen,
        /** Welcome is over the app and takes every press. */
        covered: () => screen.findByTestId('welcome-host')?.props.pointerEvents === 'auto',
        finishFade: () => act(async () => compositor.onfinish?.()),
    };
}

describe('a phone sign-in on Welcome', () => {
    afterAll(() => singleton.dispose());

    beforeEach(async () => {
        await homes.reset();
        serverId = await homes.addHome({ serverUrl, name: 'Studio', accountId });
        // My work also reads this Account's Workflow Runs; until that read settles the list cannot say it is empty.
        homes.answer(serverId, '/v3/automations/runs/workflow-storage', { body: { runs: [], acceptedEnvelopesByRunId: {}, keyCensusByRunId: {} } });
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features: createRootLayoutFeaturesResponse() } });
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        publishAppliedActiveServerRuntimeAvailability(true);
        storage.getState().activateProfileScope({ serverId, accountId });
        storage.getState().activateSessionLocalStateScope({ serverId, accountId });
        expect(getActiveServerAccountScope()).toEqual({ serverId, accountId });
        storage.setState({ endpointStatus: 'online', endpointReason: null, socketStatus: 'connected', syncError: null,
            machines: {}, machineDisplayById: {}, machineListByServerId: {}, machineListStatusByServerId: { [serverId]: 'loading' } });
        answerSessions([]);
        mainAppTabState.set(MAIN_APP_TAB_UI_KEY, 'sessions');
    });

    afterEach(async () => {
        await standardCleanup();
        cancelHomeArrival();
        finishHomeArrival();
        vi.unstubAllGlobals();
        await homes.reset();
        resetServerFeaturesClientForTests();
        resetWorkflowLibraryReadsForTests();
        clearSessionListViewFilterRetentionForTests();
        resetSessionListPaneRetentionForTests();
        retireActiveServerAccountScopeLifetime();
        publishAppliedActiveServerRuntimeAvailability(false);
        storage.setState(initialStorageState, true);
    });

    it('leaves for My work when the Account already has Sessions', async () => {
        answerSessions(['session-1']);
        storage.getState().applyMachines([createMachineFixture({ id: 'studio-mac', activeAt: Date.now() })], true, { sourceServerId: serverId });
        const phone = await signInOnWelcome();

        expect(phone.screen.findByTestId('session-list-content')).toBeTruthy();
        expect(readHomeArrival().phase).toBe('moving');
        expect(phone.covered()).toBe(false);
        await phone.finishFade();
        expect(phone.screen.findByTestId('welcome-host')).toBeNull();
    });

    it('waits for Home on a new Account, through the moment nothing has been decided yet', async () => {
        const phone = await signInOnWelcome();
        // No Session, and the Machines have not answered: this can still become Home.
        expect(phone.screen.findAllByType(HomeHub)).toHaveLength(0);
        expect(readHomeArrival().phase).toBe('waiting');
        expect(phone.covered()).toBe(true);

        await act(async () => { storage.getState().applyMachines([], true, { sourceServerId: serverId }); });
        await flushHookEffects();
        expect(phone.screen.findAllByType(HomeHub)).toHaveLength(1);
        // Home itself reports when it is ready, with its planet.
        expect(readHomeArrival().phase).toBe('waiting');
        expect(phone.covered()).toBe(true);
    });

    it('leaves for the first-Session guidance when the Account has a Machine and no Session', async () => {
        storage.getState().applyMachines([createMachineFixture({ id: 'studio-mac', activeAt: Date.now() })], true, { sourceServerId: serverId });
        const phone = await signInOnWelcome();

        expect(phone.screen.findAllByType(HomeHub)).toHaveLength(0);
        expect(phone.covered()).toBe(false);
    });

    it.each([
        ['before its Sessions answered', null],
        ['with no Session listed and its Machines unknown', []],
    ] as const)('leaves for the Retry when the Home stops answering %s', async (_when, sessions) => {
        answerSessions(sessions);
        const phone = await signInOnWelcome();
        expect(phone.covered()).toBe(true);

        await act(async () => { storage.setState({ endpointStatus: 'offline', socketStatus: 'disconnected' }); });
        expect(readHomeShownUnavailable(serverId)).toBe(true);
        await flushHookEffects();
        expect(phone.screen.findAllByTestId('home-unreachable-retry').length).toBeGreaterThan(0);
        expect(phone.covered()).toBe(false);
    });

    it.each([['projects', 'ProjectsPage'], ['inbox', 'InboxPage']] as const)('leaves for %s when the phone opens there', async (tab, page) => {
        mainAppTabState.set(MAIN_APP_TAB_UI_KEY, tab);
        const phone = await signInOnWelcome();
        await vi.waitFor(() => expect(phone.screen.findAllByType(page as never)).toHaveLength(1));
        expect(phone.covered()).toBe(false);
    });
});
