export type DesignFocalPoint = Readonly<{ x: number; y: number }>;
export type DesignFocalCell = Readonly<{ x: 0 | 1 | 2; y: 0 | 1 | 2 }>;

const snap = (percent: number): 0 | 1 | 2 =>
  percent < 100 / 3 ? 0 : percent > 200 / 3 ? 2 : 1;

const nearestCell = ({ x, y }: DesignFocalPoint): DesignFocalCell => ({ x: snap(x), y: snap(y) });

const PERCENTAGE = /^[+-]?(?:\d*\.\d+|\d+)(?:e[+-]?\d+)?%$/u;

/** The position as percentages, or undefined when it needs a length or an edge offset. */
export function designFocalPoint(value: string | undefined): DesignFocalPoint | undefined {
  const parts = (value ?? '').replace(/\s*!important\s*$/iu, '').trim().toLowerCase().split(/\s+/u).filter(Boolean);
  if (parts.length > 2) return undefined;

  let x: number | undefined;
  let y: number | undefined;
  const rest: string[] = [];
  for (const part of parts) {
    if (part === 'left' || part === 'right') x = part === 'left' ? 0 : 100;
    else if (part === 'top' || part === 'bottom') y = part === 'top' ? 0 : 100;
    else rest.push(part);
  }
  for (const part of rest) {
    const position = part === 'center' ? 50 : part === '0' ? 0
      : PERCENTAGE.test(part) ? Number.parseFloat(part) : NaN;
    if (!Number.isFinite(position)) return undefined;
    if (x === undefined) x = position;
    else if (y === undefined) y = position;
  }
  return { x: x ?? 50, y: y ?? 50 };
}

/** SVG preserveAspectRatio can only draw the nearest preset. */
export function designFocalCell(value: string | undefined): DesignFocalCell {
  const point = designFocalPoint(value);
  return point ? nearestCell(point) : { x: 1, y: 1 };
}

/** The Inspector marks a preset only when it matches the authored point exactly. */
export function designFocalPreset(point: DesignFocalPoint | undefined): DesignFocalCell | undefined {
  if (!point) return undefined;
  const cell = nearestCell(point);
  return point.x === cell.x * 50 && point.y === cell.y * 50 ? cell : undefined;
}
