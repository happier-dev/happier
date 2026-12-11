import { markdownTableCodePointWidth } from './markdownTableCharacterWidth';

/**
 * Content-only column sizing for transcript tables.
 *
 * Text is never measured: widths are estimated from glyph classes so the table lays out in one
 * native/CSS flex pass. Each column gets a `natural` width (widest cell on one line) and a `floor`
 * (narrowest readable width). Rendering gives every cell of a column `width: natural` (its flex
 * basis), `flexShrink: shrink` and `minWidth: floor`; because flex shrinks items in proportion to
 * `flexShrink × basis`, each column gives up width in proportion to `natural - floor`, every
 * column reaches its floor at the same time, and rows stay aligned without any measurement.
 * Estimates only need to be close: a slightly narrow estimate wraps one more word, a slightly wide
 * one leaves a little padding.
 */

export type MarkdownTableColumnLayout = Readonly<{
    /** Widest cell on one line, including cell padding and border (px). */
    natural: number;
    /** Narrowest width the column may shrink to (px); equals `natural` for short columns. */
    floor: number;
    /** Flex shrink factor, `(natural - floor) / natural`. */
    shrink: number;
}>;

export type MarkdownTableLayout = Readonly<{
    columns: readonly MarkdownTableColumnLayout[];
    /** Sum of natural widths: the table's width when space allows. */
    naturalWidth: number;
    /** Sum of floors: below this available width the table scrolls horizontally. */
    floorWidth: number;
}>;

export type EstimateMarkdownTableLayoutInput = Readonly<{
    headers: readonly string[];
    rows: readonly (readonly string[])[];
    /** Unscaled body font size of a cell (px). */
    fontSize: number;
    /** Combined in-app and system font scale applied by the text primitives. */
    fontScale: number;
    /** Horizontal padding plus border of one cell (px); not affected by font scale. */
    cellHorizontalChrome: number;
}>;

// Advance widths in em, calibrated against the app font (Inter at 16px) and rounded up so short
// cells err wide: a column that fits must never break a word. Ordinary lowercase letters average
// ~0.58em, capitals ~0.66em, m/w ~0.85em, narrow glyphs (i, l, t, r, punctuation) ~0.32em; CJK,
// fullwidth forms and emoji occupy a full em; inline code renders monospace.
const LOWERCASE_EM = 0.6;
const UPPERCASE_EM = 0.7;
const EXTRA_WIDE_LATIN_EM = 0.9;
const NARROW_EM = 0.36;
const DIGIT_EM = 0.62;
const OTHER_EM = 0.6;
const SPACE_EM = 0.3;
const WIDE_EM = 1;
const MONOSPACE_EM = 0.6;
const NARROW_GLYPHS = new Set([...'ijlftr.,:;!|\'()[]']);
const EXTRA_WIDE_LATIN_GLYPHS = new Set([...'mwMW@%']);
// Rounding, kerning and the platform system font (iOS renders the system font, not Inter) differ
// from the classes by a few pixels; this slack keeps one-line cells on one line.
const COLUMN_SLACK_EM = 0.5;
// Header cells render semi-bold.
const HEADER_WEIGHT_FACTOR = 1.05;
// Columns up to this one-line width never wrap.
const SHORT_COLUMN_EM = 8;
// Wrapping columns keep at least this share of their one-line width (bounds the line count) and
// stay within a readable measure.
const FLOOR_SHARE = 1 / 6;
const FLOOR_MIN_EM = 6;
const FLOOR_MAX_EM = 12;
// Matches the cell's minimum width so empty columns stay tappable/visible.
const MIN_COLUMN_WIDTH = 40;

const INLINE_LINK_RE = /!?\[([^\]]*)\]\([^)]*\)/g;
const INLINE_EMPHASIS_RE = /\*\*|__|~~/g;

