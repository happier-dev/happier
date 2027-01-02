import { createElement, useSyncExternalStore } from 'react';
// Static: a dynamic import of this CommonJS module loses its named exports in the split hosted build.
import { createRoot, type Root } from 'react-dom/client';
import type {
    XlsxAsyncEditorApi, XlsxAsyncEditorProps, XlsxPluginContext, XlsxPluginGeometry, XlsxPluginSelection,
} from '@betteroffice/xlsx-react';
import { PluginError } from '@happier-dev/plugin-sdk/errors';

import type { OfficePlace } from '../address.js';
import { exportXlsxRows, xlsxRowLabel, xlsxTyping } from '../typing/xlsx.js';
import type { CreateOfficeAdapter, OfficeMark, OfficeParts, OfficeSelection } from './adapter.js';
import { createXlsxCorners } from './xlsxCorners.js';
import { chartOrigin, readXlsxChartsBefore, readXlsxDrawnExtent, type XlsxChartBefore } from './xlsxChartBars.js';

type Cells = NonNullable<NonNullable<XlsxPluginSelection>['cells']>;
type Range = NonNullable<Cells['range']>;
type Cell = Cells['anchor'];
type Sheet = Extract<Awaited<ReturnType<XlsxAsyncEditorApi['readCells']>>, { ok: true }>['sheets'][number];
type XlsxPlace = Extract<OfficePlace, { format: 'xlsx' }>;
type MarkStyle = Readonly<{ align: 'left' | 'right'; fontSize: number; fontFamily?: string }>;
type PlacedMark = Readonly<{ mark: OfficeMark & { place: XlsxPlace }; range: Range; textStyle?: MarkStyle }>;

function readCell(a1: string): Cell {
    const match = /^\$?([A-Z]+)\$?([1-9]\d*)$/i.exec(a1);
    if (!match) throw new PluginError({ code: 'office_place_unavailable' });
    let col = 0;
    for (const letter of match[1].toUpperCase()) col = col * 26 + letter.charCodeAt(0) - 64;
    const row = Number(match[2]);
    if (!Number.isSafeInteger(col) || !Number.isSafeInteger(row)) throw new PluginError({ code: 'office_place_unavailable' });
    return { row: row - 1, col: col - 1 };
}

function bounds({ anchor, focus, range }: Cells): Range {
    return range ?? { top: Math.min(anchor.row, focus.row), bottom: Math.max(anchor.row, focus.row),
        left: Math.min(anchor.col, focus.col), right: Math.max(anchor.col, focus.col) };
}

function readRange(address: string): Cells {
    const parts = address.split(':');
    if (parts.length > 2) throw new PluginError({ code: 'office_place_unavailable' });
    const anchor = readCell(parts[0]);
    const focus = parts.length === 2 ? readCell(parts[1]) : anchor;
    return { anchor, focus, ...(parts.length === 2 ? { range: bounds({ anchor, focus }) } : {}) };
}

function cellAddress(row: number, col: number): string {
    let letters = '';
    for (let index = col + 1; index > 0; index = Math.floor((index - 1) / 26)) {
        letters = String.fromCharCode(65 + (index - 1) % 26) + letters;
    }
    return `${letters}${row + 1}`;
}

function rangeAddress(cells: Cells): string {
    const { top, bottom, left, right } = bounds(cells);
    const first = cellAddress(top, left);
    return top === bottom && left === right ? first : `${first}:${cellAddress(bottom, right)}`;
}

async function readMarkStyle(instance: XlsxAsyncEditorApi, sheet: number, ref: string): Promise<MarkStyle | undefined> {
    // Print metrics describe the page grid. The text command carries the cell's resolved font and alignment.
    const printed = await instance.printDisplayList(sheet, ref, {
        dpi: 96, maxDigitWidth: 7, defaultRowHeightPt: 15, fontSizePt: 11, fontFamily: 'Calibri', fontAscent: 11, fontDescent: 3,
    }, false);
    const list: unknown = printed;
    if (!list || typeof list !== 'object' || !('commands' in list) || !Array.isArray(list.commands)) return undefined;
    const command: unknown = (list.commands as unknown[]).find(op => op && typeof op === 'object' && 'op' in op && op.op === 'text');
    if (!command || typeof command !== 'object' || !('fontSize' in command) || typeof command.fontSize !== 'number') return undefined;
    return { fontSize: command.fontSize, ...('fontFamily' in command && typeof command.fontFamily === 'string' ? { fontFamily: command.fontFamily } : {}), align: 'align' in command && command.align === 'right' ? 'right' : 'left' };
}

