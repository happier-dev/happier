import * as React from 'react';
import {
  FloatingWindowResizeEdges,
  resolveFloatingWindowRect,
  useFloatingWindowPointerGesture,
  type FloatingWindowResizeEdge,
  type FrameRect,
} from '@happier-dev/plugin-ui/presentation';
import { useUnistyles } from 'react-native-unistyles';

import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { motionTokens } from '@/components/ui/motion/motionTokens';
import {
  EntityDragDropLayerProvider,
  useEntityDragDropRuntime,
} from '@/components/ui/treeDragDrop/entityDragDropHooks';
import { readReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { t } from '@/text';
import type { SideChatFloatingFrameProps } from './SideChatFloatingFrame';
import { sideChatFloatingDragLayer } from './sideChatPresentation';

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
  const { theme } = useUnistyles();
  const frame = React.useRef<HTMLDivElement>(null);
  const lastPainted = React.useRef<PaintedGeometry | null>(null);
  const runtime = useEntityDragDropRuntime();
  const occluderId = React.useId();
  const floatingLayer = sideChatFloatingDragLayer(props.order);
  const floatingLayerRef = React.useRef(floatingLayer);
  floatingLayerRef.current = floatingLayer;
  const withdrawnRef = React.useRef(Boolean(props.withdrawn));
  withdrawnRef.current = Boolean(props.withdrawn);
  const occluderMountedRef = React.useRef(false);
  const geometry = {
    availableRect: props.viewport,
    minWidth: props.minWidth,
    minHeight: props.minHeight,
    headerHeight: props.headerHeight,
  };
  const rect = resolveFloatingWindowRect({ ...geometry, rect: props.rect });
  const geometryRef = React.useRef({ ...geometry, rect });
  geometryRef.current = { ...geometry, rect };
  const paint = (next: FrameRect) => {
    if (!frame.current) return;
    lastPainted.current = paintDelta(frame.current, next, lastPainted.current);
  };
  const clearWillChange = () => {
    if (frame.current) frame.current.style.willChange = '';
  };
  const gesture = useFloatingWindowPointerGesture({
    onPreview: paint,
    onRelease: (next, changed) => {
      clearWillChange();
      paint(next);
      if (changed) props.onCommit(next);
    },
    onCancel: () => {
      clearWillChange();
      paint(rect);
    },
  });
  // Focus can commit React work while the pointer is still moving.
  const activeRect = gesture.activeRect ?? rect;
  lastPainted.current = activeRect;

  React.useLayoutEffect(() => {
    if (!runtime.registerOccluder) return;
    return runtime.registerOccluder({
      id: `side-chat-floating:${occluderId}`,
      getOrder: () => floatingLayerRef.current,
      isCurrent: () => !withdrawnRef.current && Boolean(frame.current?.isConnected),
      getBounds: () => {
        if (withdrawnRef.current) return null;
        const element = frame.current;
        if (!element || !element.isConnected) return null;
        const domRect = element.getBoundingClientRect();
        if (
          Number.isFinite(domRect.left) &&
          Number.isFinite(domRect.top) &&
          domRect.width > 0 &&
          domRect.height > 0
        ) {
          return {
            x: domRect.left,
            y: domRect.top,
            width: domRect.width,
            height: domRect.height,
          };
        }
        const painted = lastPainted.current;
        if (!painted || painted.width <= 0 || painted.height <= 0) return null;
        if (typeof getComputedStyle === 'function') {
          for (
            let cursor: HTMLElement | null = element;
            cursor !== null;
            cursor = cursor.parentElement
          ) {
            if (cursor.style.display === 'none' || getComputedStyle(cursor).display === 'none') {
              return null;
            }
          }
        }
        return {
          x: painted.x,
          y: painted.y,
          width: painted.width,
          height: painted.height,
        };
      },
    });
  }, [occluderId, runtime]);

  React.useLayoutEffect(() => {
    if (!occluderMountedRef.current) {
      occluderMountedRef.current = true;
      return;
    }
    if (runtime.getSnapshot().phase === 'carrying') {
      runtime.refresh();
    }
  }, [activeRect.height, activeRect.width, activeRect.x, activeRect.y, floatingLayer, props.withdrawn, runtime]);

  React.useLayoutEffect(() => {
    const element = frame.current;
    if (!element) return;
    const { onFocus } = props;
    // The draft's portaled composer is a DOM descendant of this frame.
    element.addEventListener('pointerdown', onFocus, true);
    element.addEventListener('focus', onFocus, true);
    return () => {
      element.removeEventListener('pointerdown', onFocus, true);
      element.removeEventListener('focus', onFocus, true);
    };
  }, [props.onFocus]);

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

  function start(event: React.PointerEvent<HTMLElement>, kind: 'move' | 'resize', edge?: FloatingWindowResizeEdge) {
    if (gesture.start(event, kind, () => geometryRef.current, edge) && frame.current) {
      frame.current.style.willChange = kind === 'move' ? 'transform' : 'width, height';
    }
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

  // Pointer moves from the header and every captured resize target bubble here, so each is handled once.
  return (
    <div
      ref={frame}
      onPointerDown={startMove}
      onPointerMove={gesture.move}
      onPointerUp={gesture.finish}
      onPointerCancel={gesture.cancel}
      onLostPointerCapture={gesture.cancel}
      style={{
        position: 'absolute',
        top: 0,
        left: 0,
        zIndex: props.order,
        display: props.withdrawn ? 'none' : 'flex',
        flexDirection: 'column',
        boxSizing: 'border-box',
        width: activeRect.width,
        height: activeRect.height,
        transform: `translate3d(${activeRect.x}px, ${activeRect.y}px, 0)`,
        pointerEvents: 'auto',
      }}
    >
      <EntityDragDropLayerProvider layer={floatingLayer}>
        {props.children}
      </EntityDragDropLayerProvider>
      {/* Every edge and corner resizes; the trailing-bottom grip shows where, and takes the arrow keys. */}
      <FloatingWindowResizeEdges onResizeStart={(event, edge) => start(event, 'resize', edge)} />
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
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 0,
          background: 'transparent',
          border: 0,
          cursor: 'nwse-resize',
          touchAction: 'none',
        }}
      >
        <Icon name="resize" size={ICON_SIZE.xs} color={theme.colors.text.tertiary} />
      </button>
    </div>
  );
});
