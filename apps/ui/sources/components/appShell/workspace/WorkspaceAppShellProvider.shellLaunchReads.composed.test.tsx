/** @vitest-environment jsdom */
import * as React from 'react';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { AUTHORING_MEMORY_ROUTE_V1 } from '@happier-dev/protocol/account/authoringMemory';

import { installTokenStorageWebPlatformMocks } from '@/auth/storage/tokenStorage.testHelpers';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { initializeRealAppRuntimeForTests } from '@/dev/testkit/harness/realAppRuntimeHarness';
import { configureConnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installReactDomPortalBoundaryForTests } from '@/dev/testkit/mocks/reactDom';
import { startTestLaunchCurtain } from '@/dev/testkit/harness/launchCurtainHarness';
import { createPlainV2SessionRecordFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createMachineFixture, createMachineMetadataFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { act } from 'react';
import { renderScreen } from '@/dev/testkit';

const route = vi.hoisted(() => ({ pathname: '/settings' }));
installTokenStorageWebPlatformMocks();
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
    Dimensions: { get: () => ({ width: 1440, height: 900, scale: 1, fontScale: 1 }) },
    useWindowDimensions: () => ({ width: 1440, height: 900, scale: 1, fontScale: 1 }),
}));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
const subscribeRouterPathname = () => () => {};
const readRouterPathname = () => route.pathname;
vi.mock('expo-router', async () => ({
    ...(await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module,
    usePathname: () => React.useSyncExternalStore(subscribeRouterPathname, readRouterPathname, readRouterPathname),
    useSegments: () => ['(app)', ...route.pathname.split('/').filter(Boolean)],
    useLocalSearchParams: () => ({}),
}));
vi.mock('expo-router/build/react-navigation/native/index', async () =>
    (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock());
vi.mock('@legendapp/list/react-native', async () =>
    (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true }));
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
    splitStreamingRevealTextParts: () => { throw new Error('Markdown is outside the shell launch'); },
}));
vi.stubGlobal('matchMedia', (media: string) => ({
    media, matches: media === '(prefers-reduced-motion: reduce)', addEventListener() {}, removeEventListener() {},
}));
const portals = installReactDomPortalBoundaryForTests();
afterAll(() => { portals.restore(); vi.unstubAllGlobals(); });

await initializeRealAppRuntimeForTests({ prepareSessionDrafts: true });
const { AuthProvider, ConcurrentSessionCacheRuntime } = await import('@/auth/context/AuthContext');
const { AppShellPluginUiProjectionProvider } = await import('../plugins/AppShellPluginUiProjection');
const { WorkspaceAppShellProvider } = await import('./WorkspaceAppShellProvider');
const { registerWorkspaceRouteContext } = await import('./workspaceRouteContext');
const { SidebarNavigator } = await import('@/components/navigation/shell/SidebarNavigator');
const { AppPaneModalProvider } = await import('@/components/appShell/providers/AppPaneModalProvider');
const { CommandPaletteProvider } = await import('@/components/appShell/commandPalette/CommandPaletteProvider');
const { NewSessionShellHostProvider } = await import('@/components/sessions/new/navigation/newSessionEntry');
const { MainAppTabStateProvider } = await import('@/components/navigation/mobile/chrome/MainAppTabStateProvider');
const { CurrentUiContextProvider } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
const { BotsRosterRuntimeProvider } = await import('@/components/sessions/bots/BotsRosterRuntime');
const { ActivityPersonalSessionMembershipProvider } = await import('@/activity/source/activityPersonalSessionMembership');
const { UpdatesSummaryProvider } = await import('@/updates/useUpdatesSummary');
const { NewSessionDockedHost } = await import('@/components/sessions/new/components/NewSessionDockedHost');
const { AuthenticatedTeamSetupPlanProvider } = await import('@/components/teams/setup/TeamSetupPlanProvider');
const { useOptionalWorkspaceNavigation, useWorkspaceFocusedPathname, useWorkspaceFocusedRoute } = await import('./WorkspaceNavigationContext');
const { DestinationInstanceHost, useDestinationPathname } = await import('./DestinationInstanceHost');
const { WorkspaceDestinationBody } = await import('./WorkspaceDestinationBody');
const { ArchivedSessionsScreen } = await import('@/app/(app)/session/archived');
const { useLaunchDestinationBodyMounted, useLaunchUsable, whenLaunchUsable } = await import('@/boot/launchCurtain');
const { buildPluginAppPageRoutePath } = await import('@/components/plugins/pages/pluginPageRoute');
const { profileDefaults } = await import('@/sync/domains/profiles/profile');
const { storage } = await import('@/sync/domains/state/storage');
const { writeShellColumnVisibility } = await import('@/sync/domains/state/shellColumnUiState');

