// @vitest-environment jsdom
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { createNavigationPropMock } from '@/dev/testkit/mocks/reactNavigation';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

const WINDOW_HEIGHT = 900;
// The router boundary reports the page the test navigates to.
const route = vi.hoisted(() => ({ pathname: '/' }));

// jsdom has no layout engine: the browser boundary answers where each page's column stands.
vi.hoisted(() => {
  // Like a browser, report a target only when its size differs from the last report.
  const reported = new WeakMap<Element, string>();
  class ImmediateResizeObserver {
    constructor(private readonly callback: ResizeObserverCallback) {}
    observe(target: Element) {
      queueMicrotask(() => {
        const box = target.getBoundingClientRect();
        const size = `${box.left},${box.width},${box.height}`;
        if (reported.get(target) === size) return;
        reported.set(target, size);
        this.callback(
          [{ target } as ResizeObserverEntry],
          this as unknown as ResizeObserver,
        );
      });
    }
    unobserve() {}
    disconnect() {}
  }
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver =
    ImmediateResizeObserver;
});

vi.mock('react-native', async () => ({
  ...(await (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock()),
  useWindowDimensions: () => ({
    width: 1440,
    height: WINDOW_HEIGHT,
    scale: 1,
    fontScale: 1,
  }),
  // The desktop window, for the layout owners that read it outside render.
  Dimensions: {
    get: () => ({ width: 1440, height: WINDOW_HEIGHT, scale: 1, fontScale: 1 }),
    addEventListener: () => ({ remove: () => {} }),
  },
}));
vi.mock(
  '@/components/ui/forms/MultiTextInput',
  async () => await import('@/components/ui/forms/MultiTextInput.web'),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('react-native-reanimated', async () => {
  const { createReanimatedModuleMock } =
    await import('@/dev/testkit/mocks/reanimated');
  const { View, Text, ScrollView } =
    await (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock();
  const mock = createReanimatedModuleMock({ settleTimingCallbacks: true });
  const animated = { ...mock.default, View, Text, ScrollView };
  return { ...mock, ...animated, default: animated };
});
vi.mock('react-native-safe-area-context', async () =>
  (
    await import('@/dev/testkit/mocks/safeAreaContext')
  ).createSafeAreaContextMock(),
);
vi.mock(
  'expo-router',
  async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
      pathname: () => route.pathname,
    }).module,
);
vi.mock('expo-linear-gradient', () => ({ LinearGradient: 'div' }));
vi.mock('@react-native-masked-view/masked-view', () => ({ default: 'div' }));
vi.mock('expo-glass-effect', () => ({ isLiquidGlassAvailable: () => false }));
vi.mock('expo-blur', () => ({ BlurView: 'div' }));
vi.mock('@expo/vector-icons', async () =>
  (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock(),
);

const account = createProviderSettingsAccountHarness();
await loadSyncSingletonForTests();
const { NewSessionDockedHost } = await import('./NewSessionDockedHost');
const {
  NewSessionShellHostProvider,
  useNewSessionShellHost,
  useOpenNewSession,
} = await import('../navigation/newSessionEntry');
const { NavigationContext } = await import('expo-router/build/react-navigation/native/index');
const { CurrentRouteLocationProvider, readCurrentRouteLocation } = await import('@/components/appShell/workspace/currentRouteLocation');
const { MULTI_PANE_MAIN_COLUMN_TEST_ID } = await import('@/components/ui/panels/multiPaneTestIds');
const { HeaderHeightContext } = await import('@react-navigation/elements');
const { SessionCockpitChromeRegistryProvider } =
  await import('@/components/workspaceCockpit/session/SessionCockpitChromeRegistry');
const { KeyboardShortcutProvider } =
  await import('@/keyboard/KeyboardShortcutProvider');
await import('../NewSessionScreen');

afterEach(async () => {
  await account.reset();
});

let shell: ReturnType<typeof useNewSessionShellHost> = null;
let navigate!: (page: Page) => void;
type Page = Readonly<{ pathname: string; left: number; width: number }>;
const HOME: Page = { pathname: '/', left: 240, width: 1200 };
const SESSION_WITH_PANEL: Page = { pathname: '/session/s1', left: 520, width: 560 };

function Open() {
  const open = useOpenNewSession();
  shell = useNewSessionShellHost();
  return <button type="button" data-testid="open-dock" onClick={() => open()}>New session</button>;
}

function App() {
  const [page, setPage] = React.useState(HOME);
  navigate = (next) => {
    route.pathname = next.pathname;
    setPage(next);
  };
  const location = React.useMemo(() => readCurrentRouteLocation(page.pathname, {}), [page]);
  return (
    <CurrentRouteLocationProvider value={location}>
      <NavigationContext.Provider value={createNavigationPropMock()}>
        <HeaderHeightContext.Provider value={0}>
          <KeyboardShortcutProvider handlers={{}}>
            <NewSessionShellHostProvider>
              <SessionCockpitChromeRegistryProvider>
                <NewSessionDockedHost>
                  <Open />
                  <div key={page.pathname} data-testid={MULTI_PANE_MAIN_COLUMN_TEST_ID} data-left={page.left} data-width={page.width} />
                </NewSessionDockedHost>
              </SessionCockpitChromeRegistryProvider>
            </NewSessionShellHostProvider>
          </KeyboardShortcutProvider>
        </HeaderHeightContext.Provider>
      </NavigationContext.Provider>
    </CurrentRouteLocationProvider>
  );
}

it('keeps the open dock where it is when the next page has another column, and seats it there when opened again', async () => {
  await account.restore({ settings: { newSessionPresentationModeV1: 'docked', glassPreset: 'solid' } });
  const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const left = this.isConnected ? Number(this.dataset.left ?? 0) : 0;
    const width = this.isConnected ? Number(this.dataset.width ?? 0) : 0;
    return new DOMRect(left, 0, width, width > 0 ? WINDOW_HEIGHT : 0);
  });
  // jsdom's Range has no geometry; the composer's reading anchor measures one on focus.
  Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: () => new DOMRect() });
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  /** The seat's left edge in the window: the first ancestor of the dock that is inset by it. */
  const seatLeft = () => {
    for (let node = host.querySelector<HTMLElement>('[data-testid="new-session-docked-host"]'); node; node = node.parentElement) {
      if (node.style.marginLeft) return Number.parseFloat(node.style.marginLeft);
    }
    return null;
  };
  try {
    await React.act(async () => root.render(<App />));
    await React.act(async () => host.querySelector<HTMLElement>('[data-testid="open-dock"]')!.click());
    await vi.waitFor(() => expect(seatLeft()).toBe(HOME.left));

    await React.act(async () => navigate(SESSION_WITH_PANEL));
    await React.act(async () => { await new Promise((settle) => setTimeout(settle, 50)); });
    expect(shell!.visible).toBe(true);
    expect(seatLeft()).toBe(HOME.left);

    await React.act(async () => host.querySelector<HTMLElement>('[data-testid="open-dock"]')!.click());
    await vi.waitFor(() => expect(seatLeft()).toBe(SESSION_WITH_PANEL.left));
  } finally {
    await React.act(async () => root.unmount());
    host.remove();
    rect.mockRestore();
    delete (Range.prototype as { getBoundingClientRect?: unknown }).getBoundingClientRect;
    shell = null;
    route.pathname = '/';
  }
});
