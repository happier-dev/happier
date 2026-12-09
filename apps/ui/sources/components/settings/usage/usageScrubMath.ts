/**
 * Pure geometry for the dashboard scrub interactions (trend crosshair,
 * activity lens). No React, no Reanimated — unit-tested in isolation and
 * shared by every scrubbable section so index math never forks.
 */

export type ScrubRowLayout = Readonly<{
    /** Leading padding before the first cell (px). */
    leadingPx: number;
    /** Cell width (px). */
    cellPx: number;
    /** Gap between cells (px). */
    gapPx: number;
    /** Number of cells. */
    count: number;
}>;

/**
 * Map an x offset (in the row's own coordinate space) to the cell index under
 * it. Points in a gap resolve to the nearest cell; points before the first /
 * after the last cell clamp to the edges. Returns null for an empty row.
 */
export function resolveScrubIndex(x: number, layout: ScrubRowLayout): number | null {
    'worklet';
    if (layout.count <= 0 || layout.cellPx <= 0) {
        return null;
    }
    const stride = layout.cellPx + layout.gapPx;
    const raw = (x - layout.leadingPx + layout.gapPx / 2) / stride;
    return Math.min(layout.count - 1, Math.max(0, Math.floor(raw)));
}

/** Center x of a cell, for positioning the crosshair over the scrubbed cell. */
export function scrubCellCenterX(index: number, layout: ScrubRowLayout): number {
    const stride = layout.cellPx + layout.gapPx;
    return layout.leadingPx + index * stride + layout.cellPx / 2;
}

/** A row whose cells are given by their centres (a chart's own bucket positions), evenly spaced or not. */
export type ScrubCenters = Readonly<{ centers: readonly number[] }>;

/** The cell whose centre is nearest to `x`; null for an empty row. */
export function resolveScrubIndexAt(x: number, row: ScrubCenters): number | null {
    'worklet';
    let nearest: number | null = null;
    for (let index = 0; index < row.centers.length; index += 1) {
        if (nearest === null || Math.abs(row.centers[index]! - x) < Math.abs(row.centers[nearest]! - x)) nearest = index;
    }
    return nearest;
}
