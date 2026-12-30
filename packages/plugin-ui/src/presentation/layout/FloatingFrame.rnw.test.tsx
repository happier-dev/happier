import { act, useEffect } from 'react';
import { Pressable, Text } from 'react-native';
import { describe, expect, it, vi } from 'vitest';

import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import {
  FloatingFrame,
  resolveFloatingFrameBodyRect,
  resolveFloatingFrameHeight,
  resolveFloatingFrameSettleTransition,
  type FloatingFrameProps,
  type HappierFloatingFramePointerBinding,
} from './FloatingFrame.js';
import type { FrameRect } from './floatingFrameGeometry.js';

/**
 * Plan 70s3: the one neutral floating frame. The browser pointer/listener boundary is the only
 * platform piece supplied here; drag, release and placement run through the real shared owners.
 */
type Listening = {
  addEventListener: (name: string, listener: EventListener) => void;
  removeEventListener: (name: string, listener: EventListener) => void;
};

const readPoint = (event: unknown) => {
  const record = event as { clientX?: unknown; clientY?: unknown };
  return {
    x: typeof record.clientX === 'number' ? record.clientX : null,
    y: typeof record.clientY === 'number' ? record.clientY : null,
  };
};

const DOM_POINTER: HappierFloatingFramePointerBinding = {
  readClientPoint: readPoint,
  readScreenPoint: readPoint,
  pointerHost: {
    capturePointer: () => {},
    releasePointer: () => {},
    listenForStart(target, start) {
      const node = target as Listening | null;
      node?.addEventListener('pointerdown', start as EventListener);
      return () =>
        node?.removeEventListener('pointerdown', start as EventListener);
    },
    listenForActive(_target, handlers) {
      window.addEventListener('pointermove', handlers.move as EventListener);
      window.addEventListener('pointerup', handlers.end as EventListener);
      window.addEventListener(
        'pointercancel',
        handlers.cancel as EventListener,
      );
      return () => {
        window.removeEventListener(
          'pointermove',
          handlers.move as EventListener,
        );
        window.removeEventListener('pointerup', handlers.end as EventListener);
        window.removeEventListener(
          'pointercancel',
          handlers.cancel as EventListener,
        );
      };
    },
  },
};

const AVAILABLE: FrameRect = { x: 16, y: 16, width: 1000, height: 700 };
const ASPECT = 16 / 10;
const WIDTH = 400;
const START: FrameRect = {
  x: AVAILABLE.x + AVAILABLE.width - WIDTH,
  y: AVAILABLE.y + AVAILABLE.height - resolveFloatingFrameHeight(WIDTH, ASPECT),
  width: WIDTH,
  height: resolveFloatingFrameHeight(WIDTH, ASPECT),
};

function mount(
  overrides: Partial<FloatingFrameProps> = {},
  controlRole: 'button' | 'tab' = 'button',
) {
  const onRectChange = vi.fn();
  const onModeChange = vi.fn();
  const onBodyPress = vi.fn();
  const control = (
    <Pressable
      testID="take-control"
      accessibilityRole={controlRole}
      onPress={onBodyPress}
    >
      <Text>{controlRole === 'tab' ? 'Browser source' : 'Take control'}</Text>
    </Pressable>
  );
  const view = mountThroughReactNativeWeb(
    <FloatingFrame
      testID="frame"
      mode="floating"
      rect={START}
      availableRect={AVAILABLE}
      aspectRatio={ASPECT}
      moveInput="surface"
      onRectChange={onRectChange}
      onModeChange={onModeChange}
      controls={
        <>
          <Pressable
            testID="close"
            accessibilityRole="button"
            accessibilityLabel="Close view"
            onPress={() => {}}
          >
            <Text>x</Text>
          </Pressable>
          {controlRole === 'tab' ? control : null}
        </>
      }
      accessibilityLabel="Watching Browser on fly-bot-1"
      resizeLabel="Resize view"
      pointer={DOM_POINTER}
      {...overrides}
    >
      <Text testID="picture">picture</Text>
      {controlRole === 'button' ? control : null}
    </FloatingFrame>,
  );
  const byId = (id: string) =>
    view.container.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
  return { view, byId, onRectChange, onModeChange, onBodyPress };
}

function pointer(
  target: Element | Window,
  type: string,
  x: number,
  y: number,
  timeStamp = 0,
) {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: y,
    button: 0,
  });
  Object.defineProperty(event, 'timeStamp', { value: timeStamp });
  act(() => {
    target.dispatchEvent(event);
  });
}

