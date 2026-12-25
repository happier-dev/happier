import { describe, expect, it } from 'vitest';

import { resolveHappierDataGridContentHeightPx, resolveHappierDataGridGeometry } from './gridGeometry.js';

// Heights measured on the settled Usage Rhythm card (483 px body, USAGE-UI-HELD-1206 anatomy): a first read that
// holds the grid's room reads these same numbers before the grid exists.
describe('resolveHappierDataGridContentHeightPx', () => {
  it('holds a contribution grid at its month row and seven fixed rows, whatever its column count', () => {
    const grid = resolveHappierDataGridGeometry({ variant: 'heatmap', rows: 7, columns: 9, columnLabels: true });
    expect(resolveHappierDataGridContentHeightPx(grid, 7, 9, 483)).toBe(117);
    expect(resolveHappierDataGridContentHeightPx(grid, 7, 53, 200)).toBe(117);
    expect(grid.frameAxisHeight).toBe(22);
  });

  it('sizes a dot grid from the width it is given: its cells are as tall as they are wide', () => {
    const dots = resolveHappierDataGridGeometry({ variant: 'dots', rows: 7, columns: 24, wideRowLabels: true, columnLabels: true });
    // (483 − 28 label − 8 gap − 23 × 3) / 24 = 15.75 per row; six 4 px row gaps; the hour axis under it.
    expect(resolveHappierDataGridContentHeightPx(dots, 7, 24, 483)).toBeCloseTo(7 * 15.75 + 6 * 4 + 4 + 14);
    // Few columns don't stretch into tall rows.
    expect(resolveHappierDataGridContentHeightPx({ ...dots, axisRow: false }, 7, 3, 1048)).toBe(7 * 32 + 6 * 4);
    // A narrow grid never draws its rows shorter than their labels' line.
    expect(resolveHappierDataGridContentHeightPx(dots, 7, 24, 200)).toBe(7 * 14 + 6 * 4 + 4 + 14);
  });

  it('draws a month of days as one short strip over its axis, and a week as tall cells', () => {
    const month = resolveHappierDataGridGeometry({ variant: 'heatmap', layout: 'strip', rows: 1, columns: 30, columnLabels: true });
    expect(resolveHappierDataGridContentHeightPx(month, 1, 30, 483)).toBe(16 + 4 + 14);
    const week = resolveHappierDataGridGeometry({ variant: 'heatmap', layout: 'strip', rows: 1, columns: 7, columnLabels: true });
    expect(resolveHappierDataGridContentHeightPx(week, 1, 7, 483)).toBe(28 + 4 + 14);
  });

  it('draws status bars with no axis row', () => {
    const bars = resolveHappierDataGridGeometry({ variant: 'heatmap', layout: 'bars', size: 'tile', rows: 1, columns: 30, columnLabels: true });
    expect(resolveHappierDataGridContentHeightPx(bars, 1, 30, 300)).toBe(24);
  });
});
