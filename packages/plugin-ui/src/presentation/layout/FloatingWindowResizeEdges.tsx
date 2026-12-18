import type { CSSProperties, PointerEvent, ReactElement } from 'react';

import type { FloatingWindowResizeEdge } from './floatingFrameGeometry.js';
import { HAPPIER_WEB_RESIZE_EDGE_TARGET_PX } from './resize/HappierResizeHandle.js';

const CURSOR: Readonly<
  Record<FloatingWindowResizeEdge, CSSProperties['cursor']>
> = {
  n: 'ns-resize',
  s: 'ns-resize',
  e: 'ew-resize',
  w: 'ew-resize',
  ne: 'nesw-resize',
  sw: 'nesw-resize',
  nw: 'nwse-resize',
  se: 'nwse-resize',
};
// Corners come last so they sit above the edges they overlap.
const EDGES: readonly FloatingWindowResizeEdge[] = [
  'n',
  's',
  'e',
  'w',
  'ne',
  'nw',
  'se',
  'sw',
];

function placement(edge: FloatingWindowResizeEdge): CSSProperties {
  // Each target straddles its edge, half outside the window, the way a desktop window's border does.
  const edgeTarget = HAPPIER_WEB_RESIZE_EDGE_TARGET_PX;
  const outside = -edgeTarget / 2;
  const corner = edgeTarget * 2;
  const style: CSSProperties = {};
  if (edge.length === 2) {
    style.width = corner;
    style.height = corner;
  }
  if (edge.startsWith('n')) style.top = outside;
  if (edge.startsWith('s')) style.bottom = outside;
  if (edge.endsWith('e')) style.right = outside;
  if (edge.endsWith('w')) style.left = outside;
  if (edge === 'n' || edge === 's')
    Object.assign(style, {
      left: corner + outside,
      right: corner + outside,
      height: edgeTarget,
    });
  if (edge === 'e' || edge === 'w')
    Object.assign(style, {
      top: corner + outside,
      bottom: corner + outside,
      width: edgeTarget,
    });
  return style;
}

/**
 * The pointer targets along a freeform window's four edges and four corners (web): each shows the
 * resize cursor for its direction and starts that edge's resize. The window's own element hosts the
 * captured gesture's move and release, as `useFloatingWindowPointerGesture` expects. Keyboard resize
 * and any visible grip stay with the window, so these targets are hidden from assistive technology.
 */
export function FloatingWindowResizeEdges(
  props: Readonly<{
    onResizeStart: (
      event: PointerEvent<HTMLElement>,
      edge: FloatingWindowResizeEdge,
    ) => void;
  }>,
): ReactElement {
  return (
    <>
      {EDGES.map((edge) => (
        <div
          key={edge}
          aria-hidden
          data-floating-window-resize={edge}
          onPointerDown={(event) => {
            event.stopPropagation();
            props.onResizeStart(event, edge);
          }}
          style={{
            position: 'absolute',
            cursor: CURSOR[edge],
            touchAction: 'none',
            ...placement(edge),
          }}
        />
      ))}
    </>
  );
}
