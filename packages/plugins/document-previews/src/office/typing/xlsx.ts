import type { WorkbookHandle } from '@betteroffice/xlsx';
import type { XlsxAsyncEditorApi } from '@betteroffice/xlsx-react';
import { PluginError } from '@happier-dev/plugin-sdk/errors';

import type { OfficeTypingAdapter } from '../viewer/adapter.js';
import { hasOpenCellStyle, rejectMacros } from '../xlsx.js';
import { cellPosition, consequenceOrder } from '../xlsxFormulaOrder.js';
import { cellDateOrder } from './cellInput.js';
import type { OfficeCannotType } from './typing.js';

type Methods = Pick<XlsxAsyncEditorApi, 'readCells' | 'exportStructured' | 'validateEdits' | 'applyEdits'>;
type Editor = { [K in keyof Methods]: (...args: Parameters<Methods[K]>) =>
    ReturnType<Methods[K]> | Awaited<ReturnType<Methods[K]>> };
type Target = Parameters<Editor['readCells']>[0]['ranges'][number];
type Read = Extract<Awaited<ReturnType<Editor['readCells']>>, { ok: true }>;
type Value = Read['ranges'][number]['cells'][number][number]['value'];
type ChangedAddress = Extract<Awaited<ReturnType<Editor['applyEdits']>>, { ok: true }>['calculation']['changed'][number];
type Structured = Extract<Awaited<ReturnType<Editor['exportStructured']>>, { ok: true }>;
type StructuredCell = Structured['content']['sheets'][number]['cells'][number];

export async function exportXlsxRows(editor: Pick<Editor, 'exportStructured'>, sheet: number, range?: string) {
    return editor.exportStructured({
        scope: [{ sheet, ...(range ? { range } : {}) }],
        includeHiddenSheets: true, includeHiddenRows: true, includeHiddenColumns: true, includeDefinedNames: false,
    });
}

export function xlsxRowLabel(cell: StructuredCell): string | undefined {
    return cell.value.kind === 'text' && cell.displayText ? cell.displayText : undefined;
}

function rowNames(cells: readonly StructuredCell[], beforeColumn: number) {
    const names = new Map<number, { column: number; name: string }>();
    for (const cell of cells) {
        const name = xlsxRowLabel(cell);
        if (!name || cell.anchor.kind !== 'cell') continue;
        const { row, column } = cellPosition(cell.anchor.a1);
        if (column < beforeColumn && (names.get(row)?.column ?? 0) < column) names.set(row, { column, name });
    }
    return names;
}

function target(sheetId: string, a1: string): Target {
    return { sheetId, range: { kind: 'a1', a1 } };
}

function stored(value: string | number | boolean | null): Value {
    if (value === null) return { kind: 'empty' };
    if (typeof value === 'number') return { kind: 'number', value };
    if (typeof value === 'boolean') return { kind: 'bool', value };
    return { kind: 'text', value };
}

function setValue(sheetId: string, ref: string, value: string | number | boolean | null) {
    return {
        op: 'setCellValues' as const, target: target(sheetId, ref), values: [[stored(value)]], expect: { cells: [[{ formula: null }]] },
    };
}

