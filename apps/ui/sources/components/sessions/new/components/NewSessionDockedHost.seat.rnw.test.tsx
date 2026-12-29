// @vitest-environment jsdom
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { createNavigationPropMock } from '@/dev/testkit/mocks/reactNavigation';
import { loadPreparedSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

const WINDOW_HEIGHT = 900;
// The router boundary reports the page the test navigates to.
const route = vi.hoisted(() => ({ pathname: '/' }));
const viewport = vi.hoisted(() => ({ width: 1440 }));

function subscribeToViewport(listener: () => void) {
  window.addEventListener('resize', listener);
  return () => window.removeEventListener('resize', listener);
}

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
    width: React.useSyncExternalStore(subscribeToViewport, () => viewport.width),
    height: WINDOW_HEIGHT,
    scale: 1,
    fontScale: 1,
  }),
  // The desktop window, for the layout owners that read it outside render.
  Dimensions: {
    get: () => ({ width: viewport.width, height: WINDOW_HEIGHT, scale: 1, fontScale: 1 }),
    addEventListener: () => ({ remove: () => {} }),
  },
}));
vi.mock(
  '@/components/ui/forms/MultiTextInput',
  async () => await import('@/components/ui/forms/MultiTextInput.web'),
);
// Match Metro's web resolution for the dock frame in this RNW fixture.
vi.mock('./NewSessionDockMoveFrame', async () => await import('./NewSessionDockMoveFrame.web'));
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
await loadPreparedSyncSingletonForTests({ prepareSessionDrafts: true });
const { NewSessionDockedHost } = await import('./NewSessionDockedHost');
const {
  NewSessionShellHostProvider,
  useNewSessionShellHost,
  useOpenNewSession,
} = await import('../navigation/newSessionEntry');
const { NavigationContext } = await import('expo-router/build/react-navigation/native/index');
const { CurrentRouteLocationProvider, readCurrentRouteLocation } = await import('@/components/appShell/workspace/currentRouteLocation');
const { OVERLAY_CAPSULE_BUTTON_SIZE } = await import('@/components/ui/overlays/OverlayCapsuleButton');
const { MULTI_PANE_MAIN_COLUMN_TEST_ID } = await import('@/components/ui/panels/multiPaneTestIds');
const { HeaderHeightContext } = await import('@react-navigation/elements');
const { APP_SHELL_CONTENT_SHEET_TEST_ID } = await import('@/components/navigation/shell/desktopChrome/desktopChromeMetrics');
const { useSessionViewContentBottomSpacing } = await import('@/components/sessions/shell/view/useSessionViewContentBottomSpacing');
const { SESSION_VIEW_AGENT_INPUT_OUTER_BOTTOM_PADDING_PX } = await import('@/components/sessions/shell/view/resolveSessionViewContentBottomSpacing');
const { SessionCockpitChromeRegistryProvider, useReportSessionCockpitComposerChromeHeight, useSessionCockpitComposerRects } =
  await import('@/components/workspaceCockpit/session/SessionCockpitChromeRegistry');
const { KeyboardShortcutProvider } =
  await import('@/keyboard/KeyboardShortcutProvider');
await import('../NewSessionScreen');

afterEach(async () => {
  await account.reset();
});

let shell: ReturnType<typeof useNewSessionShellHost> = null;
let navigate!: (page: Page) => void;
type Page = Readonly<{ pathname: string; left: number; width: number; loading?: boolean }>;
const HOME: Page = { pathname: '/', left: 240, width: 1200 };
const SESSION_WITH_PANEL: Page = { pathname: '/session/s1', left: 520, width: 560 };

function Open() {
  const open = useOpenNewSession();
  shell = useNewSessionShellHost();
  return <button type="button" data-testid="open-dock" onClick={() => open()}>New session</button>;
}

/** A Session page's column: its chat keeps the shared room under its composer, and reports that composer. */
function PageColumn({ page }: Readonly<{ page: Page }>) {
  const report = useReportSessionCockpitComposerChromeHeight(page.pathname !== '/');
  const room = useSessionViewContentBottomSpacing(page.width) + SESSION_VIEW_AGENT_INPUT_OUTER_BOTTOM_PADDING_PX;
  React.useEffect(() => report(100, 100, 0, { x: page.left, y: 700, width: page.width, height: 100, centred: true }), [page, report]);
  return <div data-testid={MULTI_PANE_MAIN_COLUMN_TEST_ID} data-left={page.left} data-width={page.width} data-room={room} />;
}

