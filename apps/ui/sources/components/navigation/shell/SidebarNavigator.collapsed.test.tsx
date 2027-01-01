import { HAPPIER_SHELL_COLUMN_DEFAULT_WIDTH_PX } from '@happier-dev/plugin-ui/presentation/pageMetrics';
import React from 'react';
import 'fake-indexeddb/auto';
import { JSDOM } from 'jsdom';
import { afterAll, afterEach, describe, expect, it, vi, beforeEach } from 'vitest';
import renderer, { act } from 'react-test-renderer';
import { createDeferred, pressTestInstanceAsync, renderScreen, standardCleanup } from '@/dev/testkit';
import { installReactNativeWebMock } from '@/dev/testkit/mocks/reactNative';
import { installLocalStorageMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { createDesktopSecureStorageBoundary } from '@/dev/testkit/mocks/desktopSecureStorage';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createAccountTokenForTests, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installOptionalNativeModuleForTests } from '@/dev/expoModulesCoreStub';

import { installNavigationShellCommonModuleMocks } from './navigationShellTestHelpers';


(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
type SettingsHarnessModule = typeof import('@/components/settings/secrets/secretSettingsTestHarness');
let account: Awaited<ReturnType<SettingsHarnessModule['createSecretSettingsTestHarness']>>;
let browserDom: JSDOM | undefined;
let browserStorage: ReturnType<typeof installLocalStorageMock> | undefined;

vi.mock('socket.io-client', async importOriginal =>
  (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();

const hoistedState = vi.hoisted(() => ({
    mockPlatformOS: 'web' as 'web' | 'ios',
    mockIsPad: false,
    impactAsync: vi.fn(async (_style: string) => {}),
    mockWindowDimensions: { width: 1000, height: 800 },
    mockPathname: '/' as string,
    mockSegments: ['(app)'] as string[],
    routerReplaceMock: vi.fn(),
    dimensionListeners: new Set<() => void>(),
}));

vi.mock('expo-haptics', () => ({
    impactAsync: hoistedState.impactAsync,
    ImpactFeedbackStyle: { Light: 'light' },
}));

installNavigationShellCommonModuleMocks({
    appPaneProvider: () => vi.importActual('@/components/appShell/panes/AppPaneProvider'),
    reactNative: installReactNativeWebMock({
        View: (props: any) => React.createElement('View', props, props.children),
        Pressable: (props: any) => React.createElement('Pressable', props, props.children),
        PanResponder: {
            create: (handlers: Record<string, unknown>) => ({ panHandlers: handlers }),
        },
        Dimensions: {
            get: () => ({
                width: hoistedState.mockWindowDimensions.width,
                height: hoistedState.mockWindowDimensions.height,
                scale: 1,
                fontScale: 1,
            }),
            addEventListener: (_type: string, listener: () => void) => {
                hoistedState.dimensionListeners.add(listener);
                return { remove: () => { hoistedState.dimensionListeners.delete(listener); } };
            },
        },
        useWindowDimensions: () => React.useSyncExternalStore(
            (listener) => {
                hoistedState.dimensionListeners.add(listener);
                return () => { hoistedState.dimensionListeners.delete(listener); };
            },
            () => hoistedState.mockWindowDimensions,
        ),
        Platform: {
            get isPad() { return hoistedState.mockIsPad; },
            get OS() {
                return hoistedState.mockPlatformOS;
            },
            select: (options: any) =>
                options?.[hoistedState.mockPlatformOS] ?? options?.default ?? options?.ios ?? options?.android,
        },
    }),
    router: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        return createExpoRouterMock({
            pathname: () => hoistedState.mockPathname,
            segments: () => hoistedState.mockSegments,
            router: {
                replace: hoistedState.routerReplaceMock,
            },
        }).module;
    },
    storage: importOriginal => importOriginal(),
});

// Only the Expo native view is substituted; fold normalization and context remain real.
const restoreFoldModule = installOptionalNativeModuleForTests('HappierWindowFoldMetrics', {});
afterAll(restoreFoldModule);
hoistedState.mockPlatformOS = 'ios';
const { WindowFoldMetricsProvider } = await import('@/utils/platform/useWindowFoldMetrics');
hoistedState.mockPlatformOS = 'web';

// Install the OS/transport boundaries before any real owner can import React Native.
const { storage } = await import('@/sync/domains/state/storageStore');
const { readPaneGeometry, writePaneGeometry } = await import('@/sync/domains/state/paneGeometryUiState');
const { readShellColumnVisibility, writeShellColumnVisibility } = await import('@/sync/domains/state/shellColumnUiState');
const { settingsParse } = await import('@/sync/domains/settings/settings');
const { SIDEBAR_DOCK_MIN_WIDTH_PX } = await import('./sidebarSizing');
const { APP_RAIL_WIDTH_PX } = await import('./appRail/appRailMetrics');
const { createSecretSettingsTestHarness } = await import('@/components/settings/secrets/secretSettingsTestHarness');
const { ServerCredentialAccountScopeBindingProvider, useServerCredentialAccountScopeBinding } =
  await import('@/sync/domains/scope/useServerCredentialAccountScopes');
const { Modal } = await import('@/modal');
await import('@/sync/ops/actions/defaultActionExecutor');
const initialStorage = storage.getState();

async function renderActionSidebar(element: React.ReactElement) {
  const { serverId } = account.scope;
  let state: ReturnType<typeof useServerCredentialAccountScopeBinding> | undefined;
  function ActionAccount({ children }: React.PropsWithChildren) {
    state = useServerCredentialAccountScopeBinding(serverId);
    return <ServerCredentialAccountScopeBindingProvider serverId={serverId} state={state}>
      {children}
    </ServerCredentialAccountScopeBindingProvider>;
  }
  const screen = await renderScreen(element, { wrapper: ActionAccount });
  await waitForHomeGovernance(() => expect(state?.binding?.isCurrent()).toBe(true));
  return screen;
}

const mockLocalSettingsStore = (() => {
  return {
    get sidebarCollapsed() {
      const visible = readShellColumnVisibility('navigation');
      return visible === undefined ? null : !visible;
    },
    get sidebarWidthPx() {
      return readPaneGeometry('sidebarWidthPx');
    },
    setSidebarCollapsed(next: boolean) {
      writeShellColumnVisibility('navigation', !next);
    },
    setSidebarWidthPx(next: number) {
      writePaneGeometry('sidebarWidthPx', next);
    },
    subscribe(listener: () => void) {
      return storage.subscribe(listener);
    },
  };
})();

vi.mock('@/auth/context/AuthContext', () => ({
  useAuth: () => ({ isAuthenticated: true }),
  useOptionalAuth: () => ({ isAuthenticated: true }),
}));

vi.mock('./appRail/AppRail', async importOriginal => ({
  ...await importOriginal<typeof import('./appRail/AppRail')>(),
  AppRail: () => React.createElement('AppRail', { testID: 'app-rail' }, null),
}));

vi.mock('./appRail/AppShellColumn', () => ({
  AppShellColumn: (props: any) => React.createElement('AppShellColumn', props, null),
}));

vi.mock('./SidebarIcons', () => ({
  SidebarExpandIcon: (props: any) => React.createElement('SidebarExpandIcon', props, null),
  SidebarCollapseIcon: (props: any) => React.createElement('SidebarCollapseIcon', props, null),
}));

function getSidebar(tree: renderer.ReactTestRenderer) {
  return tree.root.findByProps({ testID: 'navigation-sidebar' });
}

/** A column the shell retains (Sessions) stays mounted while hidden; presented means laid out and visible. */
function columnPresented(tree: renderer.ReactTestRenderer): boolean {
  return tree.root.findAllByProps({ testID: 'navigation-sidebar' }).some((node) => ![node.props.style].flat(Infinity as 1)
    .some((style: { display?: string } | null | undefined) => style?.display === 'none'));
}

/** The column's laid-out width (its style is the column's own style plus the measured width). */
function widthOf(node: { props: { style?: unknown } }): number | undefined {
  const styles = [node.props.style].flat(Infinity as 1) as Array<{ width?: number } | null | undefined>;
  return styles.reduce<number | undefined>((width, style) => (typeof style?.width === 'number' ? style.width : width), undefined);
}

function getResizableSidebarPane(tree: renderer.ReactTestRenderer) {
  return tree.find((node) => {
    return typeof node.props?.onCommitWidthPx === 'function' && node.props?.minWidthPx === SIDEBAR_DOCK_MIN_WIDTH_PX;
  });
}

function installResizePointerBoundary() {
  const listeners = new Map<string, Set<(event: { clientX: number }) => void>>();
  vi.stubGlobal('window', {
    addEventListener: (type: string, listener: (event: { clientX: number }) => void) => {
      const group = listeners.get(type) ?? new Set();
      group.add(listener);
      listeners.set(type, group);
    },
    removeEventListener: (type: string, listener: (event: { clientX: number }) => void) => listeners.get(type)?.delete(listener),
  });
  return (type: 'pointermove' | 'pointerup', clientX: number) => {
    for (const listener of [...listeners.get(type) ?? []]) listener({ clientX });
  };
}

describe('SidebarNavigator (collapsed sidebar)', () => {
  it('gives light feedback once when an iPad resize arms collapse, and respects haptics off', async () => {
    hoistedState.mockPlatformOS = 'ios';
    hoistedState.mockIsPad = true;
    hoistedState.impactAsync.mockClear();
    const { SidebarNavigator } = await import('./SidebarNavigator');
    try {
      storage.getState().applyLocalSettings({ hapticsEnabled: true }, { source: 'ui' });
      const screen = await renderScreen(<SidebarNavigator />);
      const handle = getResizableSidebarPane(screen.tree).findByProps({ accessibilityRole: 'adjustable' });
      const move = (dx: number) => act(async () => { handle.props.onPanResponderMove({}, { dx, dy: 0 }); });
      await act(async () => { handle.props.onPanResponderGrant(); });
      await move(-80);
      expect(hoistedState.impactAsync).not.toHaveBeenCalled();
      await move(-240);
      await move(-250);
      expect(hoistedState.impactAsync.mock.calls).toEqual([['light']]);
      await move(-80);
      await act(async () => { storage.getState().applyLocalSettings({ hapticsEnabled: false }, { source: 'ui' }); });
      await move(-240);
      expect(hoistedState.impactAsync.mock.calls).toEqual([['light']]);
      await act(async () => { handle.props.onPanResponderTerminate(); });
    } finally {
      hoistedState.mockIsPad = false;
    }
  });

  it('does not save a fold width when the crease appears during an active resize', async () => {
    hoistedState.mockPlatformOS = 'ios';
    const { SidebarNavigator } = await import('./SidebarNavigator');
    const { ResizableDockedPane } = await import('@/components/ui/panels/ResizableDockedPane');
    const screen = await renderScreen(<WindowFoldMetricsProvider><SidebarNavigator /></WindowFoldMetricsProvider>);
    const handle = getResizableSidebarPane(screen.tree).findByProps({ accessibilityRole: 'adjustable' });
    await act(async () => { handle.props.onPanResponderGrant(); });
    await act(async () => { handle.props.onPanResponderMove({}, { dx: 80, dy: 0 }); });
    const release = handle.props.onPanResponderRelease;
    await act(async () => {
      screen.tree.findByType('HappierWindowFoldMetrics').props.onMetricsChange({
        nativeEvent: { width: 1000, height: 800, divisions: [{ x: 500, y: 0, width: 0, height: 800 }] },
      });
    });
    expect(widthOf(screen.tree.findByType(ResizableDockedPane).findAllByType('View')[0]!)).toBe(500 - APP_RAIL_WIDTH_PX);
    await act(async () => { release(); });
    expect(mockLocalSettingsStore.sidebarWidthPx).toBe(320);
    expect(mockLocalSettingsStore.sidebarCollapsed).toBe(false);
  });

  it('aligns the rail and expanded column to native crease updates without changing the preferred width', async () => {
    hoistedState.mockPlatformOS = 'ios';
    const { HorizontalSafeAreaProvider } = await import('@/components/navigation/safeArea/HorizontalSafeArea');
    const { SidebarNavigator } = await import('./SidebarNavigator');
    const { AppShellMaterialFrame } = await import('./AppShellMaterialFrame');
    const { ResizableDockedPane } = await import('@/components/ui/panels/ResizableDockedPane');
    const screen = await renderScreen(
      <WindowFoldMetricsProvider>
        <HorizontalSafeAreaProvider value={{ left: 84, right: 0, padded: true }}>
          <SidebarNavigator />
        </HorizontalSafeAreaProvider>
      </WindowFoldMetricsProvider>,
    );
    const emitCrease = async (x: number | null) => {
      await act(async () => {
        screen.tree.findByType('HappierWindowFoldMetrics').props.onMetricsChange({
          nativeEvent: { width: 1000, height: 800, divisions: x === null ? [] : [{ x, y: 0, width: 0, height: 800 }] },
        });
      });
    };
    for (const x of [500, 530]) {
      await emitCrease(x);
      const width = x - 84 - APP_RAIL_WIDTH_PX;
      expect(widthOf(getSidebar(screen.tree))).toBe(width);
      expect(screen.tree.findByType(AppShellMaterialFrame).props.leftOffsetPx + 84).toBe(x);
      const pane = screen.tree.findByType(ResizableDockedPane);
      expect(pane.props.minWidthPx).toBe(width);
      expect(pane.props.maxWidthPx).toBe(width);
      expect(pane.findAllByProps({ accessibilityRole: 'adjustable' })).toHaveLength(0);
      expect(mockLocalSettingsStore.sidebarWidthPx).toBe(320);
    }
    // An invalid crease restores the preference and the existing resize interaction.
    await emitCrease(84 + APP_RAIL_WIDTH_PX + SIDEBAR_DOCK_MIN_WIDTH_PX - 1);
    expect(widthOf(getSidebar(screen.tree))).toBe(320);
    expect(getResizableSidebarPane(screen.tree).findAllByProps({ accessibilityRole: 'adjustable' })).not.toHaveLength(0);
    await emitCrease(null);
    expect(widthOf(getSidebar(screen.tree))).toBe(320);
    expect(mockLocalSettingsStore.sidebarWidthPx).toBe(320);
  });

  it.each(['collapsed', 'absent'] as const)('keeps rail-only geometry when the navigation column is %s during a fold', async (state) => {
    hoistedState.mockPlatformOS = 'ios';
    if (state === 'collapsed') mockLocalSettingsStore.setSidebarCollapsed(true);
    else hoistedState.mockPathname = '/search';
    const { SidebarNavigator } = await import('./SidebarNavigator');
    const { AppShellMaterialFrame } = await import('./AppShellMaterialFrame');
    const screen = await renderScreen(<WindowFoldMetricsProvider><SidebarNavigator /></WindowFoldMetricsProvider>);
    await act(async () => {
      screen.tree.findByType('HappierWindowFoldMetrics').props.onMetricsChange({
        nativeEvent: { width: 1000, height: 800, divisions: [{ x: 500, y: 0, width: 0, height: 800 }] },
      });
    });
    expect(screen.findByTestId('navigation-sidebar')).toBeNull();
    expect(screen.tree.findByType(AppShellMaterialFrame).props.leftOffsetPx).toBe(APP_RAIL_WIDTH_PX);
    expect(mockLocalSettingsStore.sidebarWidthPx).toBe(320);
  });

  it('runs the sidebar keyboard command through the same admitted toggle', async () => {
    const { KeyboardShortcutProvider, useKeyboardCommand } = await import('@/keyboard/KeyboardShortcutProvider');
    const { SidebarNavigator } = await import('./SidebarNavigator');
    let command: ReturnType<typeof useKeyboardCommand> | undefined;
    function CommandProbe() { command = useKeyboardCommand(); return null; }
    const screen = await renderActionSidebar(<KeyboardShortcutProvider handlers={{}}><SidebarNavigator /><CommandProbe /></KeyboardShortcutProvider>);
    await act(async () => { expect(command?.('shell.column.toggle')).toBe(true); });
    await waitForHomeGovernance(() => expect(mockLocalSettingsStore.sidebarCollapsed).toBe(true));
    expect(columnPresented(screen.tree)).toBe(false);
    await act(async () => { expect(command?.('shell.column.toggle')).toBe(true); });
    await waitForHomeGovernance(() => expect(mockLocalSettingsStore.sidebarCollapsed).toBe(false));
    expect(columnPresented(screen.tree)).toBe(true);
  });

  it('resets the sidebar preference through the shared resize handle to its default', async () => {
    mockLocalSettingsStore.setSidebarWidthPx(410);
    const { SidebarNavigator } = await import('./SidebarNavigator');
    const screen = await renderScreen(<SidebarNavigator />);
    // Shared-handle DOM tests own dblclick delivery; exercise this consumer's real reset binding.
    const handle = getResizableSidebarPane(screen.tree).find(node => typeof node.props.interactionProps?.onDoubleClick === 'function');
    await act(async () => { handle.props.interactionProps.onDoubleClick(); });
    expect(mockLocalSettingsStore.sidebarWidthPx).toBe(HAPPIER_SHELL_COLUMN_DEFAULT_WIDTH_PX);
    expect(widthOf(getSidebar(screen.tree))).toBe(HAPPIER_SHELL_COLUMN_DEFAULT_WIDTH_PX);
  });

  it('keeps literal pixel preferences across window changes and clamps only the rendered width', async () => {
    mockLocalSettingsStore.setSidebarWidthPx(650);
    hoistedState.mockWindowDimensions = { width: 1200, height: 900 };
    const { SidebarNavigator } = await import('./SidebarNavigator');
    const screen = await renderScreen(<SidebarNavigator />);
    expect(widthOf(getSidebar(screen.tree))).toBe(600);
    expect(mockLocalSettingsStore.sidebarWidthPx).toBe(650);
    await act(async () => {
      hoistedState.mockWindowDimensions = { width: 2560, height: 900 };
      for (const listener of hoistedState.dimensionListeners) listener();
    });
    expect(widthOf(getSidebar(screen.tree))).toBe(650);
    expect(mockLocalSettingsStore.sidebarWidthPx).toBe(650);
  });

  it('does not hide while the pointer is between the minimum and its collapse threshold', async () => {
    const { SidebarNavigator } = await import('./SidebarNavigator');
    const screen = await renderScreen(<SidebarNavigator />);
    const pane = getResizableSidebarPane(screen.tree);
    await act(async () => {
      pane.props.onDragWidthPx(SIDEBAR_DOCK_MIN_WIDTH_PX, {
        attemptedSizePx: SIDEBAR_DOCK_MIN_WIDTH_PX - 1,
        clampedSizePx: SIDEBAR_DOCK_MIN_WIDTH_PX,
        exceededMinPx: true,
        exceededMaxPx: false,
        overshootPx: -1,
        collapseArmed: false,
      });
    });
    expect(mockLocalSettingsStore.sidebarCollapsed).toBe(false);
    expect(getSidebar(screen.tree)).toBeDefined();
  });
  afterEach(async () => {
    try {
      standardCleanup();
      hoistedState.mockPlatformOS = 'web';
      await account?.dispose();
      storage.setState(initialStorage, true);
    } finally {
      browserStorage?.restore();
      browserDom?.window.close();
    }
  });
  beforeEach(async () => {
    vi.unstubAllGlobals();
    browserDom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' });
    vi.stubGlobal('window', browserDom.window);
    vi.stubGlobal('document', browserDom.window.document);
    browserStorage = installLocalStorageMock();
    hoistedState.mockPlatformOS = 'web';
    act(() => {
      mockLocalSettingsStore.setSidebarCollapsed(false);
      mockLocalSettingsStore.setSidebarWidthPx(320);
    });
    vi.mocked(Modal.alert).mockClear();
    vi.mocked(Modal.confirm).mockReset();
    account = await createSecretSettingsTestHarness({ token: createAccountTokenForTests('account-a', { currentAccount: true }), settings: settingsParse({
      actionsSettingsV1: { v: 1, actions: { 'settings.set': { disabledSurfaces: ['ui'] } } },
    }) });
    hoistedState.mockPlatformOS = 'web';
    storage.getState().applyLocalSettings({ navigationPresentation: 'rail' }, { source: 'ui' });
    hoistedState.mockWindowDimensions = { width: 1000, height: 800 };
    hoistedState.mockPathname = '/';
    hoistedState.mockSegments = ['(app)'];
    hoistedState.routerReplaceMock.mockReset();
  });

  it.each(['web', 'ios'] as const)('preserves the mounted navigator across responsive layouts on %s', async (platform) => {
    hoistedState.mockPlatformOS = platform;
    hoistedState.mockWindowDimensions = { width: 1280, height: 577 };
    const { SidebarNavigator } = await import('./SidebarNavigator');
    const { Stack } = await import('expo-router');
    const screen = await renderScreen(<SidebarNavigator />);
    const navigator = screen.tree.findByType(Stack);
    for (const dimensions of [{ width: 1440, height: 1007 }, { width: 1280, height: 577 }]) {
      await act(async () => {
        hoistedState.mockWindowDimensions = dimensions;
        for (const listener of hoistedState.dimensionListeners) listener();
      });
      expect(screen.tree.findByType(Stack) === navigator).toBe(true);
    }
  });

  it('gives the Settings page the column space back when its navigation sidebar is disabled', async () => {
    hoistedState.mockPathname = '/settings/appearance';
    hoistedState.mockSegments = ['(app)', 'settings', 'appearance'];
    storage.getState().applyLocalSettings({ settingsNavSidebarEnabled: true }, { source: 'ui' });
    const { SidebarNavigator } = await import('./SidebarNavigator');
    const { AppShellMaterialFrame } = await import('./AppShellMaterialFrame');
    const { Stack } = await import('expo-router');
    const screen = await renderScreen(<SidebarNavigator />);
    const navigator = screen.tree.findByType(Stack);
    const pageLeft = () => screen.tree.findByType(AppShellMaterialFrame).props.leftOffsetPx;

    expect(columnPresented(screen.tree)).toBe(true);
    expect(pageLeft()).toBe(APP_RAIL_WIDTH_PX + 320);

    await act(async () => {
      storage.getState().applyLocalSettings({ settingsNavSidebarEnabled: false }, { source: 'ui' });
    });
    expect(columnPresented(screen.tree)).toBe(false);
    expect(pageLeft()).toBe(APP_RAIL_WIDTH_PX);
    expect(screen.tree.findByType(Stack) === navigator).toBe(true);

    await act(async () => {
      storage.getState().applyLocalSettings({ settingsNavSidebarEnabled: true }, { source: 'ui' });
    });
    expect(columnPresented(screen.tree)).toBe(true);
    expect(pageLeft()).toBe(APP_RAIL_WIDTH_PX + 320);
  });

  it.each([
    ['sidebarTop', 'app-sidebar-nav:sessions'],
    ['sidebarBottom', 'app-rail:sessions'],
  ] as const)('keeps Sessions and the destinations in the column with Settings sidebar disabled in %s', async (presentation, sessionsDestinationId) => {
    hoistedState.mockPathname = '/settings/appearance';
    hoistedState.mockSegments = ['(app)', 'settings', 'appearance'];
    storage.getState().applyLocalSettings({
      navigationPresentation: presentation,
      settingsNavSidebarEnabled: true,
    }, { source: 'ui' });
    const { SidebarNavigator } = await import('./SidebarNavigator');
    const { AppShellMaterialFrame } = await import('./AppShellMaterialFrame');
    const { AppShellColumn } = await import('./appRail/AppShellColumn');
    const screen = await renderScreen(<SidebarNavigator />);
    const pageLeft = () => screen.tree.findByType(AppShellMaterialFrame).props.leftOffsetPx;

    expect(getSidebar(screen.tree).findAllByType(AppShellColumn).map((node) => node.props.column))
      .toContainEqual({ kind: 'builtin', id: 'settings' });
    expect(pageLeft()).toBe(320);

    await act(async () => {
      storage.getState().applyLocalSettings({ settingsNavSidebarEnabled: false }, { source: 'ui' });
    });

    expect(columnPresented(screen.tree)).toBe(true);
    expect(pageLeft()).toBe(320);
    expect(getSidebar(screen.tree).findByType(AppShellColumn).props.column).toEqual({ kind: 'builtin', id: 'sessions' });
    expect(screen.findByTestId(sessionsDestinationId)).toBeTruthy();
    expect(screen.findByTestId('app-rail')).toBeNull();
  });

  it('keeps the Sessions column available with the Settings sidebar disabled', async () => {
    storage.getState().applyLocalSettings({ settingsNavSidebarEnabled: false }, { source: 'ui' });
    const { SidebarNavigator } = await import('./SidebarNavigator');
    const screen = await renderScreen(<SidebarNavigator />);
    expect(columnPresented(screen.tree)).toBe(true);
    expect(widthOf(getSidebar(screen.tree))).toBe(320);
  });

  it('keeps public setup routes free of sidebar chrome', async () => {
    hoistedState.mockPathname = '/setup';
    hoistedState.mockSegments = ['(app)', 'setup'];
    const { SidebarNavigator } = await import('./SidebarNavigator');
    const { Stack } = await import('expo-router');
    const screen = await renderScreen(<SidebarNavigator />);
    expect(screen.tree.findByType(Stack)).toBeDefined();
    expect(screen.tree.findAllByProps({ testID: 'navigation-sidebar' })).toHaveLength(0);
  });

  it.each(['activity-overlay', 'pet-overlay', 'capture', 'capture-selection'])('keeps the dedicated %s presenter transparent and free of sidebar chrome', async route => {
    vi.stubGlobal('isTauri', true);
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke: createDesktopSecureStorageBoundary().invoke });
    vi.stubGlobal('window', { location: { href: `http://localhost/desktop/${route}` } });
    const addEventListener = vi.fn();
    vi.stubGlobal('document', { addEventListener, removeEventListener: vi.fn() });
    const { SidebarNavigator } = await import('./SidebarNavigator');
    const { Stack } = await import('expo-router');
    const { StyleSheet } = await import('react-native');
    const screen = await renderScreen(<SidebarNavigator />);
    expect(screen.tree.findAllByProps({ testID: 'navigation-sidebar' })).toHaveLength(0);
    expect(screen.tree.findByType(Stack).props.screenOptions.contentStyle.backgroundColor).toBe('transparent');
    // Stack is empty in this harness: every painted host here belongs to the window backing.
    const backgrounds = screen.tree.findAll(node => typeof node.type === 'string').flatMap(node => {
      const color = StyleSheet.flatten(node.props.style)?.backgroundColor;
      return color && color !== 'transparent' ? [color] : [];
    });
    expect(backgrounds).toEqual([]);
    expect(addEventListener).not.toHaveBeenCalledWith('mousedown', expect.any(Function), true);
  });

  it('stops wheel propagation on web so sidebar scrolling is not blocked by document scroll-lock listeners', async () => {
    const { SidebarNavigator } = await import('./SidebarNavigator');
    let tree!: renderer.ReactTestRenderer;

    tree = (await renderScreen(<SidebarNavigator />)).tree;

    const wheelBoundary = tree.root.find((node) => {
      return (node.type as any) === 'View' && typeof (node.props as any)?.onWheel === 'function';
    });

    const stopPropagation = vi.fn();
    wheelBoundary.props.onWheel({ stopPropagation });
    expect(stopPropagation).toHaveBeenCalledTimes(1);
  }, 60_000);

  it('hides the column and keeps the rail when sidebarCollapsed is true', async () => {
    act(() => {
      mockLocalSettingsStore.setSidebarCollapsed(true);
    });

    const { SidebarNavigator } = await import('./SidebarNavigator');
    let tree!: renderer.ReactTestRenderer;

    tree = (await renderScreen(<SidebarNavigator />)).tree;

    expect(tree.root.findAllByProps({ testID: 'navigation-sidebar' })).toHaveLength(0);
    expect(tree.root.findAllByType('AppRail' as any)).toHaveLength(1);
  });

  it('enables the permanent sidebar when min edge is at least 600px', async () => {
    hoistedState.mockWindowDimensions = { width: 800, height: 600 };

    const { SidebarNavigator } = await import('./SidebarNavigator');
    let tree!: renderer.ReactTestRenderer;

    tree = (await renderScreen(<SidebarNavigator />)).tree;

    const sidebar = getSidebar(tree);
    expect(widthOf(sidebar)).toBeGreaterThan(0);
  });

  it('hides the permanent sidebar on a landscape phone below 600px', async () => {
    hoistedState.mockPlatformOS = 'ios';
    hoistedState.mockWindowDimensions = { width: 812, height: 375 };

    const { SidebarNavigator } = await import('./SidebarNavigator');
    let tree!: renderer.ReactTestRenderer;

    tree = (await renderScreen(<SidebarNavigator />)).tree;

    expect(tree.findAllByProps({ testID: 'navigation-sidebar' })).toHaveLength(0);
    expect(tree.root.findAllByType('AppRail' as any)).toHaveLength(0);
  });

  it('keeps the permanent sidebar and rail on a short desktop web window', async () => {
    hoistedState.mockWindowDimensions = { width: 812, height: 375 };

    const { SidebarNavigator } = await import('./SidebarNavigator');
    const { tree } = await renderScreen(<SidebarNavigator />);

    expect(widthOf(getSidebar(tree))).toBeGreaterThan(0);
    expect(tree.root.findAllByType('AppRail' as any)).toHaveLength(1);
  });

  it('keeps the full sidebar when resized down to the minimum width', async () => {
    const { SidebarNavigator } = await import('./SidebarNavigator');
    let tree!: renderer.ReactTestRenderer;

    tree = (await renderScreen(<SidebarNavigator />)).tree;

    expect(mockLocalSettingsStore.sidebarCollapsed).toBe(false);
    const resizablePane = getResizableSidebarPane(tree);

    await act(async () => {
      resizablePane.props.onDragWidthPx(SIDEBAR_DOCK_MIN_WIDTH_PX, {
        attemptedSizePx: SIDEBAR_DOCK_MIN_WIDTH_PX,
        clampedSizePx: SIDEBAR_DOCK_MIN_WIDTH_PX,
        exceededMinPx: false,
        exceededMaxPx: false,
        overshootPx: 0,
        collapseArmed: false,
      });
      resizablePane.props.onCommitWidthPx(SIDEBAR_DOCK_MIN_WIDTH_PX, {
        attemptedSizePx: SIDEBAR_DOCK_MIN_WIDTH_PX,
        clampedSizePx: SIDEBAR_DOCK_MIN_WIDTH_PX,
        exceededMinPx: false,
        exceededMaxPx: false,
        overshootPx: 0,
        collapseArmed: false,
      });
    });

    expect(mockLocalSettingsStore.sidebarCollapsed).toBe(false);
    expect(mockLocalSettingsStore.sidebarWidthPx).toBe(SIDEBAR_DOCK_MIN_WIDTH_PX);

    const sidebar = getSidebar(tree);
    expect(widthOf(sidebar)).toBe(SIDEBAR_DOCK_MIN_WIDTH_PX);
  });

  it('collapses only on release past half the minimum, preserving the stored width for restore', async () => {
    act(() => {
      mockLocalSettingsStore.setSidebarWidthPx(320);
    });

    const pointer = installResizePointerBoundary();
    const { SidebarNavigator } = await import('./SidebarNavigator');
    let tree!: renderer.ReactTestRenderer;

    tree = (await renderActionSidebar(<SidebarNavigator />)).tree;

    const handle = getResizableSidebarPane(tree).findByProps({ accessibilityRole: 'adjustable' });
    await act(async () => { handle.props.onPointerDown({ clientX: 320 }); });
    await act(async () => { pointer('pointermove', Math.floor(SIDEBAR_DOCK_MIN_WIDTH_PX / 2) - 1); });
    expect(mockLocalSettingsStore.sidebarCollapsed).toBe(false);
    await act(async () => { pointer('pointerup', 0); });

    await waitForHomeGovernance(() => expect(mockLocalSettingsStore.sidebarCollapsed).toBe(true));
    expect(columnPresented(tree)).toBe(false);
    expect(tree.root.findAllByType('AppRail' as any)).toHaveLength(1);
    expect(mockLocalSettingsStore.sidebarWidthPx).toBe(320);
    await tree.pressByTestIdAsync('app-shell-column-toggle');
    await waitForHomeGovernance(() => expect(mockLocalSettingsStore.sidebarCollapsed).toBe(false));
    expect(widthOf(getSidebar(tree))).toBe(320);
  });

  it("stands the open destination's column beside the page, and none beside a full-page destination", async () => {
    const { SidebarNavigator } = await import('./SidebarNavigator');
    const at = async (pathname: string) => {
      hoistedState.mockPathname = pathname;
      const tree = (await renderScreen(<SidebarNavigator />)).tree;
      const column = tree.root.findAllByType('AppShellColumn' as any)[0]?.props.column ?? null;
      act(() => tree.unmount());
      return column;
    };
    expect(await at('/')).toEqual({ kind: 'builtin', id: 'sessions' });
    expect(await at('/settings/appearance')).toEqual({ kind: 'builtin', id: 'settings' });
    expect(await at('/settings/home/srv-1/people')).toEqual({ kind: 'builtin', id: 'settings' });
    expect(await at('/plugins')).toEqual({ kind: 'builtin', id: 'plugins' });
    expect(await at('/projects/ws-1')).toEqual({ kind: 'builtin', id: 'projects' });
    // A full-page destination stands no column: the column slot is not mounted.
    expect(await at('/search')).toBeNull();
  });

  it('remembers Workflow list visibility per fitting layout without changing settings', async () => {
    const { SidebarNavigator } = await import('./SidebarNavigator');
    const { primeServerFeaturesSnapshot, deleteServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
    const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
    const serverId = getActiveServerSnapshot().serverId;
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features: createRootLayoutFeaturesResponse() } });
    hoistedState.mockPathname = '/workflows/new';
    hoistedState.mockWindowDimensions = { width: 1440, height: 900 };
    const screen = await renderActionSidebar(<SidebarNavigator />);
    const resize = (width: number) => act(async () => {
      hoistedState.mockWindowDimensions = { width, height: 900 };
      for (const listener of hoistedState.dimensionListeners) listener();
    });
    try {
      expect(screen.findByTestId('app-shell-column-toggle')).not.toBeNull();
      expect(columnPresented(screen.tree)).toBe(false);
      await resize(1920);
      expect(columnPresented(screen.tree)).toBe(true);
      await resize(1440);
      expect(columnPresented(screen.tree)).toBe(false);
      const settingsBeforeToggle = storage.getState().localSettings;
      await screen.pressByTestIdAsync('app-shell-column-toggle');
      await waitForHomeGovernance(() => expect(columnPresented(screen.tree)).toBe(true));
      expect(storage.getState().localSettings).toBe(settingsBeforeToggle);
      await resize(1200);
      expect(columnPresented(screen.tree)).toBe(true);
      await resize(1920);
      expect(columnPresented(screen.tree)).toBe(true);
      await screen.pressByTestIdAsync('app-shell-column-toggle');
      await waitForHomeGovernance(() => expect(columnPresented(screen.tree)).toBe(false));
      await resize(1440);
      expect(columnPresented(screen.tree)).toBe(true);
      expect(mockLocalSettingsStore.sidebarCollapsed).toBe(false);
    } finally {
      await screen.unmount();
    }
    const reopened = await renderActionSidebar(<SidebarNavigator />);
    try {
      await resize(1920);
      expect(reopened.findByTestId('app-shell-column-toggle')).not.toBeNull();
      expect(columnPresented(reopened.tree)).toBe(false);
    } finally {
      await reopened.unmount();
      deleteServerFeaturesSnapshot({ serverId });
    }
  });

  it('toggles the column from the title strip and keeps the rail', async () => {
    const { SidebarNavigator } = await import('./SidebarNavigator');
    const tree = (await renderActionSidebar(<SidebarNavigator />)).tree;
    const settingsBeforeToggle = storage.getState().localSettings;

    await act(async () => {
      await tree.pressByTestIdAsync('app-shell-column-toggle');
    });
    await waitForHomeGovernance(() => expect(mockLocalSettingsStore.sidebarCollapsed).toBe(true));
    expect(storage.getState().localSettings).toBe(settingsBeforeToggle);
    expect(columnPresented(tree)).toBe(false);
    expect(tree.root.findAllByType('AppRail' as any)).toHaveLength(1);

    await act(async () => {
      await tree.pressByTestIdAsync('app-shell-column-toggle');
    });
    await waitForHomeGovernance(() => expect(mockLocalSettingsStore.sidebarCollapsed).toBe(false));
    expect(getSidebar(tree)).toBeDefined();
  });

  it('admits the real title-strip toggle through shell.column.set under Off, Ask and Allowed', async () => {
    await act(async () => account.replaceSettings(settingsParse({ ...account.persistedSettings,
      actionsSettingsV1: { v: 1, actions: { 'shell.column.set': { disabledSurfaces: ['ui'] } } },
    })));
    const { SidebarNavigator } = await import('./SidebarNavigator');
    const screen = await renderActionSidebar(<SidebarNavigator />);
    await screen.pressByTestIdAsync('app-shell-column-toggle');
    await waitForHomeGovernance(() => expect(Modal.alert).toHaveBeenCalledWith(
      'actionConfirmations.turnedOffTitle', 'actionConfirmations.turnedOffMessage', expect.any(Array),
    ));
    expect(mockLocalSettingsStore.sidebarCollapsed).toBe(false);
    expect(account.artifacts.list()).toHaveLength(0);
    await act(async () => account.replaceSettings(settingsParse({ ...account.persistedSettings,
      actionsSettingsV1: { v: 1, actions: { 'shell.column.set': { approvalRequiredSurfaces: ['ui'] } } },
    })));
    const personChoice = createDeferred<boolean>();
    vi.mocked(Modal.confirm).mockReturnValueOnce(personChoice.promise);
    await screen.pressByTestIdAsync('app-shell-column-toggle');
    await waitForHomeGovernance(() => expect(Modal.confirm).toHaveBeenCalledTimes(1));
    expect(mockLocalSettingsStore.sidebarCollapsed).toBe(false);
    expect(account.artifacts.list()).toHaveLength(0);
    await act(async () => { personChoice.resolve(true); });
    await waitForHomeGovernance(() => expect(mockLocalSettingsStore.sidebarCollapsed).toBe(true));
    await act(async () => account.replaceSettings(settingsParse({ ...account.persistedSettings,
      actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'shell.column.set': ['ui'] } },
    })));
    await screen.pressByTestIdAsync('app-shell-column-toggle');
    await waitForHomeGovernance(() => expect(mockLocalSettingsStore.sidebarCollapsed).toBe(false));
    expect(Modal.confirm).toHaveBeenCalledTimes(1);
    expect(account.artifacts.list()).toHaveLength(0);
    expect(screen.findAllByType('AppRail')).toHaveLength(1);
  });

  it('retires the real title-strip toggle when its Account scope is replaced', async () => {
    const { SidebarNavigator } = await import('./SidebarNavigator');
    const screen = await renderScreen(<SidebarNavigator />);
    const press = screen.tree.find(node => typeof node.props.onToggleColumn === 'function').props.onToggleColumn;
    await act(async () => {
      await account.dispose();
      account = await createSecretSettingsTestHarness({
        token: `e30.${Buffer.from(JSON.stringify({ sub: 'account-b' })).toString('base64url')}.signature`,
        settings: settingsParse({ actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'shell.column.set': ['ui'] } } }),
      });
    });
    await act(async () => { await press(); });
    expect(mockLocalSettingsStore.sidebarCollapsed).toBe(false);
    expect(account.artifacts.list()).toHaveLength(0);
  });

  it('disarms a drag when it returns above half the minimum and commits the minimum', async () => {
    act(() => {
      mockLocalSettingsStore.setSidebarWidthPx(320);
    });

    const pointer = installResizePointerBoundary();
    const { SidebarNavigator } = await import('./SidebarNavigator');
    let tree!: renderer.ReactTestRenderer;

    tree = (await renderScreen(<SidebarNavigator />)).tree;

    const handle = getResizableSidebarPane(tree).findByProps({ accessibilityRole: 'adjustable' });
    await act(async () => { handle.props.onPointerDown({ clientX: 320 }); });
    await act(async () => { pointer('pointermove', 0); });
    await act(async () => { pointer('pointermove', SIDEBAR_DOCK_MIN_WIDTH_PX - 1); });
    await act(async () => { pointer('pointerup', SIDEBAR_DOCK_MIN_WIDTH_PX - 1); });
    expect(mockLocalSettingsStore.sidebarCollapsed).toBe(false);
    expect(mockLocalSettingsStore.sidebarWidthPx).toBe(SIDEBAR_DOCK_MIN_WIDTH_PX);
    expect(widthOf(getSidebar(tree))).toBe(SIDEBAR_DOCK_MIN_WIDTH_PX);
  });

  it('keeps the sidebar and navigator independent of hiding the main pane', async () => {
    hoistedState.mockPathname = '/session/s1';
    const { SidebarNavigator } = await import('./SidebarNavigator');
    const { AppPaneProvider, useAppPaneContext } = await import('@/components/appShell/panes/AppPaneProvider');
    let pane: ReturnType<typeof useAppPaneContext> | undefined;
    function PaneProbe() { pane = useAppPaneContext(); return null; }
    const tree = (await renderScreen(<AppPaneProvider><SidebarNavigator /><PaneProbe /></AppPaneProvider>)).tree;

    const { Stack } = await import('expo-router');
    const navigator = tree.root.findByType(Stack);

    const sidebarBefore = getSidebar(tree);
    expect(widthOf(sidebarBefore)).toBeGreaterThan(0);

    await act(async () => {
      pane?.dispatch({ type: 'openRight', scopeId: 'session:s1', tabId: 'files' });
      pane?.dispatch({ type: 'setMainHidden', scopeId: 'session:s1', hidden: true });
    });
    expect(pane?.state.scopes['session:s1']?.mainHidden).toBe(true);

    // Hiding main preserves both the navigator and the independent navigation preference.
    expect(tree.root.findByType(Stack) === navigator).toBe(true);

    expect(widthOf(getSidebar(tree))).toBeGreaterThan(0);
    expect(tree.root.findAllByType('AppRail' as any)).toHaveLength(1);

    const expandButton = tree.findByTestId('app-shell-column-toggle');
    await act(async () => {
      await pressTestInstanceAsync(expandButton);
    });

    expect(pane?.state.scopes['session:s1']?.mainHidden).toBe(true);
    expect(mockLocalSettingsStore.sidebarCollapsed).toBe(true);
  });

  it('keeps the terminal link navigator mounted and reveals Home chrome when Home opens', async () => {
    hoistedState.mockPathname = '/terminal/connect';
    hoistedState.mockSegments = ['(app)', 'terminal', 'connect'];
    storage.setState({ isDataReady: false });

    const { SidebarNavigator } = await import('./SidebarNavigator');
    const { Stack } = await import('expo-router');
    const { tree } = await renderScreen(<SidebarNavigator />);
    const navigator = tree.root.findByType(Stack);
    expect(tree.root.findAllByProps({ testID: 'navigation-sidebar' })).toHaveLength(0);
    expect(tree.root.findAllByType('AppRail' as any)).toHaveLength(0);
    expect(tree.root.findAllByType('AppShellColumn' as any)).toHaveLength(0);

    await act(async () => storage.setState({ isDataReady: true }));

    expect(tree.root.findByType(Stack)).toBe(navigator);
    expect(tree.root.findAllByType('AppRail' as any)).toHaveLength(1);
  });
});