function drag(from: Element, dx: number, dy: number) {
  pointer(from, 'pointerdown', 500, 500, 0);
  pointer(window, 'pointermove', 500 + dx / 2, 500 + dy / 2, 200);
  pointer(window, 'pointermove', 500 + dx, 500 + dy, 400);
  pointer(window, 'pointerup', 500 + dx, 500 + dy, 600);
}

function key(target: Element, value: string) {
  act(() => {
    target.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: value,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
}

describe('FloatingFrame', () => {
  it('is a named region on the web, so its chrome and footer stay reachable by landmark navigation above the page', () => {
    // Hosts present the frame in a layer above the router, outside the page's main landmark.
    const { view, byId } = mount();
    const frame = byId('frame');
    expect(frame.getAttribute('role')).toBe('region');
    expect(frame.getAttribute('aria-label')).toBe('Watching Browser on fly-bot-1');
    expect(byId('frame-controls').closest('[role="region"]')).toBe(frame);
    view.unmount();
  });

  it('reveals its controls on hover for a pointer that hovers, and keeps them shown for one that cannot', () => {
    const hovering = mount();
    expect(hovering.byId('frame-controls').style.opacity).toBe('0');
    hovering.view.unmount();

    const matchMedia = window.matchMedia;
    window.matchMedia = ((query: string) =>
      ({ matches: query === '(hover: none)' }) as MediaQueryList) as typeof window.matchMedia;
    try {
      const touch = mount();
      expect(touch.byId('frame-controls').style.opacity).toBe('1');
      expect(touch.byId('frame-grip').style.opacity).toBe('1');
      touch.view.unmount();
    } finally {
      window.matchMedia = matchMedia;
    }
  });

  it('updates mounted controls when the primary pointer changes in either direction', () => {
    let coarse = false;
    const listeners = new Set<() => void>();
    vi.stubGlobal('matchMedia', (query: string) => ({
      get matches() { return query === '(pointer: coarse)' || query === '(hover: none)' ? coarse : !coarse; },
      addEventListener: (_event: string, listener: () => void) => listeners.add(listener),
      removeEventListener: (_event: string, listener: () => void) => listeners.delete(listener),
    }));
    const frame = mount();
    try {
      expect(frame.byId('frame-controls').style.opacity).toBe('0');
      act(() => { coarse = true; for (const listener of listeners) listener(); });
      expect(frame.byId('frame-controls').style.opacity).toBe('1');
      act(() => { coarse = false; for (const listener of listeners) listener(); });
      expect(frame.byId('frame-controls').style.opacity).toBe('0');
    } finally {
      frame.view.unmount();
      vi.unstubAllGlobals();
    }
  });

  it('keeps its controls shown once a finger has reached it on a device that also hovers', () => {
    const { view, byId } = mount();
    const event = new MouseEvent('pointerover', { bubbles: true });
    Object.defineProperty(event, 'pointerType', { value: 'touch' });
    act(() => {
      byId('frame').dispatchEvent(event);
    });
    act(() => {
      byId('frame').dispatchEvent(new MouseEvent('pointerout', { bubbles: true }));
    });
    expect(byId('frame-controls').style.opacity).toBe('1');
    view.unmount();
  });

  it('settles on one critically damped curve its host can share with the body it presents', () => {
    const settle = resolveFloatingFrameSettleTransition();
    expect(settle.durationMs).toBeGreaterThan(0);
    expect(settle.easingCss.startsWith('linear(0')).toBe(true);
    // Critically damped: every sample moves forward and none passes the rest position.
    const samples = settle.easingCss.slice('linear('.length, -1).split(',').map(Number);
    expect(samples.at(-1)).toBe(1);
    expect(samples.every((value, index) => value <= 1 && (index === 0 || value >= samples[index - 1]!))).toBe(true);
    const { view, byId } = mount();
    expect(byId('frame').style.transitionTimingFunction).toBe(settle.easingCss);
    // Its place is a compositor transform (lab `b-watch`: travel, not layout). Its size is never interpolated:
    // a growing frame would reflow its content every frame (DESIGN-ACCEPT-140 item 13), so size lays out once.
    expect(settle.properties).toBe('transform');
    expect(byId('frame').style.transitionProperty).toBe(settle.properties);
    expect(byId('frame').style.left).toBe('0px');
    expect(byId('frame').style.transform).toBe(`translateX(${START.x}px) translateY(${START.y}px)`);
    view.unmount();
  });

  it('moves 1:1 by its picture while watching and keeps the released placement', () => {
    const { view, byId, onRectChange } = mount();
    drag(byId('picture'), -400, -300);

    const moves = onRectChange.mock.calls
      .filter(([, change]) => change.kind === 'move')
      .map(([rect]) => rect);
    expect(moves.at(-1)).toMatchObject({ x: START.x - 400, y: START.y - 300 });
    const [settled, change] = onRectChange.mock.calls.at(-1)!;
    expect(change).toEqual({ kind: 'settle' });
    expect(settled).toEqual({ ...START, x: START.x - 400, y: START.y - 300 });
    view.unmount();
  });

  it('leaves picture input to the content while controlling; the controls band and the grip still move it', () => {
    const { view, byId, onRectChange } = mount({ moveInput: 'chrome' });
    drag(byId('picture'), -300, 0);
    expect(onRectChange).not.toHaveBeenCalled();

    drag(byId('frame-controls'), -700, 0);
    expect(onRectChange.mock.calls.at(-1)).toEqual([
      { ...START, x: AVAILABLE.x },
      { kind: 'settle' },
    ]);

    onRectChange.mockClear();
    drag(byId('frame-grip'), -100, 0);
    const grown = onRectChange.mock.calls
      .filter(([, change]) => change.kind === 'move')
      .at(-1)![0] as FrameRect;
    expect(grown.width).toBe(WIDTH + 100);
    expect(grown.x + grown.width).toBe(START.x + START.width);
    view.unmount();
  });

  it.each(['button', 'tab'] as const)(
    'never starts a move from a %s control, so its press still lands',
    (role) => {
      const { view, byId, onRectChange, onBodyPress } = mount(
        { moveInput: role === 'tab' ? 'chrome' : 'surface' },
        role,
      );
      const control = byId('take-control');
      expect(control.getAttribute('role')).toBe(role);
      pointer(control, 'pointerdown', 500, 500);
      pointer(window, 'pointermove', 300, 300, 50);
      pointer(window, 'pointerup', 300, 300, 100);
      expect(onRectChange).not.toHaveBeenCalled();
      act(() => {
        control.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      });
      expect(onBodyPress).toHaveBeenCalledTimes(1);
      view.unmount();
    },
  );

  it('leaves source control arrows to the control and still moves the focused frame', () => {
    const { view, byId, onRectChange } = mount({ pointer: undefined }, 'tab');
    try {
      act(() => { byId('take-control').focus(); });
      key(byId('take-control'), 'ArrowLeft');
      expect(onRectChange).not.toHaveBeenCalled();
      act(() => { byId('frame').focus(); });
      key(byId('frame'), 'ArrowLeft');
      expect(onRectChange).toHaveBeenCalledOnce();
      expect(onRectChange.mock.calls[0]?.[0]).toEqual({ ...START, x: AVAILABLE.x });
    } finally { view.unmount(); }
  });

  it('snaps to corners with arrow keys and resizes from the grip without a pointer', () => {
    const { view, byId, onRectChange } = mount({ pointer: undefined });
    key(byId('frame'), 'ArrowLeft');
    expect(onRectChange.mock.calls.at(-1)).toEqual([
      { ...START, x: AVAILABLE.x },
      { kind: 'settle' },
    ]);
    key(byId('frame'), 'ArrowUp');
    expect(onRectChange.mock.calls.at(-1)).toEqual([
      { ...START, y: AVAILABLE.y },
      { kind: 'settle' },
    ]);

    key(byId('frame-grip'), 'ArrowLeft');
    const [larger] = onRectChange.mock.calls.at(-1)!;
    expect(larger.width).toBeCloseTo(WIDTH * 1.1);
    expect(larger.height).toBeCloseTo(
      resolveFloatingFrameHeight(WIDTH * 1.1, ASPECT),
    );
    view.unmount();
  });

  it('rings its body only for keyboard focus on the frame itself, never after a pointer press on a control', () => {
    const { view, byId } = mount({ colors: { focusRing: 'rgb(0, 122, 255)' } }, 'tab');
    const ringed = () => byId('frame-body').style.outlineStyle === 'solid';

    // A pointer press on a source control focuses it (React Native Web reports every focus).
    act(() => {
      document.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      byId('take-control').focus();
    });
    expect(byId('frame-controls').style.opacity).toBe('1');
    expect(ringed()).toBe(false);

    // Keyboard focus on a control: the control draws its own ring; the body does not add a second one.
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
      byId('close').focus();
    });
    expect(ringed()).toBe(false);

    // Keyboard focus on the frame itself (arrow keys move it): the body shows the ring.
    act(() => {
      byId('frame').focus();
    });
    expect(ringed()).toBe(true);
    view.unmount();
  });

  it('floats over whatever is behind it: a corner snap is a pure clamp and never asks to dock', () => {
    const { view, byId, onRectChange, onModeChange } = mount();
    key(byId('frame'), 'ArrowLeft');
    expect(onRectChange.mock.calls.at(-1)).toEqual([{ ...START, x: AVAILABLE.x }, { kind: 'settle' }]);
    view.unmount();

    // A viewport smaller than the frame shrinks it to fit, keeping the picture's shape.
    const tiny: FrameRect = { x: 16, y: 16, width: 300, height: 120 };
    const small = mount({ availableRect: tiny });
    key(small.byId('frame'), 'ArrowLeft');
    const [fitted] = small.onRectChange.mock.calls.at(-1)!;
    expect(fitted.x).toBe(tiny.x);
    expect(fitted.y + fitted.height).toBeLessThanOrEqual(tiny.y + tiny.height);
    expect(fitted.width).toBeLessThan(WIDTH);
    expect(small.onModeChange).not.toHaveBeenCalled();
    expect(onModeChange).not.toHaveBeenCalled();
    small.view.unmount();
  });

  it('keeps the same outcome under reduced motion, without travel', () => {
    const { view, byId, onRectChange } = mount({ reducedMotion: true });
    expect(byId('frame').style.transitionProperty).toBe('');
    key(byId('frame'), 'ArrowLeft');
    expect(onRectChange.mock.calls.at(-1)).toEqual([
      { ...START, x: AVAILABLE.x },
      { kind: 'settle' },
    ]);
    view.unmount();
  });

  it('keeps one body mounted across floating, expanded and docked, and renders nothing when closed', async () => {
    let mounts = 0;
    function Body() {
      useEffect(() => { mounts += 1; }, []);
      return <Text testID="retained">body</Text>;
    }
    const body = <Body />;
    const frame = (mode: FloatingFrameProps['mode']) => (
      <FloatingFrame
        testID="frame"
        mode={mode}
        rect={START}
        availableRect={AVAILABLE}
        aspectRatio={ASPECT}
        moveInput="surface"
        onRectChange={() => {}}
        onModeChange={() => {}}
        controls={null}
        accessibilityLabel="viewer"
      >
        {body}
      </FloatingFrame>
    );
    const view = mountThroughReactNativeWeb(frame('floating'));
    await view.render(frame('expanded'));
    await view.render(frame('docked'));
    expect(mounts).toBe(1);
    await view.render(frame('closed'));
    expect(view.container.querySelector('[data-testid="retained"]')).toBeNull();
    view.unmount();
  });

  it('draws a footer below the body and keeps the body aspect, including while resizing', () => {
    const height = resolveFloatingFrameHeight(WIDTH, ASPECT, { footer: true });
    const rect = { ...START, y: AVAILABLE.y + AVAILABLE.height - height, height };
    const { view, byId, onRectChange } = mount({
      rect,
      footer: <Text testID="presence">Claude is working</Text>,
    });
    const body = resolveFloatingFrameBodyRect(rect, { footer: true });
    expect(body.width / body.height).toBeCloseTo(ASPECT);
    expect(byId('frame-footer').contains(byId('presence'))).toBe(true);
    expect(byId('frame-body').contains(byId('presence'))).toBe(false);

    key(byId('frame-grip'), 'ArrowLeft');
    const [larger] = onRectChange.mock.calls.at(-1)!;
    const largerBody = resolveFloatingFrameBodyRect(larger, { footer: true });
    expect(largerBody.width / largerBody.height).toBeCloseTo(ASPECT);
    view.unmount();
  });

  it('never resizes below the usable minimum width the host measured', () => {
    const { view, byId, onRectChange } = mount({ minWidth: 380 });
    drag(byId('frame-grip'), 300, 0);
    const moves = onRectChange.mock.calls.filter(([, change]) => change.kind === 'move');
    expect(Math.min(...moves.map(([rect]) => (rect as FrameRect).width))).toBe(380);
    view.unmount();
  });

  it('expands on a double-click of the watched picture and restores on a second one or Escape', () => {
    const watching = mount();
    act(() => {
      watching.byId('picture').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    });
    expect(watching.onModeChange).toHaveBeenLastCalledWith('expanded');
    watching.view.unmount();

    const expanded = mount({ mode: 'expanded' });
    act(() => {
      expanded.byId('picture').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    });
    expect(expanded.onModeChange).toHaveBeenLastCalledWith('floating');
    expanded.onModeChange.mockClear();
    key(expanded.byId('frame'), 'Escape');
    expect(expanded.onModeChange).toHaveBeenLastCalledWith('floating');
    expanded.view.unmount();

    // Controlling: the picture's clicks belong to the content.
    const controlling = mount({ moveInput: 'chrome' });
    act(() => {
      controlling.byId('picture').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    });
    expect(controlling.onModeChange).not.toHaveBeenCalled();
    controlling.view.unmount();
  });
});
