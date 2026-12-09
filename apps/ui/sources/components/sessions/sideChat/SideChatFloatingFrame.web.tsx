import * as React from 'react';
import {
  resolveFloatingWindowRect,
  type FrameRect,
} from '@happier-dev/plugin-ui/presentation';

import { motionTokens } from '@/components/ui/motion/motionTokens';
import { readReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { t } from '@/text';
import type { SideChatFloatingFrameProps } from './SideChatFloatingFrame';

type Gesture = {
  readonly kind: 'move' | 'resize';
  readonly pointerId: number;
  readonly x: number;
  readonly y: number;
  readonly start: FrameRect;
  latest: FrameRect;
};

type PaintedGeometry = Readonly<{
  x: number;
  y: number;
  width: number;
  height: number;
}>;

function paintDelta(
  element: HTMLElement,
  next: PaintedGeometry,
  previous: PaintedGeometry | null,
): PaintedGeometry {
  if (!previous || previous.x !== next.x || previous.y !== next.y) {
    element.style.transform = `translate3d(${next.x}px, ${next.y}px, 0)`;
  }
  if (!previous || previous.width !== next.width) {
    element.style.width = `${next.width}px`;
  }
  if (!previous || previous.height !== next.height) {
    element.style.height = `${next.height}px`;
  }
  return next;
}

function sameFrameRect(a: FrameRect, b: FrameRect): boolean {
  return (
    a.x === b.x &&
    a.y === b.y &&
    a.width === b.width &&
    a.height === b.height
  );
}

/** On the web a React Native view's ref is its DOM element. */
function readDomElement(ref: React.RefObject<unknown>): Element | null {
  return ref.current instanceof Element ? ref.current : null;
}

export const SideChatFloatingFrame = React.memo(function SideChatFloatingFrame(
  props: SideChatFloatingFrameProps,
): React.ReactNode {
  const frame = React.useRef<HTMLDivElement>(null);
  const gesture = React.useRef<Gesture | null>(null);
  const pendingFrame = React.useRef<number | null>(null);
  const lastPainted = React.useRef<PaintedGeometry | null>(null);
  const geometry = {
    availableRect: props.viewport,
    minWidth: props.minWidth,
    minHeight: props.minHeight,
    headerHeight: props.headerHeight,
  };
  const rect = resolveFloatingWindowRect({ ...geometry, rect: props.rect });
  const displayHeight = props.collapsed ? props.headerHeight : rect.height;
  // Keep in-flight drag/resize geometry intact if React commits mid-gesture (e.g. click-to-front focus).
  const activeRect = gesture.current?.latest ?? rect;
  const activeHeight = props.collapsed ? props.headerHeight : activeRect.height;
  const rectRef = React.useRef(rect);
  rectRef.current = rect;
  const collapsedRef = React.useRef(props.collapsed);
  collapsedRef.current = props.collapsed;
  const headerHeightRef = React.useRef(props.headerHeight);
  headerHeightRef.current = props.headerHeight;
  lastPainted.current = {
    x: activeRect.x,
    y: activeRect.y,
    width: activeRect.width,
    height: activeHeight,
  };

  const cancelPendingFrame = React.useCallback(() => {
    if (pendingFrame.current !== null) {
      globalThis.cancelAnimationFrame?.(pendingFrame.current);
      pendingFrame.current = null;
    }
  }, []);

  React.useEffect(() => {
    return () => {
      cancelPendingFrame();
      gesture.current = null;
      if (frame.current) frame.current.style.willChange = '';
    };
  }, [cancelPendingFrame]);

  React.useLayoutEffect(() => {
    if (
      readReducedMotionPreference() ||
      typeof frame.current?.animate !== 'function'
    )
      return;
    const animation = frame.current.animate(
      [
        {
          opacity: 0,
          transform: `${frame.current.style.transform} scale(0.98)`,
        },
        { opacity: 1, transform: frame.current.style.transform },
      ],
      { duration: motionTokens.durationMs.fast, easing: 'ease-out' },
    );
    return () => animation.cancel();
  }, []);

  function start(
    event: React.PointerEvent<HTMLElement>,
    kind: Gesture['kind'],
  ) {
    if (event.button !== 0 || !event.isPrimary) return;
    const startRect = rectRef.current;
    gesture.current = {
      kind,
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      start: startRect,
      latest: startRect,
    };
    lastPainted.current = {
      x: startRect.x,
      y: startRect.y,
      width: startRect.width,
      height: collapsedRef.current ? headerHeightRef.current : startRect.height,
    };
    if (frame.current) {
      frame.current.style.willChange = kind === 'move' ? 'transform' : 'width, height';
    }
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {
      // Best-effort pointer capture; synthetic or detached targets still settle via pointer events.
    }
    event.preventDefault();
  }

  function startMove(event: React.PointerEvent<HTMLDivElement>) {
    const target = event.target instanceof Element ? event.target : null;
    const region = readDomElement(props.dragRegionRef);
    if (
      !target ||
      !region?.contains(target) ||
      target.closest('button, [role="button"], a, input, textarea')
    )
      return;
    start(event, 'move');
  }

  function project(event: React.PointerEvent<HTMLElement>): FrameRect | null {
    const current = gesture.current;
    if (!current || current.pointerId !== event.pointerId) return null;
    return resolveFloatingWindowRect({
      ...geometry,
      rect: current.start,
      gesture: {
        kind: current.kind,
        deltaX: event.clientX - current.x,
        deltaY: event.clientY - current.y,
      },
    });
  }

  function flushPaint() {
    pendingFrame.current = null;
    const current = gesture.current;
    if (!current || !frame.current) return;
    const next = current.latest;
    lastPainted.current = paintDelta(
      frame.current,
      {
        x: next.x,
        y: next.y,
        width: next.width,
        height: collapsedRef.current ? headerHeightRef.current : next.height,
      },
      lastPainted.current,
    );
  }

  function move(event: React.PointerEvent<HTMLElement>) {
    if (!gesture.current) return;
    const next = project(event);
    if (!next || !frame.current) return;
    gesture.current.latest = next;
    if (pendingFrame.current !== null) return;
    if (typeof globalThis.requestAnimationFrame === 'function') {
      pendingFrame.current = globalThis.requestAnimationFrame(flushPaint);
    } else {
      flushPaint();
    }
  }

  function finish(event: React.PointerEvent<HTMLElement>) {
    const current = gesture.current;
    const next = project(event);
    if (!current || !next) return;
    cancelPendingFrame();
    gesture.current = null;
    if (frame.current) {
      frame.current.style.willChange = '';
      lastPainted.current = paintDelta(
        frame.current,
        {
          x: next.x,
          y: next.y,
          width: next.width,
          height: collapsedRef.current ? headerHeightRef.current : next.height,
        },
        lastPainted.current,
      );
    }
    if (sameFrameRect(current.start, next)) return;
    props.onCommit(next);
  }

  function cancel() {
    cancelPendingFrame();
    if (!gesture.current || !frame.current) return;
    gesture.current = null;
    frame.current.style.willChange = '';
    const settled = rectRef.current;
    lastPainted.current = paintDelta(
      frame.current,
      {
        x: settled.x,
        y: settled.y,
        width: settled.width,
        height: collapsedRef.current ? headerHeightRef.current : settled.height,
      },
      lastPainted.current,
    );
  }

  // Pointer moves from both the header and the captured resize grip bubble here, so each is handled once.
  return (
    <div
      ref={frame}
      onPointerDownCapture={props.onFocus}
      onFocusCapture={props.onFocus}
      onPointerDown={startMove}
      onPointerMove={move}
      onPointerUp={finish}
      onPointerCancel={cancel}
      onLostPointerCapture={cancel}
      style={{
        position: 'absolute',
        top: 0,
        left: 0,
        zIndex: props.order,
        display: 'flex',
        flexDirection: 'column',
        boxSizing: 'border-box',
        width: activeRect.width,
        height: activeHeight,
        transform: `translate3d(${activeRect.x}px, ${activeRect.y}px, 0)`,
        pointerEvents: 'auto',
      }}
    >
      {props.children}
      {!props.collapsed ? (
        <button
          type="button"
          aria-label={t('sideChat.resize')}
          onPointerDown={(event) => {
            event.stopPropagation();
            start(event, 'resize');
          }}
          onKeyDown={(event) => {
            const step = props.headerHeight;
            const deltaX =
              event.key === 'ArrowLeft'
                ? -step
                : event.key === 'ArrowRight'
                  ? step
                  : 0;
            const deltaY =
              event.key === 'ArrowUp'
                ? -step
                : event.key === 'ArrowDown'
                  ? step
                  : 0;
            if (!deltaX && !deltaY) return;
            event.preventDefault();
            const next = resolveFloatingWindowRect({
              ...geometry,
              rect,
              gesture: { kind: 'resize', deltaX, deltaY },
            });
            if (sameFrameRect(rect, next)) return;
            props.onCommit(next);
          }}
          style={{
            position: 'absolute',
            right: 0,
            bottom: 0,
            width: props.headerHeight / 2,
            height: props.headerHeight / 2,
            padding: 0,
            background: 'transparent',
            border: 0,
            cursor: 'nwse-resize',
            touchAction: 'none',
          }}
        />
      ) : null}
    </div>
  );
});
