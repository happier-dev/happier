import valueParser from 'postcss-value-parser';
import type { DesignSnapGuide } from './designCanvasStore.js';

export type DesignBox = { x: number; y: number; width: number; height: number };
type Styles = Readonly<Record<string, string>>;

export function designRotationOf(styles: Styles): number | undefined {
  const value = styles.rotate?.trim();
  if (!value || value === 'none') return 0;
  const match = /^(-?\d*\.?\d+)deg$/u.exec(value);
  return match ? Number(match[1]) : undefined;
}

export function designFlipOf(styles: Styles): Readonly<{ x: number; y: number }> | undefined {
  const value = styles.scale?.trim();
  if (!value || value === 'none') return { x: 1, y: 1 };
  const parts = value.split(/\s+/u).map(Number);
  if (parts.some((part) => !Number.isFinite(part)) || parts.length > 2)
    return undefined;
  return { x: parts[0]!, y: parts[1] ?? parts[0]! };
}

/** Canvas vectors to the axes in which CSS positions a layer, excluding the layer's own transform and the camera. */
export type DesignParentAxes = Readonly<{ a: number; b: number; c: number; d: number }>;

export function designParentAxes(node: Element): DesignParentAxes | undefined {
  const view = node.ownerDocument.defaultView;
  if (!view) return;
  let a = 1, b = 0, c = 0, d = 1;
  // The frame's shadow root ends the walk before the zoom/pan transform. Offsets and origins cancel for vectors.
  for (let parent = node.parentElement; parent; parent = parent.parentElement) {
    const style = view.getComputedStyle(parent);
    const angle = designRotationOf({ rotate: style.rotate }) ?? 0;
    const scale = designFlipOf({ scale: style.scale });
    const transform = style.transform;
    if (transform && transform !== 'none' && view.DOMMatrixReadOnly) {
      const m = new view.DOMMatrixReadOnly(transform);
      [a, b, c, d] = [m.a * a + m.c * b, m.b * a + m.d * b, m.a * c + m.c * d, m.b * c + m.d * d];
    }
    if (scale) {
      a *= scale.x; c *= scale.x;
      b *= scale.y; d *= scale.y;
    }
    if (angle) {
      const radians = angle * Math.PI / 180;
      const cos = Math.cos(radians), sin = Math.sin(radians);
      [a, b, c, d] = [cos * a - sin * b, sin * a + cos * b, cos * c - sin * d, sin * c + cos * d];
    }
  }
  const determinant = a * d - b * c;
  if (!determinant || (a === 1 && b === 0 && c === 0 && d === 1)) return;
  return { a: d / determinant, b: -b / determinant, c: -c / determinant, d: a / determinant };
}

function offset(value: string, delta: number): string {
  if (!delta) return value;
  const pixels = /^(-?(?:\d+(?:\.\d+)?|\.\d+))px$/u.exec(value);
  if (pixels || !value || value === '0') return `${Number(pixels?.[1] ?? 0) + delta}px`;
  return `calc(${value} ${delta < 0 ? '-' : '+'} ${Math.abs(delta)}px)`;
}

const SIMPLE_TRANSLATE =
  /^(-?(?:\d+(?:\.\d+)?|\.\d+)px|0)(?:\s+(-?(?:\d+(?:\.\d+)?|\.\d+)px|0))?(?:\s+(-?(?:\d+(?:\.\d+)?|\.\d+)px|0))?$/u;