/** The Expo route modules these launches host in the workspace (the root layout publishes Expo's own context). */
const routeModules: Record<string, () => Promise<unknown>> = {
    './(app)/settings/_layout.tsx': () => import('@/app/(app)/settings/_layout'),
    './(app)/settings/index.tsx': () => import('@/app/(app)/settings/index'),
    './(app)/settings/usage.tsx': () => import('@/app/(app)/settings/usage'),
    './(app)/settings/appearance.tsx': () => import('@/app/(app)/settings/appearance'),
    './(app)/settings/account.tsx': () => import('@/app/(app)/settings/account'),
    './(app)/settings/machines/_layout.tsx': () => import('@/app/(app)/settings/machines/_layout'),
    './(app)/settings/machines/index.tsx': () => import('@/app/(app)/settings/machines/index'),
    './(app)/deployments/new.tsx': () => import('@/app/(app)/deployments/new'),
};
registerWorkspaceRouteContext(Object.assign((key: string) => {
    const load = routeModules[key];
    if (!load) throw new Error('Unexpected workspace route in shell launch test: ' + key);
    return load();
}, { keys: () => Object.keys(routeModules) }));

/**
 * Reads that no destination below draws, which a launch starts once its destination is usable: the Account
 * inventories, the Artifact list, the rail Inbox badge's sources and the Team repair censuses. Session
 * metadata upgrade discovery is METADATA-UPGRADE-1206's; read-batch, encryption, reviews and plugin
 * contract reads are SHARED-WASTE-1206's.
 */