const scrollSelector = '[data-testid="xlsx-scroll"]';
const overlaySelector = '[data-testid="xlsx-overlay-host"]';
const PHONE_WIDTH = 480;
/** XFD, where every sheet ends. */
const LAST_COLUMN = 16_383;
const PHONE_FIRST_VIEW = 'A1:Z60';
const ROW_HEADER_WIDTH = 46;
/** A column is as wide as so many digits of the sheet's own font. */
const COLUMN_UNIT_WIDTH = 7;
/** 11 pt text stays about 10 px tall. */
const SMALLEST_PHONE_SCALE = 0.7;

export const createOfficeAdapter: CreateOfficeAdapter = (container, { signal, onMissingFonts }) => {
    let root: Root | undefined;
    let api: XlsxAsyncEditorApi | undefined;
    let context: XlsxPluginContext<null> | undefined;
    let sheets: Sheet[] = [];
    let current = -1;
    let selection: OfficeSelection | null = null;
    let selectionGeometry: OfficeSelection | null = null;
    let selectionKey: string | undefined;
    let selectionCells: OfficeSelection['cells'];
    /** The one selected cell is worked out by a formula: nobody types into it. */
    let selectionFormula = false;
    let edition: AbortController | undefined;
    let viewWidth = container.clientWidth;
    let phoneSheet: { index: number; width: Promise<number> } | undefined;
    let marks: readonly PlacedMark[] = [];
    let markBatch: object = {};
    let workbook: Uint8Array | undefined;
    /** Per sheet, how tall the columns of its charts were before the change that waits. */
    let charts: ReadonlyMap<string, readonly XlsxChartBefore[]> = new Map();
    let disposed = false;
    let pulling = false;
    // The viewer always holds a selection, its own first cell included. It counts once a person points or types in the grid.
    let pointed = false;
    const setPointed = (value: boolean) => { pointed = value; container.toggleAttribute('data-pointed', value); };
    const clearFind = () => container.removeAttribute('data-find-match');
    const point = () => { clearFind(); setPointed(true); };
    // One signal decides when the selected cells are read: nothing is pressed any more. Keys press nothing, so each step of theirs is read.
    // The viewer's own "settled" can't say it: it stays out when the same cells are selected again.
    let pressed = false;
    container.addEventListener('pointerdown', () => { pressed = true; point(); }, { capture: true, signal });
    const release = () => {
        if (!pressed) return;
        pressed = false;
        // With nothing selected yet, a finger's tap selects only with the click after it: until then the viewer still holds the cells from before.
        if (context && selectionKey) update(context);
    };
    for (const type of ['pointerup', 'pointercancel', 'blur'] as const) window.addEventListener(type, release, { signal });
    // Pointing at the cell the viewer already holds changes nothing there, yet it is a selection again.
    container.addEventListener('click', () => { if (context) update(context); }, { signal });
    container.addEventListener('keydown', point, { capture: true, signal });
    const partListeners = new Set<(value: OfficeParts) => void>();
    const selectionListeners = new Set<(value: OfficeSelection | null) => void>();
    const markListeners = new Set<() => void>();
    const subscribeMarks = (listener: () => void) => {
        markListeners.add(listener);
        return () => { markListeners.delete(listener); };
    };
    const readMarks = () => marks;
    const readChartsBefore = () => charts;
    const publishMarks = () => { for (const listener of markListeners) listener(); };

    function readMarkStyles() {
        if (!api || !edition) return;
        const instance = api;
        const opening = edition.signal;
        const batch = markBatch;
        void Promise.all(marks.map(async item => {
            const sheet = sheets.findIndex(candidate => candidate.name === item.mark.place.sheet);
            if (sheet < 0 || item.textStyle) return item;
            const textStyle = await readMarkStyle(instance, sheet, cellAddress(item.range.top, item.range.left)).catch(() => undefined);
            return textStyle ? { ...item, textStyle } : item;
        })).then(styled => {
            if (opening.aborted || batch !== markBatch) return;
            marks = styled;
            publishMarks();
        });
    }

    function readCharts() {
        const instance = api, opening = edition?.signal, batch = markBatch, bytes = workbook;
        const lower = new Map(marks.flatMap(({ mark }) => typeof mark.before === 'number' && typeof mark.after === 'number' && mark.before > mark.after
            ? [[`${mark.place.sheet}!${mark.place.range}`, mark.before] as const] : []));
        if (charts.size) { charts = new Map(); publishMarks(); }
        if (!instance || !opening || !bytes || !lower.size) return;
        const names = sheets.map(sheet => sheet.name);
        void Promise.all(sheets.map(async ({ name, sheetId }, index) => [name,
            await readXlsxChartsBefore(instance, bytes, { index, sheetId }, names, (sheet, ref) => lower.get(`${sheet}!${ref}`)).catch(() => [])] as const,
        )).then(found => {
            if (opening.aborted || batch !== markBatch) return;
            charts = new Map(found);
            publishMarks();
        });
    }

    function setParts(index: number) {
        if (index === current) return;
        current = index;
        const instance = api, opening = edition?.signal, sheet = sheets[index];
        if (instance && opening && sheet) void readXlsxDrawnExtent(instance, { index, sheetId: sheet.sheetId }).catch(() => null).then(extent => {
            if (opening.aborted || index !== current) return;
            container.style.setProperty('--office-drawn-width', String(extent?.width ?? 0));
            container.style.setProperty('--office-drawn-height', String(extent?.height ?? 0));
        });
        const parts = { labels: sheets.map(sheet => sheet.name), current };
        for (const listener of partListeners) listener(parts);
    }

    function publishSelection() {
        // The bar over the lower rows steps aside while a corner is pulled.
        selection = pulling ? null : selectionGeometry && { ...selectionGeometry, ...(selectionCells ? { cells: selectionCells } : {}),
            ...(selectionFormula ? { readOnlyReason: 'formula' } : {}) };
        for (const listener of selectionListeners) listener(selection);
    }

    async function readSelection(instance: XlsxAsyncEditorApi, sheet: number, range: Range) {
        const { top, bottom, left, right } = range;
        const exported = await exportXlsxRows(instance, sheet, `A${top + 1}:${cellAddress(bottom, right)}`);
        if (!exported.ok) return undefined;
        const rows = new Map<number, { col: number; ref: string; value: NonNullable<OfficeSelection['cells']>[number]['value']; text: string; label?: string }[]>();
        for (const cell of exported.content.sheets[0]?.cells ?? []) {
            if (cell.anchor.kind !== 'cell' || (cell.value.kind === 'empty' && cell.formula === null)) continue;
            const ref = cell.anchor.a1;
            const { row, col } = readCell(ref);
            const line = rows.get(row) ?? [];
            if (!rows.has(row)) rows.set(row, line);
            line.push({ col, ref, value: 'value' in cell.value ? cell.value.value : null,
                text: cell.displayText, label: xlsxRowLabel(cell) });
        }
        const cells: NonNullable<OfficeSelection['cells']>[number][] = [];
        for (const [row, line] of [...rows].sort(([a], [b]) => a - b)) {
            let name: string | undefined;
            for (const { col, ref, value, text, label } of line.sort((a, b) => a.col - b.col)) {
                if (col >= left) cells.push({ ref, value, text, ...(name ? { name } : {}) });
                if (label) name = label;
            }
            if (!cells.length && top === bottom && left === right) {
                cells.push({ ref: cellAddress(row, left), value: null, text: '', ...(name ? { name } : {}) });
            }
        }
        if (!cells.length && top === bottom && left === right) cells.push({ ref: cellAddress(top, left), value: null, text: '' });
        const single = top === bottom && left === right ? cellAddress(top, left) : null;
        return { cells, formula: exported.content.sheets[0]?.cells.some(cell => cell.anchor.kind === 'cell'
            && cell.anchor.a1 === single && cell.formula !== null) ?? false };
    }

    function update(ctx: XlsxPluginContext<null>) {
        context = ctx;
        if (ctx.snapshot.layout) container.style.setProperty('--office-zoom', String(ctx.snapshot.layout.zoom));
        const native = ctx.snapshot.selection;
        const index = native ? sheets.findIndex(sheet => sheet.sheetId === native.sheetId) : -1;
        if (index === -1) return;
        setParts(index);
        let next: OfficeSelection | null = null;
        if (pointed && native?.cells) {
            const sheet = sheets[index];
            // The selection's anchor is withheld while the viewer reads its proposals again; the cells' own place isn't.
            const rect = ctx.geometry?.getRangeRect({ sheetId: sheet.sheetId, range: bounds(native.cells) });
            const layer = container.querySelector(overlaySelector)?.getBoundingClientRect();
            const frame = layer && container.getBoundingClientRect();
            next = {
                kind: 'cells', place: { format: 'xlsx', sheet: sheet.name, range: rangeAddress(native.cells) },
                rects: rect && layer && frame ? [{ ...rect, x: rect.x + layer.left - frame.left, y: rect.y + layer.top - frame.top }] : [],
                ...(sheet.kind && sheet.kind !== 'worksheet' ? { readOnlyReason: 'unsupported-sheet' } : {}),
            };
        }
        corners.show(next && native?.cells ? { sheetId: native.sheetId, range: bounds(native.cells) } : null);
        const range = pointed ? native?.cells : undefined;
        const key = range ? JSON.stringify([index, rangeAddress(range), ctx.snapshot.version]) : undefined;
        const changed = key !== selectionKey;
        if (changed) {
            selectionKey = key;
            selectionCells = undefined;
            selectionFormula = false;
            // The same cells pointed at again are read again.
            pendingSelection = undefined;
        }
        if (changed || JSON.stringify(selectionGeometry) !== JSON.stringify(next)) {
            selectionGeometry = next;
            publishSelection();
        }
        if (api && range && !pressed && !selectionCells && key !== pendingSelection) {
            const opening = edition?.signal;
            pendingSelection = key;
            void readSelection(api, index, bounds(range)).then(read => {
                if (!opening?.aborted && key === selectionKey) {
                    selectionCells = read?.cells;
                    selectionFormula = read?.formula ?? false;
                    publishSelection();
                }
            }, () => {});
        }
    }

    let pendingSelection: string | undefined;

    const corners = createXlsxCorners({
        frame() {
            // The overlay only marks where the cells begin; the scrolling element says where the visible ones end.
            const cells = container.querySelector(overlaySelector)?.getBoundingClientRect();
            const scroll = container.querySelector(scrollSelector);
            if (!cells || !scroll) return undefined;
            const seen = scroll.getBoundingClientRect();
            return new DOMRect(cells.left, cells.top, seen.left + scroll.clientWidth - cells.left, seen.top + scroll.clientHeight - cells.top);
        },
        cellAt: (x, y) => context?.geometry?.getPositionAtPoint?.(x, y) ?? null,
        async select(sheetId, pulled, still) {
            const sheet = sheets.find(sheet => sheet.sheetId === sheetId);
            // The engine reveals the anchor: the corner under the finger, never the one that stays.
            if (sheet) await navigate(sheet, { anchor: pulled, focus: still });
        },
        onPulling(value) {
            pulling = value;
            publishSelection();
        },
    });

    function Overlay({ geometry }: { geometry: XlsxPluginGeometry }) {
        const { zoom, sheetId } = geometry.layout;
        const active = sheets.find(sheet => sheet.sheetId === sheetId);
        const placed = useSyncExternalStore(subscribeMarks, readMarks);
        const drawn = useSyncExternalStore(subscribeMarks, readChartsBefore).get(active?.name ?? '') ?? [];
        return [...drawn.flatMap((chart, index) => {
            const origin = chartOrigin(chart, zoom, (row, col) => geometry.getCellRect({ sheetId, row, col }));
            return origin ? chart.bars.map((bar, part) => createElement('div', {
                key: `chart-${index}-${part}`, className: 'office-xlsx-bar-before', 'aria-hidden': true, 'data-cut': bar.cut ? 'true' : undefined,
                style: { position: 'absolute', pointerEvents: 'none', left: origin.x + bar.x * zoom, top: origin.y + bar.y * zoom, width: bar.width * zoom, height: bar.height * zoom },
            })) : [];
        }), ...placed.map(({ mark, range, textStyle }, index) => {
            if (active?.name !== mark.place.sheet) return null;
            const rect = geometry.getRangeRect({ sheetId: active.sheetId, range });
            if (!rect) return null;
            return createElement('div', {
                key: index, className: 'office-xlsx-mark', 'aria-hidden': true,
                'data-kind': mark.kind, 'data-sheet': mark.place.sheet, 'data-range': mark.place.range,
                'data-before': JSON.stringify(mark.before), 'data-name': mark.name,
                'data-current': mark.current ? 'true' : undefined,
                'data-align': textStyle?.align ?? (typeof (mark.after ?? mark.before) === 'number' ? 'right' : 'left'),
                style: { position: 'absolute', pointerEvents: 'none', left: rect.x, top: rect.y, width: rect.width, height: rect.height,
                    ...(textStyle ? { fontSize: `${textStyle.fontSize * geometry.layout.zoom}pt`, fontFamily: textStyle.fontFamily } : {}) },
            }, mark.kind === 'change' ? createElement('s', null, mark.beforeText ?? String(mark.before ?? '')) : null,
            // An asked cell keeps its own words; only its ground is tinted.
            mark.kind === 'asked' ? null : createElement('b', null, mark.afterText ?? String(mark.after ?? '')));
        }), createElement(corners.Corners, { key: 'corners', geometry })];
    }

    async function navigate(sheet: Sheet, cells?: Cells, focus = false) {
        if (!context) throw new PluginError({ code: 'office_viewer_unavailable' });
        let failure: string | undefined;
        await context.run(async fresh => {
            const options = { expectVersion: fresh.snapshot.version };
            const select = (selection: Cells) => fresh.navigation.selectCells({ sheetId: sheet.sheetId, selection }, { ...options, focus });
            let result = cells ? await select(cells)
                : await fresh.navigation.scrollToCell({ sheetId: sheet.sheetId, row: 0, col: 0 }, options);
            const refused = () => !result.ok && result.failure.code === 'missing-target';
            // The viewer refuses a start inside a merged cell, such as a column under a wide title. The same cells then start
            // at the nearest one it takes, in growing steps, so that people see where the cells begin and arrow keys go on there.
            if (cells) {
                const { anchor, focus: end } = cells;
                const down = end.row - anchor.row, across = end.col - anchor.col;
                const tall = Math.abs(down) >= Math.abs(across), length = Math.abs(tall ? down : across);
                for (let step = 1; refused() && step <= length; step *= 2) {
                    const start = tall ? { ...anchor, row: anchor.row + Math.sign(down) * step } : { ...anchor, col: anchor.col + Math.sign(across) * step };
                    result = await select({ anchor: start, focus: start, range: bounds(cells) });
                }
            }
            // A short range can end before a step is taken; its far end stands close by then.
            if (cells && refused()) result = await select({ ...cells, anchor: cells.focus, focus: cells.anchor });
            // Both ends are inside merged cells: the first one stands for them.
            if (cells && refused()) result = await select({ anchor: cells.anchor, focus: cells.anchor });
            if (!result.ok) failure = result.failure.code;
        });
        if (failure) throw new PluginError({ code: failure });
    }

    async function readPhoneSheetWidth(instance: XlsxAsyncEditorApi, index: number) {
        const [filled, layout] = await Promise.all([
            exportXlsxRows(instance, index, PHONE_FIRST_VIEW),
            instance.readSheetLayout({ sheetId: sheets[index].sheetId, columns: 'A:Z' }),
        ]);
        if (!filled.ok || !layout.ok) return 0;
        const last = Math.max(-1, ...(filled.content.sheets[0]?.cells ?? []).map(cell => cell.anchor.kind !== 'cell'
            || (cell.value.kind === 'empty' && cell.formula === null) ? -1 : readCell(cell.anchor.a1).col));
        return layout.columns.reduce((sum, column) => sum
            + (column.hidden || column.index > last ? 0 : column.width * COLUMN_UNIT_WIDTH), 0);
    }

    /** Fit the occupied columns, down to the smallest readable scale. */
    async function fitPhone(instance: XlsxAsyncEditorApi, index: number, opening: AbortSignal) {
        const width = viewWidth;
        if (width <= 0 || width > PHONE_WIDTH) return;
        if (phoneSheet?.index !== index) phoneSheet = { index, width: readPhoneSheetWidth(instance, index) };
        const sheetWidth = await phoneSheet.width;
        if (!sheetWidth || opening.aborted || width !== viewWidth || index !== current) return;
        const scale = (width - ROW_HEADER_WIDTH) / sheetWidth;
        await instance.commands.execute('zoom', { scale: Math.min(1, Math.max(SMALLEST_PHONE_SCALE, scale)) });
    }

    /** Brings the cell that is typed in back into view. Of a merged cell the last row comes first, so that its top wins where both don't fit. */
    async function reveal() {
        const native = context?.snapshot.selection;
        if (!api || !native?.cells) return;
        const place = rangeAddress(native.cells), { top, left } = bounds(native.cells);
        // The viewer selects the first cell of a merged one and doesn't say how far that reaches.
        const exported = await exportXlsxRows(api, current, cellAddress(top, left));
        const merged = exported.ok ? exported.content.sheets[0]?.merges[0]?.anchor : undefined;
        const end = merged?.kind === 'range' ? readCell(merged.a1.slice(merged.a1.indexOf(':') + 1)) : { row: top, col: left };
        await context?.run(async fresh => {
            const now = fresh.snapshot.selection;
            if (now?.sheetId !== native.sheetId || !now.cells || rangeAddress(now.cells) !== place) return;
            const show = (row: number, col: number) => fresh.navigation.scrollToCell({ sheetId: native.sheetId, row, col }, { expectVersion: fresh.snapshot.version });
            if (end.row > top) {
                // It takes no target inside a merged cell: the nearest free cell beside the last row brings that row in.
                const scroll = container.querySelector(scrollSelector), across = scroll?.scrollLeft ?? 0;
                const beside = (col: number) => col > 0 && col <= left ? col - 1 : Math.max(col, end.col) + 1;
                for (let col = beside(left); col <= LAST_COLUMN; col = beside(col)) {
                    const shown = await show(end.row, col);
                    if (shown.ok || shown.failure.code !== 'missing-target') break;
                }
                if (scroll) scroll.scrollLeft = across;
            }
            await show(top, left);
        });
    }

    let field: HTMLElement | null = null;
    let viewHeight = container.clientHeight;
    const resize = new ResizeObserver(() => {
        const previousWidth = viewWidth, previousHeight = viewHeight;
        viewWidth = container.clientWidth;
        viewHeight = container.clientHeight;
        // The keyboard and the field take their room from the sheet.
        if (viewHeight < previousHeight && field) void reveal().catch(() => {});
        if (viewWidth === previousWidth || !api || !edition || !sheets[current]) return;
        if (viewWidth <= PHONE_WIDTH) {
            void fitPhone(api, current, edition.signal).catch(() => {});
        } else if (previousWidth <= PHONE_WIDTH) {
            void api.commands.execute('zoom', { scale: 1 }).catch(() => {});
        }
    });
    resize.observe(container);

    function editor() {
        if (!api) throw new PluginError({ code: 'office_viewer_unavailable' });
        return api;
    }

    const typing = xlsxTyping(editor);

    async function placeAt(place: OfficePlace, focus: boolean) {
        const sheet = place.format === 'xlsx' && sheets.find(sheet => sheet.name === place.sheet);
        if (!sheet || place.format !== 'xlsx') throw new PluginError({ code: 'office_place_unavailable' });
        setPointed(false);
        await navigate(sheet, readRange(place.range), focus);
    }

    let letGo: (() => void) | undefined;
    /** The sheet as it is drawn now stands over the viewer, which is empty until it has drawn the next version. */
    function holdPicture() {
        const picture = container.cloneNode(true) as HTMLElement;
        picture.inert = true;
        picture.setAttribute('aria-hidden', 'true');
        picture.setAttribute('data-held', '');
        const drawn = container.querySelectorAll('canvas');
        picture.querySelectorAll('canvas').forEach((canvas, index) => {
            const from = drawn[index];
            if (from?.width && from.height) canvas.getContext('2d')?.drawImage(from, 0, 0);
        });
        container.after(picture);
        const from = container.querySelector(scrollSelector), to = picture.querySelector(scrollSelector);
        if (from && to) { to.scrollTop = from.scrollTop; to.scrollLeft = from.scrollLeft; }
        letGo = () => { picture.remove(); letGo = undefined; };
    }

    function dispose() {
        if (disposed) return;
        letGo?.();
        disposed = true;
        signal.removeEventListener('abort', dispose);
        resize.disconnect();
        edition?.abort();
        typing.dispose();
        corners.dispose();
        const mounted = root;
        root = undefined;
        api = undefined;
        context = undefined;
        // This adapter can be disposed during the outer React root's unmount.
        if (mounted) queueMicrotask(() => mounted.unmount());
        partListeners.clear();
        selectionListeners.clear();
        markListeners.clear();
    }
    signal.addEventListener('abort', dispose, { once: true });

    return {
        async open(bytes) {
            if (disposed || signal.aborted) throw new DOMException('Office viewer closed', 'AbortError');
            if (root && !letGo) holdPicture();
            edition?.abort();
            edition = new AbortController();
            phoneSheet = undefined;
            clearFind();
            setPointed(false);
            // A picture can't be turned for a dark page; file names stand uncompressed in the package.
            container.toggleAttribute('data-pictures', new TextDecoder('latin1').decode(bytes).includes('xl/media/'));
            const opening = edition.signal;
            typing.opened(bytes, opening);
            workbook = bytes;
            const scroll = container.querySelector(scrollSelector);
            const previous = { sheet: sheets[current]?.name, cells: context?.snapshot.selection?.cells,
                top: scroll?.scrollTop ?? 0, left: scroll?.scrollLeft ?? 0 };
            const [{ XlsxEditor, defineXlsxPlugin }, fonts] = await Promise.all([
                import('@betteroffice/xlsx-react'), import('@betteroffice/fonts'),
            ]);
            opening.throwIfAborted();
            fonts.configureFontCdn({ baseUrl: false, remote: 'off' });
            root ??= createRoot(container);
            api = undefined;
            context = undefined;
            selectionKey = undefined;
            pendingSelection = undefined;
            selectionCells = undefined;
            selectionFormula = false;
            marks = marks.map(({ mark, range }) => ({ mark, range }));
            const missingFonts = new Set<string>();
            const plugins = [defineXlsxPlugin({
                id: 'happier-office', createState: () => null, initialize: update, onEvent: update,
                cellEditable: () => false, overlay: Overlay,
            })];
            const leaf = root;
            await new Promise<void>((resolve, reject) => {
                const abort = () => reject(opening.reason);
                opening.addEventListener('abort', abort, { once: true });
                const ready = async (instance: XlsxAsyncEditorApi) => {
                    const read = await instance.readCells({ ranges: [] });
                    opening.throwIfAborted();
                    if (!read.ok) throw new PluginError({ code: read.failure.code });
                    api = instance;
                    sheets = read.sheets;
                    current = -1;
                    const lastSheet = sheets.find(sheet => sheet.name === previous.sheet);
                    if (lastSheet) {
                        // Where people were is a comfort; the file opens without it too.
                        await navigate(lastSheet, previous.cells ?? undefined).catch(() => {});
                        opening.throwIfAborted();
                        const scroller = container.querySelector(scrollSelector);
                        if (scroller) {
                            scroller.scrollTop = previous.top;
                            scroller.scrollLeft = previous.left;
                        }
                    }
                    if (context) update(context);
                    if (current === -1 && sheets.length) setParts(0);
                    viewWidth = container.clientWidth;
                    if (sheets[current]) await fitPhone(instance, current, opening).catch(() => {});
                    opening.throwIfAborted();
                    readMarkStyles();
                    readCharts();
                };
                const fail = (error: unknown) => {
                    opening.removeEventListener('abort', abort);
                    if (!opening.aborted) letGo?.();
                    reject(error);
                };
                leaf.render(createElement<XlsxAsyncEditorProps>(XlsxEditor, {
                    file: new Uint8Array(bytes), plugins, showToolbar: false, showSheetHeaders: true, fillHandle: false,
                    onSaveRequest: () => false, remoteFonts: 'off',
                    async loadFontFace({ family, bold, italic }) {
                        const face = fonts.resolveBundledFamilyFace(family, bold, italic)
                            ?? fonts.resolveMetricCompatFace(family, bold, italic);
                        const available = face && await fonts.bundledFaceInstalled(face);
                        if (!opening.aborted && !available && !missingFonts.has(family)) {
                            missingFonts.add(family);
                            onMissingFonts?.([...missingFonts]);
                        }
                        return null;
                    },
                    onReady: instance => {
                        void ready(instance).then(() => {
                            opening.removeEventListener('abort', abort);
                            resolve();
                        }, fail);
                    },
                    onError: fail,
                }));
            });
            if (!opening.aborted) letGo?.();
        },
        clearSelection() {
            setPointed(false);
            if (context) update(context);
        },
        onSelect(listener) {
            selectionListeners.add(listener);
            return () => { selectionListeners.delete(listener); };
        },
        followField(next) { field = next; },
        onParts(listener) {
            partListeners.add(listener);
            return () => { partListeners.delete(listener); };
        },
        async showPart(index) {
            if (index === current || !context) return;
            const sheet = sheets[index];
            if (sheet) await navigate(sheet);
        },
        goTo: place => placeAt(place, true),
        find: {
            kind: 'workbook',
            async search(query, matchCase) {
                const result = await editor().findText({ text: query, matchCase });
                if (!result.ok) return null;
                const names = new Map(sheets.map(sheet => [sheet.sheetId, sheet.name]));
                return { truncated: result.truncated, places: result.matches.flatMap(({ cell }) => {
                    const sheet = names.get(cell.sheetId);
                    return sheet === undefined ? [] : [{ format: 'xlsx' as const, sheet, range: cell.a1 }];
                }) };
            },
            reveal(place) {
                container.setAttribute('data-find-match', '');
                return placeAt(place, false);
            },
            clear: clearFind,
        },
        mark(next) {
            const previous = marks;
            markBatch = {};
            marks = next.flatMap(mark => {
                const place = mark.place;
                if (place.format !== 'xlsx') return [];
                const textStyle = previous.find(item => item.mark.place.sheet === place.sheet
                    && item.mark.place.range === place.range)?.textStyle;
                return [{ mark: { ...mark, place }, range: bounds(readRange(place.range)), textStyle }];
            });
            publishMarks();
            if (marks.some(item => !item.textStyle)) readMarkStyles();
            readCharts();
        },
        read: typing.read,
        cannotType: () => typing.cannotType(sheets[current]?.name),
        formatNumber: typing.formatNumber,
        relocate: typing.relocate,
        edit: typing.edit,
        following: typing.following,
        save: () => editor().save(),
        dispose,
    };
};