// Precomputed ASCII (0x00..0x7f) glyph advance widths; avoids per-character string allocation & Set lookups.
const ASCII_GLYPH_EM = (() => {
    const table = new Float64Array(128);
    for (let code = 0; code < 128; code += 1) {
        if (code === 0x20 || code === 0x09) {
            table[code] = SPACE_EM;
        } else {
            const ch = String.fromCharCode(code);
            if (NARROW_GLYPHS.has(ch)) table[code] = NARROW_EM;
            else if (EXTRA_WIDE_LATIN_GLYPHS.has(ch)) table[code] = EXTRA_WIDE_LATIN_EM;
            else if (code >= 0x61 && code <= 0x7a) table[code] = LOWERCASE_EM;
            else if (code >= 0x41 && code <= 0x5a) table[code] = UPPERCASE_EM;
            else if (code >= 0x30 && code <= 0x39) table[code] = DIGIT_EM;
            else table[code] = OTHER_EM;
        }
    }
    return table;
})();

function glyphEmNonAscii(char: string, codePoint: number): number {
    const cells = markdownTableCodePointWidth(char, codePoint);
    if (cells === 0) return 0;
    if (cells === 2) return WIDE_EM;
    return OTHER_EM;
}

type CellEstimate = Readonly<{ lineEm: number; longestWordEm: number }>;
type CachedCellEstimate = { raw: string; estimate: CellEstimate };

export type MarkdownTableLayoutEstimator = Readonly<{
    estimate: (input: EstimateMarkdownTableLayoutInput) => MarkdownTableLayout;
}>;

/** Cells render inline markdown: drop link targets and emphasis markers, which take no width. */
function stripInlineMarkdownSyntax(markdown: string): string {
    let result = markdown;
    if (result.includes('[')) {
        result = result.replace(INLINE_LINK_RE, '$1');
    }
    if (result.includes('*') || result.includes('_') || result.includes('~')) {
        result = result.replace(INLINE_EMPHASIS_RE, '');
    }
    return result;
}

function estimateCell(markdown: string): CellEstimate {
    const text = stripInlineMarkdownSyntax(markdown);
    let lineEm = 0;
    let wordEm = 0;
    let longestWordEm = 0;
    let inCode = false;
    const len = text.length;
    for (let i = 0; i < len; i += 1) {
        const code = text.charCodeAt(i);
        if (code < 0x80) {
            if (code === 0x60) {
                inCode = !inCode;
                continue;
            }
            if (code === 0x20 || code === 0x09) {
                lineEm += SPACE_EM;
                wordEm = 0;
                continue;
            }
            const width = inCode ? MONOSPACE_EM : ASCII_GLYPH_EM[code]!;
            lineEm += width;
            wordEm += width;
            if (wordEm > longestWordEm) longestWordEm = wordEm;
            continue;
        }
        const codePoint = text.codePointAt(i) ?? code;
        const isSurrogatePair = codePoint > 0xffff;
        const char = isSurrogatePair ? text.slice(i, i + 2) : text[i]!;
        if (isSurrogatePair) i += 1;
        const glyph = glyphEmNonAscii(char, codePoint);
        const width = inCode && glyph !== WIDE_EM && glyph !== 0 ? MONOSPACE_EM : glyph;
        lineEm += width;
        if (glyph === WIDE_EM) {
            // CJK and emoji break between glyphs.
            wordEm = 0;
            if (width > longestWordEm) longestWordEm = width;
        } else {
            wordEm += width;
            if (wordEm > longestWordEm) longestWordEm = wordEm;
        }
    }
    return { lineEm, longestWordEm };
}

function finalizeMarkdownTableColumn(
    lineEm: number,
    longestWordEm: number,
    pxPerEm: number,
    cellHorizontalChrome: number,
): MarkdownTableColumnLayout {
    const floorEm = lineEm <= SHORT_COLUMN_EM
        ? lineEm
        : Math.min(lineEm, Math.min(FLOOR_MAX_EM, Math.max(FLOOR_MIN_EM, longestWordEm, lineEm * FLOOR_SHARE)));

    const natural = Math.max(MIN_COLUMN_WIDTH, Math.ceil((lineEm + COLUMN_SLACK_EM) * pxPerEm) + cellHorizontalChrome);
    const floor = Math.max(MIN_COLUMN_WIDTH, Math.ceil((floorEm + COLUMN_SLACK_EM) * pxPerEm) + cellHorizontalChrome);
    return { natural, floor, shrink: natural > floor ? (natural - floor) / natural : 0 };
}

