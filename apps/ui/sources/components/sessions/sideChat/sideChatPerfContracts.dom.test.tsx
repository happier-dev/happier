/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import type { FrameRect } from '@happier-dev/plugin-ui/presentation';

const paneRenderCounts = new Map<string, number>();
let mockWindowWidth = 1400;
let mockWindowHeight = 900;
const saveDeviceStateSpy = vi.fn();

vi.mock('react-native', async () => {
    const { createReactNativeWebLayoutMock } = await import('@/dev/testkit/render/measureWebLayout');
    return {
        ...(await createReactNativeWebLayoutMock()),
        useWindowDimensions: () => ({
            width: mockWindowWidth,
            height: mockWindowHeight,
            scale: 1,
            fontScale: 1,
        }),
    };
});
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('react-native-reanimated', async () => {
  const { View, ScrollView, Text } = await import('react-native');
  const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
  return createReanimatedModuleMock({ hostComponents: { View, ScrollView, Text } });
});
vi.mock('@/components/sessions/panes/SessionInPane', () => ({
  SessionInPane: ({ sessionId }: { sessionId: string }) => {
    paneRenderCounts.set(sessionId, (paneRenderCounts.get(sessionId) ?? 0) + 1);
    return React.createElement('div', { 'data-testid': `pane-${sessionId}` }, sessionId);
  },
}));
vi.mock('./SideChatFloatingFrame', async () =>
  vi.importActual('./SideChatFloatingFrame.web'),
);
vi.mock('@/sync/store/hooks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/sync/store/hooks')>();
  const lifetime = {
    scope: { serverId: 'home', accountId: 'acct-1' },
    isCurrent: () => true,
  };
  return {
    ...actual,
    useActiveServerAccountScopeLifetime: () => lifetime,
  };
});
vi.mock('@/components/ui/layout/useChromeSafeAreaInsets', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/components/ui/layout/useChromeSafeAreaInsets')>(),
  useChromeSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
vi.mock('@/components/workspaceCockpit/session/SessionCockpitChromeRegistry', async importOriginal => ({
  ...await importOriginal<typeof import('@/components/workspaceCockpit/session/SessionCockpitChromeRegistry')>(),
  useSessionCockpitPageBottomClearance: () => 0,
}));
vi.mock('@/components/sessions/keyboardAvoidance', () => ({
  useComposerKeyboardLayout: () => ({ keyboardHeightLive: { value: 0 } }),
}));
vi.mock('./sideChatDeviceState', () => ({
  readSideChatDeviceState: () => ({ recents: [], placement: 'floating', rects: {} }),
  saveSideChatDeviceState: (...args: unknown[]) => saveDeviceStateSpy(...args),
}));
vi.mock('./sideChatActionOwner', () => ({
  registerSideChatActionOwner: () => () => {},
}));
vi.mock('./useSideChatSwitcherShortcut', () => ({
  useSideChatSwitcherShortcut: () => {},
}));

import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { storage } from '@/sync/domains/state/storageStore';
import {
  useSessionComposerSeat,
  useSideChatBodyTakenOver,
} from '@/components/sessions/presentation/sessionComposerPresentationTargets';
import { SideChatFloatingFrame } from './SideChatFloatingFrame.web';
import { SideChatHost } from './SideChatHost';
import { SideChatContext } from './SideChatProvider';
import type { SideChatPresentation } from './sideChatPresentation';

function dispatchPointer(target: EventTarget, type: string, init: Partial<PointerEventInit>) {
  const EventCtor = typeof PointerEvent === 'function' ? PointerEvent : MouseEvent;
  const event = new EventCtor(type, { bubbles: true, cancelable: true, ...init });
  Object.defineProperty(event, 'pointerId', { value: init.pointerId ?? 1 });
  Object.defineProperty(event, 'isPrimary', { value: init.isPrimary ?? true });
  target.dispatchEvent(event);
}

function spyStyleWrites(element: HTMLElement) {
  const counts = { transform: 0, width: 0, height: 0 };
  const state = {
    transform: element.style.transform,
    width: element.style.width,
    height: element.style.height,
  };
  for (const prop of ['transform', 'width', 'height'] as const) {
    Object.defineProperty(element.style, prop, {
      configurable: true,
      enumerable: true,
      get: () => state[prop],
      set: (value: string) => {
        counts[prop] += 1;
        state[prop] = value;
      },
    });
  }
  return { counts, state };
}

describe('Side Chats Anywhere perf & QA contracts', () => {
  it('coalesces floating move/resize paints to 1 rAF, keeps move transform-only, skips clamped no-ops, and never snaps back mid-drag on focus', async () => {
    const viewport: FrameRect = { x: 0, y: 0, width: 1200, height: 800 };
    const initialRect: FrameRect = { x: 100, y: 100, width: 420, height: 480 };
    const onCommit = vi.fn();
    const rafQueue: Array<{ id: number; cb: FrameRequestCallback }> = [];
    let nextRafId = 1;
    const rafSpy = vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((cb) => {
      const id = nextRafId++;
      rafQueue.push({ id, cb });
      return id;
    });
    const cancelRafSpy = vi.spyOn(globalThis, 'cancelAnimationFrame').mockImplementation((id) => {
      const idx = rafQueue.findIndex((entry) => entry.id === id);
      if (idx >= 0) rafQueue.splice(idx, 1);
    });
    const flushRaf = () => {
      const batch = rafQueue.splice(0, rafQueue.length);
      for (const entry of batch) entry.cb(performance.now());
    };

    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    let setOrderExternal: React.Dispatch<React.SetStateAction<number>> | null = null;

    function Harness() {
      const headerRef = React.useRef<HTMLDivElement>(null);
      const [order, setOrder] = React.useState(0);
      setOrderExternal = setOrder;
      return (
        <SideChatFloatingFrame
          rect={initialRect}
          viewport={viewport}
          order={order}
          minWidth={320}
          minHeight={200}
          headerHeight={40}
          dragRegionRef={headerRef}
          onFocus={() => setOrder(2)}
          onCommit={onCommit}
        >
          <div ref={headerRef} data-testid="drag-header">
            Header
          </div>
        </SideChatFloatingFrame>
      );
    }

    try {
      await act(async () => root.render(<Harness />));
      const header = container.querySelector<HTMLElement>('[data-testid="drag-header"]')!;
      const frame = header.parentElement!;
      frame.setPointerCapture = vi.fn();
      const styleSpy = spyStyleWrites(frame);

      // 1. Rapid move: 10 pointermove events within one frame must coalesce to 1 transform write and 0 width/height writes.
      await act(async () => {
        dispatchPointer(header, 'pointerdown', { button: 0, clientX: 150, clientY: 120, pointerId: 1 });
        for (let step = 1; step <= 10; step += 1) {
          dispatchPointer(header, 'pointermove', {
            button: 0,
            clientX: 150 + step * 8,
            clientY: 120 + step * 5,
            pointerId: 1,
          });
        }
      });
      // Mid-drag focus re-render (order 0 -> 2) must NOT snap transform back to (100, 100).
      flushRaf();
      expect(styleSpy.counts.width).toBe(0);
      expect(styleSpy.counts.height).toBe(0);
      expect(styleSpy.counts.transform).toBe(1);
      expect(styleSpy.state.transform).toBe('translate3d(180px, 150px, 0)');

      await act(async () => {
        setOrderExternal?.(3);
      });
      expect(styleSpy.state.transform).toBe('translate3d(180px, 150px, 0)');

      // Moving repeatedly past clamped top-left edge must skip redundant DOM writes once clamped.
      styleSpy.counts.transform = 0;
      await act(async () => {
        dispatchPointer(header, 'pointermove', { button: 0, clientX: -1000, clientY: -1000, pointerId: 1 });
      });
      flushRaf();
      expect(styleSpy.counts.transform).toBe(1);
      expect(styleSpy.state.transform).toBe('translate3d(0px, 0px, 0)');

      await act(async () => {
        dispatchPointer(header, 'pointermove', { button: 0, clientX: -1200, clientY: -1200, pointerId: 1 });
      });
      flushRaf();
      expect(styleSpy.counts.transform).toBe(1);
      expect(onCommit).toHaveBeenCalledTimes(0);

      await act(async () => {
        dispatchPointer(header, 'pointerup', { button: 0, clientX: 230, clientY: 170, pointerId: 1 });
      });
      expect(onCommit).toHaveBeenCalledTimes(1);
      expect(onCommit).toHaveBeenCalledWith({ x: 180, y: 150, width: 420, height: 480 });

      // 2. Rapid resize: 10 pointermove events within one frame must coalesce to 1 width+height paint, 0 commit until pointerup.
      onCommit.mockClear();
      styleSpy.counts.transform = 0;
      styleSpy.counts.width = 0;
      styleSpy.counts.height = 0;
      const resizeButton = frame.querySelector<HTMLButtonElement>('button')!;
      resizeButton.setPointerCapture = vi.fn();
      await act(async () => {
        dispatchPointer(resizeButton, 'pointerdown', { button: 0, clientX: 520, clientY: 580, pointerId: 2 });
        for (let step = 1; step <= 10; step += 1) {
          dispatchPointer(resizeButton, 'pointermove', {
            button: 0,
            clientX: 520 + step * 6,
            clientY: 580 + step * 4,
            pointerId: 2,
          });
        }
      });
      flushRaf();
      expect(styleSpy.counts.width).toBe(1);
      expect(styleSpy.counts.height).toBe(1);
      expect(styleSpy.state.width).toBe('480px');
      expect(styleSpy.state.height).toBe('520px');
      expect(onCommit).toHaveBeenCalledTimes(0);

      await act(async () => {
        dispatchPointer(resizeButton, 'pointerup', { button: 0, clientX: 580, clientY: 620, pointerId: 2 });
      });
      expect(onCommit).toHaveBeenCalledTimes(1);
      expect(onCommit).toHaveBeenCalledWith({ x: 100, y: 100, width: 480, height: 520 });
    } finally {
      rafSpy.mockRestore();
      cancelRafSpy.mockRestore();
      await act(async () => root.unmount());
      container.remove();
    }
  });

  it('isolates sibling floating windows on bottom-window focus, sibling close, geometry commit, and unrelated session streaming', async () => {
    mockWindowWidth = 1400;
    mockWindowHeight = 900;
    saveDeviceStateSpy.mockClear();
    const previousStorage = storage.getState();
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    let presentation: SideChatPresentation | null = null;
    let pageRenders = 0;

    const PageProbe = React.memo(function PageProbe() {
      pageRenders += 1;
      const ctx = React.useContext(SideChatContext);
      presentation = ctx?.presentation ?? null;
      return <div data-testid="underlying-page">page</div>;
    });

    try {
      storage.setState({
        profileScope: { serverId: 'home', accountId: 'acct-1' },
        sessions: {
          'session-c': createSessionFixture({ id: 'session-c', metadata: { name: 'Chat C', host: 'm1', path: '/c' } }),
          'session-a': createSessionFixture({ id: 'session-a', metadata: { name: 'Chat A', host: 'm1', path: '/a' } }),
          'session-b': createSessionFixture({ id: 'session-b', metadata: { name: 'Chat B', host: 'm1', path: '/b' } }),
          'session-other': createSessionFixture({ id: 'session-other', metadata: { name: 'Other', host: 'm1', path: '/o' } }),
        },
      });

      await act(async () => {
        root.render(
          <SideChatHost enabled>
            <PageProbe />
          </SideChatHost>,
        );
      });
      const pres = presentation!;
      expect(pageRenders).toBe(1);

      // 0 open windows: unrelated session updates wake 0 panes and 0 page renders.
      paneRenderCounts.clear();
      await act(async () => {
        for (let i = 0; i < 5; i += 1) {
          const prev = storage.getState().sessions;
          storage.setState({
            sessions: {
              ...prev,
              'session-other': createSessionFixture({
                id: 'session-other',
                activeAt: 1000 + i,
                metadata: { name: `Other ${i}`, host: 'm1', path: '/o' },
              }),
            },
          });
        }
      });
      expect(paneRenderCounts.size).toBe(0);
      expect(pageRenders).toBe(1);

      // Open 3 floating windows: C, A, B.
      await act(async () => {
        pres.open({ serverId: 'home', sessionId: 'session-c' });
        pres.open({ serverId: 'home', sessionId: 'session-a' });
        pres.open({ serverId: 'home', sessionId: 'session-b' });
      });
      await vi.waitFor(async () => {
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 0));
        });
        expect(container.querySelector('[data-testid="pane-session-c"]')).not.toBeNull();
        expect(container.querySelector('[data-testid="pane-session-a"]')).not.toBeNull();
        expect(container.querySelector('[data-testid="pane-session-b"]')).not.toBeNull();
      });

      // 1. Focusing bottom window C ([C, A, B] -> [A, B, C]) must NOT re-render middle sibling A.
      paneRenderCounts.clear();
      await act(async () => {
        pres.focus('session-c');
      });
      expect(paneRenderCounts.get('session-a') ?? 0).toBe(0);
      expect(pageRenders).toBe(1);

      // 2. Closing bottom window A ([A, B, C] -> [B, C]) must NOT re-render B or C.
      paneRenderCounts.clear();
      await act(async () => {
        pres.close('session-a');
      });
      expect(paneRenderCounts.get('session-b') ?? 0).toBe(0);
      expect(paneRenderCounts.get('session-c') ?? 0).toBe(0);

      // 3. Committing geometry on C must NOT re-render SessionInPane inside C OR B, and saves once.
      paneRenderCounts.clear();
      saveDeviceStateSpy.mockClear();
      await act(async () => {
        pres.commitGeometry('session-c', { x: 220, y: 160, width: 460, height: 500 });
      });
      expect(paneRenderCounts.get('session-c') ?? 0).toBe(0);
      expect(paneRenderCounts.get('session-b') ?? 0).toBe(0);
      expect(saveDeviceStateSpy).toHaveBeenCalledTimes(1);

      // 4. Minimize B and stream 5 updates to session-other + session-c: 0 renders in minimized B and 0 page renders.
      await act(async () => {
        pres.collapse('session-b');
      });
      expect(container.querySelector('[data-testid="pane-session-b"]')).toBeNull();
      paneRenderCounts.clear();
      await act(async () => {
        for (let i = 0; i < 5; i += 1) {
          const prev = storage.getState().sessions;
          storage.setState({
            sessions: {
              ...prev,
              'session-other': createSessionFixture({
                id: 'session-other',
                activeAt: 2000 + i,
                metadata: { name: `Stream ${i}`, host: 'm1', path: '/o' },
              }),
              'session-c': createSessionFixture({
                id: 'session-c',
                activeAt: 2000 + i,
                metadata: { name: 'Chat C', host: 'm1', path: '/c', summary: { text: `chunk ${i}`, updatedAt: 2000 + i } },
              }),
            },
          });
        }
      });
      expect(paneRenderCounts.get('session-b') ?? 0).toBe(0);
      expect(paneRenderCounts.get('session-c') ?? 0).toBe(0);
      expect(pageRenders).toBe(1);
    } finally {
      await act(async () => root.unmount());
      storage.setState(previousStorage);
      container.remove();
    }
  });

  it('emits 0 spurious composer-seat notifications when a Side Chat pane toggles focus without route takeover', async () => {
    const address = { serverId: 'home', sessionId: 'seat-session' };
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    let setPaneFocused: React.Dispatch<React.SetStateAction<boolean>> | null = null;
    let setRouteMounted: React.Dispatch<React.SetStateAction<boolean>> | null = null;
    let seatNotifications = 0;
    let latestTakenOver = false;

    function SeatHarness() {
      const [paneFocused, setFocused] = React.useState(true);
      const [routeMounted, setRoute] = React.useState(false);
      setPaneFocused = setFocused;
      setRouteMounted = setRoute;
      const paneSeat = useSessionComposerSeat(address, {
        placement: 'pane',
        presented: true,
        focused: paneFocused,
      });
      React.useEffect(() => paneSeat.subscribe(() => {
        seatNotifications += 1;
      }), [paneSeat]);
      latestTakenOver = useSideChatBodyTakenOver(address);
      return routeMounted ? <FocusedRouteSeat address={address} /> : null;
    }

    function FocusedRouteSeat({ address: target }: { address: typeof address }) {
      useSessionComposerSeat(target, { placement: 'route', presented: true, focused: true });
      return null;
    }

    try {
      await act(async () => root.render(<SeatHarness />));
      expect(latestTakenOver).toBe(false);
      seatNotifications = 0;

      // Blurring and refocusing the Side Chat pane when no route contends must emit 0 seat notifications.
      await act(async () => setPaneFocused?.(false));
      await act(async () => setPaneFocused?.(true));
      expect(seatNotifications).toBe(0);
      expect(latestTakenOver).toBe(false);

      // Mounting the focused main route cleanly hands over the seat and collapses the Side Chat body.
      await act(async () => setRouteMounted?.(true));
      expect(latestTakenOver).toBe(true);
      await act(async () => setRouteMounted?.(false));
      expect(latestTakenOver).toBe(false);
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

  it('keeps strictly one nondimming sheet on phone and never unmounts the underlying page', async () => {
    mockWindowWidth = 390;
    mockWindowHeight = 844;
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    let presentation: SideChatPresentation | null = null;
    let pageMountCount = 0;
    let pageUnmountCount = 0;

    const PhonePage = React.memo(function PhonePage() {
      const ctx = React.useContext(SideChatContext);
      presentation = ctx?.presentation ?? null;
      React.useEffect(() => {
        pageMountCount += 1;
        return () => {
          pageUnmountCount += 1;
        };
      }, []);
      return <div data-testid="phone-session-list">session list</div>;
    });

    try {
      await act(async () => {
        root.render(
          <SideChatHost enabled>
            <PhonePage />
          </SideChatHost>,
        );
      });
      const pres = presentation!;
      expect(pageMountCount).toBe(1);
      expect(pageUnmountCount).toBe(0);

      await act(async () => {
        pres.open({ serverId: 'home', sessionId: 'phone-a' });
        pres.open({ serverId: 'home', sessionId: 'phone-b' });
      });
      expect(pres.read()).toHaveLength(1);
      expect(pres.read()[0]?.address.sessionId).toBe('phone-b');
      expect(container.querySelectorAll('[data-testid="side-chat-sheet-grabber"]')).toHaveLength(1);

      await act(async () => {
        pres.collapse('phone-b');
      });
      expect(container.querySelector('[data-testid="side-chat-sheet-grabber"]')).toBeNull();
      expect(container.querySelector('[data-testid="pane-phone-b"]')).toBeNull();

      await act(async () => {
        pres.close('phone-b');
      });
      expect(pageMountCount).toBe(1);
      expect(pageUnmountCount).toBe(0);
      expect(container.querySelector('[data-testid="phone-session-list"]')).not.toBeNull();
    } finally {
      mockWindowWidth = 1400;
      mockWindowHeight = 900;
      await act(async () => root.unmount());
      container.remove();
    }
  });
});
