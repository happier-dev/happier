import valueParser from 'postcss-value-parser';
import type { DesignSnapGuide } from './designCanvasStore.js';

export type DesignBox = { x: number; y: number; width: number; height: number };
type Styles = Readonly<Record<string, string>>;

function offset(value: string, delta: number): string {
  if (!delta) return value;
  const pixels = /^(-?(?:\d+(?:\.\d+)?|\.\d+))px$/u.exec(value);
  if (pixels || !value || value === '0') return `${Number(pixels?.[1] ?? 0) + delta}px`;
  return `calc(${value} ${delta < 0 ? '-' : '+'} ${Math.abs(delta)}px)`;
}

/** Keep translate independent of the authored transform/rotate/scale. Preserve CSS lengths such as percentages. */
export function designPositionPatch(styles: Styles, dx: number, dy: number): Record<string, string> {
  const position: Record<string, string> = {};
  const anchored = styles.position === 'absolute' || styles.position === 'fixed';
  if (dx && anchored && styles.left && styles.left !== 'auto' && (!styles.right || styles.right === 'auto')) {
    position.left = offset(styles.left, dx);
    dx = 0;
  }
  if (dy && anchored && styles.top && styles.top !== 'auto' && (!styles.bottom || styles.bottom === 'auto')) {
    position.top = offset(styles.top, dy);
    dy = 0;
  }
  if (dx || dy) {
    const values = !styles.translate || styles.translate === 'none' ? [] : valueParser(styles.translate).nodes
      .filter(token => token.type !== 'space').map(token => valueParser.stringify(token));
    const [x = '0px', y = '0px', z] = values;
    position.translate = [offset(x, dx), offset(y, dy), z].filter(Boolean).join(' ');
  }
  return position;
}

type Axis = 'x' | 'y';

function edges(box: DesignBox, axis: Axis) {
  const start = box[axis];
  const size = axis === 'x' ? box.width : box.height;
  return [start, start + size / 2, start + size];
}

/** Closest edge or center within the pointer magnet (converted from screen pixels by the gesture). */
export function snapDesignBox(box: DesignBox, siblings: readonly DesignBox[], tolerance: number, handle?: string) {
  const guides: DesignSnapGuide[] = [];
  const delta = { x: 0, y: 0 };
  for (const axis of ['x', 'y'] as const) {
    const start = axis === 'x' ? 'w' : 'n';
    const end = axis === 'x' ? 'e' : 's';
    const positions = edges(box, axis);
    const moving = !handle ? positions : handle.includes(start) ? positions.slice(0, 1)
      : handle.includes(end) ? positions.slice(-1) : [];
    const other = axis === 'x' ? 'y' : 'x';
    const [a, , b] = edges(box, other) as [number, number, number];
    let best: DesignSnapGuide | undefined;
    let distance = tolerance;
    for (const sibling of siblings) {
      for (const at of edges(sibling, axis)) {
        for (const current of moving) {
          const correction = at - current;
          if (Math.abs(correction) > distance || (best && Math.abs(correction) === distance)) continue;
          distance = Math.abs(correction);
          delta[axis] = correction;
          const [c, , d] = edges(sibling, other) as [number, number, number];
          best = { axis, at, from: Math.min(a, c), to: Math.max(b, d) };
        }
      }
    }
    if (best) guides.push(best);
  }
  return { ...delta, guides };
}

export type DesignAlignment = 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom';
export type DesignDistribution = 'horizontal' | 'vertical';

/**
 * Align & Distribute: how far each box moves (design pixels) to line up with the selection bounds, or to share equal
 * gaps between the first and last box along an axis (which stay in place). The canvas turns each delta into the same
 * position patch a drag writes (`designPositionPatch`), so the whole arrangement is one `layers/edit` batch.
 */
export function designArrangeDeltas(boxes: readonly DesignBox[], arrange: DesignAlignment | DesignDistribution) {
  const deltas = boxes.map(() => ({ dx: 0, dy: 0 }));
  if (boxes.length < 2) return deltas;
  if (arrange === 'horizontal' || arrange === 'vertical') {
    if (boxes.length < 3) return deltas;
    const axis = arrange === 'horizontal' ? 'x' : 'y';
    const size = arrange === 'horizontal' ? 'width' : 'height';
    const order = boxes.map((box, index) => ({ box, index })).sort((a, b) => a.box[axis] - b.box[axis]);
    const first = order[0]!.box;
    const last = order[order.length - 1]!.box;
    const gap = (last[axis] + last[size] - first[axis] - order.reduce((sum, { box }) => sum + box[size], 0)) / (order.length - 1);
    let at = first[axis];
    for (const { box, index } of order) {
      const delta = at - box[axis];
      if (arrange === 'horizontal') deltas[index]!.dx = delta;
      else deltas[index]!.dy = delta;
      at += box[size] + gap;
    }
    return deltas;
  }
  const bounds = designSelectionBounds(boxes);
  boxes.forEach((box, index) => {
    const delta = deltas[index]!;
    if (arrange === 'left') delta.dx = bounds.x - box.x;
    else if (arrange === 'right') delta.dx = bounds.x + bounds.width - box.x - box.width;
    else if (arrange === 'center') delta.dx = bounds.x + bounds.width / 2 - box.x - box.width / 2;
    else if (arrange === 'top') delta.dy = bounds.y - box.y;
    else if (arrange === 'bottom') delta.dy = bounds.y + bounds.height - box.y - box.height;
    else delta.dy = bounds.y + bounds.height / 2 - box.y - box.height / 2;
  });
  return deltas;
}

export function designSelectionBounds(boxes: readonly DesignBox[]): DesignBox {
  const first = boxes[0]!;
  let { x, y } = first;
  let right = x + first.width;
  let bottom = y + first.height;
  for (const box of boxes) {
    x = Math.min(x, box.x);
    y = Math.min(y, box.y);
    right = Math.max(right, box.x + box.width);
    bottom = Math.max(bottom, box.y + box.height);
  }
  return { x, y, width: right - x, height: bottom - y };
}
