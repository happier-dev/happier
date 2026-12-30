import type { XlsxAsyncEditorApi, XlsxPluginRect } from '@betteroffice/xlsx-react';

import { createDecodedBudget, DocumentArchive } from '../../archive.js';

type Tracks = readonly number[];
type Editor = Pick<XlsxAsyncEditorApi, 'exportStructured' | 'printDisplayList' | 'readSheetLayout'>;
type SheetRef = Readonly<{ index: number; sheetId: string }>;
/** How tall a column of a chart was, from its foot, in sheet pixels from the chart's first cell. `cut`: it reaches over the scale of today. */
export type XlsxBarBefore = Readonly<{ x: number; y: number; width: number; height: number; cut: boolean }>;
export type XlsxChartBefore = Readonly<{ row: number; col: number; rows: Tracks; cols: Tracks; bars: readonly XlsxBarBefore[] }>;

/** Rows and columns beside the first cell that can place the chart while that cell is scrolled away. */
const NEAR_ROWS = 60;
const NEAR_COLUMNS = 30;
const NEAR = 0.75;

const letters = (col: number): string => (col >= 26 ? letters(Math.floor(col / 26) - 1) : '') + String.fromCharCode(65 + col % 26);
function cell(a1: string) {
    const [, name = '', row = ''] = /^\$?([A-Z]+)\$?(\d+)$/.exec(a1) ?? [];
    return { row: Number(row) - 1, col: [...name].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0) - 1 };
}
const along = (tracks: Tracks, count: number) => tracks.slice(0, count).reduce((sum, size) => sum + size, 0);

/** The cells behind each series of a plain column chart, in the order the columns stand side by side. */
function columnSeries(xml: string): string[] | null {
    const part = new DOMParser().parseFromString(xml, 'application/xml');
    const charts = [...part.getElementsByTagNameNS('*', 'plotArea')].flatMap(area => [...area.children]).filter(child => /Chart$/.test(child.localName));
    const chart = charts[0];
    const setting = (name: string) => chart?.getElementsByTagNameNS('*', name)[0]?.getAttribute('val');
    if (!chart || charts.length !== 1 || chart.localName !== 'barChart' || setting('barDir') !== 'col' || !['clustered', undefined].includes(setting('grouping') ?? undefined)) return null;
    return [...chart.getElementsByTagNameNS('*', 'ser')].map(series =>
        series.getElementsByTagNameNS('*', 'val')[0]?.getElementsByTagNameNS('*', 'f')[0]?.textContent ?? '');
}

async function readDrawings(instance: Editor, sheet: SheetRef) {
    const exported = await instance.exportStructured({ scope: [{ sheet: sheet.index }], includeDefinedNames: false });
    return (exported.ok ? exported.content.sheets[0]?.objects ?? [] : []).flatMap(({ kind, hidden, anchor, part, source }) => {
        if (hidden || (anchor?.kind !== 'cell' && anchor?.kind !== 'range')) return [];
        const [from, to = from] = anchor.a1.split(':').map(cell);
        return [{ kind, part, source, from: from!, to: to! }];
    });
}

/** The engine's own drawing of some cells, and how a place in it stands on the screen, where rows have another height than on paper. */
async function drawCells(instance: Editor, sheet: SheetRef, from: Readonly<{ row: number; col: number }>, to: Readonly<{ row: number; col: number }>) {
    const [list, layout] = await Promise.all([
        instance.printDisplayList(sheet.index, `${letters(from.col)}${from.row + 1}:${letters(to.col)}${to.row + 1}`, {
            dpi: 96, maxDigitWidth: 7, defaultRowHeightPt: 15, fontSizePt: 11, fontFamily: 'Calibri', fontAscent: 11, fontDescent: 3,
        }, false),
        instance.readSheetLayout({ sheetId: sheet.sheetId, rows: `1:${to.row + 1}`, columns: `A:${letters(to.col)}` }),
    ]);
    const { grid } = list;
    if (!grid || !layout.ok) return null;
    const allRows = layout.rows.map(row => row.hidden ? 0 : row.height * 4 / 3), allCols = layout.columns.map(column => column.hidden ? 0 : column.width * 7);
    const rows = allRows.slice(from.row), cols = allCols.slice(from.col);
    const onScreen = (value: number, printed: Tracks, tracks: Tracks) => {
        const track = Math.max(0, printed.filter(offset => offset <= value + 0.01).length - 1);
        return along(tracks, track) + value - printed[track]!;
    };
    return { list, rows, cols, above: along(allRows, from.row), before: along(allCols, from.col),
        x: (value: number) => onScreen(value, grid.colOffsets, cols), y: (value: number) => onScreen(value, grid.rowOffsets, rows) };
}

