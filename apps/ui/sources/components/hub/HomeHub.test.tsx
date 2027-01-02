import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, type ReactTestInstance } from 'react-test-renderer';
import { NavigationContext, useNavigation, useIsFocused as useNativeIsFocused } from 'expo-router/build/react-navigation/native/index';
import Color from 'color';
import { useRouter } from 'expo-router';

import { createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { createCommittedFiberRenderCounter, readTestRendererRoot } from '@/dev/testkit/performance/committedFiberCounts';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { startTestLaunchCurtain } from '@/dev/testkit/harness/launchCurtainHarness';
import { HomePlanet } from '@/components/atmosphere/HomePlanet';
import { useLaunchDestinationBodyMounted } from '@/boot/launchCurtain';
import { LaunchCurtain } from '@/components/appShell/workspace/AppLaunchState';
import { publishAppliedActiveServerRuntimeAvailability } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { installTimerCensus } from '@/dev/testkit/performance/timerCensus';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { widgetInstalledPackage, widgetProjectionOf } from '@/dev/testkit/fixtures/pluginWidgetProjectionFixtures';
import { AppShellPluginUiProjectionValueProvider } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { HomeHub } from './HomeHub';
import { HomeHero } from './HomeHero';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { storage } from '@/sync/domains/state/storage';
import { flattenTestStyle } from '@/dev/testkit/harness/popoverHarness';
import { createHomeHubArtifactHttpBoundary } from '@/dev/testkit/harness/homeHubArtifactHttpBoundary';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createUsageQueryBatchFetchBoundary } from '@/dev/testkit/harness/usageQueryBatchHttpBoundary';
// Load the real Usage modules during collection so transforming them is outside the request observation window.
import '@/components/settings/usage/widgets/UsageWidgetBodyHost';
import '@/components/settings/usage/widgets/UsageWidgetBody';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { getHomeHubDefaultLayoutV1, type HomeHubLayoutValue } from '@happier-dev/protocol/home';
import { encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { UsageAnalyticsQueryBatchRequestSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import type { WidgetInstanceV1 } from '@happier-dev/protocol/widgets';
import { Dropdown } from '@happier-dev/plugin-ui/components';
import { CardGridCell } from '@/components/ui/cardGrid/CardGrid';
import { ItemRowActions } from '@/components/ui/lists/ItemRowActions';
import { StyleSheet } from 'react-native';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { HomeWidgetAddPopover } from '@/components/widgets/add/HomeWidgetAddPopover';
import { WidgetAddSurface } from '@/components/widgets/add/WidgetAddSurface';
import type { WidgetAddSection } from '@/components/widgets/add/widgetAddModel';
import { SessionSurfaceEntityDragHandle, SessionSurfaceEntityTargetFeedback } from '@/components/sessions/board/SessionSurfaceEntityDrag';
import { EMPTY_PLUGIN_UI_PROJECTION, type PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import { Text } from '@/components/ui/text/Text';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { decryptArtifactWithBody } from '@/sync/engine/artifacts/syncArtifacts';
import type { Artifact } from '@/sync/domains/artifacts/artifactTypes';
import { GlyphSurface, type GlyphSurfaceProps } from '@/components/atmosphere/glyph/GlyphSurface';
import { HomeCompletedBots } from './HomeCompletedBots';
import { HomeBotFaces } from './HomeBotFaces';
import { VoiceBriefButton } from '@/components/voice/brief/VoiceBriefButton';
import { executeVoiceBriefOperation } from '@/components/voice/brief/voiceBriefActionRuntime';
import { buildServerFeaturesResponse } from '@/hooks/server/serverFeaturesTestUtils';
import { HOME_HUB_COMPOSER_SECTION_ID } from './HomeHubSectionList';
import { setHomeArrivalMotionPending } from './homeArrival';
import { atmosphereStageStore } from '@/components/atmosphere/atmosphereStage';
import { AtmosphereLayer } from '@/components/atmosphere/AtmosphereLayer';
import { AtmosphereSurfaceFrame } from '@/components/atmosphere/AtmosphereSurfaceFrame';
import { PageAtmosphereStage } from '@/components/atmosphere/PageAtmosphereStage';
import { DestinationInstanceContext } from '@/components/appShell/workspace/destinationInstanceContext';
import { GlassRuntimeEnvironmentProvider } from '@/components/ui/glass/glassRuntimeEnvironment';
import { apiSocket } from '@/sync/api/session/apiSocket';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// This composed screen statically imports transport consumers. Install the
// canonical external Socket boundary before that graph, then configure it below.
vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

type Layout = Pick<HomeHubLayoutValue, 'order' | 'hidden'> & Partial<Pick<HomeHubLayoutValue, 'items' | 'sections'>>;

/** Placed copies as the Home layout stores them (top-level widget items). */
const placed = (...instances: WidgetInstanceV1[]) => instances.map(instance => ({ kind: 'widget' as const, instance }));

// Initial server-owned layout; subsequent assertions inspect the acknowledged HTTP Artifact.
const settings = vi.hoisted(() => ({
    layout: { order: [], hidden: [] } as Layout,
    guidanceKind: 'select_session' as string,
    viewport: { width: 800, height: 600 },
    popoverWidth: 360,
    positions: {} as Record<string, number>,
    scrollOffset: 0,
    presented: undefined as boolean | undefined,
    measureAtmosphere: false,
    customizeBarTop: 0,
    scrolls: [] as Array<{ y?: number }>,
    belowHeroTop: 0,
}));
const atmospherePaints = vi.hoisted(() => ({ count: 0, font: {} }));
vi.mock('@/components/atmosphere/glyph/glyphAtlas.native', async () => ({
    glyphAtlas: (await import('@/dev/testkit/mocks/reactNativeSkia')).createGlyphAtlasRasterMock,
}));
vi.mock('@shopify/react-native-skia', async () => ({
    ...(await import('@/dev/testkit/mocks/reactNativeSkia')).createReactNativeSkiaGlyphMock({
        onPicture: () => { atmospherePaints.count++; },
    }),
    // Font readiness and physical picture allocation are native boundaries.
    useTypeface: () => atmospherePaints.font,
}));
installDisconnectedServerSocketBoundary();
let artifact = createHomeHubArtifactHttpBoundary('account-home');
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
let restoreActionLoader: (() => void) | undefined;
let restoreSyncLoader: (() => void) | undefined;

// Plugin widgets: the app shell's projection, each widget's own data (inside the plugin, behind the
// surface host boundary), and how often the hub and its sections render.
const widgets = vi.hoisted(() => ({
    projection: null as PluginUiProjectionModel | null,
    data: {} as Record<string, number>,
    dataListeners: new Set<() => void>(),
    bodyRenders: {} as Record<string, number>,
    bodyMounts: {} as Record<string, number>,
    hubRenders: 0,
    setupRenders: 0,
    setupMachineStopped: undefined as boolean | undefined,
    setupNoSessionsYet: undefined as boolean | undefined,
    frameCommits: {} as Record<string, number>,
    composerSuggestions: [] as (string | undefined)[],
    focused: true,
    focusListeners: new Set<() => void>(),
}));

// The usage summary owner's value (a server read that arrives, and can go, after the home draws).
const usage = vi.hoisted(() => ({
    summary: { entries: [] as unknown[], asOf: null, source: 'none' } as { entries: unknown[]; asOf: null; source: string },
    listeners: new Set<() => void>(),
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    const ReactModule = await import('react');
    const native = await createReactNativeWebMock({ useWindowDimensions: () => settings.viewport });
    const NativeView = native.View;
    return { ...native, View: ReactModule.forwardRef<React.ComponentRef<typeof NativeView>, React.ComponentProps<typeof NativeView>>((props, ref) => {
        ReactModule.useLayoutEffect(() => {
            if (typeof props.testID === 'string' && (props.testID.startsWith('home-hub.section.') || props.testID.startsWith('home-hub.cards:'))) {
                widgets.frameCommits[props.testID] = (widgets.frameCommits[props.testID] ?? 0) + 1;
            }
        });
        return <NativeView {...props} ref={ref} />;
    }) };
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});
vi.mock('expo-router/build/react-navigation/native/index', async () => {
    const ReactModule = await import('react');
    const { createReactNavigationNativeMock } = await import('@/dev/testkit/mocks/reactNavigation');
    const subscribe = (listener: () => void) => {
        widgets.focusListeners.add(listener);
        return () => { widgets.focusListeners.delete(listener); };
    };
    return {
        ...createReactNavigationNativeMock(),
        useIsFocused: () => ReactModule.useSyncExternalStore(subscribe, () => widgets.focused),
    };
});
// The plugin surface host is the plugin runtime boundary: past it the plugin runs its own code
// and keeps its own data. This stand-in renders one widget's data from its own store.
vi.mock('@/components/plugins/surfaces', async () => {
    const ReactModule = await import('react');
    const { HappierDataValuesToggle } = await import('@happier-dev/plugin-ui/presentation');
    const { SURFACE_THEME } = await import('@/components/settings/usage/widgets/usageDailyHeldRoom.fixture');
    // A chart in the body: the shared owner of its exact values' toggle, real.
    const ChartBody = () => {
        const [expanded, setExpanded] = ReactModule.useState(false);
        return ReactModule.createElement(ReactModule.Fragment, null, expanded ? 'exact values' : null,
            ReactModule.createElement(HappierDataValuesToggle, { theme: SURFACE_THEME, testID: 'chart-values-toggle',
                label: expanded ? 'Show less' : 'Show all', expanded, onPress: () => setExpanded(value => !value) }));
    };
    const subscribe = (listener: () => void) => {
        widgets.dataListeners.add(listener);
        return () => { widgets.dataListeners.delete(listener); };
    };
    return {
        PluginInlineSurfaceHost: (props: { placement: { binding: { surface: { localId: string } } }; launchInput?: Readonly<Record<string, unknown>> }) => {
            const localId = props.placement.binding.surface.localId;
            const value = ReactModule.useSyncExternalStore(subscribe, () => widgets.data[localId] ?? 0);
            widgets.bodyRenders[localId] = (widgets.bodyRenders[localId] ?? 0) + 1;
            ReactModule.useEffect(() => {
                widgets.bodyMounts[localId] = (widgets.bodyMounts[localId] ?? 0) + 1;
                return () => { widgets.bodyMounts[localId] = (widgets.bodyMounts[localId] ?? 0) - 1; };
            }, [localId]);
            if (localId === 'chart') return ReactModule.createElement(ChartBody);
            return `widget:${localId}=${value}${props.launchInput?.branch ? ` branch:${String(props.launchInput.branch)}` : ''}`;
        },
    };
});
// The popover's positioning and portal are a platform overlay boundary (DOM measurement); past it,
// the content renders as it would inside the real popover.
vi.mock('@/components/ui/popover', async (importOriginal) => {
    const ReactModule = await import('react');
    return {
        ...(await importOriginal<Record<string, unknown>>()),
        Popover: (props: { open: boolean; children: React.ReactNode | ((p: { maxHeight: number; maxWidth: number }) => React.ReactNode) }) => (
            props.open
                ? ReactModule.createElement(ReactModule.Fragment, null, typeof props.children === 'function'
                    ? props.children({ maxHeight: 640, maxWidth: settings.popoverWidth })
                    : props.children)
                : null
        ),
    };
});
vi.mock('@/components/ui/overlays/FloatingOverlay', async (importOriginal) => {
    const ReactModule = await import('react');
    return { ...(await importOriginal<Record<string, unknown>>()), FloatingOverlay: (props: { children: React.ReactNode }) => ReactModule.createElement(ReactModule.Fragment, null, props.children) };
});
// Native/web modal placement and focus containment are platform boundaries; the real modal chrome
// and Home editor below them still render, including their live layout writes.
vi.mock('@/modal/components/BaseModal', () => ({
    BaseModal: ({ children, ...props }: React.PropsWithChildren<Record<string, unknown>>) => (
        React.createElement('BaseModal', props, children)
    ),
}));
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock().module;
});

// Each section is its own owner with its own tests; the home decides only which show, and where.
vi.mock('./composer/HubComposerSection', () => ({
    // Records how its suggestions are presented; the composer itself is its own suite's.
    HubComposerSection: (props: { suggestions?: string }) => {
        widgets.composerSuggestions.push(props.suggestions);
        return 'section:start';
    },
}));
vi.mock('./HubAttentionSection', () => ({ HubAttentionSection: () => 'section:attention' }));
vi.mock('./HubSetupSection', () => ({
    HubSetupSection: (props: { machineStopped?: boolean; noSessionsYet?: boolean }) => {
        widgets.setupRenders += 1;
        widgets.setupMachineStopped = props.machineStopped;
        widgets.setupNoSessionsYet = props.noSessionsYet;
        return 'section:setup';
    },
}));
vi.mock('@/components/automations/home/AutomationsLatestRunsSection', () => ({ AutomationsLatestRunsSection: () => 'section:automations' }));
// The status line is its own owner (it reads the Activity summary, tested there).
vi.mock('./header/HubStatusLine', () => ({ HubStatusLine: () => 'status-line' }));
vi.mock('@/components/homes/journeys/label/HomeWhereLine', () => ({ HomeWhereLine: () => 'home-where' }));
vi.mock('./usage/useUsageSummary', async () => {
    const ReactModule = await import('react');
    const subscribe = (listener: () => void) => {
        usage.listeners.add(listener);
        return () => { usage.listeners.delete(listener); };
    };
    return { useUsageSummary: () => ReactModule.useSyncExternalStore(subscribe, () => usage.summary) };
});

async function setUsage(entries: unknown[]) {
    await act(async () => {
        usage.summary = { entries, asOf: null, source: entries.length > 0 ? 'live' : 'none' };
        for (const listener of [...usage.listeners]) listener();
    });
    await flushHookEffects({ cycles: 2 });
}
vi.mock('@/components/sessions/guidance/useSessionGettingStartedGuidanceBaseModel', () => ({
    useSessionGettingStartedGuidanceBaseModel: () => {
        // Only the hub itself reads this model, so it counts the hub's renders.
        widgets.hubRenders += 1;
        return { kind: settings.guidanceKind };
    },
}));
vi.mock('@/components/sessions/guidance/SessionGettingStartedGuidance', () => ({
    // The guidance's own page is its suite's; Home supplies only what it adds beneath it.
    SessionGettingStartedGuidance: (props: { accessory?: unknown }) => ['guidance', props.accessory ?? null],
}));

afterEach(async () => {
    standardCleanup();
    await connection?.dispose();
    connection = undefined;
    restoreActionLoader?.();
    restoreActionLoader = undefined;
    restoreSyncLoader?.();
    restoreSyncLoader = undefined;
    artifact = createHomeHubArtifactHttpBoundary('account-home');
    settings.layout = { order: [], hidden: [] };
    settings.guidanceKind = 'select_session';
    settings.viewport = { width: 800, height: 600 };
    settings.popoverWidth = 360;
    settings.positions = {};
    settings.scrollOffset = 0;
    settings.presented = undefined;
    settings.measureAtmosphere = false;
    settings.scrolls = [];
    settings.belowHeroTop = 0;
    usage.summary = { entries: [], asOf: null, source: 'none' };
    usage.listeners.clear();
    widgets.projection = null;
    widgets.data = {};
    widgets.dataListeners.clear();
    widgets.bodyRenders = {};
    widgets.bodyMounts = {};
    widgets.hubRenders = 0;
    widgets.setupRenders = 0;
    widgets.setupNoSessionsYet = undefined;
    widgets.setupMachineStopped = undefined;
    widgets.frameCommits = {};
    widgets.composerSuggestions = [];
    widgets.focused = true;
    widgets.focusListeners.clear();
});

function RoutedHomeBoundary({ children }: React.PropsWithChildren) {
    return <NavigationContext.Provider value={useNavigation()}>{children}</NavigationContext.Provider>;
}

async function renderHome(request = artifact.request, initial: 'stored' | 'missing' = 'stored', wrapper?: React.ComponentType<{ children: React.ReactNode }>, connected = false) {
    if (!connection) {
        if (initial === 'stored') artifact.seed({ v: 1, items: [], ...settings.layout });
        restoreSyncLoader = (await loadSyncSingletonForTests()).dispose;
        restoreActionLoader = await installRealActionExecutorModuleLoader();
        connection = await restoreServerAccountForTest({
            serverUrl: 'https://home-layout.test', accountId: 'account-home', request,
            ...(connected ? { configureSocket: configureConnectedServerSocketBoundary } : {}),
        });
        const scope = { serverId: connection.home.id, accountId: 'account-home' };
        storage.setState({ isDataReady: true, profileScope: scope, settingsScope: scope });
    }
    if (settings.measureAtmosphere) {
        storage.setState(state => ({ ...state,
        settings: { ...state.settings, homeAtmosphere: { ...state.settings.homeAtmosphere,
            source: 'planet', moments: { ...state.settings.homeAtmosphere.moments, loading: false },
        } },
        }));
    }
    const body = () => (
        // The route adapter reads navigator presence before consulting useIsFocused.
        // Model a routed Home, rather than a preview that is always focused.
        <RoutedHomeBoundary>
        <InjectedAuthProvider credentials={connection!.credentials}>
        <AppShellPluginUiProjectionValueProvider
            value={{
                pluginUiProjection: widgets.projection ?? EMPTY_PLUGIN_UI_PROJECTION,
                pluginBrowserProjection: null,
                phase: 'current',
                interactionEnabled: true,
                machineId: 'machine-1',
                serverId: connection!.home.id,
                platform: 'web',
                accountLifetime: captureActiveServerAccountScopeLifetime(), clientExecutableActivation: { status: 'ready' },
                reloadClientExecutables: () => {},
                reloadConnectedAccountProjection: () => {},
            }}
        >
            {settings.presented === undefined ? <HomeHub /> : <PluginSurfaceFocusEligibilityProvider active={settings.presented} presentationActive={settings.presented}>
                <HomeHub />
            </PluginSurfaceFocusEligibilityProvider>}
        </AppShellPluginUiProjectionValueProvider>
        </InjectedAuthProvider>
        </RoutedHomeBoundary>
    );
    const element = () => wrapper ? React.createElement(wrapper, null, body()) : body();
    const contentNode = { getBoundingClientRect: () => ({ left: 0, top: 56 - settings.scrollOffset, width: 800, height: 800 }) };
    const rendered = await renderScreen(element(), {
        createNodeMock: node => {
            const testID = node.props && typeof node.props === 'object' && 'testID' in node.props ? node.props.testID : undefined;
            if (settings.measureAtmosphere) return {
                getInnerViewNode: () => contentNode,
                scrollTo: (to: { y?: number }) => { if (testID === 'home-hub') settings.scrolls.push(to); },
                ...(testID === 'home-hub.customizing-place' ? { measureLayout: (content: unknown, done: (x: number, y: number) => void) => {
                    if (content === contentNode) done(0, settings.customizeBarTop);
                } } : {}),
                getBoundingClientRect: () => ({ left: 0, top: 0, width: settings.viewport.width, height: settings.viewport.height }),
                measureInWindow: (done: (x: number, y: number, width: number, height: number) => void) =>
                    done(0, testID === 'home-hub.below-hero' ? settings.belowHeroTop : 0, settings.viewport.width, settings.viewport.height),
            };
            if (testID === 'home-hub') return { getInnerViewNode: () => contentNode, scrollTo: () => {},
                getBoundingClientRect: () => ({ left: 0, top: 56, width: settings.viewport.width, height: settings.viewport.height }) };
            const id = typeof testID === 'string' ? testID.slice('home-hub.section.'.length) : '';
            return typeof testID === 'string' && testID.startsWith('home-hub.section.')
                ? { getBoundingClientRect: () => ({ left: 0, top: 56 + (settings.positions[id] ?? 0) - settings.scrollOffset, width: settings.positions[id] === undefined ? 0 : 600, height: 200 }) }
                : null;
        },
    });
    const screen = Object.assign(rendered, {
        /** Re-render under the app shell projection currently in `widgets.projection`. */
        rerender: async () => {
            await rendered.update(element());
            await flushHookEffects({ cycles: 2 });
        },
    });
    await flushHookEffects({ cycles: 2 });
    return screen;
}

/** The acknowledged layout's items, and every placed copy in them (inside groups too). */
function storedItems() {
    return artifact.layout().items ?? [];
}
function storedInstances(): WidgetInstanceV1[] {
    return storedItems().flatMap(item => item.kind === 'widget' ? [item.instance] : item.children.map(child => child.instance));
}

/** Customize is a page state; the list that shows, hides and orders sections opens from its bar. */
async function openSections(screen: Awaited<ReturnType<typeof renderHome>>) {
    await act(async () => { screen.pressByTestId('home-hub.customize'); });
    await vi.waitFor(() => expect(screen.findByTestId('home-hub.customizing.sections')).toBeTruthy());
    await act(async () => { screen.pressByTestId('home-hub.customizing.sections'); });
    await flushHookEffects({ cycles: 2 });
}

/** Whether a rendered subtree draws this text (a stubbed section renders its id as text). */
function holdsText(node: { findAll: (match: (candidate: { children: readonly unknown[] }) => boolean) => readonly unknown[] }, text: string): boolean {
    return node.findAll(candidate => candidate.children.includes(text)).length > 0;
}

function shownSections(text: string): string[] {
    return [...text.matchAll(/section:([a-z]+)/g)].map((match) => match[1]!);
}


/** A Home card menu's entries as it shows them open: group destinations are built only when it opens (`openActions`). */
function openEntries(menu: ReactTestInstance) {
    return menu.props.openActions?.() ?? menu.props.actions;
}
function layoutEvent(y: number, height: number) {
    return { nativeEvent: { layout: { x: 0, y, width: 600, height } } };
}

/** The page's viewport and each widget section's place in it, as the platform reports them. */
async function lay(screen: Awaited<ReturnType<typeof renderHome>>, places: Readonly<Record<string, number>>) {
    await act(async () => {
        settings.positions = { ...places };
        screen.findByTestId('home-hub')!.props.onLayout(layoutEvent(0, 800));
        for (const id of Object.keys(places)) {
            // Layout y belongs to the grid cell. The native/DOM node supplies content geometry.
            screen.findByTestId(`home-hub.section.${id}`)!.props.onLayout(layoutEvent(0, 200));
        }
    });
    await flushHookEffects({ cycles: 2 });
}

describe('HomeHub', () => {
    it('uncovers Retry after a cold Home layout read fails and opens the Account layout', async () => {
        settings.layout = { order: ['attention', 'automations', 'start'], hidden: ['setup'] };
        const firstRead = createDeferred<Response>();
        let layoutReads = 0;
        const launch = startTestLaunchCurtain();
        let screen: Awaited<ReturnType<typeof renderHome>> | undefined;
        function LaunchSurface({ children }: React.PropsWithChildren) {
            const mounted = useLaunchDestinationBodyMounted();
            return <>{children}<LaunchCurtain />{React.createElement('LaunchBody', { mounted })}</>;
        }
        try {
            const home = await renderHome(async (input, init) => {
                const path = new URL(String(input)).pathname;
                const bootstrap = createEmptyAccountBootstrapHttpResponse(path, init);
                if (bootstrap) return bootstrap;
                if (path === `/v1/artifacts/${artifact.artifactId}` && ++layoutReads === 1) return firstRead.promise;
                return artifact.request(input, init);
            }, 'stored', LaunchSurface);
            screen = home;
            await vi.waitFor(() => expect(layoutReads).toBe(1));
            const launchBodyMounted = () => home.findAllByType('LaunchBody')[0]?.props.mounted;
            await act(async () => launch.releaseShell());
            await launch.paint();
            expect(home.findByTestId('launch-curtain')).not.toBeNull();
            expect(launchBodyMounted()).toBe(false);

            await act(async () => firstRead.resolve(Response.json({ invalid: 'artifact response' })));
            await vi.waitFor(() => expect(home.findByTestId('home-hub.layout.retry')).not.toBeNull());
            await launch.paint();
            expect(home.findByTestId('launch-curtain')).toBeNull();
            expect(launchBodyMounted()).toBe(true);
            expect(home.findByTestId('home-hero')).toBeNull();
            expect(shownSections(home.getTextContent())).toEqual([]);

            await home.pressByTestIdAsync('home-hub.layout.retry');
            await vi.waitFor(() => expect(shownSections(home.getTextContent())).toEqual(['attention', 'automations', 'start']));
            expect(home.findByTestId('home-hub.layout.retry')).toBeNull();
            expect(holdsText(home.findByTestId('home-hero')!, 'section:start')).toBe(false);
        } finally {
            await screen?.unmount();
            launch.dispose();
        }
    });

    it('mounts the live Home planet only after the launch curtain has left', async () => {
        settings.measureAtmosphere = true;
        settings.viewport = { width: 1100, height: 900 };
        settings.layout = { order: [HOME_HUB_COMPOSER_SECTION_ID], hidden: [] };
        const launch = startTestLaunchCurtain();
        let screen: Awaited<ReturnType<typeof renderHome>> | undefined;
        try {
            const home = await renderHome();
            screen = home;
            await vi.waitFor(() => expect(home.findByTestId('home-hero')).not.toBeNull());
            const planet = () => home.findAllByType(HomePlanet);
            expect(planet()).toHaveLength(0);

            await act(async () => launch.finish());
            await vi.waitFor(() => expect(planet()).toHaveLength(1));
        } finally {
            await screen?.unmount();
            launch.dispose();
        }
    });

    it('sends one batched Usage request for the visible default Home preset', async () => {
        settings.measureAtmosphere = true;
        const requests: string[] = [];
        const servedPaths: string[] = [];
        const batches: ReturnType<typeof UsageAnalyticsQueryBatchRequestSchema.parse>[] = [];
        const serve = createUsageQueryBatchFetchBoundary(async (input, init) => {
            const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
            if (path === '/v1/features') return Response.json(createRootLayoutFeaturesResponse());
            if (path === '/v2/usage/query') return Response.json({ v: 1, totals: { eventCount: 0,
                tokens: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
                cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' } } });
            return createEmptyAccountBootstrapHttpResponse(path, init) ?? artifact.request(input, init);
        });
        const screen = await renderHome(async (input, init) => {
            const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
            servedPaths.push(path);
            if (path === '/v2/usage/query' || path === '/v2/usage/query-batch') requests.push(path);
            if (path === '/v2/usage/query-batch') batches.push(UsageAnalyticsQueryBatchRequestSchema.parse(JSON.parse(String(init?.body))));
            return serve(input, init);
        }, 'missing', undefined, true);
        try {
            const places = Object.fromEntries(getHomeHubDefaultLayoutV1().items.flatMap(item => item.kind === 'widget'
                && item.instance.definition.kind === 'builtin' && item.instance.definition.id.startsWith('usage_')
                ? [[item.instance.id, 0]] : []));
            await lay(screen, places);
            await expect.poll(() => Object.keys(places).map(id => screen.findByTestId(`home-hub.section.${id}.body`) != null), { timeout: 5_000 })
                .toEqual([true, true, true]);
            try {
                await expect.poll(async () => {
                    await flushHookEffects();
                    return requests.length;
                }, { timeout: 5_000 }).toBeGreaterThan(0);
            }
            catch (error) { throw new Error(JSON.stringify({ servedPaths, text: screen.getTextContent(), places }), { cause: error }); }
            await flushHookEffects({ cycles: 10 });
            expect(requests).toEqual(['/v2/usage/query-batch']);
            expect(batches[0]?.queries).toHaveLength(2);
        } finally { await screen.unmount(); }
    });

    it('keeps excluded Home opaque beside an included Project without remounting its scroll content across inclusion', async () => {
        settings.measureAtmosphere = true;
        function Shell(props: React.PropsWithChildren) {
            const focused = useNativeIsFocused();
            const navigation = useRouter();
            return <GlassRuntimeEnvironmentProvider value={{ atmosphereBehind: 'band' }}>
                <AtmosphereLayer sheetRadius={12} chrome={false} />
                <DestinationInstanceContext.Provider value={{ tabId: 'home', ref: { kind: 'home', params: {} }, pathname: '/', visible: true, focused, isFocused: () => widgets.focused, navigation }}>
                    <PageAtmosphereStage pathname="/" params={{}}>{props.children}</PageAtmosphereStage>
                </DestinationInstanceContext.Provider>
                <AtmosphereSurfaceFrame surface={{ project: { serverId: 'srv', projectKey: 'p1' } }} focused={!focused} visible showLook={false}>
                    <Text>Project</Text>
                </AtmosphereSurfaceFrame>
            </GlassRuntimeEnvironmentProvider>;
        }
        const screen = await renderHome(undefined, 'stored', Shell);
        const include = async (shown: boolean) => act(async () => storage.setState(state => ({ ...state,
            settings: { ...state.settings, homeAtmosphere: { ...state.settings.homeAtmosphere,
                showOn: shown ? ['home', 'projects'] : ['projects'],
                planet: { ...state.settings.homeAtmosphere.planet, digits: false },
                moments: { ...state.settings.homeAtmosphere.moments, loading: false },
            } },
        })));
        const focus = async (home: boolean) => act(async () => {
            widgets.focused = home;
            widgets.focusListeners.forEach(listener => listener());
        });
        const masks = () => screen.findAllHostsByTestId('atmosphere-excluded-pane');
        const expectOpaque = () => {
            expect(masks()).toHaveLength(1);
            expect(Color(flattenTestStyle(masks()[0]!.props.style).backgroundColor as string).alpha()).toBe(1);
        };
        try {
            await include(false);
            await vi.waitFor(() => expect(screen.findHostByTestId('home-hub')).not.toBeNull());
            // The OS lays out even an excluded Home, whose hero/headline is absent.
            await act(async () => {
                for (let node = screen.findHostByTestId('home-hub'); node; node = node.parent) {
                    if (typeof node.type === 'string') node.props.onLayout?.({ nativeEvent: {
                        layout: { x: 0, y: 0, width: settings.viewport.width, height: settings.viewport.height },
                    } });
                }
            });
            const content = screen.findHostByTestId('home-hub');
            expectOpaque();
            await focus(false);
            expectOpaque();
            expect(atmosphereStageStore.get().stage?.surface).toEqual({ project: { serverId: 'srv', projectKey: 'p1' } });
            await include(true);
            await vi.waitFor(() => expect(screen.findByTestId('home-hero')).not.toBeNull());
            expect(screen.findHostByTestId('home-hub')).toBe(content);
            expect(masks()).toHaveLength(0);
            const hero = screen.findByTestId('home-hero');
            await focus(true);
            await focus(false);
            expect(screen.findByTestId('home-hero')).toBe(hero);
            await include(false);
            expectOpaque();
            await focus(true);
            expect(screen.findHostByTestId('home-hub')).toBe(content);
        } finally { await screen.unmount(); }
    });

    it.each([false, true])('admits setup and attention during arrival when the hero leaves them in view (%s)', async (inView) => {
        settings.measureAtmosphere = true;
        settings.viewport = { width: 800, height: 600 };
        settings.belowHeroTop = inView ? 350 : 750;
        settings.layout = { order: [HOME_HUB_COMPOSER_SECTION_ID, 'attention', 'setup'], hidden: [] };
        setHomeArrivalMotionPending(true);
        let screen: Awaited<ReturnType<typeof renderHome>> | undefined;
        try {
            screen = await renderHome(async (input, init) =>
                createEmptyAccountBootstrapHttpResponse(new URL(String(input)).pathname, init) ?? artifact.request(input, init),
                'stored', undefined, true);
            await vi.waitFor(() => expect(screen!.findByTestId('home-hero')).not.toBeNull());
            await act(async () => {
                screen!.findHostByTestId('home-hub.below-hero')?.props.onLayout({ nativeEvent: {
                    layout: { x: 0, y: settings.belowHeroTop, ...settings.viewport },
                } });
            });
            expect(Boolean(screen.findHostByTestId('home-hub.section.setup'))).toBe(inView);
            expect(Boolean(screen.findHostByTestId('home-hub.section.attention'))).toBe(inView);
            if (!inView) expect(widgets.setupRenders).toBe(0);

            await act(async () => { setHomeArrivalMotionPending(false); });
            await vi.waitFor(() => expect(screen!.findHostByTestId('home-hub.section.setup')).not.toBeNull());
            expect(screen.findHostByTestId('home-hub.section.attention')).not.toBeNull();
        } finally {
            await screen?.unmount();
            setHomeArrivalMotionPending(false);
        }
    });

    it('updates measured hero geometry without committing unchanged section rows after admission', async () => {
        settings.measureAtmosphere = true;
        settings.belowHeroTop = 750;
        const machineWidget: WidgetInstanceV1 = { v: 1, id: 'my-machines', definition: { kind: 'builtin', id: 'machine_fleet' }, bindings: {} };
        settings.layout = { order: [HOME_HUB_COMPOSER_SECTION_ID, 'attention', 'setup', machineWidget.id], hidden: [], items: placed(machineWidget) };
        setHomeArrivalMotionPending(true);
        let screen: Awaited<ReturnType<typeof renderHome>> | undefined;
        try {
            const home = await renderHome(async (input, init) =>
                createEmptyAccountBootstrapHttpResponse(new URL(String(input)).pathname, init) ?? artifact.request(input, init),
                'stored', undefined, true);
            screen = home;
            await vi.waitFor(() => expect(home.findHostByTestId('home-hub.below-hero')).not.toBeNull());
            const measure = async (y: number) => {
                settings.belowHeroTop = y;
                await act(async () => home.findHostByTestId('home-hub.below-hero')!.props.onLayout(layoutEvent(y, 600)));
                expect(home.findByType(HomeHero).props.frame.hero?.nextTop).toBe(y);
            };
            const setup = 'home-hub.section.setup';
            const attention = 'home-hub.section.attention';
            const sectionRowCommits = () => Object.entries(widgets.frameCommits)
                .filter(([id]) => id.startsWith('home-hub.cards:')).reduce((total, [, count]) => total + count, 0);

            await measure(750);
            expect(home.findHostByTestId(setup)).toBeNull();
            expect(home.findHostByTestId(attention)).toBeNull();
            expect(sectionRowCommits()).toBeGreaterThan(0);

            await measure(350);
            expect(home.findHostByTestId(setup)).not.toBeNull();
            expect(home.findHostByTestId(attention)).not.toBeNull();
            expect(widgets.frameCommits[setup]).toBe(1);
            expect(widgets.frameCommits[attention]).toBe(1);

            const before = sectionRowCommits();
            await measure(351);
            await measure(360);
            await measure(750);
            expect(widgets.frameCommits[setup]).toBe(1);
            expect(widgets.frameCommits[attention]).toBe(1);
            expect(sectionRowCommits() - before).toBe(0);
        } finally {
            await screen?.unmount();
            setHomeArrivalMotionPending(false);
        }
    });

    it('ends the Horizon planet above Done while you were away', async () => {
        const before = storage.getState();
        settings.measureAtmosphere = true;
        settings.viewport = { width: 1100, height: 900 };
        settings.belowHeroTop = 700;
        settings.layout = { order: [HOME_HUB_COMPOSER_SECTION_ID], hidden: [] };
        const screen = await renderHome();
        try {
            await act(async () => storage.setState(state => ({ ...state,
                settings: { ...state.settings, homeAtmosphere: { ...state.settings.homeAtmosphere,
                    moments: { ...state.settings.homeAtmosphere.moments, loading: false },
                } },
            })));
            await vi.waitFor(() => expect(screen.findByTestId('home-hero')).not.toBeNull());
            // Only the acknowledged layout places the composer in the hero, which brings this list under it.
            await vi.waitFor(() => expect(screen.findHostByTestId('home-hub.below-hero')?.findAllByType(HomeCompletedBots.type)).toHaveLength(1));
            await act(async () => {
                screen.findHostByTestId('home-hub.below-hero')?.props.onLayout({ nativeEvent: {
                    layout: { x: 0, y: settings.belowHeroTop, ...settings.viewport },
                } });
            });
            await vi.waitFor(() => {
                const { scene } = screen.findByType(GlyphSurface).props as GlyphSurfaceProps;
                const layers = typeof scene === 'function' ? scene(0) : scene;
                expect(layers.find(layer => layer.kind === 'planet')?.fade?.to).toBeLessThan(settings.belowHeroTop);
            });
        } finally {
            await screen.unmount();
            await act(async () => storage.setState(state => ({ ...state, settings: { ...state.settings, homeAtmosphere: before.settings.homeAtmosphere } })));
        }
    });

    it('parks planet paints and timers outside the viewport and on retained Home, then resumes', async () => {
        const before = storage.getState();
        settings.presented = true;
        settings.measureAtmosphere = true;
        settings.belowHeroTop = settings.viewport.height + 150;
        vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame', 'Date', 'performance'] });
        const timers = installTimerCensus(stack => stack.replaceAll('\\', '/').includes('/components/atmosphere/') ? 'atmosphere' : null);
        let fires = 0;
        const interval = globalThis.setInterval;
        vi.spyOn(globalThis, 'setInterval').mockImplementation((callback, delay, ...args) => {
            const atmosphereTimer = new Error().stack?.replaceAll('\\', '/').includes('/components/atmosphere/');
            return interval(() => { if (atmosphereTimer) fires++; callback(...args); }, delay);
        });
        let screen: Awaited<ReturnType<typeof renderHome>> | undefined;
        try {
            screen = await renderHome();
            await vi.waitFor(() => expect(screen!.findByTestId('home-hero')).not.toBeNull());
            await act(async () => {
                for (let node = screen!.findByTestId('home-hero'); node; node = node.parent) {
                    if (typeof node.type === 'string') node.props.onLayout?.({ nativeEvent: {
                        layout: { x: 0, y: 0, width: settings.viewport.width, height: settings.viewport.height },
                    } });
                }
                screen!.findByTestId('home-hub')!.props.onLayout({ nativeEvent: {
                    layout: { x: 0, y: 0, ...settings.viewport },
                } });
                screen!.findHostByTestId('home-hub.below-hero')?.props.onLayout({ nativeEvent: {
                    layout: { x: 0, y: settings.belowHeroTop, ...settings.viewport },
                } });
            });
            await vi.waitFor(() => expect(timers.read().filter(timer => timer.consumer === 'atmosphere')).toHaveLength(1));
            const restingPaints = atmospherePaints.count;
            await act(async () => { vi.advanceTimersByTime(2000); });
            expect(atmospherePaints.count).toBeGreaterThan(restingPaints);
            const scroll = (y: number) => act(async () => {
                screen!.findByTestId('home-hub')!.props.onScroll({ nativeEvent: { contentOffset: { x: 0, y } } });
            });
            await scroll(settings.viewport.height * 2);
            const offscreen = atmospherePaints.count;
            await act(async () => { vi.advanceTimersByTime(60_000); });
            expect(atmospherePaints.count).toBe(offscreen);
            expect(timers.read().filter(timer => timer.consumer === 'atmosphere')).toHaveLength(0);
            await scroll(0);
            await act(async () => { vi.advanceTimersByTime(2000); });
            expect(atmospherePaints.count).toBeGreaterThan(offscreen);
            settings.presented = false;
            await screen.rerender();
            const hiddenPaints = atmospherePaints.count;
            const hiddenFires = fires;
            await act(async () => storage.setState(state => ({ ...state, settings: { ...state.settings, homeAtmosphere: {
                ...state.settings.homeAtmosphere, planet: { ...state.settings.homeAtmosphere.planet, intensity: 'full' },
            } } })));
            await act(async () => { vi.advanceTimersByTime(300_000); });
            expect(atmospherePaints.count - hiddenPaints).toBe(0);
            expect(fires - hiddenFires).toBe(0);
            expect(timers.read().filter(timer => timer.consumer === 'atmosphere')).toHaveLength(0);
            expect(atmosphereStageStore.get().panes).toHaveLength(0);
            settings.presented = true;
            await screen.rerender();
            const resumedPaints = atmospherePaints.count;
            await act(async () => { vi.advanceTimersByTime(2000); });
            expect(atmospherePaints.count).toBeGreaterThan(resumedPaints);
        } finally {
            await screen?.unmount();
            storage.setState(state => ({ ...state,
                settings: { ...state.settings, homeAtmosphere: before.settings.homeAtmosphere },
            }));
            timers.stop();
            vi.restoreAllMocks();
            vi.useRealTimers();
        }
    });

    it('parks Home subscriptions while hidden and restores current layout without losing customization', async () => {
        settings.presented = true;
        let reads = 0;
        const screen = await renderHome(async (input, init) => {
            if (new URL(String(input)).pathname === `/v1/artifacts/${artifact.artifactId}` && init?.method !== 'POST') reads++;
            return artifact.request(input, init);
        });
        try {
            await vi.waitFor(() => expect(reads).toBeGreaterThan(0));
            await act(async () => { screen.pressByTestId('home-hub.customize'); });
            await vi.waitFor(() => expect(screen.findByTestId('home-hub.customizing.sections')).toBeTruthy());
            settings.presented = false;
            await screen.rerender();
            const parkedReads = reads;
            const url = `https://home-layout.test/v1/artifacts/${artifact.artifactId}`;
            const previous: Artifact = await (await artifact.request(url)).json();
            // Another client writes the next revision while this Home's subscription is parked.
            const nextLayout = { v: 1, items: [], order: ['setup', 'start'], hidden: ['automations'] };
            const write = await artifact.request(url, { method: 'POST', body: JSON.stringify({
                header: previous.header,
                body: encodePlainArtifactStoredContent({ body: JSON.stringify(nextLayout) }),
                expectedHeaderVersion: previous.headerVersion,
                expectedBodyVersion: previous.bodyVersion,
            }) });
            expect(await write.json()).toMatchObject({ success: true });
            const wire: Artifact = await (await artifact.request(url)).json();
            const updated = await decryptArtifactWithBody({ artifact: wire, encryption: null, artifactDataKeys: new Map() });
            if (!updated) throw new Error('Expected the real Home layout codec to open its fixture');
            await act(async () => { storage.getState().updateArtifact(updated); });
            await flushHookEffects({ cycles: 8 });
            expect(reads).toBe(parkedReads);
            settings.presented = true;
            await screen.rerender();
            await waitForHomeGovernance(() => expect(shownSections(screen.getTextContent())).toEqual(['setup', 'start', 'attention']));
            expect(reads).toBeGreaterThan(parkedReads);
            expect(screen.findByTestId('home-hub.customizing.sections')).toBeTruthy();
        } finally { await screen.unmount(); }
    });

    // Owner 11-06 (lab mnBots B): on a phone the Bots' faces sit under the greeting. When the composer leads
    // Home in the hero, Done while you were away follows the hero, so the faces lead it rather than trail it.
    it('puts the phone Bot faces under the greeting, before Done while you were away, once', async () => {
        settings.viewport = { width: 390, height: 900 };
        settings.layout = { order: [HOME_HUB_COMPOSER_SECTION_ID], hidden: [] };
        let show!: () => void;
        function PhoneHome({ children }: React.PropsWithChildren) {
            const [visible, setVisible] = React.useState(false);
            show = () => setVisible(true);
            return <DestinationInstanceContext.Provider value={{
                tabId: 'home', ref: { kind: 'home', params: {} }, pathname: '/home',
                stackOwned: true, visible, focused: false, isFocused: () => false,
            }}>{children}</DestinationInstanceContext.Provider>;
        }
        const screen = await renderHome(undefined, 'stored', PhoneHome);
        try {
            await vi.waitFor(() => expect(screen.findHostByTestId('home-hub.below-hero')?.findAllByType(HomeCompletedBots.type)).toHaveLength(1));
            const serverId = connection!.home.id;
            await act(async () => { storage.getState().applyServerScopedSessionListRows(serverId, [
                createSessionListRenderableSessionFixture({
                    id: 'phone-bot', serverId, metadataLayoutVersion: 1,
                    metadata: { path: '', bot: { kind: 'bot' }, name: 'Helper' },
                }),
            ], { source: 'ordinary', mode: 'replace' }); });
            expect(screen.findHostByTestId('home-bot-faces')).toBeNull();
            await act(async () => show());
            await vi.waitFor(() => expect(screen.findHostByTestId('home-bot-faces')).not.toBeNull());
            const below = screen.findHostByTestId('home-hub.below-hero')!;
            const order = below.findAll(node => node.type === HomeBotFaces.type || node.type === HomeCompletedBots.type)
                .map(node => node.type === HomeBotFaces.type ? 'faces' : 'done');
            expect(order).toEqual(['faces', 'done']);
            expect(screen.findAllByType(HomeBotFaces.type)).toHaveLength(1);
        } finally { await screen.unmount(); }
    });

    it('carries the phone Back on its own head line, inside the page, so cards never scroll under a fixed Back (owner 1111)', async () => {
        settings.viewport = { width: 390, height: 900 };
        // Pushed on a phone (the Sessions logo opens it at /home): not a main screen, so it has a way back.
        function PushedPhoneHome(props: React.PropsWithChildren) {
            const focused = useNativeIsFocused();
            const navigation = useRouter();
            return <DestinationInstanceContext.Provider value={{ tabId: 'home', ref: { kind: 'home', params: {} }, pathname: '/home',
                visible: true, focused, isFocused: () => widgets.focused, navigation }}>{props.children}</DestinationInstanceContext.Provider>;
        }
        const screen = await renderHome(undefined, 'stored', PushedPhoneHome);
        try {
            await flushHookEffects({ cycles: 10 });
            const back = screen.findByTestId('home-back');
            expect(back).not.toBeNull();
            let inPage = false;
            for (let node = back?.parent ?? null; node; node = node.parent) if (node.props?.testID === 'home-hub') inPage = true;
            expect(inPage).toBe(true);
        } finally { await screen.unmount(); }
    });

    it('reserves the phone sections while its acknowledged layout is unknown, then replaces the placeholder', async () => {
        settings.viewport = { width: 390, height: 900 };
        settings.layout = { order: ['attention', 'automations', 'start'], hidden: ['setup'] };
        const read = createDeferred<void>();
        let pending = true;
        const screen = await renderHome(async (input, init) => {
            if (pending && new URL(String(input)).pathname === `/v1/artifacts/${artifact.artifactId}`) await read.promise;
            return artifact.request(input, init);
        });
        try {
            expect(screen.findByTestId('home-hero')).toBeNull();
            expect(shownSections(screen.getTextContent())).toEqual([]);
            await act(async () => { pending = false; read.resolve(); });
            await flushHookEffects({ cycles: 20 });
            expect(screen.findByTestId('home-hub.layout.loading')).toBeNull();
            expect(shownSections(screen.getTextContent())).toEqual(['attention', 'automations', 'start']);
            expect(holdsText(screen.findByTestId('home-hero')!, 'section:start')).toBe(false);
        } finally { read.resolve(); }
    });
    it('says once that the Home cannot be reached while its sections wait, and offers Retry', async () => {
        const screen = await renderHome();
        publishAppliedActiveServerRuntimeAvailability(true);
        await act(async () => { storage.setState({ endpointStatus: 'offline', socketStatus: 'disconnected', endpointReason: null, syncError: null }); });
        expect(screen.findAllByTestId('home-hub').length).toBeGreaterThan(0);
        expect(screen.findAllByTestId('home-unreachable').length).toBeGreaterThan(0);
        expect(screen.findAllByTestId('home-unreachable-retry').length).toBeGreaterThan(0);
    });

    it('says it on a phone in the lead that stands above the floating bar', async () => {
        settings.viewport = { width: 390, height: 900 };
        const screen = await renderHome();
        await vi.waitFor(() => expect(screen.findByTestId('home-hero')).not.toBeNull());
        publishAppliedActiveServerRuntimeAvailability(true);
        await act(async () => { storage.setState({ endpointStatus: 'offline', socketStatus: 'disconnected', endpointReason: null, syncError: null }); });
        const retry = screen.findByTestId('home-unreachable-retry');
        expect(retry).not.toBeNull();
        let inLead = false;
        for (let node = retry?.parent ?? null; node; node = node.parent) if (node.props?.testID === 'home-hub.fold-lead') inLead = true;
        expect(inLead).toBe(true);
    });

    it('holds a quiet page while it is not known yet whether a machine can run a session', async () => {
        settings.guidanceKind = 'loading';
        const loading = await renderHome();
        // Neither the hub nor the getting-started guidance (and its mark) draws until the answer; the page holds
        // Home's own shape (greeting, composer), the same placeholder the shell draws while Home's page loads.
        expect(loading.findByTestId('home-hub.loading-composer') ?? loading.findByTestId('home-unreachable')).toBeTruthy();
        expect(loading.getTextContent()).not.toContain('guidance');
        expect(shownSections(loading.getTextContent())).toEqual([]);
    });

    it('stays Home, with its composer and Get set up, while a known computer is not running', async () => {
        settings.guidanceKind = 'start_daemon';
        const screen = await renderHome();
        expect(screen.findByTestId('home-hub')).toBeTruthy();
        expect(screen.getTextContent()).not.toContain('guidance');
        await vi.waitFor(() => expect(shownSections(screen.getTextContent())).toEqual(['start', 'attention', 'setup', 'automations']));
        // Nothing can run a suggestion yet; Get set up says what that computer still needs.
        expect(widgets.composerSuggestions.at(-1)).toBe('none');
        expect(widgets.setupMachineStopped).toBe(true);
        expect(widgets.setupNoSessionsYet).toBe(false);
    });

    it('tells Get set up when this Home has no sessions yet', async () => {
        settings.guidanceKind = 'create_session';
        settings.layout = { order: ['setup', 'start'], hidden: [] };
        await renderHome(async (input, init) =>
            createEmptyAccountBootstrapHttpResponse(new URL(String(input)).pathname, init) ?? artifact.request(input, init),
            'stored', undefined, true);
        await vi.waitFor(() => expect(widgets.setupNoSessionsYet).toBe(true));
    });

    it('says what a computer that just signed in still needs, while it is joining', async () => {
        const { beginHomeMachineArrival, settleHomeMachineArrival } = await import('./homeArrival');
        const arrival: Parameters<typeof beginHomeMachineArrival>[0] = { machineId: 'signed-in', scope: {
            scope: { serverId: 'server-a', accountId: 'account-a' }, isCurrent: () => true, onRetire: () => ({ dispose: () => {} }),
        } };
        // Its background service hasn't run yet: only a command in its terminal ends the wait.
        settings.guidanceKind = 'start_daemon';
        beginHomeMachineArrival(arrival);
        const layoutRead = createDeferred<void>();
        let screen: Awaited<ReturnType<typeof renderHome>> | undefined;
        try {
            screen = await renderHome(async (input, init) => {
                if (new URL(String(input)).pathname === `/v1/artifacts/${artifact.artifactId}`) await layoutRead.promise;
                return artifact.request(input, init);
            });
            const home = screen;
            expect(shownSections(home.getTextContent())).not.toContain('setup');
            await act(async () => layoutRead.resolve());
            await vi.waitFor(() => expect(shownSections(home.getTextContent())).toContain('setup'));
            expect(widgets.setupMachineStopped).toBe(true);
        } finally {
            layoutRead.resolve();
            try { await screen?.unmount(); }
            finally { settleHomeMachineArrival(arrival); }
        }
    });

    it('is ready for the arrival from Welcome with its own layout, whatever the Machines say later', async () => {
        const { beginHomeArrival, finishHomeArrival, readHomeArrival } = await import('./homeArrival');
        settings.guidanceKind = 'loading';
        beginHomeArrival({ onButton: true });
        try {
            const screen = await renderHome();
            // No glyph field: nothing has to be measured before Home can take the arrival.
            await act(async () => storage.setState(state => ({ ...state,
                settings: { ...state.settings, homeAtmosphere: { ...state.settings.homeAtmosphere, source: 'none' } } })));
            await vi.waitFor(() => expect(readHomeArrival().phase).toBe('moving'));
            expect(screen.findByTestId('home-hub')).toBeTruthy();
            expect(screen.findByTestId('home-hub.loading')).toBeNull();
            await act(async () => finishHomeArrival());
            expect(screen.findByTestId('home-hub')).toBeTruthy();
        } finally {
            finishHomeArrival();
        }
    });

    it('opens a Home with no machine yet as Home itself, with zero machine RPC', async () => {
        settings.guidanceKind = 'connect_machine';
        const rpc = vi.spyOn(apiSocket, 'machineRPC');
        const screen = await renderHome(artifact.request, 'missing');
        await flushHookEffects({ cycles: 10 });
        // The widgets carry "no machine yet": no whole-pane guidance replaces Home.
        expect(screen.getTextContent()).not.toContain('guidance');
        expect(screen.findByTestId('home-hub')).toBeTruthy();
        expect(screen.findByTestId('home-hub.section.default:builtin:your_home')).toBeTruthy();
        expect(screen.findByTestId('home-hub.section.default:builtin:usage_parallel')).toBeTruthy();
        expect(screen.findByTestId('home-hub.section.default:builtin:usage_capacity')).toBeTruthy();
        // The first step is the machine: the greeting doesn't ask for Voice before there is one.
        expect(screen.findAllByType(VoiceBriefButton.type)).toHaveLength(0);
        // No suggestion can run before a machine exists: the composer stands alone.
        expect(widgets.composerSuggestions.at(-1)).toBe('none');
        // appFirst.homeOpen: nothing on Home asks a machine (there is none to ask).
        expect(rpc).toHaveBeenCalledTimes(0);
    });

    it('shows the Account\'s sections in its order, never hiding "Start a session" or "Needs your attention"', async () => {
        settings.layout = { order: ['automations', 'start'], hidden: ['setup', 'start', 'attention'] };
        const screen = await renderHome();

        expect(shownSections(screen.getTextContent())).toEqual(['automations', 'start', 'attention']);
    });

    it('leads Home with the atmosphere hero: the greeting and a leading composer on the seam', async () => {
        const leading = await renderHome();
        const hero = leading.findByTestId('home-hero');
        expect(hero).toBeTruthy();
        // The composer leads Home by default, so it stands in the hero under the greeting, once.
        await vi.waitFor(() => expect(shownSections(leading.getTextContent())).toEqual(['start', 'attention', 'setup', 'automations']));
        expect(holdsText(hero!, 'section:start')).toBe(true);
    });

    it.each(['hero', 'brief'] as const)('keeps list moves aligned with the saved order with the %s open', async omitted => {
        widgets.projection = widgetProjectionOf([{ pluginId: 'acme.ci', localId: 'checks', title: 'Checks', target: 'app' }],
            { 'acme.ci': widgetInstalledPackage('acme.ci', 'CI') });
        const copy = (id: string): WidgetInstanceV1 => ({ v: 1, id, definition: { kind: 'installed', surface: { pluginId: 'acme.ci', localId: 'checks' } }, bindings: {} });
        const first = copy('first-card'), last = copy('last-card');
        const [leading, following] = omitted === 'hero' ? ['start', 'attention'] : ['attention', 'start'];
        settings.layout = { order: [leading, first.id, following, 'setup', 'automations', 'reviews', last.id], hidden: [],
            items: [first, last].map(instance => ({ kind: 'widget', instance, frameStyle: 'card' })) };
        const screen = await renderHome(async (url, init) => {
            const path = new URL(String(url)).pathname;
            if (path === '/v1/features' || path === '/v1/features/authenticated') {
                return Response.json(buildServerFeaturesResponse({ voiceEnabled: true }));
            }
            return artifact.request(url, init);
        });
        if (omitted === 'brief') {
            await vi.waitFor(() => expect(screen.findByTestId('home-brief-me')).toBeTruthy());
            await act(async () => { expect(executeVoiceBriefOperation('request').ok).toBe(true); });
            await vi.waitFor(() => expect(shownSections(screen.getTextContent())).not.toContain('attention'));
        } else {
            expect(holdsText(screen.findByTestId('home-hero')!, 'section:start')).toBe(true);
        }
        await lay(screen, { [first.id]: 300, [last.id]: 550 });
        const entriesFor = (id: string) => openEntries(screen.findAllByType(ItemRowActions)
            .find(node => node.props.overflowTriggerTestID === `home-hub.${id}.menuTrigger`)!);
        expect(entriesFor(last.id).some((entry: { id: string }) => entry.id === 'moveDown')).toBe(false);
        const move = entriesFor(first.id).find((entry: { id: string }) => entry.id === 'moveUp');
        expect(move).toBeDefined();
        await act(async () => move.onPress());
        await vi.waitFor(() => expect(artifact.layout().order.slice(0, 2)).toEqual([first.id, leading]));
    });

    it('keeps the Home look panel open after None, so Planet can be chosen again', async () => {
        const screen = await renderHome();
        await screen.pressByTestIdAsync('look-chip');
        await vi.waitFor(() => expect(screen.findByTestId('look-source:none')).toBeTruthy());
        await screen.pressByTestIdAsync('look-source:none');
        await act(async () => { await vi.waitFor(() => expect(storage.getState().settings.homeAtmosphere.source).toBe('none')); });
        expect(screen.findByTestId('home-hero')).toBeNull();
        // The chip moves into the header, and the panel stays open for the next choice.
        expect(screen.findByTestId('look-panel')).toBeTruthy();
        await vi.waitFor(() => expect(screen.findByTestId('look-source:planet')).toBeTruthy());
        await screen.pressByTestIdAsync('look-source:planet');
        await act(async () => { await vi.waitFor(() => expect(storage.getState().settings.homeAtmosphere.source).toBe('planet')); });
        expect(screen.findByTestId('home-hero')).toBeTruthy();
    });

    it('keeps a composer moved below other sections where it was put, under the atmosphere hero', async () => {
        settings.layout = { order: ['automations', 'start'], hidden: [] };
        const moved = await renderHome();
        expect(moved.findByTestId('home-hero')).toBeTruthy();
        expect(shownSections(moved.getTextContent())).toEqual(['automations', 'start', 'attention', 'setup']);
        expect(holdsText(moved.findByTestId('home-hero')!, 'section:start')).toBe(false);
        // Moved lower it still stands over the atmosphere: its suggestions keep the hero's presentation,
        // never the plain page's tiles.
        expect(widgets.composerSuggestions.at(-1)).toBe('pills');
    });

    it('presents the composer\'s suggestions as tiles only on the plain page', async () => {
        settings.layout = { order: ['automations', 'start'], hidden: [] };
        const screen = await renderHome();
        await screen.pressByTestIdAsync('look-chip');
        await vi.waitFor(() => expect(screen.findByTestId('look-source:none')).toBeTruthy());
        await screen.pressByTestIdAsync('look-source:none');
        await act(async () => { await vi.waitFor(() => expect(storage.getState().settings.homeAtmosphere.source).toBe('none')); });
        expect(screen.findByTestId('home-hero')).toBeNull();
        expect(widgets.composerSuggestions.at(-1)).toBe('tiles');
    });

    it('opens Customize over the live page: switches, keyboard moves and reset write the Account layout', async () => {
        const screen = await renderHome();
        await vi.waitFor(() => expect(shownSections(screen.getTextContent())).toEqual(['start', 'attention', 'setup', 'automations']));

        await openSections(screen);
        expect(screen.findByTestId('home-hub.customize.popover')).toBeTruthy();
        // Always shown: no switch.
        expect(screen.findByTestId('home-layout.attention.shown')).toBeNull();
        await act(async () => {
            await screen.findByTestId('home-layout.automations.shown')!.props.onValueChange(false);
        });
        await flushHookEffects({ cycles: 2 });
        // The page behind updates at once.
        expect(shownSections(screen.getTextContent())).toEqual(['start', 'attention', 'setup']);
        await act(async () => {
            await screen.findByTestId('home-layout.automations.shown')!.props.onValueChange(true);
        });
        await flushHookEffects({ cycles: 2 });
        expect(shownSections(screen.getTextContent())).toEqual(['start', 'attention', 'setup', 'automations']);

        // Keyboard reordering stages a move on the real shared Entity drag owner.
        await act(async () => {
            screen.findByTestId('home-layout.automations.grip')!.props.onKeyDown({ key: 'Enter', preventDefault() {} });
        });
        await act(async () => {
            screen.findByTestId('home-layout.automations.grip')!.props.onKeyDown({ key: 'ArrowUp', preventDefault() {} });
        });
        const announcement = (id: string) => screen.findByTestId(id)!.findAll(node => typeof node.type === 'string')
            .flatMap(node => node.children.filter(child => typeof child === 'string')).join('');
        // Home also mounts surface feedback. The foreground list owns this
        // move's announcement and its acknowledgement, so Home stays silent.
        expect.soft(announcement('home-layout.reorder.status')).not.toBe('');
        expect.soft(announcement('home-hub.widget-move-live-region')).toBe('');
        await act(async () => {
            screen.findByTestId('home-layout.automations.grip')!.props.onKeyDown({ key: 'Enter', preventDefault() {} });
        });
        await flushHookEffects({ cycles: 2 });
        await waitForHomeGovernance(() => expect(artifact.writes.at(-1)).toMatchObject({
            order: ['start', 'attention', 'automations', 'setup', 'reviews'],
            hidden: [],
        }));
        expect.soft(announcement('home-layout.reorder.status')).toBe('');
        expect.soft(announcement('home-hub.widget-move-live-region')).toBe('');

        // One press only asks; the arranged layout goes when the person confirms.
        const { Modal } = await import('@/modal');
        const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValueOnce(false).mockResolvedValueOnce(true);
        const arranged = artifact.layout();
        screen.pressByTestId('home-layout.reset');
        await flushHookEffects({ cycles: 2 });
        expect(confirm).toHaveBeenCalledTimes(1);
        expect(artifact.layout()).toEqual(arranged);
        screen.pressByTestId('home-layout.reset');
        await flushHookEffects({ cycles: 2 });
        confirm.mockRestore();
        expect(artifact.layout()).toEqual(getHomeHubDefaultLayoutV1());
        expect(shownSections(screen.getTextContent())).toEqual(['start', 'attention', 'automations', 'setup']);

        await screen.pressByTestIdAsync('home-hub.customizing.done');
        await flushHookEffects({ cycles: 2 });
        expect(screen.findByTestId('home-hub.customize.popover')).toBeNull();
        expect(screen.findByTestId('home-hub.customize')).not.toBeNull();
    });

    it('offers dismissed setup steps back from Customize', async () => {
        settings.layout = { order: [], hidden: ['setup:addPhone', 'setup:addMachine'] };
        const screen = await renderHome();
        await openSections(screen);

        screen.pressByTestId('home-layout.hiddenSetupSteps');
        await flushHookEffects({ cycles: 2 });
        expect(artifact.layout().hidden).not.toContain('setup:addPhone');
        expect(artifact.layout().hidden).not.toContain('setup:addMachine');
        expect(screen.findByTestId('home-layout.hiddenSetupSteps')).toBeNull();
    });

    it('customizes Home in a phone sheet, applies changes behind it, and dismisses back to Home', async () => {
        settings.viewport = { width: 390, height: 844 };
        const screen = await renderHome();
        await openSections(screen);

        expect(screen.findByTestId('home-hub.customize.popover')).toBeNull();
        const modal = screen.findByType('BaseModal');
        expect(modal.props.placement).toBe('bottom');
        const { ModalCardFrame } = await import('@/modal/components/card/ModalCardFrame');
        expect(screen.findByType(ModalCardFrame).props.presentation).toBe('sheet');
        await act(async () => {
            await screen.findByTestId('home-layout.automations.shown')!.props.onValueChange(false);
        });
        await flushHookEffects({ cycles: 2 });
        expect(shownSections(screen.getTextContent())).not.toContain('automations');
        expect(artifact.layout().hidden).toContain('automations');

        await act(async () => modal.props.onClose());
        await flushHookEffects({ cycles: 2 });
        expect(screen.findByTestId('home-layout.automations.shown')).toBeNull();
        expect(shownSections(screen.getTextContent())).not.toContain('automations');
        // Home is still being customized: the sheet reopens from the same bar.
        await act(async () => screen.pressByTestId('home-hub.customizing.sections'));
        await flushHookEffects({ cycles: 2 });
        expect(screen.findByType('BaseModal').props.placement).toBe('bottom');
    });

    it('opens Customize from the header trigger in place, steps the trigger aside, and brings it back on Done (U7b D-9)', async () => {
        const screen = await renderHome();
        expect(screen.findByTestId('home-hub.customizing')).toBeNull();

        await act(async () => { screen.pressByTestId('home-hub.customize'); });
        await flushHookEffects({ cycles: 2 });
        // One press is the whole trigger: the page turns to Customize, with nothing opened over it.
        expect(screen.findByTestId('home-hub.customizing')).not.toBeNull();
        expect(screen.findByTestId('home-hub.customize.popover')).toBeNull();
        expect(screen.findAllByType('BaseModal')).toHaveLength(0);
        // The bar's Done is the one way back, so the header's Customize is gone while customizing.
        expect(screen.findByTestId('home-hub.customize')).toBeNull();

        await act(async () => { screen.pressByTestId('home-hub.customizing.done'); });
        await flushHookEffects({ cycles: 2 });
        expect(screen.findByTestId('home-hub.customizing')).toBeNull();
        expect(screen.findByTestId('home-hub.customize')).not.toBeNull();
    });

    it('brings the Customize bar, which stands under the hero, to the top of the page once per opening', async () => {
        settings.measureAtmosphere = true;
        settings.viewport = { width: 390, height: 844 };
        settings.belowHeroTop = 760;
        settings.customizeBarTop = 900;
        settings.layout = { order: [HOME_HUB_COMPOSER_SECTION_ID], hidden: [] };
        const screen = await renderHome();
        try {
            await vi.waitFor(() => expect(screen.findByTestId('home-hero')).not.toBeNull());
            await act(async () => { screen.pressByTestId('home-hub.customize'); });
            await vi.waitFor(() => expect(screen.findByTestId('home-hub.customizing')).not.toBeNull());
            const layout = async () => act(async () => screen.findByTestId('home-hub.customizing-place')!.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 358, height: 90 } } }));
            await layout();
            expect(settings.scrolls.map(to => to.y)).toEqual([884]);
            // A later layout of the bar (its width, a longer language) never pulls the person back to it.
            await layout();
            expect(settings.scrolls).toHaveLength(1);
        } finally { await screen.unmount(); }
    });

    it('keeps the Home section structure stable while usage arrives and goes away', async () => {
        settings.layout = { order: ['start', 'attention', 'setup', 'automations'], hidden: [] };
        const screen = await renderHome();
        await vi.waitFor(() => expect(shownSections(screen.getTextContent())).toEqual(['start', 'attention', 'setup', 'automations']));

        await setUsage([{ key: 'claude' }]);
        await setUsage([]);

        // Usage arriving changes the Usage section's content, never the page's structure.
        expect(shownSections(screen.getTextContent())).toEqual(['start', 'attention', 'setup', 'automations']);
    });
});

describe('HomeHub plugin widgets', () => {
    it('shows Capacity through the canonical widget frame only for a missing layout, without writing it on mount', async () => {
        const screen = await renderHome(artifact.request, 'missing');
        const limits = screen.findByTestId('home-hub.section.default:builtin:usage_capacity');
        expect(limits).toBeTruthy();
        // Home's cards say their name and their figure, without a line under the name.
        expect(holdsText(limits!, 'usage.board.plans.capacityCaption')).toBe(false);
        expect(holdsText(limits!, 'widgetAdd.inputLabels.bestAvailableCost')).toBe(false);
        expect(screen.findByTestId('home-hub.section.usage')).toBeNull();
        expect(artifact.writes).toEqual([]);
    });

    it('keeps a present-empty layout empty rather than adding the missing-Home Capacity preset', async () => {
        const screen = await renderHome();
        expect(screen.findByTestId('home-hub.section.default:builtin:usage_capacity')).toBeNull();
        expect(artifact.writes).toEqual([]);
    });
    const LATEST = 'default:acme.review/latest';
    const CHECKS = 'default:acme.ci/checks';

    function installWidgets() {
        widgets.projection = widgetProjectionOf([
            { pluginId: 'acme.review', localId: 'latest', title: 'Latest reviews', target: 'app', homeDefault: 'shown' },
            { pluginId: 'acme.ci', localId: 'checks', title: 'Checks', target: 'app', homeDefault: 'shown' },
            { pluginId: 'acme.ci', localId: 'runs', title: 'Recent runs', target: 'app' },
            // Session types are available on Home but need an explicitly configured instance.
            { pluginId: 'acme.ci', localId: 'session-log', title: 'Session log', target: 'session' },
        ], {
            'acme.review': widgetInstalledPackage('acme.review', 'Review Assistant'),
            'acme.ci': widgetInstalledPackage('acme.ci', 'CI'),
        });
    }

    it.each(['widget', 'group'] as const)('keeps a hidden %s in Sections, suspends its data subscription, and restores the same copy', async kind => {
        widgets.projection = widgetProjectionOf([{ pluginId: 'acme.ci', localId: 'checks', title: 'Checks', target: 'app' }],
            { 'acme.ci': widgetInstalledPackage('acme.ci', 'CI') });
        const instance: WidgetInstanceV1 = { v: 1, id: 'checks-copy', definition: { kind: 'installed', surface: { pluginId: 'acme.ci', localId: 'checks' } }, bindings: {} };
        const child = { kind: 'widget' as const, instance, size: 'small' as const };
        const sectionId = kind === 'widget' ? instance.id : 'checks-group';
        const items: HomeHubLayoutValue['items'] = kind === 'widget' ? [child] : [{ kind: 'group', id: sectionId, title: 'Checks group',
            width: 'full', frameStyle: 'card', dividers: 'hairline', children: [child] }];
        settings.layout = { order: ['start', 'attention', 'reviews', 'setup', sectionId, 'automations'], hidden: [], items };
        const screen = await renderHome(async (input, init) => {
            // Exercise the explicit Remove under the existing persisted UI waiver.
            // This single-layout HTTP boundary does not host approval Artifacts.
            if (new URL(String(input)).pathname === '/v2/account/settings') return Response.json({
                content: { t: 'plain', v: { actionsSettingsV1: { v: 1,
                    approvalWaivedSurfaces: { 'widgets.item.remove': ['ui'] } } } }, version: 1,
            });
            return artifact.request(input, init);
        });
        await lay(screen, { [instance.id]: 300 });
        await vi.waitFor(() => expect(widgets.bodyMounts.checks).toBe(1));
        await openSections(screen);
        const before = structuredClone(artifact.layout());
        const toggle = () => screen.findByTestId(`home-layout.${sectionId}.shown`);
        expect(toggle()).not.toBeNull();
        await act(async () => toggle()!.props.onValueChange(false));
        await vi.waitFor(() => expect(artifact.layout().hidden).toContain(sectionId));
        expect(artifact.layout().items).toEqual(before.items);
        expect(artifact.layout().order).toEqual(before.order);
        expect(toggle()!.props.value).toBe(false);
        expect(screen.findByTestId(`home-hub.section.${instance.id}`)).toBeNull();
        expect(widgets.bodyMounts.checks).toBe(0);
        expect(widgets.dataListeners.size).toBe(0);
        await act(async () => screen.pressByTestId('home-hub.customizing.add'));
        await flushHookEffects({ cycles: 3 });
        const add = screen.root.findAllByType(WidgetAddSurface).find(node => node.props.open === true)!;
        const entry = add.props.sections.flatMap((section: WidgetAddSection) => section.entries)
            .find((candidate: { title: string }) => candidate.title === 'Checks')!;
        // Off in Sections means it does not contribute to "N on Home" or "On Home" in Add.
        expect(entry.added).toBe(false);
        expect(entry.count).toBeUndefined();
        await act(async () => add.props.onRequestClose());
        await act(async () => toggle()!.props.onValueChange(true));
        await vi.waitFor(() => expect(artifact.layout().hidden).not.toContain(sectionId));
        await lay(screen, { [instance.id]: 300 });
        await vi.waitFor(() => expect(widgets.bodyMounts.checks).toBe(1));
        expect(toggle()!.props.value).toBe(true);
        expect(artifact.layout()).toEqual(before);
        if (kind === 'widget') {
            const menu = screen.findAllByType(ItemRowActions).find(node => node.props.overflowTriggerTestID === `home-hub.${instance.id}.menuTrigger`)!;
            await act(async () => openEntries(menu).find((action: { id: string }) => action.id === 'hide').onPress());
            await vi.waitFor(() => expect(artifact.layout().items).toEqual([]));
            expect(artifact.layout().hidden).not.toContain(instance.id);
        }
    });

    it('lets the widget frame alone decide the ⋯: a card shows it at rest on a hover pointer, a plain widget rests it unseen', async () => {
        widgets.projection = widgetProjectionOf([{ pluginId: 'acme.ci', localId: 'checks', title: 'Checks', target: 'app' }],
            { 'acme.ci': widgetInstalledPackage('acme.ci', 'CI') });
        const copy = (id: string): WidgetInstanceV1 => ({ v: 1, id, definition: { kind: 'installed', surface: { pluginId: 'acme.ci', localId: 'checks' } }, bindings: {} });
        const card = copy('card-copy'); const plain = copy('plain-copy'); const inGroup = copy('group-copy');
        settings.layout = { order: ['start', 'attention', 'setup', card.id, plain.id, 'checks-group'], hidden: [], items: [
            { kind: 'widget', instance: card, frameStyle: 'card' },
            { kind: 'widget', instance: plain, frameStyle: 'plain' },
            { kind: 'group', id: 'checks-group', title: 'Checks group', width: 'full', frameStyle: 'card', dividers: 'hairline',
                children: [{ kind: 'widget', instance: inGroup, size: 'small' }] }] };
        const screen = await renderHome();
        await lay(screen, { [card.id]: 300, [plain.id]: 520, [inGroup.id]: 740 });
        // Hidden means some ancestor of the trigger draws it transparent at rest.
        const hiddenAtRest = (triggerTestID: string) => {
            const menu = screen.findAllByType(ItemRowActions).find(node => node.props.overflowTriggerTestID === triggerTestID);
            expect(menu, triggerTestID).toBeDefined();
            for (let node = menu!.parent; node; node = node.parent) {
                const style = StyleSheet.flatten(node.props?.style as never) as { opacity?: number } | undefined;
                if (style?.opacity === 0) return true;
            }
            return false;
        };
        expect(hiddenAtRest(`home-hub.${card.id}.menuTrigger`)).toBe(false);
        expect(hiddenAtRest('home-hub.section.checks-group.menu.trigger')).toBe(false);
        expect(hiddenAtRest(`home-hub.${plain.id}.menuTrigger`)).toBe(true);
    });

    it("takes a chart's exact values into the card's ⋯, so no line of them stands in the card's own height", async () => {
        widgets.projection = widgetProjectionOf([{ pluginId: 'acme.ci', localId: 'chart', title: 'Chart', target: 'app' }],
            { 'acme.ci': widgetInstalledPackage('acme.ci', 'CI') });
        const chart: WidgetInstanceV1 = { v: 1, id: 'chart-copy', definition: { kind: 'installed', surface: { pluginId: 'acme.ci', localId: 'chart' } }, bindings: {} };
        settings.layout = { order: ['start', 'attention', 'setup', chart.id], hidden: [], items: [{ kind: 'widget', instance: chart, frameStyle: 'card' }] };
        const screen = await renderHome();
        await lay(screen, { [chart.id]: 300 });
        const entry = () => {
            const menu = screen.findAllByType(ItemRowActions).find(node => node.props.overflowTriggerTestID === `home-hub.${chart.id}.menuTrigger`)!;
            return openEntries(menu).find((action: { title: string }) => action.title.startsWith('Show '));
        };
        await vi.waitFor(() => expect(entry()?.title).toBe('Show all'), { timeout: 5_000 });
        expect(screen.findAllHostsByTestId('chart-values-toggle')).toHaveLength(0);
        await act(async () => entry().onPress());
        expect(screen.getTextContent()).toContain('exact values');
        expect(entry().title).toBe('Show less');
    });

    it('keeps the plugin source when the named Home group only supplies an alias', async () => {
        widgets.projection = widgetProjectionOf([
            { pluginId: 'acme.ci', localId: 'checks', title: 'Checks', target: 'app',
                inputs: { fields: [{ path: 'repository', title: 'Repository', widget: 'text' }] } },
        ], { 'acme.ci': widgetInstalledPackage('acme.ci', 'CI') });
        const copy: WidgetInstanceV1 = { v: 1, id: 'alias-child',
            definition: { kind: 'installed', surface: { pluginId: 'acme.ci', localId: 'checks' } },
            bindings: { repository: { kind: 'context', slot: 'repository' } } };
        settings.layout = { order: ['alias-group'], hidden: [], items: [{
            kind: 'group', id: 'alias-group', title: 'Checks group', width: 'full', frameStyle: 'card', dividers: 'hairline',
            context: { repository: { kind: 'context', slot: 'pageRepository' } },
            children: [{ kind: 'widget', instance: copy, size: 'small' }],
        }] };
        const screen = await renderHome();
        await lay(screen, { [copy.id]: 300 });
        expect(screen.findByTestId('home-hub.section.alias-child.frame.source')?.props.children).toBe('CI');
    });

    it('draws a group as one frame around its widgets; a grouped widget offers group entries, never its own frame', async () => {
        widgets.projection = widgetProjectionOf([
            { pluginId: 'acme.ci', localId: 'checks', title: 'Checks', target: 'app' },
        ], { 'acme.ci': widgetInstalledPackage('acme.ci', 'CI') });
        const first: WidgetInstanceV1 = { v: 1, id: 'checks-first', definition: { kind: 'installed', surface: { pluginId: 'acme.ci', localId: 'checks' } }, bindings: {} };
        const second = { ...first, id: 'checks-second' };
        // The Account layout as stored: one titled Card · Lines group holding both copies.
        settings.layout = { order: ['start', 'attention', 'setup', 'happier'], hidden: [], items: [{ kind: 'group', id: 'happier', title: 'happier',
            width: 'full', frameStyle: 'card', dividers: 'hairline', children: [
                { kind: 'widget', instance: first, size: 'small' }, { kind: 'widget', instance: second, size: 'small' }] }] } as unknown as Layout;
        const screen = await renderHome();
        await lay(screen, { [first.id]: 300, [second.id]: 300 });

        // Both widgets are drawn inside the group's one frame, under its title.
        const group = screen.findByTestId('home-hub.section.happier.group')!;
        expect(group.findAll(node => node.props.testID === `home-hub.section.${first.id}`).length).toBeGreaterThan(0);
        expect(group.findAll(node => node.props.testID === `home-hub.section.${second.id}`).length).toBeGreaterThan(0);
        expect(screen.getTextContent()).toContain('happier');

        const childMenu = screen.findAllByType(ItemRowActions).find(node => node.props.overflowTriggerTestID === `home-hub.${first.id}.menuTrigger`)!;
        const ids = openEntries(childMenu).map((action: { id: string }) => action.id);
        expect(ids).toEqual(expect.arrayContaining(['removeFromGroup', 'ungroup']));
        expect(ids).not.toContain('frameStyle');

        // Remove from group: the widget goes back on its own card beside the group; the group keeps the other.
        await act(async () => { openEntries(childMenu).find((action: { id: string }) => action.id === 'removeFromGroup').onPress(); });
        await vi.waitFor(() => {
            const items = (artifact.layout() as unknown as { items: Array<{ kind: string; id?: string; instance?: { id: string }; children?: unknown[] }> }).items;
            expect(items.find(item => item.kind === 'group')?.children).toHaveLength(1);
            expect(items.some(item => item.kind === 'widget' && item.instance?.id === first.id)).toBe(true);
        });
    });

    it('lifts a whole group by its grip, and reorders widgets inside a group on the line between them', async () => {
        widgets.projection = widgetProjectionOf([
            { pluginId: 'acme.ci', localId: 'checks', title: 'Checks', target: 'app' },
        ], { 'acme.ci': widgetInstalledPackage('acme.ci', 'CI') });
        const copy = (id: string): WidgetInstanceV1 => ({ v: 1, id, definition: { kind: 'installed', surface: { pluginId: 'acme.ci', localId: 'checks' } }, bindings: {} });
        const lone = copy('lone'); const first = copy('grouped-first'); const second = copy('grouped-second');
        settings.layout = { order: ['start', 'attention', 'setup', lone.id, 'happier'], hidden: [], items: [{ kind: 'widget', instance: lone },
            { kind: 'group', id: 'happier', title: 'happier', width: 'full', frameStyle: 'card', dividers: 'hairline', children: [
                { kind: 'widget', instance: first, size: 'small' }, { kind: 'widget', instance: second, size: 'small' }] }] };
        const screen = await renderHome();
        await lay(screen, { [lone.id]: 300, [first.id]: 500, [second.id]: 500 });
        // On a hover pointer the cards carry no grips until Home is being customized.
        await act(async () => { screen.pressByTestId('home-hub.customize'); });
        await flushHookEffects({ cycles: 2 });
        const dragOf = (testID: string) => screen.root.findAllByType(SessionSurfaceEntityDragHandle).find(handle => handle.props.testID === testID)!.props.drag;
        const destination = (drag: ReturnType<typeof dragOf>, match: Readonly<Record<string, unknown>>) => drag.runtime.getDestinations(drag.sourceId)
            .find(entry => entry.destination !== null && typeof entry.destination === 'object'
                && Object.entries(match).every(([key, value]) => (entry.destination as Record<string, unknown>)[key] === value));
        const carryTo = async (drag: ReturnType<typeof dragOf>, match: Readonly<Record<string, unknown>>) => {
            let carry: ReturnType<typeof drag.runtime.begin> = null;
            await act(async () => { carry = drag.runtime.begin(drag.sourceId, 'keyboard'); });
            let target: ReturnType<typeof destination>;
            await vi.waitFor(async () => {
                await flushHookEffects();
                target = destination(drag, match);
                expect(target?.admission.status).toBe('allowed');
            });
            await act(async () => { carry!.choose(target!.targetId, target!.destination); expect((await carry!.release())?.status).toBe('applied'); });
            await flushHookEffects({ cycles: 4 });
        };
        // The whole group lifts by its grip and lands before the lone widget.
        await carryTo(dragOf('home-hub.section.happier.move'), { anchorId: lone.id, placement: 'before' });
        await vi.waitFor(() => expect(artifact.layout().order.slice(0, 5)).toEqual(['start', 'attention', 'setup', 'happier', lone.id]));

        // Inside the group, the line between its widgets reorders them there.
        await carryTo(dragOf(`home-hub.section.${second.id}.move`), { anchorId: first.id, placement: 'before', groupId: 'happier' });
        await vi.waitFor(() => {
            const group = storedItems().find(item => item.kind === 'group');
            expect(group?.kind === 'group' ? group.children.map(child => child.instance.id) : []).toEqual([second.id, first.id]);
        });

        // Extracting a child above its group must keep Home's preceding sections in place.
        await carryTo(dragOf(`home-hub.section.${second.id}.move`), { anchorId: 'happier', placement: 'before' });
        await vi.waitFor(() => expect(artifact.layout().order.slice(0, 6)).toEqual(['start', 'attention', 'setup', second.id, 'happier', lone.id]));
        expect(storedItems().find(item => item.kind === 'group')).toMatchObject({ children: [{ instance: first }] });
    });

    it.each([false, true])('extracts c1ea from 53ab immediately above 0389 (retained order slots: %s)', async retainedSlots => {
        widgets.projection = widgetProjectionOf([
            { pluginId: 'acme.ci', localId: 'checks', title: 'Checks', target: 'app' },
        ], { 'acme.ci': widgetInstalledPackage('acme.ci', 'CI') });
        const copy = (id: string): WidgetInstanceV1 => ({ v: 1, id, definition: { kind: 'installed', surface: { pluginId: 'acme.ci', localId: 'checks' } }, bindings: {} });
        // Resume 13's live stored order retains five unresolved ids before the groups.
        const unresolved = retainedSlots ? ['55249652', '95e264e9', '9bc23fb9', 'b3785069', 'b5c03de6'] : [];
        const preceding = ['start', 'attention', 'daily', 'setup', 'triage', 'automations'];
        settings.layout = { order: [...preceding, ...unresolved, '53ab', '0389'], hidden: [], items: [
            ...placed(copy('daily'), copy('triage')),
            { kind: 'group', id: '53ab', width: 'full', frameStyle: 'card', dividers: 'hairline', children: [
                { kind: 'widget', instance: copy('c1ea'), size: 'small' }, { kind: 'widget', instance: copy('fb086'), size: 'small' }] },
            { kind: 'group', id: '0389', width: 'full', frameStyle: 'card', dividers: 'hairline', children: [
                { kind: 'widget', instance: copy('session'), size: 'small' }] },
        ] };
        const screen = await renderHome();
        await lay(screen, { daily: 250, triage: 350, c1ea: 450, fb086: 450, session: 650 });
        // On a hover pointer the cards carry no grips until Home is being customized.
        await act(async () => { screen.pressByTestId('home-hub.customize'); });
        await flushHookEffects({ cycles: 2 });
        const drag = screen.root.findAllByType(SessionSurfaceEntityDragHandle)
            .find(handle => handle.props.testID === 'home-hub.section.c1ea.move')!.props.drag;
        let carry: ReturnType<typeof drag.runtime.begin> = null;
        await act(async () => { carry = drag.runtime.begin(drag.sourceId, 'keyboard'); });
        let destination: ReturnType<typeof drag.runtime.getDestinations>[number] | undefined;
        await vi.waitFor(async () => {
            await flushHookEffects();
            destination = drag.runtime.getDestinations(drag.sourceId).find(entry => {
                const value = entry.destination;
                return value !== null && typeof value === 'object' && !Array.isArray(value)
                    && 'anchorId' in value && 'placement' in value
                    && value.anchorId === '0389' && value.placement === 'before';
            });
            expect(destination?.admission.status).toBe('allowed');
        });
        expect(destination?.admission).toMatchObject({ status: 'allowed', effect: { preview: { glyph: 'above' } } });
        await act(async () => {
            carry!.choose(destination!.targetId, destination!.destination);
            expect((await carry!.release())?.status).toBe('applied');
        });
        // The written order keeps every placed slot, so Reviews' trailing slot (it follows the cards) closes it.
        await vi.waitFor(() => expect(artifact.layout().order).toEqual([...preceding, ...unresolved, '53ab', 'c1ea', '0389', 'reviews']));
        expect(storedItems().find(item => item.kind === 'group' && item.id === '53ab')).toMatchObject({ children: [{ instance: copy('fb086') }] });
    });

    it('customizes Home on the page: each group bar names, sizes and opens it, and one new-row target ends the page', async () => {
        widgets.projection = widgetProjectionOf([
            { pluginId: 'acme.ci', localId: 'checks', title: 'Checks', target: 'app' },
        ], { 'acme.ci': widgetInstalledPackage('acme.ci', 'CI') });
        const copy = (id: string): WidgetInstanceV1 => ({ v: 1, id, definition: { kind: 'installed', surface: { pluginId: 'acme.ci', localId: 'checks' } }, bindings: {} });
        const lone = copy('lone'); const first = copy('grouped-first'); const second = copy('grouped-second');
        settings.layout = { order: ['start', 'attention', 'setup', 'g', lone.id], hidden: [], items: [
            { kind: 'group', id: 'g', width: 'full', frameStyle: 'card', dividers: 'hairline', children: [
                { kind: 'widget', instance: first, size: 'small' }, { kind: 'widget', instance: second, size: 'small' }] },
            { kind: 'widget', instance: lone }] };
        const screen = await renderHome();
        await lay(screen, { [lone.id]: 500, [first.id]: 300, [second.id]: 300 });
        const group = () => storedItems().find(item => item.kind === 'group');
        // View mode: no bar, no new-row target.
        expect(screen.findByTestId('home-hub.customizing')).toBeNull();
        expect(screen.findByTestId('home-hub.section.g.bar')).toBeNull();
        expect(screen.findByTestId('home-hub.new-row')).toBeNull();

        await act(async () => { screen.pressByTestId('home-hub.customize'); });
        await flushHookEffects({ cycles: 2 });
        // Customize is the page's own state: nothing opens over the groups it edits, and its bar's Done is the one way
        // back, so the header's Customize steps aside (U7b D-9).
        expect(screen.findByTestId('home-hub.customizing')).not.toBeNull();
        expect(screen.findByTestId('home-hub.customize')).toBeNull();
        expect(screen.findByTestId('home-hub.customize.popover')).toBeNull();
        expect(screen.findAllByType('BaseModal')).toHaveLength(0);

        // The name is a field on the bar: an untitled group shows the name Sections gives it (its widgets'
        // names), and typing there sets a real one through the Home layout.
        expect(screen.findByTestId('home-hub.section.g.bar.name')!.props.value).toBe('Checks · Checks');
        await act(async () => { screen.findByTestId('home-hub.section.g.bar.name')!.props.onChangeText('Release checks'); });
        await act(async () => { screen.findByTestId('home-hub.section.g.bar.name')!.props.onSubmitEditing(); });
        await vi.waitFor(() => expect(group()).toMatchObject({ title: 'Release checks' }));
        await flushHookEffects({ cycles: 2 });
        // Still one name on screen: the field, never a second header above it.
        expect(screen.findByTestId('home-hub.section.g.bar.name')!.props.value).toBe('Release checks');
        expect(screen.findByTestId('home-hub.section.g.frame.title')).toBeNull();

        // Half | Full sits on the bar.
        const width = screen.root.findAll(node => node.props.testIDPrefix === 'home-hub.section.g.bar.width')[0]!;
        await act(async () => { width.props.onSelectTab('half'); });
        await vi.waitFor(() => expect(group()).toMatchObject({ width: 'half' }));

        // The bar's ⋯ is the one group menu, without a second Rename beside the field.
        const menu = screen.findAllByType(ItemRowActions).find(node => node.props.overflowTriggerTestID === 'home-hub.section.g.bar.menu.trigger')!;
        const ids = openEntries(menu).map((action: { id: string }) => action.id);
        expect(ids).toEqual(expect.arrayContaining(['saveGroup', 'ungroup']));
        expect(ids).not.toContain('rename');

        // The page ends with the one new-row target: a grouped widget dropped there leaves its group for the end of Home.
        expect(screen.findByTestId('home-hub.new-row')).not.toBeNull();
        // Drawn as the dashed slot the lab draws (it takes its words' height); the room to aim at is the drag owner's, never drawn.
        expect(flattenTestStyle(screen.findByTestId('home-hub.new-row')!.props.style).minHeight).toBeUndefined();
        const drag = screen.root.findAllByType(SessionSurfaceEntityDragHandle).find(handle => handle.props.testID === `home-hub.section.${first.id}.move`)!.props.drag;
        const newRow = screen.root.findAllByType(SessionSurfaceEntityTargetFeedback).find(node => node.props.testID === 'home-hub.new-row.drop')!.props.drag;
        let carry: ReturnType<typeof drag.runtime.begin> = null;
        await act(async () => { carry = drag.runtime.begin(drag.sourceId, 'keyboard'); });
        let destination: ReturnType<typeof drag.runtime.getDestinations>[number] | undefined;
        await vi.waitFor(async () => {
            await flushHookEffects();
            destination = drag.runtime.getDestinations(drag.sourceId).find(entry => entry.targetId === newRow.targetId);
            expect(destination?.admission.status).toBe('allowed');
        });
        await act(async () => { carry!.choose(destination!.targetId, destination!.destination); expect((await carry!.release())?.status).toBe('applied'); });
        await vi.waitFor(() => expect(artifact.layout().order.at(-1)).toBe(first.id));
        expect(artifact.layout().order.indexOf('g')).toBeLessThan(artifact.layout().order.indexOf(lone.id));
        expect(group()).toMatchObject({ children: [{ instance: second }] });

        // Done leaves Customize; the group shows its name as its header again.
        await act(async () => { screen.pressByTestId('home-hub.customizing.done'); });
        await flushHookEffects({ cycles: 2 });
        expect(screen.findByTestId('home-hub.customizing')).toBeNull();
        expect(screen.findByTestId('home-hub.customize')).not.toBeNull();
        expect(screen.findByTestId('home-hub.section.g.bar')).toBeNull();
        expect(screen.getTextContent()).toContain('Release checks');
    });

    it.each(['installed', 'builtin'] as const)('lands a top-level %s widget carried to the new-row target at the end of Home', async kind => {
        widgets.projection = widgetProjectionOf([
            { pluginId: 'acme.ci', localId: 'checks', title: 'Checks', target: 'app' },
        ], { 'acme.ci': widgetInstalledPackage('acme.ci', 'CI') });
        const copy = (id: string): WidgetInstanceV1 => ({ v: 1, id, definition: { kind: 'installed', surface: { pluginId: 'acme.ci', localId: 'checks' } }, bindings: {} });
        const first: WidgetInstanceV1 = kind === 'builtin' ? { v: 1, id: 'first', definition: { kind: 'builtin', id: 'your_home' }, bindings: {} } : copy('first');
        const second = copy('second'); const third = copy('third');
        settings.layout = { order: ['start', 'attention', 'setup', first.id, second.id, third.id], hidden: [], items: placed(first, second, third) };
        const screen = await renderHome();
        await lay(screen, { [first.id]: 300, [second.id]: 300, [third.id]: 300 });
        await act(async () => { screen.pressByTestId('home-hub.customize'); });
        await flushHookEffects({ cycles: 2 });
        const drag = screen.root.findAllByType(SessionSurfaceEntityDragHandle).find(handle => handle.props.testID === `home-hub.section.${first.id}.move`)!.props.drag;
        const newRow = screen.root.findAllByType(SessionSurfaceEntityTargetFeedback).find(node => node.props.testID === 'home-hub.new-row.drop')!.props.drag;
        let carry: ReturnType<typeof drag.runtime.begin> = null;
        await act(async () => { carry = drag.runtime.begin(drag.sourceId, 'keyboard'); });
        let destination: ReturnType<typeof drag.runtime.getDestinations>[number] | undefined;
        await vi.waitFor(async () => {
            await flushHookEffects();
            destination = drag.runtime.getDestinations(drag.sourceId).find(entry => entry.targetId === newRow.targetId);
            expect(destination?.admission.status).toBe('allowed');
        });
        await act(async () => { carry!.choose(destination!.targetId, destination!.destination); expect((await carry!.release())?.status).toBe('applied'); });
        await vi.waitFor(() => expect(artifact.layout().order.at(-1)).toBe(first.id));
        expect(artifact.layout().order.filter(id => [first.id, second.id, third.id].includes(id))).toEqual([second.id, third.id, first.id]);
    });

    it('keeps existing Widget picker rows still when the saved-group inventory settles empty', async () => {
        await import('./header/HomeCustomizeBar');
        const fragments = createDeferred<void>();
        let fragmentReads = 0;
        const counts = createCommittedFiberRenderCounter();
        let readRoot: ReturnType<typeof readTestRendererRoot> | undefined;
        function Measure({ children }: React.PropsWithChildren) {
            return <React.Profiler id="home-picker" onRender={() => { if (readRoot) counts.onCommitRoot(readRoot()); }}>
                {children}
            </React.Profiler>;
        }
        const screen = await renderHome(async (input, init) => {
            const url = new URL(String(input));
            if (url.pathname === '/v1/artifacts' && url.searchParams.get('kind') === 'widget_layout_fragment') {
                fragmentReads += 1;
                await fragments.promise;
            }
            return createEmptyAccountBootstrapHttpResponse(url.pathname, init) ?? artifact.request(input, init);
        }, 'stored', Measure);
        readRoot = readTestRendererRoot(screen.tree.root);
        try {
            await act(async () => { screen.pressByTestId('home-hub.customize'); });
            await vi.waitFor(() => expect(screen.findByTestId('home-hub.customizing.add')).not.toBeNull());
            counts.start();
            await screen.pressByTestIdAsync('home-hub.customizing.add');
            await vi.waitFor(() => {
                expect(fragmentReads).toBe(1);
                expect(screen.findByTestId('home-hub.add.pending.yours')).not.toBeNull();
            });
            counts.stop();
            const mountedRows = counts.read().mounts.get('WidgetAddRow') ?? 0;
            expect(mountedRows).toBeGreaterThan(1);

            counts.start();
            await act(async () => { fragments.resolve(); await flushHookEffects({ cycles: 4 }); });
            await vi.waitFor(() => expect(screen.findByTestId('home-hub.add.pending.yours')).toBeNull());
            counts.stop();
            const update = counts.read();
            const pickerRowRenders = update.renders.get('WidgetAddRow') ?? 0;
            console.info('Widget picker empty saved-group inventory cost', {
                fragmentReads, mountedRows, commits: update.commits, pickerRowRenders,
            });
            expect(update.commits).toBeGreaterThan(0);
            expect(pickerRowRenders).toBe(0);
        } finally {
            fragments.resolve();
            await screen.unmount();
        }
    });

    it('offers saved groups at the top level and adds only widgets that fit a Home group slot', async () => {
        widgets.projection = widgetProjectionOf([
            { pluginId: 'acme.ci', localId: 'checks', title: 'Checks', target: 'app',
                sizeDeclaration: { sizes: ['small', 'wide'], defaultSize: 'wide' } },
            { pluginId: 'acme.ci', localId: 'report', title: 'Wide report', target: 'app',
                sizeDeclaration: { sizes: ['wide'], defaultSize: 'wide' } },
        ], { 'acme.ci': widgetInstalledPackage('acme.ci', 'CI') });
        const only: WidgetInstanceV1 = { v: 1, id: 'grouped-only', definition: { kind: 'installed', surface: { pluginId: 'acme.ci', localId: 'checks' } }, bindings: {} };
        settings.layout = { order: ['start', 'attention', 'setup', 'happier'], hidden: [], items: [{ kind: 'group', id: 'happier', width: 'half',
            frameStyle: 'card', dividers: 'hairline', children: [{ kind: 'widget', instance: only, size: 'small' }] }] };
        const { buildWidgetLayoutFragmentArtifactHeaderV1, WidgetLayoutFragmentV1Schema } = await import('@happier-dev/protocol/widgets');
        const { createArtifactStoreBoundary, createPlainArtifactHttpFixture } = await import('@/dev/testkit/harness/artifactStoreBoundary');
        const fragment = WidgetLayoutFragmentV1Schema.parse({ v: 1, id: 'saved-checks', name: 'Saved checks',
            inputs: { fields: [] }, inputSchema: { type: 'object' }, provenance: { source: { kind: 'authored' } },
            group: { width: 'full', children: [{ kind: 'widget', instance: { v: 1, definition: only.definition, bindings: {} } }] },
        });
        const inventory = createArtifactStoreBoundary({ ownerAccountId: () => 'account-home', encryptionMode: 'plain' });
        inventory.replaceStoredRow(createPlainArtifactHttpFixture({ id: fragment.id, title: fragment.name,
            isDecrypted: true, headerVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
            rawHeader: buildWidgetLayoutFragmentArtifactHeaderV1(fragment), body: JSON.stringify(fragment) }, 'account-home'));
        const screen = await renderHome(async (input, init) => {
            const url = new URL(String(input));
            if (url.pathname === '/v1/artifacts' && url.searchParams.get('kind') === 'widget_layout_fragment') {
                const response = await inventory.handle(`${url.pathname}${url.search}`, init);
                if (response) return response;
            }
            return artifact.request(input, init);
        });
        await lay(screen, { [only.id]: 300 });
        expect(screen.findAllByType(HomeWidgetAddPopover)).toHaveLength(0);
        // While customizing, the lone widget keeps its half beside an empty slot.
        await act(async () => { screen.pressByTestId('home-hub.customize'); });
        await flushHookEffects({ cycles: 2 });
        expect(screen.findAllByType(HomeWidgetAddPopover)).toHaveLength(0);

        const openedPicker = () => screen.root.findAllByType(WidgetAddSurface).find(node => node.props.open === true);
        const pickerEntries = (picker: ReturnType<typeof openedPicker>) => picker?.props.sections
            .flatMap((section: WidgetAddSection) => section.entries);
        const savedGroup = (picker: ReturnType<typeof openedPicker>) => picker?.props.sections
            .flatMap((section: WidgetAddSection) => section.entries).find((row: { title: string }) => row.title === fragment.name);
        await vi.waitFor(() => expect(screen.findByTestId('home-hub.customizing.add')).not.toBeNull());
        await screen.pressByTestIdAsync('home-hub.customizing.add');
        await vi.waitFor(() => expect(savedGroup(openedPicker())).toBeDefined());
        expect(pickerEntries(openedPicker())).toEqual(expect.arrayContaining([expect.objectContaining({ title: 'Wide report' })]));
        await act(async () => { openedPicker()!.props.onRequestClose(); });
        expect(screen.findAllByType(HomeWidgetAddPopover)).toHaveLength(0);

        await screen.pressByTestIdAsync('home-hub.section.happier.slot.add');
        await vi.waitFor(() => expect(openedPicker()).toBeDefined());
        await vi.waitFor(() => expect(openedPicker()?.props.pendingSections).toEqual([]));
        const surface = openedPicker()!;
        expect(savedGroup(surface)).toBeUndefined();
        const entries: WidgetAddSection['entries'] = pickerEntries(surface) ?? [];
        const entry = entries.find(candidate => candidate.title === 'Checks')!;
        const setup = entry.setup!();
        expect.soft(entries.find(candidate => candidate.title === 'Wide report')).toBeUndefined();
        expect.soft(setup.initial).toMatchObject({ size: 'small' });
        expect.soft(setup.sizeChoices?.sizes).toEqual(['small']);
        await act(async () => { await expect(setup.submit(setup.initial)).resolves.toMatchObject({ ok: true }); });
        await vi.waitFor(() => {
            const group = storedItems().find(item => item.kind === 'group');
            expect(group).toMatchObject({ kind: 'group', children: [expect.anything(), { kind: 'widget', size: 'small' }] });
        });
    });

    it('updates the Machines picker row without redrawing the existing sibling rows after placement', async () => {
        const { createCommittedFiberRenderCounter, readTestRendererRoot } = await import('@/dev/testkit/performance/committedFiberCounts');
        await import('./header/HomeCustomizeBar');
        settings.viewport = { width: 1440, height: 900 };
        settings.popoverWidth = 960;
        const machinesRow = 'home-hub.add.entry.plugin-builtin:machine_fleet';
        let machinesRenders = 0;
        let siblingRenders = 0;
        const counts = createCommittedFiberRenderCounter((name, props) => {
            if (name !== 'WidgetAddRow' || typeof props.testID !== 'string') return;
            if (props.testID === machinesRow) machinesRenders += 1;
            else siblingRenders += 1;
        });
        let readRoot: ReturnType<typeof readTestRendererRoot> | undefined;
        function Measure({ children }: React.PropsWithChildren) {
            return <React.Profiler id="home-picker-placement" onRender={() => { if (readRoot) counts.onCommitRoot(readRoot()); }}>
                {children}
            </React.Profiler>;
        }
        const screen = await renderHome(async (input, init) =>
            createEmptyAccountBootstrapHttpResponse(new URL(String(input)).pathname, init) ?? artifact.request(input, init), 'stored', Measure);
        readRoot = readTestRendererRoot(screen.tree.root);
        try {
            await act(async () => { screen.pressByTestId('home-hub.customize'); });
            await vi.waitFor(() => expect(screen.findByTestId('home-hub.customizing.add')).not.toBeNull());
            counts.start();
            await screen.pressByTestIdAsync('home-hub.customizing.add');
            await vi.waitFor(() => {
                expect(screen.findByTestId(machinesRow)).not.toBeNull();
                expect(screen.findByTestId('home-hub.add.pending.yours')).toBeNull();
            });
            counts.stop();
            const mountedRows = counts.read().mounts.get('WidgetAddRow') ?? 0;
            expect(mountedRows).toBeGreaterThan(1);
            await screen.pressByTestIdAsync(machinesRow);
            await screen.pressByTestIdAsync('home-hub.add.detail.size.small');
            expect(screen.findByTestId(machinesRow)).not.toBeNull();
            expect(screen.findByTestId(`${machinesRow}.added`)).toBeNull();
            machinesRenders = 0;
            siblingRenders = 0;
            counts.start();
            await screen.pressByTestIdAsync('home-hub.add.detail.submit');
            await vi.waitFor(() => {
                expect(screen.findByTestId(`${machinesRow}.added`)).not.toBeNull();
                expect(storedItems()).toContainEqual(expect.objectContaining({ kind: 'widget', size: 'small',
                    instance: expect.objectContaining({ definition: { kind: 'builtin', id: 'machine_fleet' } }),
                }));
            });
            counts.stop();
            const { commits, mounts } = counts.read();
            console.info('Widget picker Machines placement cost', { mountedRows, commits, machinesRenders, siblingRenders });
            expect(machinesRenders).toBeGreaterThan(0);
            expect(mounts.get('WidgetAddRow') ?? 0).toBe(0);
            expect(siblingRenders).toBe(0);
        } finally {
            await screen.unmount();
        }
    });

    it('keeps the previous header choice and shows the refusing cause when the Account denies the write', async () => {
        const instance: WidgetInstanceV1 = { v: 1, id: 'review',
            definition: { kind: 'installed', surface: { pluginId: 'acme.review', localId: 'triage' } },
            bindings: { view: { kind: 'value', value: 'needsYou' } } };
        widgets.projection = widgetProjectionOf([{ pluginId: 'acme.review', localId: 'triage', target: 'app',
            headerInputPath: 'view', inputs: { fields: [{ path: 'view', title: 'View', contextMode: 'own', widget: 'select',
                options: [{ value: 'needsYou', label: 'Needs you' }, { value: 'byRepository', label: 'By repository' }] }] },
            inputSchema: { type: 'object', properties: { view: { enum: ['needsYou', 'byRepository'] } }, additionalProperties: false },
        }], { 'acme.review': widgetInstalledPackage('acme.review', 'Review') });
        settings.layout = { order: ['start', 'attention', 'setup', instance.id], hidden: [], items: placed(instance) };
        const { HappierUiEnvironmentProvider, projectHappierUiEnvironment } = await import('@happier-dev/plugin-ui/environment');
        const { createSurfaceContextFixture } = await import('@happier-dev/plugin-sdk/testing');
        const environment = projectHappierUiEnvironment(createSurfaceContextFixture());
        function AppLocalization({ children }: React.PropsWithChildren) {
            return <HappierUiEnvironmentProvider environment={environment}>{children}</HappierUiEnvironmentProvider>;
        }
        let denied = false;
        const screen = await renderHome(async (input, init) => {
            if (init?.method === 'POST' && new URL(String(input)).pathname === `/v1/artifacts/${artifact.artifactId}`) {
                denied = true;
                return Response.json({ error: 'artifact_access_forbidden' }, { status: 403 });
            }
            return artifact.request(input, init);
        }, 'stored', AppLocalization);
        await lay(screen, { [instance.id]: 300 });
        const header = 'home-hub.section.review.headerInput';
        const choice = () => screen.root.findAllByType(Dropdown).find(node => node.props.testID === header);
        expect(choice()?.props.trigger).toBe('Needs you');
        await act(async () => { screen.pressByTestId(header); });
        await flushHookEffects({ cycles: 4 });
        expect(screen.getTextContent()).toContain('By repository');
        act(() => { choice()!.props.onSelect('1'); });
        await flushHookEffects({ cycles: 4 });
        expect(denied).toBe(true);
        expect(choice()?.props.trigger).toBe('Needs you');
        expect(storedInstances()).toEqual([instance]);
        expect(screen.findByTestId('home-hub.section.review.headerInput.error')).not.toBeNull();
        expect(screen.getTextContent()).toContain('errors.permissionDenied');
    });

    it('renders independently bound stored copies and full width on phone, retaining a hidden missing type', async () => {
        const copy = (id: string, branch: string): WidgetInstanceV1 => ({ v: 1, id, displayName: branch,
            definition: { kind: 'installed', surface: { pluginId: 'acme.ci', localId: 'checks' } },
            bindings: { branch: { kind: 'value', value: branch } } });
        const first = copy('checks-main', 'main');
        const second = copy('checks-release', 'release');
        const missing: WidgetInstanceV1 = { v: 1, id: 'retired-copy', displayName: 'Retired checks',
            definition: { kind: 'installed', surface: { pluginId: 'removed.plugin', localId: 'checks' } }, bindings: {} };
        widgets.projection = widgetProjectionOf([{ pluginId: 'acme.ci', localId: 'checks', target: 'app', title: 'Checks',
            inputs: { fields: [{ path: 'branch', title: 'Branch', widget: 'text', required: true }] },
            inputSchema: { type: 'object', properties: { branch: { type: 'string' } }, required: ['branch'], additionalProperties: false },
        }], { 'acme.ci': widgetInstalledPackage('acme.ci', 'CI') });
        settings.layout = { order: ['start', 'attention', 'setup', first.id, second.id, missing.id], hidden: [],
            items: [...placed(first), { kind: 'widget', instance: second, size: 'full' }, ...placed(missing)] };
        const screen = await renderHome();
        await lay(screen, { [first.id]: 300, [second.id]: 500, [missing.id]: 700 });
        expect(screen.getTextContent()).toContain('branch:main');
        expect(screen.getTextContent()).toContain('branch:release');
        expect(screen.findByTestId(`home-hub.section.${missing.id}.widget-state`)).not.toBeNull();
        expect(screen.root.findAllByType(CardGridCell).some(cell => cell.props.span === 'row'
            && cell.findAll(node => node.props.testID === `home-hub.section.${second.id}`).length > 0)).toBe(true);
        expect(artifact.writes).toEqual([]);

        settings.viewport = { width: 390, height: 844 };
        await screen.rerender();
        expect(storedItems().find(item => item.kind === 'widget' && item.instance.id === second.id)).toMatchObject({ size: 'full' });
        expect(screen.getTextContent()).toContain('branch:main');
        expect(screen.getTextContent()).toContain('branch:release');
        await openSections(screen);
        await act(async () => { await screen.findByTestId(`home-layout.${missing.id}.shown`)!.props.onValueChange(false); });
        await flushHookEffects({ cycles: 3 });
        expect(storedInstances()).toEqual([first, second, missing]);
        expect(artifact.layout().hidden).toContain(missing.id);
        expect(storedItems().find(item => item.kind === 'widget' && item.instance.id === second.id)).toMatchObject({ size: 'full' });
        expect(screen.findByTestId(`home-hub.section.${missing.id}`)).toBeNull();
        expect(screen.getTextContent()).toContain('branch:release');
    });

    it('moves a configured copy through the mounted chooser above the first widget, preserving preceding sections and its sibling', async () => {
        widgets.projection = widgetProjectionOf([
            { pluginId: 'acme.ci', localId: 'checks', title: 'Checks', target: 'app' },
        ], { 'acme.ci': widgetInstalledPackage('acme.ci', 'CI') });
        const first: WidgetInstanceV1 = { v: 1, id: 'checks-first', definition: { kind: 'installed', surface: { pluginId: 'acme.ci', localId: 'checks' } }, bindings: {} };
        const second = { ...first, id: 'checks-second' };
        settings.layout = { order: ['start', 'attention', 'setup', first.id, second.id], hidden: [], items: placed(first, second) };
        const screen = await renderHome();
        await lay(screen, { [first.id]: 300, [second.id]: 500 });
        // On a hover pointer the cards carry no grips until Home is being customized.
        await act(async () => { screen.pressByTestId('home-hub.customize'); });
        await flushHookEffects({ cycles: 2 });
        const move = `home-hub.section.${second.id}.move`;
        await act(async () => { screen.pressByTestId(move); });
        const chooser = () => screen.findAllByType(DropdownMenu).find(node => node.props.open === true)!;
        await vi.waitFor(async () => {
            await flushHookEffects();
            expect(chooser()?.props.items[0]).toMatchObject({ disabled: false });
        });
        expect(artifact.writes).toEqual([]);
        await act(async () => { chooser().props.onOpenChange(false); });
        expect(artifact.writes).toEqual([]);
        await act(async () => { screen.pressByTestId(move); });
        await vi.waitFor(async () => {
            await flushHookEffects();
            expect(chooser()?.props.items[0]).toMatchObject({ disabled: false });
        });
        expect(chooser().props.closeOnSelect).toBe(false);
        await act(async () => { await chooser().props.onSelect('0'); });
        await vi.waitFor(() => {
            expect(artifact.layout().order.slice(0, 5)).toEqual(['start', 'attention', 'setup', second.id, first.id]);
            expect(storedInstances()).toEqual([first, second]);
        });
        expect(screen.findAllByType(DropdownMenu).some(node => node.props.open === true)).toBe(false);
    });

    it('renames one copy in place and repairs another copy’s missing input from its card, each through the Home Artifact', async () => {
        const main: WidgetInstanceV1 = { v: 1, id: 'checks-main', definition: { kind: 'installed', surface: { pluginId: 'acme.ci', localId: 'checks' } },
            bindings: { branch: { kind: 'value', value: 'main' } } };
        const unbound: WidgetInstanceV1 = { v: 1, id: 'checks-unbound', definition: main.definition, bindings: {} };
        widgets.projection = widgetProjectionOf([{ pluginId: 'acme.ci', localId: 'checks', target: 'app', title: 'Checks',
            inputs: { fields: [{ path: 'branch', title: 'Branch', widget: 'text', required: true }] },
            inputSchema: { type: 'object', properties: { branch: { type: 'string' } }, required: ['branch'], additionalProperties: false },
        }], { 'acme.ci': widgetInstalledPackage('acme.ci', 'CI') });
        settings.layout = { order: ['start', 'attention', 'setup', main.id, unbound.id], hidden: [], items: placed(main, unbound) };
        const screen = await renderHome();
        await lay(screen, { [main.id]: 300, [unbound.id]: 500 });

        // ⋯ → Rename: the title becomes a field; Enter keeps the new name for this copy only.
        const menu = screen.findByTestId(`home-hub.${main.id}.menu`)!.findByType(ItemRowActions);
        const actionIds = openEntries(menu).map((action: { id: string }) => action.id);
        expect(actionIds.slice(0, 2)).toEqual(['editInputs', 'rename']);
        const onRename = openEntries(menu).find((action: { id: string }) => action.id === 'rename')?.onPress;
        if (!onRename) throw new Error('Expected the rename action to be executable');
        await act(async () => { onRename(); });
        await flushHookEffects({ cycles: 2 });
        const field = screen.findByTestId(`home-hub.section.${main.id}-title-input`)!;
        await act(async () => { field.props.onChangeText('  Release soak '); });
        await act(async () => { screen.findByTestId(`home-hub.section.${main.id}-title-input`)!.props.onSubmitEditing(); });
        await flushHookEffects({ cycles: 3 });
        expect(storedInstances()).toEqual([{ ...main, displayName: 'Release soak' }, unbound]);
        expect(screen.findByTestId(`home-hub.section.${main.id}-title-input`)).toBeNull();

        // The copy with nothing bound says so in its card, and its repair opens the same step.
        await act(async () => { screen.pressByTestId(`home-hub.section.${unbound.id}.widget-inputs-repair`); });
        const branchInput = `home-hub.section.${unbound.id}.editInputs.field.branch.input`;
        await vi.waitFor(async () => {
            await flushHookEffects();
            expect(screen.findHostByTestId(branchInput)).not.toBeNull();
        });
        await act(async () => { screen.changeTextByTestId(branchInput, 'release'); });
        await flushHookEffects({ cycles: 2 });
        await act(async () => { screen.pressByTestId(`home-hub.section.${unbound.id}.editInputs.submit`); });
        await flushHookEffects({ cycles: 4 });
        expect(storedInstances()).toEqual([
            { ...main, displayName: 'Release soak' },
            { ...unbound, bindings: { branch: { kind: 'value', value: 'release' } } },
        ]);
        expect(screen.findByTestId(`home-hub.section.${unbound.id}.editInputs`)).toBeNull();
    });

    async function setWidgetData(localId: string, value: number) {
        await act(async () => {
            widgets.data = { ...widgets.data, [localId]: value };
            for (const listener of [...widgets.dataListeners]) listener();
        });
        await flushHookEffects({ cycles: 2 });
    }

    it('projects default widgets without writing an Artifact and keeps all offered types available in the shared catalog', async () => {
        installWidgets();
        const screen = await renderHome();

        await vi.waitFor(() => expect(shownSections(screen.getTextContent())).toEqual(['start', 'attention', 'setup', 'automations']));
        expect(screen.findByTestId(`home-hub.section.${LATEST}`)).toBeTruthy();
        expect(screen.findByTestId(`home-hub.section.${CHECKS}`)).toBeTruthy();
        expect(screen.findByTestId('home-hub.section.default:acme.ci/runs')).toBeNull();
        expect(screen.findByTestId('home-hub.section.widget:acme.ci/session-log')).toBeNull();

        expect(artifact.writes).toEqual([]);
        // Customize operates on placed instances, preserving their independent identities.
        await openSections(screen);
        expect(screen.findByTestId(`home-layout.${LATEST}.shown`)!.props.value).toBe(true);
        await act(async () => {
            await screen.findByTestId(`home-layout.${LATEST}.shown`)!.props.onValueChange(false);
        });
        await flushHookEffects({ cycles: 2 });
        expect(artifact.layout().hidden).toEqual([LATEST]);
        expect(screen.findByTestId(`home-layout.${LATEST}.shown`)!.props.value).toBe(false);
        expect(screen.findByTestId(`home-hub.section.${LATEST}`)).toBeNull();
        expect(screen.findByTestId(`home-hub.section.${CHECKS}`)).toBeTruthy();
    });

    it('keeps visible split Home widgets current and builds newly visible bodies without keyboard focus', async () => {
        installWidgets();
        function SplitHome({ children }: React.PropsWithChildren) {
            const focused = useNativeIsFocused();
            const navigation = useRouter();
            return <DestinationInstanceContext.Provider value={{ tabId: 'home', ref: { kind: 'home', params: {} }, pathname: '/',
                visible: true, focused, isFocused: () => widgets.focused, navigation }}>{children}</DestinationInstanceContext.Provider>;
        }
        const screen = await renderHome(undefined, 'stored', SplitHome);
        try {
            // Not laid out yet: nothing runs.
            expect(widgets.bodyMounts.latest ?? 0).toBe(0);

            await lay(screen, { [LATEST]: 900, [CHECKS]: 5000 });
            // Both frames have measured positions. The first is just below the fold and must not
            // instantiate the runtime (and its declarations) during the cold Home presentation.
            expect(widgets.bodyMounts.latest ?? 0).toBe(0);
            expect(widgets.bodyMounts.checks ?? 0).toBe(0);
            expect(screen.findByTestId(`home-hub.section.${LATEST}.deferred`)).toBeTruthy();

            const scroll = (y: number) => act(async () => {
                settings.scrollOffset = y;
                screen.findByTestId('home-hub')!.props.onScroll({ nativeEvent: { contentOffset: { x: 0, y } } });
            });
            await scroll(150);
            expect(widgets.bodyMounts.latest).toBe(1);
            expect(widgets.bodyMounts.checks ?? 0).toBe(0);
            expect(screen.findByTestId(`home-hub.section.${CHECKS}.deferred`)).toBeTruthy();

            // Scrolled far down: the first leaves, the second arrives.
            await scroll(4600);
            await flushHookEffects({ cycles: 2 });
            expect(widgets.bodyMounts.latest).toBe(0);
            expect(widgets.bodyMounts.checks).toBe(1);

            // Focus moves to the other visible pane; Home still presents live widget data.
            await act(async () => {
                widgets.focused = false;
                for (const listener of [...widgets.focusListeners]) listener();
            });
            await flushHookEffects({ cycles: 2 });
            expect(widgets.bodyMounts.checks).toBe(1);
            await act(async () => {
                widgets.data.checks = 17;
                widgets.dataListeners.forEach(listener => listener());
            });
            expect(screen.getTextContent()).toContain('widget:checks=17');
            // Scrolling an unfocused pane must also instantiate its newly visible widget.
            await scroll(150);
            await flushHookEffects({ cycles: 2 });
            expect(widgets.bodyMounts.latest).toBe(1);
            expect(widgets.bodyMounts.checks).toBe(0);
        } finally { await screen.unmount(); }
    });

    it('keeps unchanged widget frame commits at zero when a Home editor opens', async () => {
        widgets.projection = widgetProjectionOf([
            { pluginId: 'acme.review', localId: 'latest', title: 'Latest reviews', target: 'app', homeDefault: 'shown',
                inputs: { fields: [{ path: 'branch', title: 'Branch', widget: 'text' }] },
                inputSchema: { type: 'object', properties: { branch: { type: 'string' } } } },
            { pluginId: 'acme.ci', localId: 'checks', title: 'Checks', target: 'app', homeDefault: 'shown' },
        ], { 'acme.review': widgetInstalledPackage('acme.review', 'Review Assistant'), 'acme.ci': widgetInstalledPackage('acme.ci', 'CI') });
        const screen = await renderHome();
        await lay(screen, { [LATEST]: 400, [CHECKS]: 650 });
        const menu = screen.findByTestId(`home-hub.${LATEST}.menu`)!.findByType(ItemRowActions);
        const edit = openEntries(menu).find((action: { id: string }) => action.id === 'editInputs');
        expect(edit).toBeDefined();
        const commits = () => [LATEST, CHECKS].map(id => widgets.frameCommits[`home-hub.section.${id}`]);
        const before = commits();
        expect(before.every(count => count > 0)).toBe(true);
        await act(async () => { edit!.onPress(); });
        await flushHookEffects({ cycles: 4 });
        expect(screen.findByTestId(`home-hub.section.${LATEST}.editInputs`)).not.toBeNull();
        expect(commits()).toEqual(before);
    });

    it('re-renders only the widget whose data changed — never the hub or its sibling sections', async () => {
        installWidgets();
        const screen = await renderHome();
        await lay(screen, { [LATEST]: 400, [CHECKS]: 650 });
        expect(widgets.bodyMounts.latest).toBe(1);
        expect(widgets.bodyMounts.checks).toBe(1);

        const before = {
            hub: widgets.hubRenders,
            setup: widgets.setupRenders,
            checks: widgets.bodyRenders.checks,
            latest: widgets.bodyRenders.latest!,
        };
        await setWidgetData('latest', 1);
        await setWidgetData('latest', 2);

        expect(screen.getTextContent()).toContain('widget:latest=2');
        expect(widgets.bodyRenders.latest).toBe(before.latest + 2);
        expect(widgets.bodyRenders.checks).toBe(before.checks);
        expect(widgets.setupRenders).toBe(before.setup);
        expect(widgets.hubRenders).toBe(before.hub);

        // A new projection that leaves the widgets as they were (another plugin updated) reaches the
        // hub, but no section re-renders for it.
        installWidgets();
        const setupBeforeProjection = widgets.setupRenders;
        await screen.rerender();
        expect(widgets.setupRenders).toBe(setupBeforeProjection);
        before.hub = widgets.hubRenders;

        // Scrolling moves the window, never the hub.
        await act(async () => {
            settings.scrollOffset = 300;
            screen.findByTestId('home-hub')!.props.onScroll({ nativeEvent: { contentOffset: { x: 0, y: 300 } } });
        });
        await flushHookEffects({ cycles: 2 });
        expect(widgets.hubRenders).toBe(before.hub);
        expect(widgets.setupRenders).toBe(before.setup);
    });
});
