/**
 * Pierre's DOM facts for one rendered line (version-specific, owned beside the adapter): content carries
 * `data-line`, its gutter carries `data-column-number`, and both carry `data-line-type`; context uses its column.
 * Mirrors the library's own `getAnnotationSide` (InteractionManager) so a selection reads like a click.
 */
export const PIERRE_DIFF_HOST_SELECTOR = 'diffs-container';

type PierreDomElement = Readonly<{
  parentElement?: PierreDomElement | null;
  getAttribute?: (name: string) => string | null;
  hasAttribute?: (name: string) => boolean;
}>;

export function readPierreDomLine(
  row: PierreDomElement,
): Readonly<{ oldLine: number | null; newLine: number | null; splitSide?: 'before' | 'after' }> | null {
  const number = Number.parseInt(row.getAttribute?.('data-line') ?? row.getAttribute?.('data-column-number') ?? '', 10);
  const type = row.getAttribute?.('data-line-type');
  if (!Number.isFinite(number) || number <= 0 || !type) return null;
  let column = row.parentElement ?? null;
  while (column && !column.hasAttribute?.('data-code'))
    column = column.parentElement ?? null;
  const splitSide = column?.hasAttribute?.('data-deletions') ? 'before'
    : column?.hasAttribute?.('data-additions') ? 'after' : undefined;
  const position = type === 'change-deletion' || (type !== 'change-addition' && splitSide === 'before')
    ? { oldLine: number, newLine: null }
    : { oldLine: null, newLine: number };
  return splitSide ? { ...position, splitSide } : position;
}