/** How far a sheet's charts and pictures reach, in sheet pixels. The viewer scrolls only as far as the cells do. */
export async function readXlsxDrawnExtent(instance: Editor, sheet: SheetRef): Promise<Readonly<{ width: number; height: number }> | null> {
    const objects = await readDrawings(instance, sheet);
    if (!objects.length) return null;
    const last = { row: Math.max(...objects.map(object => object.to.row)), col: Math.max(...objects.map(object => object.to.col)) };
    const drawn = await drawCells(instance, sheet, { row: Math.max(0, last.row - NEAR_ROWS), col: Math.max(0, last.col - NEAR_COLUMNS) },
        { row: last.row + NEAR_ROWS, col: last.col + NEAR_COLUMNS });
    if (!drawn) return null;
    const rects = [...drawn.list.charts?.map(chart => chart.rect) ?? [], ...drawn.list.commands.flatMap(command => command.op === 'image' ? [command] : [])];
    return rects.length ? { width: drawn.before + drawn.x(Math.max(...rects.map(rect => rect.x + rect.w))),
        height: drawn.above + drawn.y(Math.max(...rects.map(rect => rect.y + rect.h))) } : null;
}

/**
 * Where a change left a column of a chart shorter, how tall it was. The viewer paints charts itself and tells nobody where a
 * column stands, so the columns are read from the engine's own drawing of the same cells and checked against the numbers behind
 * them: a chart whose columns don't match its numbers gets nothing.
 */
