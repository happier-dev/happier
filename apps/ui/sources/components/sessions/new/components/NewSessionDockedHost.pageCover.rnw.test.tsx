// @vitest-environment jsdom
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { createNavigationPropMock } from '@/dev/testkit/mocks/reactNavigation';
import { loadPreparedSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

const WINDOW_HEIGHT = 900;
const DOCK_HEIGHT = 184;

// jsdom has no layout engine: the browser boundary answers how tall the docked stack is, through the
// ResizeObserver react-native-web reports onLayout from and the box height it then reads.
vi.hoisted(() => {
  class ImmediateResizeObserver {
    constructor(private readonly callback: ResizeObserverCallback) {}
    observe(target: Element) {
      queueMicrotask(() =>
        this.callback(
          [{ target } as ResizeObserverEntry],
          this as unknown as ResizeObserver,
        ),
      );
    }
    unobserve() {}
    disconnect() {}
  }
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver =
    ImmediateResizeObserver;
  // The composer's reading anchor measures text ranges, which jsdom leaves out.
  Range.prototype.getBoundingClientRect ??= () => document.body.getBoundingClientRect();
});

vi.mock('react-native', async () => ({
  ...(await (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock()),
  useWindowDimensions: () => ({
    width: 1440,
    height: WINDOW_HEIGHT,
    scale: 1,
    fontScale: 1,
  }),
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
      pathname: '/',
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
const { NavigationContext } = await import('@react-navigation/native');
const { HeaderHeightContext } = await import('@react-navigation/elements');
const { Text } = await import('react-native');
const { SessionCockpitChromeRegistryProvider } =
  await import('@/components/workspaceCockpit/session/SessionCockpitChromeRegistry');
const { KeyboardShortcutProvider } =
  await import('@/keyboard/KeyboardShortcutProvider');
const { ItemList } = await import('@/components/ui/lists/ItemList');
const { MultiPaneHost } = await import('@/components/ui/panels/MultiPaneHost');
const { FloatingChromeClearedFrame } = await import('@/components/ui/layout/FloatingChromeClearedFrame');
const { RetainedPresentationSlotBinder, RetainedPresentationSlotsProvider } =
  await import('@/components/ui/presentation/retainedPresentationSlots');
const { PagePinnedBar } = await import('@/components/ui/layout/PagePinnedBar');
await import('../NewSessionScreen');

afterEach(async () => {
  await account.reset();
});

let shell: ReturnType<typeof useNewSessionShellHost> = null;
function HomeLikePage() {
  const open = useOpenNewSession();
  shell = useNewSessionShellHost();
  return (
    <>
      <button type="button" data-testid="open-dock" onClick={() => open()}>
        New session
      </button>
      <ItemList testID="home-page">
        <Text testID="home-last-row">Show QR</Text>
      </ItemList>
    </>
  );
}

function bottomPadding(host: HTMLElement): number {
  const scroller = host.querySelector<HTMLElement>(
    '[data-testid="home-page"]',
  )!;
  const content = scroller.firstElementChild as HTMLElement;
  return Number.parseFloat(content.style.paddingBottom || '0');
}

it('lets a scrolling page under the open dock scroll its last row clear of the docked stack, and gives it back on fold and on close', async () => {
  await account.restore({
    settings: { newSessionPresentationModeV1: 'docked', glassPreset: 'solid' },
  });
  const offsetHeight = vi
    .spyOn(HTMLElement.prototype, 'offsetHeight', 'get')
    .mockImplementation(function (this: HTMLElement) {
      return this.dataset.testid === 'new-session-docked-host' ? DOCK_HEIGHT : 0;
    });
  const host = document.createElement('div');
  host.style.cssText = `display: flex; flex-direction: column; width: 1440px; height: ${WINDOW_HEIGHT}px;`;
  document.body.appendChild(host);
  const root = createRoot(host);
  try {
    await React.act(async () =>
      root.render(
        <NavigationContext.Provider value={createNavigationPropMock() as unknown as React.ContextType<typeof NavigationContext>}>
          <HeaderHeightContext.Provider value={0}>
            <KeyboardShortcutProvider handlers={{}}>
              <NewSessionShellHostProvider>
                <SessionCockpitChromeRegistryProvider>
                  <NewSessionDockedHost>
                    <HomeLikePage />
                  </NewSessionDockedHost>
                </SessionCockpitChromeRegistryProvider>
              </NewSessionShellHostProvider>
            </KeyboardShortcutProvider>
          </HeaderHeightContext.Provider>
        </NavigationContext.Provider>,
      ),
    );
    const closedPadding = bottomPadding(host);

    await React.act(async () =>
      host.querySelector<HTMLElement>('[data-testid="open-dock"]')!.click(),
    );
    await vi.waitFor(() =>
      expect(
        host.querySelector('[data-testid="new-session-docked-host"]'),
      ).not.toBeNull(),
    );
    // The page keeps room after its last row for the whole docked stack above its seat.
    await vi.waitFor(() =>
      expect(bottomPadding(host)).toBeGreaterThanOrEqual(DOCK_HEIGHT),
    );

    // Folded to its pill, the kept card covers nothing; opened again, it takes its room back.
    // The card goes in two steps: it stops being active, plays its exit, then folds.
    await React.act(async () => shell!.beginLeaving());
    await React.act(async () => shell!.collapse());
    await vi.waitFor(() => expect(bottomPadding(host)).toBe(closedPadding));
    await React.act(async () =>
      host.querySelector<HTMLElement>('[data-testid="open-dock"]')!.click(),
    );
    await vi.waitFor(() =>
      expect(bottomPadding(host)).toBeGreaterThanOrEqual(DOCK_HEIGHT),
    );

    await React.act(async () => shell!.close());
    await vi.waitFor(() => expect(bottomPadding(host)).toBe(closedPadding));
  } finally {
    await React.act(async () => root.unmount());
    host.remove();
    offsetHeight.mockRestore();
    shell = null;
  }
});

async function renderDockedPage(page: React.ReactNode) {
  await account.restore({
    settings: { newSessionPresentationModeV1: 'docked', glassPreset: 'solid' },
  });
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  const render = (body: React.ReactNode) => React.act(async () => root.render(
    <NavigationContext.Provider value={createNavigationPropMock() as unknown as React.ContextType<typeof NavigationContext>}>
      <HeaderHeightContext.Provider value={0}>
        <KeyboardShortcutProvider handlers={{}}>
          <NewSessionShellHostProvider>
            <SessionCockpitChromeRegistryProvider>
              <NewSessionDockedHost><HomeLikePage />{body}</NewSessionDockedHost>
            </SessionCockpitChromeRegistryProvider>
          </NewSessionShellHostProvider>
        </KeyboardShortcutProvider>
      </HeaderHeightContext.Provider>
    </NavigationContext.Provider>,
  ));
  await render(page);
  return { host, render, close: async () => {
    await React.act(async () => root.unmount());
    host.remove();
    shell = null;
  } };
}

it('keeps the frost of the open dock off the bottom bar the page shows above it', async () => {
  // VC p298 (repo-dev, 390 and 1440): New App's footer cleared the card but stood in the card's 240 px frost,
  // so Continue read as a blurred smudge.
  const page = await renderDockedPage(null);
  try {
    await React.act(async () => page.host.querySelector<HTMLElement>('[data-testid="open-dock"]')!.click());
    const bandTop = () => Number.parseFloat(
      page.host.querySelector<HTMLElement>('[data-testid="new-session-docked-band"]')!.style.top);
    await vi.waitFor(() => expect(page.host.querySelector('[data-testid="new-session-docked-band"]')).not.toBeNull());
    const tops = [bandTop()];
    await page.render(<PagePinnedBar testID="page-bar"><Text>Continue</Text></PagePinnedBar>);
    tops.push(bandTop());
    await page.render(null);
    tops.push(bandTop());
    // Over a page that scrolls to its end the frost dissolves upward past the dock; under a page's own bar it starts at
    // the dock's top edge, where that bar ends.
    expect(tops.map(Math.sign)).toEqual([-1, 0, -1]);
  } finally {
    await page.close();
  }
});

it('lets the last row scroll clear of the dock and its frost, and holds that room while the page is scrolled into it', async () => {
  const heights: Record<string, number> = { 'new-session-docked-host': DOCK_HEIGHT, 'home-page': 700 };
  const offsetHeight = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return heights[this.dataset.testid ?? ''] ?? 0;
  });
  const page = await renderDockedPage(null);
  const scroller = page.host.querySelector<HTMLElement>('[data-testid="home-page"]')!;
  Object.defineProperty(scroller, 'scrollHeight', { value: 1_600 });
  const scrollTo = async (top: number) => {
    scroller.scrollTop = top;
    // The web scroller reports the end of a scroll a moment after its last event.
    await React.act(async () => {
      scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
      await new Promise(resolve => setTimeout(resolve, 200));
    });
  };
  try {
    const closed = bottomPadding(page.host);
    await React.act(async () => page.host.querySelector<HTMLElement>('[data-testid="open-dock"]')!.click());
    await vi.waitFor(() => expect(bottomPadding(page.host)).toBeGreaterThan(DOCK_HEIGHT));
    const frost = -Number.parseFloat(page.host.querySelector<HTMLElement>('[data-testid="new-session-docked-band"]')!.style.top);
    expect(bottomPadding(page.host) - closed).toBeGreaterThanOrEqual(DOCK_HEIGHT + frost);
    // At the page's end, closing the card leaves the rows where they are; the room goes once the page is scrolled up.
    const open = bottomPadding(page.host);
    await scrollTo(900);
    await React.act(async () => shell!.close());
    expect(bottomPadding(page.host)).toBe(open);
    await scrollTo(100);
    expect(bottomPadding(page.host)).toBe(closed);
  } finally {
    await page.close();
    offsetHeight.mockRestore();
  }
});

it('keeps the dock clearance and scroll room in the column that opened it', async () => {
  const offsetHeight = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
    return this.dataset.testid === 'new-session-docked-host' ? DOCK_HEIGHT : 0;
  });
  const originalRect = HTMLElement.prototype.getBoundingClientRect;
  const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.dataset.testid === 'multi-pane-main-column') return new DOMRect(0, 0, 800, WINDOW_HEIGHT);
    if (this.dataset.testid === 'multi-pane-details-docked') return new DOMRect(800, 0, 640, WINDOW_HEIGHT);
    return originalRect.call(this);
  });
  function Column({ name }: Readonly<{ name: string }>) {
    const open = useOpenNewSession();
    const pageBody = <>
      <FloatingChromeClearedFrame testID={`${name}-frame`}><Text>Page footer</Text></FloatingChromeClearedFrame>
      <ItemList testID={`${name}-rows`}><Text>Last row</Text></ItemList>
    </>;
    return <>
      <button type="button" data-testid={`${name}-start`} onClick={event => open({ opener: event.currentTarget })}>
        Start
      </button>
      {name === 'discussion' ? <RetainedPresentationSlotBinder
        slotId="discussion"
        enabled
        windowGeometry={{ x: 0, y: 0, width: 800, height: WINDOW_HEIGHT }}
      >{pageBody}</RetainedPresentationSlotBinder> : pageBody}
    </>;
  }
  const noop = () => {};
  const page = await renderDockedPage(<RetainedPresentationSlotsProvider><MultiPaneHost
    layout={{ kind: 'twoPane', main: 'docked', details: 'docked', right: 'hidden' }}
    main={<Column name="discussion" />} detailsPane={<Column name="task" />} rightPane={null}
    detailsDockWidthPx={640} rightDockWidthPx={0} onCloseDetails={noop} onCloseRight={noop}
    onCommitDetailsDockWidthPx={noop} onCommitRightDockWidthPx={noop}
  /></RetainedPresentationSlotsProvider>);
  const find = (id: string) => page.host.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
  const room = (name: string) => [
    Number.parseFloat(find(`${name}-frame`).style.paddingBottom || '0'),
    Number.parseFloat((find(`${name}-rows`).firstElementChild as HTMLElement).style.paddingBottom || '0'),
  ];
  try {
    expect(find('browser-presentation-portal-slot-discussion').contains(find('discussion-frame'))).toBe(true);
    const discussionBefore = room('discussion');
    const taskBefore = room('task');
    await React.act(async () => find('task-start').click());
    await vi.waitFor(() => {
      const [frame, list] = room('task');
      expect(frame - taskBefore[0]).toBeGreaterThanOrEqual(DOCK_HEIGHT);
      expect(list - taskBefore[1]).toBeGreaterThan(frame - taskBefore[0]);
    });
    expect(room('discussion')).toEqual(discussionBefore);

    await React.act(async () => shell!.close());
    expect(room('task')).toEqual(taskBefore);
    await React.act(async () => find('discussion-start').click());
    await vi.waitFor(() => expect(room('discussion')[0] - discussionBefore[0]).toBeGreaterThanOrEqual(DOCK_HEIGHT));
    expect(room('task')).toEqual(taskBefore);
  } finally {
    await page.close();
    rect.mockRestore();
    offsetHeight.mockRestore();
  }
});