export function xlsxTyping(editor: () => Editor) {
    let edition: { bytes: Uint8Array; signal: AbortSignal } | undefined;
    let macroCheck: Promise<boolean> | undefined;
    let openCells: Promise<boolean> | undefined;
    let baseline: Promise<WorkbookHandle> | undefined;
    const changed = new Map<string, ChangedAddress>();

    function dispose() {
        void baseline?.then(workbook => workbook.dispose(), () => {});
        baseline = undefined;
        edition = undefined;
        macroCheck = undefined;
        openCells = undefined;
        changed.clear();
    }

    function opened(bytes: Uint8Array, signal: AbortSignal) {
        dispose();
        edition = { bytes, signal };
    }

    function macros() {
        if (!edition) throw new PluginError({ code: 'office_viewer_unavailable' });
        return macroCheck ??= rejectMacros(edition.bytes, edition.signal).then(() => false, error => {
            if (error instanceof PluginError && error.code === 'office_macros') return true;
            throw error;
        });
    }

    /** The workbook as it was opened. It is made when a field opens, so the first digit doesn't wait for it. */
    function original(source: { bytes: Uint8Array; signal: AbortSignal }) {
        return baseline ??= (async () => {
            source.signal.throwIfAborted();
            const { initWasm, openWorkbook } = await import('@betteroffice/xlsx');
            await initWasm();
            return openWorkbook(source.bytes);
        })();
    }

    async function readCells(ranges: readonly Target[] = []) {
        const reply = await editor().readCells({ ranges });
        if (!reply.ok) throw new PluginError({ code: reply.failure.code });
        return reply;
    }

    /** Whether nothing can be typed in the sheet that shows. A protected sheet can still have cells that are open. */
    async function cannotType(shown: string | undefined): Promise<OfficeCannotType | null> {
        if (await macros()) return { reason: 'macros' };
        const sheet = (await readCells()).sheets.find(({ name }) => name === shown);
        if (!sheet || sheet.editable || (sheet.kind && sheet.kind !== 'worksheet') || !edition) return null;
        return await (openCells ??= hasOpenCellStyle(edition.bytes, edition.signal)) ? null : { reason: 'locked', sheet: sheet.name };
    }

    const typing: Required<Pick<OfficeTypingAdapter, 'read' | 'edit' | 'following' | 'relocate' | 'formatNumber'>> = {
        async read(place, mode) {
            if (place.format !== 'xlsx' || !/^\$?[A-Z]{1,3}\$?[1-9]\d*$/iu.test(place.range)) {
                return { ok: false, reason: 'unsupported' };
            }
            if (mode !== 'current' && await macros()) return { ok: false, reason: 'macros' };
            const { sheets } = await readCells();
            const index = sheets.findIndex(sheet => sheet.name === place.sheet);
            const sheet = sheets[index];
            if (!sheet || (sheet.kind && sheet.kind !== 'worksheet')) return { ok: false, reason: 'unsupported' };
            const cellTarget = target(sheet.sheetId, place.range);
            const read = await editor().readCells({ ranges: [cellTarget], include: ['input'] });
            const cell = read.ok && read.ranges[0]?.cells[0]?.[0];
            if (!read.ok || !cell) return { ok: false, reason: 'unsupported' };
            if (mode === 'current') return { ok: true, input: 'text', typed: cell.displayText, shown: cell.displayText };
            if (cell.formula !== null) return { ok: false, reason: 'formula' };
            const validation = await editor().validateEdits({ expectVersion: read.version,
                steps: [{ op: 'setCellInputs', target: cellTarget, inputs: [['19']] }] });
            if (!validation.ok) {
                return { ok: false, reason: validation.failure.code === 'locked-target' ? 'locked' : 'unsupported' };
            }
            const ref = place.range.replaceAll('$', '').toUpperCase();
            const { column, row } = cellPosition(ref);
            const structured = await exportXlsxRows(editor(), index, column === 1 ? ref : `A${row}:${ref}`);
            if (!structured.ok || structured.content.truncated) return { ok: false, reason: 'unsupported' };
            const cells = structured.content.sheets[0]?.cells ?? [];
            const numberFormat = cells.find(item => item.anchor.kind === 'cell' && item.anchor.a1 === ref)?.numberFormat;
            const name = rowNames(cells, column).get(row)?.name;
            const date = cellDateOrder(numberFormat ?? '').length > 0;
            if (cell.value.kind === 'error') return { ok: false, reason: 'unsupported' };
            const cellValue = cell.value.kind === 'empty' ? null : cell.value.value;
            const typed = date ? cell.displayText : String(cellValue ?? '');
            // Warm the baseline without blocking the field.
            if (edition) void original(edition).catch(() => {});
            return { ok: true, input: typeof cellValue === 'number' && !date ? 'number' : 'text', typed, shown: cell.displayText,
                name, numberFormat, cellValue, date1904: structured.content.dateSystem === '1904' };
        },
        async relocate(place, base) {
            if (place.format !== 'xlsx' || !base.name) return place;
            const ref = place.range.replaceAll('$', '').toUpperCase();
            const { row, column } = cellPosition(ref);
            const { sheets } = await readCells();
            const sheet = sheets.findIndex(item => item.name === place.sheet);
            if (sheet < 0) return null;
            const currentRow = await exportXlsxRows(editor(), sheet, `A${row}:${ref}`);
            if (!currentRow.ok || currentRow.content.truncated) return null;
            if (rowNames(currentRow.content.sheets[0]?.cells ?? [], column).get(row)?.name === base.name) return place;
            const used = await exportXlsxRows(editor(), sheet);
            if (!used.ok || used.content.truncated) return null;
            const rows = [...rowNames(used.content.sheets[0]?.cells ?? [], column)].filter(([, label]) => label.name === base.name);
            return rows.length === 1 ? { ...place, range: ref.replace(/\d+$/u, String(rows[0][0])) } : null;
        },
        async formatNumber(place, value) {
            if (place.format !== 'xlsx' || !edition) return;
            const source = edition;
            const { initWasm, openWorkbook } = await import('@betteroffice/xlsx');
            await initWasm();
            source.signal.throwIfAborted();
            // Read the engine's display text after the same edit on a separate copy of the saved workbook.
            const workbook = openWorkbook(source.bytes);
            try {
                const info = workbook.readCells({ ranges: [] });
                if (!info.ok) return;
                const sheet = info.sheets.find(item => item.name === place.sheet);
                if (!sheet) return;
                const step = setValue(sheet.sheetId, place.range, value);
                const result = workbook.applyEdits({ expectVersion: info.version, steps: [step] });
                if (!result.ok) return;
                const read = workbook.readCells({ ranges: [step.target] });
                return read.ok ? read.ranges[0]?.cells[0]?.[0]?.displayText : undefined;
            } finally {
                workbook.dispose();
            }
        },
        async edit(edit) {
            if (edit.kind !== 'setCells') throw new PluginError({ code: 'office_format_unsupported' });
            if (await macros()) throw new PluginError({ code: 'office_macros' });
            const { sheets, version } = await readCells();
            const sheet = sheets.find(item => item.name === edit.sheet);
            if (!sheet) throw new PluginError({ code: 'office_place_unavailable' });
            const result = await editor().applyEdits({ expectVersion: version,
                steps: edit.cells.map(({ ref, value }) => setValue(sheet.sheetId, ref, value)) });
            if (!result.ok) throw new PluginError({ code: result.failure.code });
            for (const address of result.calculation.changed) changed.set(JSON.stringify([address.sheetId, address.a1]), address);
        },
        async following() {
            const source = edition;
            if (!changed.size || !source) return [];
            // Ask the live editor for its values now, before another edit or open can change them.
            const entries = [...changed];
            const ranges = entries.map(([, address]) => target(address.sheetId, address.a1));
            // Read the baseline before its handle is disposed on the next open.
            const [current, before] = await Promise.all([
                readCells(ranges), original(source).then(workbook => workbook.readCells({ ranges })),
            ]);
            if (!before.ok) throw new PluginError({ code: before.failure.code });
            const sheets = new Map(current.sheets.map(sheet => [sheet.sheetId, sheet.name]));
            const effects = entries.flatMap(([key, address], index) => {
                const was = before.ranges[index]?.cells[0]?.[0];
                const after = current.ranges[index]?.cells[0]?.[0];
                const sheet = sheets.get(address.sheetId);
                if (!was || !after?.formula || !sheet || was.displayText === after.displayText) {
                    if (was && after && was.displayText === after.displayText && edition === source && changed.get(key) === address) {
                        changed.delete(key);
                    }
                    return [];
                }
                return [{ formula: after.formula, sheet, ref: address.a1, before: was.displayText, after: after.displayText,
                    broken: was.value.kind !== 'error' && after.value.kind === 'error' }];
            });
            return consequenceOrder(effects).map(index => {
                const { formula, sheet, ref, before, after, broken } = effects[index];
                return { place: { format: 'xlsx', sheet, range: ref }, label: `${sheet}, ${ref}`, before, after, broken,
                    total: /^(?:SUM|SUBTOTAL|AGGREGATE)\(/iu.test(formula) };
            });
        },
    };
    return { ...typing, cannotType, opened, dispose };
}
