import { DISCUSSION_HTTP_PATHS_V1, DiscussionListResponseV1Schema } from '@happier-dev/protocol/discussions/api';
import { ReviewListResponseV1Schema } from '@happier-dev/protocol/reviews/reviewListV1';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { expect, vi } from 'vitest';

import { createDeferred, renderScreen } from '@/dev/testkit';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainMachineReadHttpResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { CurtainProbe, startTestLaunchCurtain } from '@/dev/testkit/harness/launchCurtainHarness';
import { initializeRealAppRuntimeForTests } from '@/dev/testkit/harness/realAppRuntimeHarness';
import {
    configureConnectedServerSocketBoundary,
    createServerAccountConnectionProbeHttpResponse,
    restoreServerAccountForTest,
} from '@/dev/testkit/harness/serverAccountConnectionHarness';

// TokenStorage's helper owns this file's `react-native` mock and the imports above already load it, so the phone
// window has to be installed before them: later, the app keeps the stub's 800x600 window and renders as a tablet.
await vi.hoisted(async () => {
    const { installTokenStorageWebPlatformMocks } = await import('@/auth/storage/tokenStorage.testHelpers');
    installTokenStorageWebPlatformMocks({
        reactNative: async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
            useWindowDimensions: () => ({ width: 390, height: 844, scale: 1, fontScale: 1 }),
        }),
    });
});
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
    pathname: '/', segments: ['(app)'],
}).module);
vi.mock('expo-router/build/react-navigation/native/index', async () =>
    (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock());
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
    splitStreamingRevealTextParts: () => { throw new Error('Markdown is outside the phone launch'); },
}));
// The test renderer measures no viewport: the list's rows and first-run body render through its recycler boundary.
vi.mock('@legendapp/list/react-native', async (importOriginal) =>
    (await import('@/dev/testkit/mocks/legendList')).createCapturingLegendListMock({
        original: await importOriginal<Record<string, unknown>>(), renderItems: true,
    }).module);
vi.stubGlobal('matchMedia', (media: string) => ({
    media, matches: media === '(prefers-reduced-motion: reduce)', addEventListener() {}, removeEventListener() {},
}));

await initializeRealAppRuntimeForTests();
const { AuthProvider, ConcurrentSessionCacheRuntime } = await import('@/auth/context/AuthContext');
const { AppShellPluginUiProjectionProvider } = await import('../plugins/AppShellPluginUiProjection');
const { AppPaneModalProvider } = await import('../providers/AppPaneModalProvider');
const { CurrentUiContextProvider } = await import('../currentUiContext/CurrentUiContextProvider');
const { WorkspaceAppShellProvider } = await import('./WorkspaceAppShellProvider');
const { CommandPaletteProvider } = await import('../commandPalette/CommandPaletteProvider');
const { DestinationInstanceHost } = await import('./DestinationInstanceHost');
const { MainAppTabStateProvider } = await import('@/components/navigation/mobile/chrome/MainAppTabStateProvider');
const { BotsRosterRuntimeProvider } = await import('@/components/sessions/bots/BotsRosterRuntime');
const { NewSessionShellHostProvider } = await import('@/components/sessions/new/navigation/newSessionEntry');
const { InboxSummaryProvider } = await import('@/hooks/inbox/useInboxSummary');
const { MainView } = await import('@/components/navigation/shell/MainView');
const { profileDefaults } = await import('@/sync/domains/profiles/profile');
const { storage } = await import('@/sync/domains/state/storage');
const { getDeviceType } = await import('@/utils/platform/responsive');
const { prepareSessionDraftPersistenceStorage } = await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage');

const NO_NAVIGATION = { push() {}, replace() {}, back() {} };
const HOME = { kind: 'home' as const, params: {} };

/**
 * A cold phone launch of `/` by a person with no Sessions, up to the moment only the Machines are unanswered: the
 * Sessions tab cannot tell yet whether it shows Home or its own empty list. `ending` then ends that wait.
 *
 * The launch curtain runs once per document, so each ending needs its own test file.
 */
