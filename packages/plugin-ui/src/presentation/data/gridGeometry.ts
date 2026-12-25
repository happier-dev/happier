/**
 * The one geometry of the shared cell grids (Heatmap, DotGrid): cell, gap and label sizes, the stride a frame scrolls
 * by, and the height the drawn grid takes at a given width. Pure: the grid renders from it, and a host that holds the
 * grid's room before its facts or its code arrive (a first read) sizes that room from it, so the two cannot drift.
 */

/** One line of 11 px type: the month row above a grid, the axis row under a strip or a dot grid, a dot grid's row label. */
const HAPPIER_GRID_LABEL_ROW_PX = 14;
/** The gap under a contribution grid's month row. A scrolling frame fades below both. */
export const HAPPIER_GRID_MONTH_GAP_PX = 8;
/** A dot grid's row labels stand in this gutter, this far from the first cell. */
export const HAPPIER_GRID_ROW_LABEL_GAP_PX = 8;
const COMPACT_ROW_GAP_PX = 4;
/**
 * A dot grid's square cell grows with its column up to this size, then stays centred in it. A day of 24 hours reaches it
 * at the widest a Rhythm grid stands alone (879 px), so only a grid of few columns, or a wider one, is held back.
 */
export const HAPPIER_DOT_CELL_MAX_PX = 32;

export type HappierGridBarGeometry = Readonly<{
  width: number | null;
  gap: number;
  height: number;
  radius: number;
}>;

export type HappierDataGridGeometryInput = Readonly<{
  variant: 'heatmap' | 'dots';
  layout?: 'grid' | 'strip' | 'bars';
  size?: 'inline' | 'tile' | 'full';
  order?: 'rows' | 'columns';
  rows: number;
  columns: number;
  /** Some row label is longer than one letter ("Mon"): the dot grid's label gutter widens to hold it. */
  wideRowLabels?: boolean;
  /** Some column carries a label, so the grid draws its month row (a grid) or its axis row (a strip, a dot grid). */
  columnLabels?: boolean;
  /** The scale the labels are drawn at (`useHappierDataTextStyles().drawn.scale`): their rows and gutter grow with it. */
  textScale?: number;
}>;

export type HappierDataGridGeometry = Readonly<{
  bar: HappierGridBarGeometry | null;
  strip: boolean;
  dots: boolean;
  rowMajor: boolean;
  /** Strips and dot grids share the width they are given; their cells flex. Fixed cells keep `cellSize`. */
  flexible: boolean;
  cellSize: number;
  gap: number;
  rowGap: number;
  stride: number;
  /** The fixed-cell grid's full width: what a horizontal frame scrolls. */
  contentWidth: number;
  /** The gap between the content's rows (label row, cell rows, axis row). */
  contentGap: number;
  rowLabelWidth: number;
  /** The height of the month row above a grid and of the axis row (and a dot grid's row label) under it. */
  labelRowHeight: number;
  /** A strip's day cell height (a month of days is shorter than a week's). */
  stripCellHeight: number;
  /** Where a scrolling frame's edge fade starts: under the month row. */
  frameAxisHeight: number;
  monthRow: boolean;
  axisRow: boolean;
}>;

export function resolveHappierDataGridGeometry(
  input: HappierDataGridGeometryInput,
): HappierDataGridGeometry {
  const bars = input.layout === 'bars';
  const strip = input.layout === 'strip' || bars;
  // Bar geometry by size: a row cell's 30 thin bars, a page's day history, a page's hero of recent checks.
  const bar: HappierGridBarGeometry | null = !bars
    ? null
    : input.size === 'inline'
      ? { width: 3, gap: 2, height: 16, radius: 1.5 }
      : input.size === 'tile'
        ? { width: null, gap: 3, height: 24, radius: 2 }
        : { width: null, gap: 3, height: 32, radius: 3 };
  const dots = input.variant === 'dots';
  const rowMajor = dots || strip || input.order === 'rows';
  // Incumbent contribution grid, recap tiles and dense dot matrix metrics.
  const cellSize =
    input.size === 'inline' ? 7.5 : input.size === 'tile' ? 16 : 11;
  const gap = bar
    ? bar.gap
    : strip
      ? 4
      : input.size === 'tile' && !dots
        ? 7
        : 3;
  // Every pointer keeps the drawn grid: a cell's touch target reaches half the gap, never a larger slot or stride.
  const stride = cellSize + gap;
  const textScale = input.textScale ?? 1;
  const labelRowHeight = HAPPIER_GRID_LABEL_ROW_PX * textScale;
  const labelled = input.columnLabels === true;
  return {
    bar,
    strip,
    dots,
    rowMajor,
    flexible: strip || dots,
    cellSize,
    gap,
    rowGap: dots || strip ? COMPACT_ROW_GAP_PX : gap,
    stride,
    contentWidth: input.columns * stride,
    contentGap:
      dots || strip
        ? COMPACT_ROW_GAP_PX
        : rowMajor
          ? gap
          : HAPPIER_GRID_MONTH_GAP_PX,
    // The row-label gutter fits its labels: one letter keeps the dense column, a short day name gets room.
    rowLabelWidth: (input.wideRowLabels ? 28 : 16) * textScale,
    labelRowHeight,
    stripCellHeight: input.columns > 14 ? 16 : 28,
    frameAxisHeight: labelRowHeight + HAPPIER_GRID_MONTH_GAP_PX,
    monthRow: !dots && !strip && labelled,
    axisRow: (dots || strip) && !bars && labelled,
  };
}

/**
 * The drawn grid's height when it is given `widthPx` (a dot grid's cells are as tall as they are wide,
 * up to `HAPPIER_DOT_CELL_MAX_PX`). The caption
 * above it (`annotation`) and the selection readout under it are the caller's lines, not the grid's.
 */
export function resolveHappierDataGridContentHeightPx(
  geometry: HappierDataGridGeometry,
  rows: number,
  columns: number,
  widthPx: number,
): number {
  const rowCount = Math.max(0, rows);
  let rowHeight: number;
  if (geometry.bar) rowHeight = geometry.bar.height;
  else if (geometry.strip) rowHeight = geometry.stripCellHeight;
  else if (geometry.dots) {
    const cells = Math.max(1, columns);
    const cellWidth = Math.max(
      0,
      (widthPx -
        geometry.rowLabelWidth -
        HAPPIER_GRID_ROW_LABEL_GAP_PX -
        (cells - 1) * geometry.gap) /
        cells,
    );
    rowHeight = Math.max(geometry.labelRowHeight, Math.min(HAPPIER_DOT_CELL_MAX_PX, cellWidth));
  } else rowHeight = geometry.cellSize;
  const cellsHeight =
    rowCount * rowHeight +
    Math.max(0, rowCount - 1) *
      (geometry.rowMajor ? geometry.contentGap : geometry.gap);
  const monthRow = geometry.monthRow
    ? geometry.labelRowHeight + geometry.contentGap
    : 0;
  const axisRow = geometry.axisRow
    ? geometry.contentGap + geometry.labelRowHeight
    : 0;
  return monthRow + cellsHeight + axisRow;
}
