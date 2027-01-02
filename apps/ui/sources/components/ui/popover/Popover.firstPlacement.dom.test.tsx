/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installPopoverCommonModuleMocks } from './popoverTestHelpers';

const viewport = vi.hoisted(() => ({ width: 1440, height: 900 }));
vi.mock('react-native-reanimated', async () => {
  const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
  const { View: Host, ScrollView, Text } = await vi.importActual<typeof import('react-native-web')>('react-native-web');
  return createReanimatedModuleMock({ hostComponents: { View: Host, ScrollView, Text } });
});
installPopoverCommonModuleMocks({
  reactNative: async () => ({
    ...(await vi.importActual<typeof import('react-native-web')>(
      'react-native-web',
    )),
    // Physical dimensions are the boundary; placement, portals and motion stay real.
    useWindowDimensions: () => ({ ...viewport, scale: 1, fontScale: 1 }),
    Dimensions: {
      get: () => ({ ...viewport, scale: 1, fontScale: 1 }),
      addEventListener: () => ({ remove: () => {} }),
    },
  }),
});
(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
const { Popover } = await import('./Popover');
const { View } = await import('react-native');

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  viewport.width = 1440;
  viewport.height = 900;
});

/** A field low on the page: below it there is less room than the picker's initial cap. */
const ANCHOR = { x: 651, y: 351, width: 280, height: 32 };
const INITIAL_CAP = 560;

describe('Popover first placement of a field picker', () => {
  it('paints its first frame under the field, never placed from the height its content had under the initial cap', async () => {
    vi.useFakeTimers();
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    // Layout is the platform boundary. The content's first measurement still reports the cap it was first rendered
    // under (the browser measures a frame later than placement shrinks the cap); later ones report the current cap.
    let firstContentHeight: number | null = null;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
      function (this: HTMLElement) {
        if (this.dataset.testid === 'field')
          return new DOMRect(ANCHOR.x, ANCHOR.y, ANCHOR.width, ANCHOR.height);
        const body = this.querySelector<HTMLElement>('[data-max]') ?? (this.dataset.max ? this : null);
        if (body) {
          const current = Number(body.dataset.max);
          if (firstContentHeight === null) firstContentHeight = INITIAL_CAP;
          const height = firstContentHeight !== -1 ? firstContentHeight : current;
          firstContentHeight = -1;
          return new DOMRect(0, 0, 420, height);
        }
        return new DOMRect(0, 0, 420, 40);
      },
    );
    function Harness() {
      const anchor = React.useRef<React.ComponentRef<typeof View>>(null);
      return (
        <>
          <View ref={anchor} testID="field" />
          <Popover open anchorRef={anchor} placement="bottom" flip maxHeightCap={INITIAL_CAP} maxWidthCap={Number.MAX_SAFE_INTEGER}
            portal={{ web: true, matchAnchorWidth: true, anchoredMinWidth: 420 }} onRequestClose={() => {}}>
            {({ maxHeight }) => <div data-max={String(maxHeight)} />}
          </Popover>
        </>
      );
    }
    const shownTops: number[] = [];
    const sample = () => {
      const panel = document.querySelector<HTMLElement>('[id^="popover-"]');
      if (!panel || panel.style.opacity !== '1') return;
      const top = Number.parseFloat(panel.style.top);
      if (shownTops[shownTops.length - 1] !== top) shownTops.push(top);
    };
    try {
      await act(async () => { root.render(<Harness />); });
      sample();
      for (let frame = 0; frame < 20; frame++) {
        await act(async () => { await vi.advanceTimersByTimeAsync(16); });
        sample();
      }
      // One place from the first shown frame on, and that place is under the field.
      expect(shownTops).toHaveLength(1);
      expect(shownTops[0]).toBeGreaterThanOrEqual(ANCHOR.y + ANCHOR.height);
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });
});