/** Keep translate independent of the authored transform/rotate/scale. Preserve CSS lengths such as percentages. */
export function designPositionPatch(
  styles: Styles,
  dx: number,
  dy: number,
  axes?: DesignParentAxes,
  sizeDelta?: Pick<DesignBox, 'width' | 'height'>,
): Record<string, string> {
  if (axes) {
    // Drop floating-point noise from quarter turns before deciding which CSS axes need a change.
    const x = axes.a * dx + axes.c * dy;
    const y = axes.b * dx + axes.d * dy;
    dx = Number(x.toFixed(6));
    dy = Number(y.toFixed(6));
  }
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
  if (sizeDelta && anchored) {
    // A trailing inset locates the far edge. On a leading-edge resize that edge's delta is zero, whatever the zoom rounds.
    if (styles.right && styles.right !== 'auto' && (!styles.left || styles.left === 'auto')) {
      const rightDelta = Number((dx + sizeDelta.width).toFixed(6));
      if (rightDelta) position.right = offset(styles.right, -rightDelta);
      dx = 0;
    }
    if (styles.bottom && styles.bottom !== 'auto' && (!styles.top || styles.top === 'auto')) {
      const bottomDelta = Number((dy + sizeDelta.height).toFixed(6));
      if (bottomDelta) position.bottom = offset(styles.bottom, -bottomDelta);
      dy = 0;
    }
  }
  if (dx || dy) {
    const raw = styles.translate;
    let x = '0px';
    let y = '0px';
    let z: string | undefined;
    if (raw && raw !== 'none') {
      const simple = SIMPLE_TRANSLATE.exec(raw.trim());
      if (simple) {
        x = simple[1] ?? '0px';
        y = simple[2] ?? '0px';
        z = simple[3];
      } else {
        const values = valueParser(raw).nodes
          .filter(token => token.type !== 'space').map(token => valueParser.stringify(token));
        x = values[0] ?? '0px';
        y = values[1] ?? '0px';
        z = values[2];
      }
    }
    position.translate = z ? `${offset(x, dx)} ${offset(y, dy)} ${z}` : `${offset(x, dx)} ${offset(y, dy)}`;
  }
  return position;
}

type SnapEdge = Readonly<{
  at: number;
  order: number;
  otherStart: number;
  otherEnd: number;
}>;

export type DesignSnapIndex = Readonly<{
  x: readonly SnapEdge[];
  y: readonly SnapEdge[];
}>;

function compareSnapEdge(a: SnapEdge, b: SnapEdge): number {
  return a.at - b.at || a.order - b.order;
}

/** Pre-sorted sibling snap edges built once at gesture start so pointermove snapping is O(log N) with zero allocations. */
export function createDesignSnapIndex(siblings: readonly DesignBox[]): DesignSnapIndex {
  const x: SnapEdge[] = [];
  const y: SnapEdge[] = [];
  for (let i = 0; i < siblings.length; i += 1) {
    const s = siblings[i]!;
    const base = i * 3;
    const xEnd = s.x + s.width;
    const yEnd = s.y + s.height;
    x.push(
      { at: s.x, order: base, otherStart: s.y, otherEnd: yEnd },
      { at: s.x + s.width / 2, order: base + 1, otherStart: s.y, otherEnd: yEnd },
      { at: xEnd, order: base + 2, otherStart: s.y, otherEnd: yEnd },
    );
    y.push(
      { at: s.y, order: base, otherStart: s.x, otherEnd: xEnd },
      { at: s.y + s.height / 2, order: base + 1, otherStart: s.x, otherEnd: xEnd },
      { at: yEnd, order: base + 2, otherStart: s.x, otherEnd: xEnd },
    );
  }
  x.sort(compareSnapEdge);
  y.sort(compareSnapEdge);
  return { x, y };
}

function lowerBound(entries: readonly SnapEdge[], target: number): number {
  let low = 0;
  let high = entries.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (entries[mid]!.at < target) low = mid + 1;
    else high = mid;
  }
  return low;
}

