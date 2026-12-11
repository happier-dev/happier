export type DesignFocalCell = Readonly<{ x: 0 | 1 | 2; y: 0 | 1 | 2 }>;

const snap = (percent: number): 0 | 1 | 2 =>
  percent < 100 / 3 ? 0 : percent > 200 / 3 ? 2 : 1;

/** The pad cell nearest an `object-position` (keywords or percentages); unset is the centre, as CSS draws it. */
export function designFocalCell(value: string | undefined): DesignFocalCell {
  let x: 0 | 1 | 2 | undefined;
  let y: 0 | 1 | 2 | undefined;
  const rest: string[] = [];
  for (const part of (value ?? '').replace(/\s*!important\s*$/iu, '').trim().split(/\s+/u).filter(Boolean)) {
    if (part === 'left' || part === 'right') x = part === 'left' ? 0 : 2;
    else if (part === 'top' || part === 'bottom') y = part === 'top' ? 0 : 2;
    else rest.push(part);
  }
  for (const part of rest) {
    const cell =
      part === 'center'
        ? 1
        : part.endsWith('%')
          ? snap(Number.parseFloat(part))
          : 1;
    if (x === undefined) x = cell;
    else if (y === undefined) y = cell;
  }
  return { x: x ?? 1, y: y ?? 1 };
}