// A page field at the lower screen edge showed a strip of about 15 px, its choices out of reach (Android walk, 2 Jan).
it.each([
  { where: 'sheet', fieldTop: 745, side: 'above' },
  { where: 'page', fieldTop: 745, side: 'above' },
  { where: 'page', fieldTop: 600, side: 'below' },
] as const)('opens a phone $where field at $fieldTop $side its anchor, where all its choices fit', async ({ where, fieldTop, side }) => {
  const { DropdownMenu } = await import('../forms/dropdown/DropdownMenu');
  const { PhoneSheetPushContext, createPhoneSheetPushStack } = await import('./phoneSheetPush');
  const { ListPresentationProvider } = await import('../lists/listPresentation');
  viewport.width = 390;
  viewport.height = 844;
  vi.useFakeTimers();
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const fieldHeight = 32;
  const choicePanelHeight = 144;
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    function (this: HTMLElement) {
      if (this.dataset.testid === 'schedule-field') return new DOMRect(164, fieldTop, 190, fieldHeight);
      if (this.querySelector('[data-testid="dropdown-option-alert"]')) return new DOMRect(0, 0, 190, choicePanelHeight);
      return new DOMRect(0, 0, 190, 40);
    },
  );
  const selected = vi.fn<(id: string) => void>();
  const stack = createPhoneSheetPushStack();
  function ScheduleField() {
    const anchor = React.useRef<React.ComponentRef<typeof View>>(null);
    return (
      <PhoneSheetPushContext.Provider value={where === 'sheet' ? stack : null}>
        <ListPresentationProvider value="page" {...(where === 'sheet' ? { pageInsets: 'contained' } : {})}>
          <View ref={anchor} testID="schedule-field" />
          <DropdownMenu open onOpenChange={() => {}} onSelect={selected} fieldAnchorRef={anchor}
            itemTrigger={{ title: 'When it runs' }} selectedId="read"
            items={[{ id: 'read', title: 'Read the View' }, { id: 'alert', title: 'Send an alert' }, { id: 'digest', title: 'Send a digest' }]}
          />
        </ListPresentationProvider>
      </PhoneSheetPushContext.Provider>
    );
  }
  try {
    await act(async () => { root.render(<ScheduleField />); });
    await act(async () => { await vi.advanceTimersByTimeAsync(320); });
    const option = document.querySelector<HTMLElement>('[data-testid="dropdown-option-alert"]');
    const panel = option?.closest<HTMLElement>('[id^="popover-"]');
    expect(panel?.style.opacity).toBe('1');
    const panelStyle = panel!.style;
    const panelBottom = panelStyle.bottom
      ? viewport.height - Number.parseFloat(panelStyle.bottom)
      : Number.parseFloat(panelStyle.top) + choicePanelHeight;
    if (side === 'above') expect(panelBottom).toBeLessThanOrEqual(fieldTop);
    else expect(panelBottom - choicePanelHeight).toBeGreaterThanOrEqual(fieldTop + fieldHeight);
    await act(async () => { option!.click(); await vi.advanceTimersByTimeAsync(200); });
    expect(selected).toHaveBeenCalledWith('alert', expect.anything());
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it('deduplicates shared ancestor ResizeObserver registrations and ignores unchanged initial registration fires while still reacting to real resizes', async () => {
  vi.useFakeTimers();
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const observers: Array<{ cb: ResizeObserverCallback; targets: Element[] }> = [];
  const origRO = globalThis.ResizeObserver;
  class TrackingResizeObserver {
    private readonly record: { cb: ResizeObserverCallback; targets: Element[] };
    constructor(cb: ResizeObserverCallback) {
      this.record = { cb, targets: [] };
      observers.push(this.record);
    }
    observe(target: Element) {
      this.record.targets.push(target);
    }
    unobserve() {}
    disconnect() {}
  }
  globalThis.ResizeObserver = TrackingResizeObserver as unknown as typeof ResizeObserver;

  let anchorReads = 0;
  let anchorLeft = 100;
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    function (this: HTMLElement) {
      if (this.dataset.testid === 'ro-anchor') {
        anchorReads += 1;
        return new DOMRect(anchorLeft, 300, 120, 36);
      }
      if (this.dataset.testid === 'ro-clearance') return new DOMRect(0, 0, 1440, 60);
      if (this.dataset.testid === 'ro-hbound') return new DOMRect(0, 0, 1440, 900);
      return new DOMRect(0, 0, 260, 180);
    },
  );

  function Harness() {
    const anchor = React.useRef<React.ComponentRef<typeof View>>(null);
    const clearance = React.useRef<React.ComponentRef<typeof View>>(null);
    const hbound = React.useRef<React.ComponentRef<typeof View>>(null);
    return (
      <View ref={hbound} testID="ro-hbound">
        <View ref={clearance} testID="ro-clearance" />
        <View ref={anchor} testID="ro-anchor" />
        <Popover
          open
          anchorRef={anchor}
          clearanceRef={clearance}
          horizontalBoundaryRef={hbound}
          placement="top"
          portal={{ web: true }}
          onRequestClose={() => {}}
        >
          {() => <div data-testid="ro-body">Body</div>}
        </Popover>
      </View>
    );
  }

  try {
    await act(async () => { root.render(<Harness />); });
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    const anchorEl = container.querySelector<HTMLElement>('[data-testid="ro-anchor"]')!;
    const anchorObserver = observers.find((obs) => obs.targets.includes(anchorEl));
    expect(anchorObserver).toBeDefined();
    // Shared ancestors (ro-hbound, container, body, html) must be observed once each, never 3x.
    expect(anchorObserver!.targets.length).toBe(new Set(anchorObserver!.targets).size);

    const readsBeforeInitialFire = anchorReads;

    // Simulate browser's mandatory initial ResizeObserver registration fire (no actual resize).
    const initialEntry = { target: anchorEl, contentRect: { width: 120, height: 36 } } as unknown as ResizeObserverEntry;
    await act(async () => {
      anchorObserver!.cb([initialEntry], {} as ResizeObserver);
      await vi.advanceTimersByTimeAsync(150);
    });
    expect(anchorReads).toBe(readsBeforeInitialFire);

    // A real subsequent resize MUST schedule recompute and move the placed panel.
    anchorLeft = 420;
    const resizedEntry = { target: anchorEl, contentRect: { width: 200, height: 36 } } as unknown as ResizeObserverEntry;
    await act(async () => {
      anchorObserver!.cb([resizedEntry], {} as ResizeObserver);
      await vi.advanceTimersByTimeAsync(150);
    });
    expect(anchorReads).toBeGreaterThan(readsBeforeInitialFire);
  } finally {
    await act(async () => root.unmount());
    globalThis.ResizeObserver = origRO;
    container.remove();
  }
});