/**
 * Per-table incremental estimator for streaming tables: reuses settled cell width estimates
 * when a header or body cell string is unchanged across chunks, strictly bounded to the
 * table's current dimensions.
 */
export function createMarkdownTableLayoutEstimator(): MarkdownTableLayoutEstimator {
    const headerCache: CachedCellEstimate[] = [];
    const rowCache: CachedCellEstimate[][] = [];

    return {
        estimate(input: EstimateMarkdownTableLayoutInput): MarkdownTableLayout {
            const pxPerEm = input.fontSize * input.fontScale;
            const columnCount = input.headers.length;
            const rowCount = input.rows.length;
            headerCache.length = columnCount;
            rowCache.length = rowCount;

            const columns: MarkdownTableColumnLayout[] = new Array(columnCount);
            let naturalWidth = 0;
            let floorWidth = 0;

            for (let columnIndex = 0; columnIndex < columnCount; columnIndex += 1) {
                const rawHeader = input.headers[columnIndex] ?? '';
                let cachedHeader = headerCache[columnIndex];
                if (!cachedHeader || cachedHeader.raw !== rawHeader) {
                    cachedHeader = { raw: rawHeader, estimate: estimateCell(rawHeader) };
                    headerCache[columnIndex] = cachedHeader;
                }
                let lineEm = cachedHeader.estimate.lineEm * HEADER_WEIGHT_FACTOR;
                let longestWordEm = cachedHeader.estimate.longestWordEm * HEADER_WEIGHT_FACTOR;

                for (let rowIndex = 0; rowIndex < rowCount; rowIndex += 1) {
                    let cachedRow = rowCache[rowIndex];
                    if (!cachedRow) {
                        cachedRow = new Array(columnCount);
                        rowCache[rowIndex] = cachedRow;
                    } else if (columnIndex === 0 && cachedRow.length !== columnCount) {
                        cachedRow.length = columnCount;
                    }
                    const rawCell = input.rows[rowIndex]![columnIndex] ?? '';
                    let cachedCell = cachedRow[columnIndex];
                    if (!cachedCell || cachedCell.raw !== rawCell) {
                        cachedCell = { raw: rawCell, estimate: estimateCell(rawCell) };
                        cachedRow[columnIndex] = cachedCell;
                    }
                    if (cachedCell.estimate.lineEm > lineEm) lineEm = cachedCell.estimate.lineEm;
                    if (cachedCell.estimate.longestWordEm > longestWordEm) longestWordEm = cachedCell.estimate.longestWordEm;
                }

                const column = finalizeMarkdownTableColumn(lineEm, longestWordEm, pxPerEm, input.cellHorizontalChrome);
                columns[columnIndex] = column;
                naturalWidth += column.natural;
                floorWidth += column.floor;
            }

            return { columns, naturalWidth, floorWidth };
        },
    };
}

export function estimateMarkdownTableLayout(input: EstimateMarkdownTableLayoutInput): MarkdownTableLayout {
    const pxPerEm = input.fontSize * input.fontScale;
    const columns: MarkdownTableColumnLayout[] = [];
    let naturalWidth = 0;
    let floorWidth = 0;

    for (let columnIndex = 0; columnIndex < input.headers.length; columnIndex += 1) {
        const header = estimateCell(input.headers[columnIndex] ?? '');
        let lineEm = header.lineEm * HEADER_WEIGHT_FACTOR;
        let longestWordEm = header.longestWordEm * HEADER_WEIGHT_FACTOR;
        for (const row of input.rows) {
            const cell = estimateCell(row[columnIndex] ?? '');
            if (cell.lineEm > lineEm) lineEm = cell.lineEm;
            if (cell.longestWordEm > longestWordEm) longestWordEm = cell.longestWordEm;
        }

        const column = finalizeMarkdownTableColumn(lineEm, longestWordEm, pxPerEm, input.cellHorizontalChrome);
        columns.push(column);
        naturalWidth += column.natural;
        floorWidth += column.floor;
    }

    return { columns, naturalWidth, floorWidth };
}
