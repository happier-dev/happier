import { resolveHappierColumnCountForWidth } from '@happier-dev/plugin-ui/presentation';

/**
 * The one card-grid rhythm (lab `.hi-tiles`: three columns, 10 px apart): Home's setup, usage, machines
 * and widgets, and set-up blocks wherever they appear, share edges, widths and gaps. A cell never gets
 * narrower than `minColumnWidthPx`; below that the grid drops a column, down to one on a phone. The minimums are room
 * for a card's words at the standard text size, so they grow with the size text is drawn at.
 */
export const CARD_GRID = Object.freeze({
    columns: 3,
    gapPx: 10,
    minColumnWidthPx: 200,
    /** A compact card (a mark, a name and two quiet lines: phone Credentials, R7 `p4-creds`) fits two on a phone. */
    compactMinColumnWidthPx: 150,
});

/**
 * How many columns a card grid of this width shows. `textScale` is the size its text is drawn at
 * (`useResolvedUiTextScale`), required so no grid lays out for standard text while drawing larger.
 */
export function resolveCardGridColumns(widthPx: number, options: Readonly<{ textScale: number; columns?: number; compact?: boolean }>): number {
    return resolveHappierColumnCountForWidth({
        availableWidthPx: widthPx,
        requestedColumns: options.columns ?? CARD_GRID.columns,
        minColumnWidthPx: (options.compact === true ? CARD_GRID.compactMinColumnWidthPx : CARD_GRID.minColumnWidthPx) * options.textScale,
        columnGapPx: CARD_GRID.gapPx,
    });
}

/**
 * The same grid drawn as one sheet of hairline cells (R6, phone-system lab `p4`): a standalone collection's
 * section (Agents), each cell a mark, a name and its state. Cells abut (their hairlines are the gap) and keep room
 * for a short name at the row-title size: about three on a phone, up to six on a wide page.
 */
export const CARD_GRID_SHEET = Object.freeze({
    maxColumns: 6,
    minCellWidthPx: 112,
    markPx: 28,
});

/** How many cells fit at this sheet width and resolved text scale. */
export function resolveCardGridSheetColumns(sheetWidthPx: number, textScale: number): number {
    return resolveHappierColumnCountForWidth({
        availableWidthPx: sheetWidthPx,
        requestedColumns: CARD_GRID_SHEET.maxColumns,
        minColumnWidthPx: CARD_GRID_SHEET.minCellWidthPx * textScale,
        columnGapPx: 0,
    });
}