function snapAxisIndexed(
  axis: 'x' | 'y',
  start: number,
  size: number,
  otherStart: number,
  otherEnd: number,
  entries: readonly SnapEdge[],
  tolerance: number,
  handle?: string,
): { delta: number; guide: DesignSnapGuide | undefined } {
  if (!entries.length) return { delta: 0, guide: undefined };
  const startChar = axis === 'x' ? 'w' : 'n';
  const endChar = axis === 'x' ? 'e' : 's';
  let m0 = start;
  let m1 = start + size / 2;
  let m2 = start + size;
  let count = 3;
  if (handle) {
    if (handle.includes(startChar)) {
      count = 1;
    } else if (handle.includes(endChar)) {
      m0 = m2;
      count = 1;
    } else {
      return { delta: 0, guide: undefined };
    }
  }
  let distance = tolerance;
  let delta = 0;
  let bestRank = Number.POSITIVE_INFINITY;
  let best: DesignSnapGuide | undefined;
  for (let m = 0; m < count; m += 1) {
    const current = m === 0 ? m0 : m === 1 ? m1 : m2;
    const minAt = current - distance;
    const maxAt = current + distance;
    for (let idx = lowerBound(entries, minAt); idx < entries.length; idx += 1) {
      const entry = entries[idx]!;
      if (entry.at > maxAt) break;
      const correction = entry.at - current;
      const abs = Math.abs(correction);
      const rank = entry.order * 3 + m;
      if (abs > distance || (best && abs === distance && rank >= bestRank)) continue;
      distance = abs;
      delta = correction;
      bestRank = rank;
      best = {
        axis,
        at: entry.at,
        from: otherStart < entry.otherStart ? otherStart : entry.otherStart,
        to: otherEnd > entry.otherEnd ? otherEnd : entry.otherEnd,
      };
    }
  }
  return { delta, guide: best };
}

export function snapDesignBoxIndexed(
  box: DesignBox,
  index: DesignSnapIndex,
  tolerance: number,
  handle?: string,
) {
  const xSnap = snapAxisIndexed('x', box.x, box.width, box.y, box.y + box.height, index.x, tolerance, handle);
  const ySnap = snapAxisIndexed('y', box.y, box.height, box.x, box.x + box.width, index.y, tolerance, handle);
  const guides: DesignSnapGuide[] = [];
  if (xSnap.guide) guides.push(xSnap.guide);
  if (ySnap.guide) guides.push(ySnap.guide);
  return { x: xSnap.delta, y: ySnap.delta, guides };
}

/** Closest edge or center within the pointer magnet (converted from screen pixels by the gesture). */
export function snapDesignBox(box: DesignBox, siblings: readonly DesignBox[], tolerance: number, handle?: string) {
  const guides: DesignSnapGuide[] = [];
  let dx = 0;
  let dy = 0;
  for (let axisIndex = 0; axisIndex < 2; axisIndex += 1) {
    const isX = axisIndex === 0;
    const axis = isX ? 'x' : 'y';
    const startChar = isX ? 'w' : 'n';
    const endChar = isX ? 'e' : 's';
    const pos = isX ? box.x : box.y;
    const size = isX ? box.width : box.height;
    let m0 = pos;
    const m1 = pos + size / 2;
    const m2 = pos + size;
    let count = 3;
    if (handle) {
      if (handle.includes(startChar)) count = 1;
      else if (handle.includes(endChar)) { m0 = m2; count = 1; }
      else continue;
    }
    const a = isX ? box.y : box.x;
    const b = a + (isX ? box.height : box.width);
    let best: DesignSnapGuide | undefined;
    let distance = tolerance;
    let bestDelta = 0;
    for (let i = 0; i < siblings.length; i += 1) {
      const sibling = siblings[i]!;
      const sStart = isX ? sibling.x : sibling.y;
      const sSize = isX ? sibling.width : sibling.height;
      const c = isX ? sibling.y : sibling.x;
      const d = c + (isX ? sibling.height : sibling.width);
      for (let e = 0; e < 3; e += 1) {
        const at = e === 0 ? sStart : e === 1 ? sStart + sSize / 2 : sStart + sSize;
        for (let m = 0; m < count; m += 1) {
          const current = m === 0 ? m0 : m === 1 ? m1 : m2;
          const correction = at - current;
          const abs = Math.abs(correction);
          if (abs > distance || (best && abs === distance)) continue;
          distance = abs;
          bestDelta = correction;
          best = { axis, at, from: a < c ? a : c, to: b > d ? b : d };
        }
      }
    }
    if (best) {
      if (isX) dx = bestDelta;
      else dy = bestDelta;
      guides.push(best);
    }
  }
  return { x: dx, y: dy, guides };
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