const DEFERRED_LAUNCH_READS: Readonly<Record<string, (path: string) => boolean>> = {
    sessionList: path => path === '/v2/sessions' || path === '/v2/sessions/query' || path === '/v2/sessions/active'
        || path === '/v2/session-organization',
    machines: path => path === '/v1/machines',
    projectRows: path => path === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`,
    artifacts: path => path === '/v1/artifacts' || path === '/v1/artifacts/read',
    inboxBadge: path => path === '/v1/machines/managed/actions/list' || path === '/v1/machines/managed/sign-in-occurrences'
        || path === '/v1/friends' || path === '/v1/discussions/attention'
        || path === '/v3/automations/runs' || path === '/v3/automations/runs/workflow-storage',
    owedCensuses: path => path.endsWith('/owed') || path === '/v2/teams/label-envelopes',
};

function readDeferredReads(paths: readonly string[]) {
    return Object.fromEntries(Object.entries(DEFERRED_LAUNCH_READS).map(([name, matches]) => [name, paths.filter(matches)]));
}
const NONE = Object.fromEntries(Object.keys(DEFERRED_LAUNCH_READS).map(name => [name, []]));

function ActivityOwner(props: React.PropsWithChildren) {
    return <ActivityPersonalSessionMembershipProvider enabled receiverBackgroundReady={useLaunchUsable()}>
        {props.children}
    </ActivityPersonalSessionMembershipProvider>;
}

const NO_NAVIGATION = { push() {}, replace() {}, back() {} };
const renderNothing = () => null;
/**
 * The focused tab's body, as the workspace pane hosts it. The node renderer lays out no pane, so the
 * workspace shell draws none: this mounts the same body beside the shell's own readers.
 */
function FocusedDestination() {
    const navigation = useOptionalWorkspaceNavigation();
    if (!navigation?.active) return null;
    const { state } = navigation;
    const tab = state.tabs[state.groups[state.focusedGroupId]!.activeTabId]!;
    if (tab.target.kind === 'newTab') return null;
    return <DestinationInstanceHost tabId={tab.id} ref={tab.target} pathname={route.pathname} focused visible navigation={NO_NAVIGATION}>
        <WorkspaceDestinationBody target={tab.target} pathname={route.pathname}
            renderSession={renderNothing} renderSessionDetails={renderNothing} />
    </DestinationInstanceHost>;
}

type Credentials = React.ComponentProps<typeof AuthProvider>['initialCredentials'];
/** The root layout's signed-in providers around the sidebar navigator: the always-mounted readers every route shares. */
function SignedInShell(props: Readonly<{ credentials: Credentials; beside?: React.ReactNode }>) {
    return <AuthProvider initialCredentials={props.credentials}>
        <AppShellPluginUiProjectionProvider>
            <AppPaneModalProvider><ConcurrentSessionCacheRuntime><AuthenticatedTeamSetupPlanProvider>
                <WorkspaceAppShellProvider>
                    <NewSessionShellHostProvider><MainAppTabStateProvider><CurrentUiContextProvider><BotsRosterRuntimeProvider>
                        <CommandPaletteProvider>
                            <NewSessionDockedHost enabled><UpdatesSummaryProvider enabled>
                                <ActivityOwner><ShellPathnameProbe /><SidebarNavigator /><FocusedDestination />{props.beside}</ActivityOwner>
                            </UpdatesSummaryProvider></NewSessionDockedHost>
                        </CommandPaletteProvider>
                    </BotsRosterRuntimeProvider></CurrentUiContextProvider></MainAppTabStateProvider></NewSessionShellHostProvider>
                </WorkspaceAppShellProvider>
            </AuthenticatedTeamSetupPlanProvider></ConcurrentSessionCacheRuntime></AppPaneModalProvider>
        </AppShellPluginUiProjectionProvider>
    </AuthProvider>;
}

function ShellPathnameProbe() {
    const workspacePathname = useWorkspaceFocusedPathname();
    const focused = useWorkspaceFocusedRoute() !== null;
    const pathname = useDestinationPathname();
    const instance = React.useRef({});
    return React.createElement('ShellPathnameProbe', { workspacePathname, focused, pathname, instance: instance.current });
}

function LaunchBodyProbe(props: Readonly<{ pathname: string }>) {
    return React.createElement('LaunchBodyProbe', { mounted: useLaunchDestinationBodyMounted(props.pathname) });
}

// The HTML poster starts the curtain and the shell holds it: every case runs before its destination is usable.
const launch = startTestLaunchCurtain();
let homes = 0;
let dispose: (() => Promise<void>) | null = null;
afterEach(async () => { await dispose?.(); });
afterAll(() => launch.dispose());

/** A cold desktop web launch of `pathname` on a fresh Home, behind the launch curtain. */
async function coldShellLaunch(pathname: string, beside?: React.ReactNode) {
    route.pathname = pathname;
    // The person keeps the column shown: an undecided one reads the Sessions to decide whether to open.
    writeShellColumnVisibility('navigation', true);
    window.history.replaceState(null, '', pathname);
    storage.setState(storage.getInitialState(), true);
    // With destinations on the rail, a full-page destination stands without the Sessions column and its list.
    storage.getState().applyLocalSettings({ navigationPresentation: 'rail' });
    const paths: string[] = [];
    const accountId = `shell-launch-reads-${++homes}`;
    const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.sig`,
        secret: Buffer.alloc(32, 7).toString('base64url'), custody: 'historical' as const };
    // The root layout mounts the signed-in shell with the boot credentials, before Sync restores their Account.
    const screen = await renderScreen(<><SignedInShell credentials={credentials} beside={beside} /><LaunchBodyProbe pathname={pathname} /></>);
    const initialShellPath = screen.root.findByType('ShellPathnameProbe').props;
    const restored = await restoreServerAccountForTest({
        serverUrl: `https://shell-launch-reads-${homes}.example.test`, accountId, credentials,
        configureSocket: configureConnectedServerSocketBoundary,
        request: async (input, init) => {
            const path = new URL(String(input)).pathname;
            paths.push(path);
            if (beside && path === '/v1/machines') {
                const machine = createMachineFixture({ id: 'desk', metadata: createMachineMetadataFixture({ host: 'cold-pane-desk' }) });
                return Response.json([createPlainMachineRowFixture({ id: machine.id, accountId, machine })]);
            }
            if (path === '/v2/sessions/archived') {
                const session = createPlainV2SessionRecordFixture({
                    id: 'archived-beside', archivedAt: 2, active: false, metadata: { path: '/desk', summary: { text: 'Archived beside Settings', updatedAt: 2 } },
                });
                return Response.json({ sessions: [session], nextCursor: null, hasNext: false });
            }
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
            if (path === '/v1/account/profile') return Response.json({ ...profileDefaults, id: accountId });
            if (path === '/v2/account/settings') return Response.json({ content: null, version: 0 });
            return createEmptyAccountBootstrapHttpResponse(path, init);
        },
    });
    dispose = async () => {
        dispose = null;
        await screen.unmount();
        await restored.dispose();
        storage.setState(storage.getInitialState(), true);
    };
    // Core readiness admits the destination, and Authoring Memory leaves from the bootstrap step the
    // inventories follow: past both and a few painted frames, a read that waits for nothing has started.
    await vi.waitFor(() => {
        expect(storage.getState().isDataReady).toBe(true);
        expect(paths).toContain(AUTHORING_MEMORY_ROUTE_V1);
        expect(screen.root.findByType('LaunchBodyProbe').props.mounted).toBe(true);
    }, { timeout: 30_000 }); // A cold route chunk transforms on its first load.
    for (let frame = 0; frame < 10; frame++) {
        await launch.paint();
        await new Promise(resolve => setTimeout(resolve, 10));
    }
    return { paths, screen, initialShellPath };
}