export async function readXlsxChartsBefore(instance: Editor, bytes: Uint8Array,
    sheet: SheetRef, names: readonly string[], before: (sheet: string, ref: string) => number | undefined): Promise<XlsxChartBefore[]> {
    const objects = (await readDrawings(instance, sheet)).filter(object => object.kind === 'chart');
    if (!objects.length) return [];
    const archive = new DocumentArchive(bytes);
    const budget = createDecodedBudget();
    const found = await Promise.all(objects.map(async ({ from, to, part, source }): Promise<XlsxChartBefore | null> => {
        const entry = part && archive.find(part);
        if (!entry || !source) return null;
        const series = columnSeries(new TextDecoder().decode((await archive.read(entry, budget)).bytes));
        if (!series?.length) return null;
        const values = await Promise.all(series.map(async reference => {
            const [, quoted, plain, range = ''] = /^(?:'((?:[^']|'')+)'|([^'!]+))!([$A-Z\d:]+)$/.exec(reference) ?? [];
            const name = quoted?.replaceAll("''", "'") ?? plain;
            const at = names.indexOf(name ?? '');
            if (at < 0 || !name) return null;
            const [first, last = first] = range.split(':').map(cell);
            if (!first || !last || !(first.row >= 0) || !(last.row >= 0)) return null;
            const read = await instance.exportStructured({ scope: [{ sheet: at, range: range.replaceAll('$', '') }], includeHiddenSheets: true, includeDefinedNames: false });
            if (!read.ok) return null;
            const numbers = new Map((read.content.sheets[0]?.cells ?? []).flatMap(item =>
                item.anchor.kind === 'cell' && 'value' in item.value && typeof item.value.value === 'number' ? [[item.anchor.a1, item.value.value] as const] : []));
            const refs = Array.from({ length: (last.row - first.row + 1) * (last.col - first.col + 1) }, (_, index) => {
                const across = last.col - first.col + 1;
                return `${letters(first.col + index % across)}${first.row + Math.floor(index / across) + 1}`;
            });
            return refs.map(ref => ({ value: numbers.get(ref) ?? 0, before: before(name, ref) }));
        }));
        const points = values[0]?.length ?? 0;
        const columns = values.every(one => one?.length === points)
            ? Array.from({ length: points }, (_, point) => values.map(one => one![point]!)).flat() : [];
        if (!columns.some(one => one.before !== undefined && one.before > one.value) || columns.some(one => one.value < 0)) return null;

        const drawing = await drawCells(instance, sheet, from,
            { row: Math.max(to.row, from.row + NEAR_ROWS), col: Math.max(to.col, from.col + NEAR_COLUMNS) });
        if (!drawing) return null;
        const { list, rows, cols } = drawing;
        const region = list.charts?.find(chart => chart.id === `${source.part}#${source.path[0]}`);
        if (!region || region.placeholder) return null;
        const place = region.rect;
        // Paper and screen give a row another height, and a chart held by two cells grows with it. What stands around the plot keeps its size.
        const grows = region.resizable;
        const left = drawing.x(place.x), top = drawing.y(place.y);
        const wider = grows ? drawing.x(place.x + place.w) - left - place.w : 0;
        const taller = grows ? drawing.y(place.y + place.h) - top - place.h : 0;
        const inside = list.commands.filter(({ clip }) => clip && Math.abs(clip.x - place.x) < NEAR && Math.abs(clip.y - place.y) < NEAR
            && Math.abs(clip.w - place.w) < NEAR && Math.abs(clip.h - place.h) < NEAR);
        const lines = inside.flatMap(command => command.op === 'line' ? [command] : []);
        const plot = { left: Math.min(...lines.map(line => line.x1)), right: Math.max(...lines.map(line => line.x2)),
            top: Math.min(...lines.map(line => line.y1)), foot: Math.max(...lines.map(line => line.y2)) };
        const drawn = inside.flatMap(command => command.op === 'fillRect' && Math.abs(command.y + command.h - plot.foot) < NEAR ? [command] : []).sort((a, b) => a.x - b.x);
        const tall = columns.filter(one => one.value > 0);
        const unit = Math.max(...drawn.map(bar => bar.h)) / Math.max(...tall.map(one => one.value));
        if (!(plot.right > plot.left) || !(plot.foot > plot.top) || !tall.length || drawn.length !== tall.length
            || drawn.some((bar, index) => Math.abs(bar.h - tall[index]!.value * unit) > NEAR)) return null;
        const growX = (plot.right - plot.left + wider) / (plot.right - plot.left), growY = (plot.foot - plot.top + taller) / (plot.foot - plot.top);
        const foot = top + plot.top - place.y + (plot.foot - plot.top) * growY;
        return { row: from.row, col: from.col, rows, cols, bars: tall.flatMap((one, index) => {
            if (one.before === undefined || one.before <= one.value) return [];
            const bar = drawn[index]!;
            const height = Math.min(one.before * unit, plot.foot - plot.top) * growY;
            return [{ x: left + plot.left - place.x + (bar.x - plot.left) * growX, y: foot - height, width: bar.w * growX, height,
                cut: one.before * unit > plot.foot - plot.top + NEAR }];
        }) };
    }));
    return found.filter(chart => chart !== null);
}

/** Where the chart's first cell stands in the overlay, also while it is scrolled away: any cell beside it that is painted tells it. */
export function chartOrigin(chart: XlsxChartBefore, zoom: number, rectOf: (row: number, col: number) => XlsxPluginRect | null): Readonly<{ x: number; y: number }> | null {
    for (let row = 0; row < chart.rows.length; row += 1) {
        for (let col = 0; col < chart.cols.length; col += 1) {
            const rect = rectOf(chart.row + row, chart.col + col);
            // The first painted cell can be cut at its near edge; its far edge stands where it is.
            if (rect) return { x: rect.x + rect.width - along(chart.cols, col + 1) * zoom, y: rect.y + rect.height - along(chart.rows, row + 1) * zoom };
        }
    }
    return null;
}
