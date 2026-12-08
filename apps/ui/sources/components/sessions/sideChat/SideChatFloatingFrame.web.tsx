import * as React from 'react';
import {
  resolveFloatingWindowRect,
  type FrameRect,
} from '@happier-dev/plugin-ui/presentation';

import { motionTokens } from '@/components/ui/motion/motionTokens';
import { readReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { t } from '@/text';
import type { SideChatFloatingFrameProps } from './SideChatFloatingFrame';

type Gesture = Readonly<{
  kind: 'move' | 'resize';
  pointerId: number;
  x: number;
  y: number;
  start: FrameRect;
}>;

function paint(element: HTMLElement, rect: FrameRect, height: number) {
  element.style.transform = `translate3d(${rect.x}px, ${rect.y}px, 0)`;
  element.style.width = `${rect.width}px`;
  element.style.height = `${height}px`;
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

export function SideChatFloatingFrame(
  props: SideChatFloatingFrameProps,
): React.ReactNode {
  const frame = React.useRef<HTMLDivElement>(null);
  const gesture = React.useRef<Gesture | null>(null);
  const geometry = {
    availableRect: props.viewport,
    minWidth: props.minWidth,
    minHeight: props.minHeight,
    headerHeight: props.headerHeight,
  };
  const rect = resolveFloatingWindowRect({ ...geometry, rect: props.rect });
  const displayHeight = props.collapsed ? props.headerHeight : rect.height;
  const rectRef = React.useRef(rect);
  rectRef.current = rect;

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
    gesture.current = {
      kind,
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      start: rectRef.current,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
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

  function move(event: React.PointerEvent<HTMLElement>) {
    const next = project(event);
    if (next && frame.current)
      paint(
        frame.current,
        next,
        props.collapsed ? props.headerHeight : next.height,
      );
  }

  function finish(event: React.PointerEvent<HTMLElement>) {
    const current = gesture.current;
    const next = project(event);
    if (!current || !next) return;
    gesture.current = null;
    if (sameFrameRect(current.start, next)) return;
    if (frame.current)
      paint(
        frame.current,
        next,
        props.collapsed ? props.headerHeight : next.height,
      );
    props.onCommit(next);
  }

  function cancel() {
    if (!gesture.current || !frame.current) return;
    gesture.current = null;
    paint(frame.current, rectRef.current, displayHeight);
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
        width: rect.width,
        height: displayHeight,
        transform: `translate3d(${rect.x}px, ${rect.y}px, 0)`,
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
}