describe('a cold desktop launch of a destination beside the shell', () => {
    it.each([
        ['Settings', '/settings', 'app-shell-column:settings', ['machines']],
        ['Usage', '/settings/usage', 'app-shell-column:settings', ['artifacts']],
        ['Account', '/settings/account', 'app-shell-column:settings'],
        ['Machines', '/machines', 'app-shell-column:machines', ['machines']],
        ['the Deployment create wizard', '/deployments/new', 'app-shell-column:services'],
        ['a plugin page', buildPluginAppPageRoutePath({ pluginId: 'happier.triage', localId: 'triage', subPath: '' }), 'app-rail'],
    ] as const)('%s reads none it does not draw before it is usable', async (_name, pathname, shellTestId, drawn: readonly string[] = []) => {
        const { paths, screen } = await coldShellLaunch(pathname);
        expect(screen.findHostByTestId(shellTestId)).toBeTruthy();
        // A destination reads what it draws with it, and only that: Settings Overview's Machines section and a
        // Machines page draw the roster; Usage draws its saved widget layout, an Artifact.
        await vi.waitFor(() => {
            for (const name of drawn) expect(readDeferredReads(paths)[name]!.length).toBeGreaterThan(0);
        }, { timeout: 10_000 });
        const reads = readDeferredReads(paths);
        for (const name of drawn) reads[name] = [];
        expect(reads).toEqual(NONE);
    });

    it.each([true, false])('reads the Machines roster beside Appearance only when the unfocused tab is visible (%s)', async visible => {
        const target = { kind: 'machines', params: {} } as const;
        const { paths, screen } = await coldShellLaunch('/settings/appearance',
            <DestinationInstanceHost tabId="machines-beside" ref={target} pathname="/machines"
                focused={false} visible={visible} navigation={NO_NAVIGATION}>
                <WorkspaceDestinationBody target={target} pathname="/machines"
                    renderSession={renderNothing} renderSessionDetails={renderNothing} />
            </DestinationInstanceHost>);
        // The renderer supplies no geometry; measure the same collection that the browser lays out.
        const layout = await vi.waitFor(() => {
            const node = screen.findHostByTestId('settings-machines-layout');
            expect(node).toBeTruthy();
            return node!;
        });
        await act(async () => layout.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 720, height: 900 } } }));
        await vi.waitFor(() => expect(screen.findHostByTestId('machines.index.collection')).toBeTruthy());
        if (visible) {
            await vi.waitFor(() => expect(paths).toContain('/v1/machines'));
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('cold-pane-desk'));
        } else {
            expect(paths).not.toContain('/v1/machines');
        }
    });

    it.each([false, true])('loads archived Sessions only when the unfocused list is shown (%s)', async (visible) => {
        const { paths, screen } = await coldShellLaunch('/settings/appearance',
            <DestinationInstanceHost tabId="archived-beside" ref={{ kind: 'sessions', params: {} }} pathname="/session/archived"
                focused={false} visible={visible} navigation={NO_NAVIGATION}>
                <ArchivedSessionsScreen />
            </DestinationInstanceHost>);
        expect(screen.findHostByTestId('archived-sessions-screen')).toBeTruthy();
        const layout = await vi.waitFor(() => {
            const node = screen.findHostByTestId('session-list-content');
            expect(node).toBeTruthy();
            return node!;
        });
        await act(async () => layout.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 720, height: 900 } } }));
        if (visible) {
            await vi.waitFor(() => expect(paths).toContain('/v2/sessions/archived'));
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('Archived beside Settings'));
        } else {
            expect(paths).not.toContain('/v2/sessions/archived');
        }
    });

    it('reads them once the destination is usable', async () => {
        const { paths, screen, initialShellPath } = await coldShellLaunch('/settings/account');
        expect(initialShellPath).toMatchObject({ focused: false, workspacePathname: '/settings/account', pathname: '/settings/account' });
        const settledShellPath = screen.root.findByType('ShellPathnameProbe').props;
        expect(settledShellPath).toMatchObject({ focused: true, workspacePathname: '/settings/account', pathname: '/settings/account' });
        expect(settledShellPath.instance).toBe(initialShellPath.instance);
        expect(readDeferredReads(paths)).toEqual(NONE);
        launch.releaseShell();
        await launch.paint();
        await whenLaunchUsable();
        await vi.waitFor(() => {
            const reads = readDeferredReads(paths);
            expect(reads.sessionList.length).toBeGreaterThan(0);
            expect(reads.machines.length).toBeGreaterThan(0);
            expect(reads.projectRows.length).toBeGreaterThan(0);
            expect(reads.artifacts.length).toBeGreaterThan(0);
        });
    });
});