export async function expectPhoneSessionsLaunchWaits(ending: 'machines-answer' | 'home-unreachable') {
    await prepareSessionDraftPersistenceStorage();
    expect(getDeviceType()).toBe('phone');
    const previousHref = window.location.href;
    window.history.replaceState(null, '', '/');
    const accountId = 'phone-launch-' + ending;
    const machine = createPlainMachineRowFixture({ id: 'phone-launch-machine', accountId });
    const machinesRequested = createDeferred<void>();
    const machinesAnswer = createDeferred<void>();
    const discussionsRequested = createDeferred<void>();
    const discussionsAnswer = createDeferred<void>();
    const launch = startTestLaunchCurtain();
    let homeAnswers = true;
    const account = await restoreServerAccountForTest({
        serverUrl: `https://${accountId}.example.test`, accountId,
        configureSocket: configureConnectedServerSocketBoundary,
        requestOwnsReachabilityProbes: true,
        request: async (input, init) => {
            const path = new URL(String(input)).pathname;
            // A Home that stops answering fails every request as the browser reports it.
            if (!homeAnswers) throw new TypeError('Failed to fetch');
            const probe = createServerAccountConnectionProbeHttpResponse(path);
            if (probe) return probe;
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
            if (path === '/v1/account/profile') return Response.json({ ...profileDefaults, id: accountId });
            if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
            // My work also reads the Account's Workflow Runs; until that read settles the list cannot say it is empty.
            if (path === '/v3/automations/runs/workflow-storage') return Response.json({ runs: [], acceptedEnvelopesByRunId: {}, keyCensusByRunId: {} });
            // My work's other kinds: a first answer still pending is part of the list's one loading scene.
            if (path === DISCUSSION_HTTP_PATHS_V1.collection) {
                discussionsRequested.resolve();
                await discussionsAnswer.promise;
                return Response.json(DiscussionListResponseV1Schema.parse({ discussions: [], nextCursor: null }));
            }
            if (path === '/v1/reviews/list') return Response.json(ReviewListResponseV1Schema.parse({ items: [], cursor: null }));
            if (path === '/v1/machines') {
                machinesRequested.resolve();
                await machinesAnswer.promise;
                return Response.json([machine]);
            }
            return createPlainMachineReadHttpResponseFixture(path, init, accountId)
                ?? createEmptyAccountBootstrapHttpResponse(path, init);
        },
    });
    const screen = await renderScreen(<>
        <AuthProvider initialCredentials={account.credentials}>
            <AppShellPluginUiProjectionProvider>
                <AppPaneModalProvider><ConcurrentSessionCacheRuntime>
                    <WorkspaceAppShellProvider>
                        <NewSessionShellHostProvider><MainAppTabStateProvider><CurrentUiContextProvider><BotsRosterRuntimeProvider>
                            <CommandPaletteProvider>
                                <InboxSummaryProvider>
                                    <DestinationInstanceHost tabId="phone-home" ref={HOME} pathname="/" focused visible navigation={NO_NAVIGATION}>
                                        <MainView variant="phone" />
                                    </DestinationInstanceHost>
                                </InboxSummaryProvider>
                            </CommandPaletteProvider>
                        </BotsRosterRuntimeProvider></CurrentUiContextProvider></MainAppTabStateProvider></NewSessionShellHostProvider>
                    </WorkspaceAppShellProvider>
                </ConcurrentSessionCacheRuntime></AppPaneModalProvider>
            </AppShellPluginUiProjectionProvider>
        </AuthProvider>
        <CurtainProbe />
    </>);
    const curtain = () => screen.root.findByType('CurtainProbe').props.state;
    const listRowIds = () => screen.root.findAllByType('LegendList')
        .flatMap((list) => (list.props.data as ReadonlyArray<{ id: string }>).map((row) => row.id));
    const discussionsWait = 'my-work-source:discussions:' + account.serverId;
    const paintFrames = async () => {
        for (let frame = 0; frame < 5; frame++) await launch.paint();
    };
    try {
        await machinesRequested.promise;
        await discussionsRequested.promise;
        // Sessions have answered empty while Discussions are still on their way.
        await vi.waitFor(() => {
            expect(storage.getState().sessionListIndexByServerId[account.serverId]).toEqual([]);
        }, { timeout: 10_000 });
        expect(screen.findHostByTestId('sessions-empty-state-list')).toBeNull();
        expect(screen.findHostByTestId('home-unreachable')).toBeNull();

        launch.releaseShell();
        await paintFrames();
        expect(curtain()).toBe('up');
        await act(async () => { discussionsAnswer.resolve(); });
        // A wait without a curtain (another Home, signing in) keeps the list's shape and offers nothing to repair.
        await vi.waitFor(() => {
            expect(listRowIds()).not.toContain(discussionsWait);
            expect(screen.findHostByTestId('session-list-skeleton')).not.toBeNull();
        }, { timeout: 10_000 });
        await paintFrames();
        expect(curtain()).toBe('up');
        expect(screen.findHostByTestId('session-getting-started-kind-loading')).toBeNull();

        if (ending === 'machines-answer') {
            await act(async () => { machinesAnswer.resolve(); });
            await vi.waitFor(() => expect(screen.findHostByTestId('sessions-empty-state-list')).not.toBeNull(), { timeout: 10_000 });
        } else {
            // The Home stops answering; the browser's next network change makes the reachability owner probe it again.
            homeAnswers = false;
            await act(async () => { window.dispatchEvent(new Event('online')); });
            await vi.waitFor(() => expect(screen.findHostByTestId('home-unreachable-retry')).not.toBeNull(), { timeout: 10_000 });
        }
        await paintFrames();
        expect(curtain()).toBe('leaving');
    } finally {
        discussionsAnswer.resolve();
        machinesAnswer.resolve();
        await screen.unmount();
        launch.dispose();
        await account.dispose();
        window.history.replaceState(null, '', previousHref);
    }
}
