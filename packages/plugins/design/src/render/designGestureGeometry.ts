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
