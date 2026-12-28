export type DesignFocalPoint = Readonly<{ x: number; y: number }>;
export type DesignFocalCell = Readonly<{ x: 0 | 1 | 2; y: 0 | 1 | 2 }>;

const snap = (percent: number): 0 | 1 | 2 =>
  percent < 100 / 3 ? 0 : percent > 200 / 3 ? 2 : 1;

const nearestCell = ({ x, y }: DesignFocalPoint): DesignFocalCell => ({ x: snap(x), y: snap(y) });

/** The position in percent on each axis (keywords or percentages); unset is the centre, as CSS draws it. */
export function designFocalPoint(value: string | undefined): DesignFocalPoint {
  let x: number | undefined;
  let y: number | undefined;
  const rest: string[] = [];
  for (const part of (value ?? '').replace(/\s*!important\s*$/iu, '').trim().toLowerCase().split(/\s+/u).filter(Boolean)) {
    if (part === 'left' || part === 'right') x = part === 'left' ? 0 : 100;
    else if (part === 'top' || part === 'bottom') y = part === 'top' ? 0 : 100;
    else rest.push(part);
  }
  for (const part of rest) {
    const percent = part.endsWith('%') ? Number.parseFloat(part) : NaN;
    const position = Number.isFinite(percent) ? percent : 50;
    if (x === undefined) x = position;
    else if (y === undefined) y = position;
  }
  return { x: x ?? 50, y: y ?? 50 };
}

/** SVG preserveAspectRatio can only draw the nearest preset. */
export function designFocalCell(value: string | undefined): DesignFocalCell {
  return nearestCell(designFocalPoint(value));
}

/** The Inspector marks a preset only when it matches the authored point exactly. */
export function designFocalPreset(point: DesignFocalPoint): DesignFocalCell | undefined {
  const cell = nearestCell(point);
  return point.x === cell.x * 50 && point.y === cell.y * 50 ? cell : undefined;
}