function OverlayDockRect() {
  const rect = useSessionCockpitComposerRects().find(value => !value.centred);
  return <div data-testid="overlay-dock-rect" data-x={rect?.x} data-width={rect?.width} />;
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
                <OverlayDockRect />
                <NewSessionDockedHost>
                  <Open />
                  <div data-testid={APP_SHELL_CONTENT_SHEET_TEST_ID} data-left={HOME.left} data-width={HOME.width} />
                  {page.loading ? null : <PageColumn key={page.pathname} page={page} />}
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

it('rests the folded dock under the chat composer of a Session whose side panel leaves it a narrow column', async () => {
  await account.restore({ settings: { newSessionPresentationModeV1: 'docked', glassPreset: 'solid' } });
  const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const left = this.isConnected ? Number(this.dataset.left ?? 0) : 0;
    const width = this.isConnected ? Number(this.dataset.width ?? 0) : 0;
    return new DOMRect(left, 0, width, width > 0 ? WINDOW_HEIGHT : 0);
  });
  Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: () => new DOMRect() });
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  const pill = () => host.querySelector<HTMLElement>('[data-testid="new-session-docked-pill"]');
  const pillSeat = () => {
    for (let node = pill(); node; node = node.parentElement) if (node.style.left) return node.style;
    return null;
  };
  const settle = () => React.act(async () => { await new Promise((done) => setTimeout(done, 50)); });
  try {
    await React.act(async () => root.render(<App />));
    await React.act(async () => host.querySelector<HTMLElement>('[data-testid="open-dock"]')!.click());
    await React.act(async () => shell!.collapse());
    await vi.waitFor(() => expect(pill()).not.toBeNull());
    // The Session's page draws after the navigation to it, with its side panel already open.
    await React.act(async () => navigate({ ...SESSION_WITH_PANEL, loading: true }));
    await settle();
    await React.act(async () => navigate(SESSION_WITH_PANEL));
    await settle();

    expect(pillSeat()?.left).toBe(`${SESSION_WITH_PANEL.left}px`);
    expect(pillSeat()?.width).toBe(`${SESSION_WITH_PANEL.width}px`);
    const room = Number(host.querySelector<HTMLElement>(`[data-testid="${MULTI_PANE_MAIN_COLUMN_TEST_ID}"]`)!.dataset.room);
    expect(Number.parseFloat(pillSeat()!.bottom) + OVERLAY_CAPSULE_BUTTON_SIZE).toBeLessThanOrEqual(room);
  } finally {
    await React.act(async () => root.unmount());
    host.remove();
    rect.mockRestore();
    delete (Range.prototype as { getBoundingClientRect?: unknown }).getBoundingClientRect;
    shell = null;
    route.pathname = '/';
  }
});

it('leaves a folded dock to New when the window narrows to a phone, whose tab bar would cover the pill', async () => {
  await account.restore({ settings: { newSessionPresentationModeV1: 'docked', glassPreset: 'solid' } });
  Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: () => new DOMRect() });
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  const pill = () => host.querySelector('[data-testid="new-session-docked-pill"]');
  const resizeTo = async (width: number) => {
    viewport.width = width;
    await React.act(async () => { window.dispatchEvent(new Event('resize')); root.render(<App />); });
  };
  try {
    await React.act(async () => root.render(<App />));
    await React.act(async () => host.querySelector<HTMLElement>('[data-testid="open-dock"]')!.click());
    const draftId = shell!.host.params.draftId;
    await React.act(async () => shell!.collapse());
    await vi.waitFor(() => expect(pill()).not.toBeNull());

    await resizeTo(390);
    await vi.waitFor(() => expect(pill()).toBeNull());
    await React.act(async () => host.querySelector<HTMLElement>('[data-testid="open-dock"]')!.click());
    expect(shell).toMatchObject({ visible: true, collapsed: false });
    expect(shell!.host.params.draftId).toBe(draftId);
  } finally {
    viewport.width = 1440;
    await React.act(async () => root.unmount());
    host.remove();
    delete (Range.prototype as { getBoundingClientRect?: unknown }).getBoundingClientRect;
    shell = null;
    route.pathname = '/';
  }
});

it('reports the painted dock edge to overlays when a moved dock is clamped by a narrower window', async () => {
  await account.restore({ settings: { newSessionPresentationModeV1: 'docked', glassPreset: 'solid' } });
  const offsetHeight = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.dataset.testid === 'new-session-docked-host' ? 240 : 0;
  });
  const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.dataset.testid === 'new-session-docked-host') return new DOMRect(0, 0, viewport.width, 240);
    const left = this.isConnected ? Number(this.dataset.left ?? 0) : 0;
    const width = this.isConnected ? Number(this.dataset.width ?? 0) : 0;
    return new DOMRect(left, 0, width, width > 0 ? WINDOW_HEIGHT : 0);
  });
  Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: () => new DOMRect() });
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  const dockRect = () => host.querySelector<HTMLElement>('[data-testid="overlay-dock-rect"]')?.dataset;
  const frame = () => host.querySelector<HTMLElement>('[data-testid="new-session-docked-host"]')?.parentElement;
  const pointer = (type: string, x: number, y: number) => React.act(async () => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });
    Object.defineProperties(event, { pointerId: { value: 1 }, isPrimary: { value: true } });
    frame()?.dispatchEvent(event);
  });
  try {
    await React.act(async () => root.render(<App />));
    await React.act(async () => host.querySelector<HTMLElement>('[data-testid="open-dock"]')!.click());
    await vi.waitFor(() => expect(dockRect()?.width).toBeDefined());
    await pointer('pointerdown', 750, 680);
    await pointer('pointermove', 2000, 480);
    await pointer('pointerup', 2000, 480);
    await vi.waitFor(() => expect(frame()?.style.transform).toContain('translate3d'));
    expect(Number(dockRect()?.x) + Number(dockRect()?.width)).toBe(1440);
    viewport.width = 1100;
    await React.act(async () => { window.dispatchEvent(new Event('resize')); });
    const dockWidth = Number(dockRect()?.width);
    const seat = frame()?.parentElement;
    const layoutLeft = Number.parseFloat(seat?.style.marginLeft ?? '') + (Number.parseFloat(seat?.style.width ?? '') - dockWidth) / 2;
    const dragLeft = Number.parseFloat(frame()?.style.transform.match(/translate3d\(([^p]+)px/)?.[1] ?? '');
    const paintedRight = layoutLeft + dragLeft + dockWidth;
    expect(paintedRight).toBe(1100);
    expect(Number(dockRect()?.x) + dockWidth).toBe(paintedRight);
  } finally {
    viewport.width = 1440;
    await React.act(async () => root.unmount());
    host.remove();
    rect.mockRestore();
    offsetHeight.mockRestore();
    delete (Range.prototype as { getBoundingClientRect?: unknown }).getBoundingClientRect;
    shell = null;
    route.pathname = '/';
  }
});
