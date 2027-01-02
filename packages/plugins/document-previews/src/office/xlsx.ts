import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { DocumentArchive, UnsupportedDocument } from '../archive.js';
import { attribute, descendants, element, elements, packagePath, parseXml, textContent, type XmlElement } from '../formats/xml.js';
import type { BetterOffice } from './betterOffice.js';
import type { OfficeChange, OfficeInspectResult, XlsxOperation, XlsxValue } from './contracts.js';

import { cellPosition, consequenceOrder } from './xlsxFormulaOrder.js';
import { otherPresentContent } from './refusal.js';

type Cell = { value: XlsxValue; formula?: string; isText?: true };
type CellLabels = Map<number, { column: number; name: string }[]>;
type Sheet = Map<string, Cell>;
type Workbook = Map<string, Sheet>;
type Inspected = Extract<OfficeInspectResult, { sheets: unknown }>;

const decoder = new TextDecoder();
const workbookPath = 'xl/workbook.xml';
const invalidWorkbook = () => new PluginError({ code: 'office_invalid_workbook' });

async function xmlPart(archive: DocumentArchive, path: string, signal: AbortSignal): Promise<XmlElement> {
    const entry = archive.find(path);
    if (!entry || entry.kind !== 'file') throw invalidWorkbook();
    const part = await archive.read(entry, { remaining: entry.size }, signal);
    if (part.truncated) throw invalidWorkbook();
    return parseXml(decoder.decode(part.bytes));
}

export { rejectPassword } from './password.js';

export async function rejectMacros(bytes: Uint8Array, signal: AbortSignal): Promise<void> {
    let archive: DocumentArchive;
    try {
        archive = new DocumentArchive(bytes);
    } catch (error) {
        if (error instanceof UnsupportedDocument) return; // Let the CLI classify a non-ZIP input.
        throw error;
    }
    if (archive.entries.some(entry => /(?:^|\/)vbaProject\.bin$/iu.test(entry.name))) {
        throw new PluginError({ code: 'office_macros' });
    }
    if (archive.find('[Content_Types].xml')) {
        const types = await xmlPart(archive, '[Content_Types].xml', signal);
        if (elements(types).some(entry => /macroenabled/iu.test(attribute(entry, 'ContentType') ?? ''))) {
            throw new PluginError({ code: 'office_macros' });
        }
    }
}

/** Whether a style leaves its cells open for typing while their sheet is protected. */
export async function hasOpenCellStyle(bytes: Uint8Array, signal: AbortSignal): Promise<boolean> {
    const archive = new DocumentArchive(bytes);
    if (!archive.find('xl/styles.xml')) return false;
    const formats = element(await xmlPart(archive, 'xl/styles.xml', signal), 'cellXfs');
    return !!formats && elements(formats, 'xf').some(format => /^(?:0|false)$/u.test(attribute(element(format, 'protection'), 'locked') ?? ''));
}

function richText(node: XmlElement): string {
    return elements(node).flatMap(part => {
        if (part.name === 't') return [textContent(part)];
        const run = part.name === 'r' && element(part, 't');
        return run ? [textContent(run)] : [];
    }).join('');
}

function readValue(cell: XmlElement, sharedStrings: readonly string[]): XlsxValue {
    const type = attribute(cell, 't');
    if (type === 'inlineStr') {
        const inline = element(cell, 'is');
        return inline ? richText(inline) : null;
    }
    const value = element(cell, 'v');
    if (!value) return null;
    const raw = textContent(value);
    if (type === 's') {
        const shared = sharedStrings[Number(raw)];
        if (shared === undefined) throw invalidWorkbook();
        return shared;
    }
    if (type === 'b') return raw === '1' || raw === 'true';
    if (type === 'str' || type === 'e' || type === 'd') return raw;
    if (raw === '') return null;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) throw invalidWorkbook();
    return parsed;
}

async function readWorkbook(bytes: Uint8Array, signal: AbortSignal): Promise<Workbook> {
    try {
        const archive = new DocumentArchive(bytes);
        const book = await xmlPart(archive, workbookPath, signal);
        const relationships = await xmlPart(archive, 'xl/_rels/workbook.xml.rels', signal);
        const parts = new Map<string, { path: string; type: string }>();
        for (const relationship of elements(relationships, 'Relationship')) {
            const id = attribute(relationship, 'Id');
            const type = attribute(relationship, 'Type');
            const target = attribute(relationship, 'Target');
            const path = target && packagePath(workbookPath, target);
            if (id && type && path && attribute(relationship, 'TargetMode') !== 'External') parts.set(id, { path, type });
        }
        const stringsPart = [...parts.values()].find(part => part.type.endsWith('/sharedStrings'));
        const sharedStrings = stringsPart
            ? elements(await xmlPart(archive, stringsPart.path, signal), 'si').map(richText)
            : [];
        const workbook: Workbook = new Map();
        for (const sheet of descendants(book, 'sheet')) {
            const name = attribute(sheet, 'name');
            const id = attribute(sheet, 'id');
            const part = id && parts.get(id);
            if (!name || !part) throw invalidWorkbook();
            if (!part.type.endsWith('/worksheet')) continue;
            const data = element(await xmlPart(archive, part.path, signal), 'sheetData');
            const cells: Sheet = new Map();
            for (const row of data ? elements(data, 'row') : []) {
                for (const cell of elements(row, 'c')) {
                    const ref = attribute(cell, 'r');
                    if (!ref) throw invalidWorkbook();
                    const value = readValue(cell, sharedStrings);
                    const formula = element(cell, 'f');
                    const type = attribute(cell, 't');
                    if (value !== null || formula) cells.set(ref, {
                        value, ...(formula ? { formula: textContent(formula) } : {}),
                        ...(type === 's' || type === 'inlineStr' || type === 'str' ? { isText: true } : {}),
                    });
                }
            }
            workbook.set(name, cells);
        }
        return workbook;
    } catch (error) {
        signal.throwIfAborted();
        if (error instanceof PluginError) throw error;
        throw invalidWorkbook();
    }
}

function readReply(reply: string): unknown {
    try {
        return JSON.parse(reply);
    } catch {
        throw new PluginError({ code: 'office_engine_invalid_result' });
    }
}

function records(reply: unknown, key: string): Record<string, unknown>[] {
    if (reply && typeof reply === 'object' && Object.hasOwn(reply, key)) {
        const members: unknown = (reply as Record<string, unknown>)[key];
        if (Array.isArray(members) && members.every(item => item && typeof item === 'object' && !Array.isArray(item))) {
            return members;
        }
    }
    throw new PluginError({ code: 'office_engine_invalid_result' });
}

function labelsFor(sheet: Sheet): CellLabels {
    const rows: CellLabels = new Map();
    for (const [ref, cell] of sheet) {
        if (!cell.isText || typeof cell.value !== 'string' || !cell.value.trim()) continue;
        const { column, row } = cellPosition(ref);
        const labels = rows.get(row) ?? [];
        labels.push({ column, name: cell.value.trim() });
        rows.set(row, labels);
    }
    return rows;
}

function rowName(labels: CellLabels, ref: string): string | undefined {
    const { column, row } = cellPosition(ref);
    let nearest: { column: number; name: string } | undefined;
    for (const label of labels.get(row) ?? []) {
        if (label.column < column && (!nearest || label.column > nearest.column)) nearest = label;
    }
    return nearest?.name;
}

async function readCells(run: BetterOffice, file: string, sheet: string, range: string) {
    return records(readReply(await run(['read', file, `${sheet}!${range}`, '--json'])), 'cells');
}

function engineCellScalar(value: unknown): XlsxValue | undefined {
    if (!value || typeof value !== 'object') return undefined;
    const scalar = 'value' in value ? value.value : undefined;
    if (typeof scalar === 'string' || typeof scalar === 'number' || typeof scalar === 'boolean') return scalar;
    return 'kind' in value && value.kind === 'empty' ? null : undefined;
}

export async function inspectXlsx(
    run: BetterOffice, file: string, sheet: string, range: string, bytes: Uint8Array, signal: AbortSignal,
): Promise<Pick<Inspected, 'sheets' | 'cells'>> {
    const outline = records(readReply(await run(['outline', file, '--json'])), 'items')
        .filter(item => typeof item.sheetId === 'string' && typeof item.name === 'string');
    const selected = outline.find(item => item.name === sheet);
    if (!selected || typeof selected.sheetId !== 'string') throw new PluginError({ code: 'office_sheet_not_found' });
    const data = await readCells(run, file, selected.sheetId, range);
    const labels = labelsFor((await readWorkbook(bytes, signal)).get(sheet) ?? new Map());
    const cells = data.map(({ a1, value, formula, displayText }) => {
        if (typeof a1 !== 'string' || !value || typeof value !== 'object' || !('kind' in value)) {
            throw new PluginError({ code: 'office_engine_invalid_result' });
        }
        const scalar = engineCellScalar(value);
        const name = rowName(labels, a1);
        return { ref: a1, value: scalar !== undefined ? scalar : typeof displayText === 'string' ? displayText : null,
            ...(typeof formula === 'string' ? { formula } : {}),
            ...(name === undefined ? {} : { name }),
            ...(typeof displayText === 'string' ? { text: displayText } : {}) };
    });
    return { sheets: outline.flatMap(item => typeof item.name === 'string' ? [item.name] : []), cells };
}

export async function editXlsx(run: BetterOffice, source: string, target: string, operations: readonly XlsxOperation[]): Promise<void> {
    await run(['edit', source, '--edits', '-', '-o', target, '--json'], {
        edits: operations.flatMap(({ sheet, cells }) =>
            cells.map(cell => ({ sheet, range: cell.ref.toUpperCase(), values: [[cell.value]] }))),
    });
}

type Delta = OfficeChange['changes'][number];
type ComparedCell = { ref: string; before: XlsxValue; after: XlsxValue; edited: boolean; formula?: string; sameFormula: boolean };

async function evaluatedCells(run: BetterOffice, file: string, sheet: string, cells: readonly Pick<ComparedCell, 'ref'>[]) {
    const escapedSheet = `'${sheet.replaceAll("'", "''")}'`;
    const evaluated = new Map<string, { value: XlsxValue | undefined; text: string | undefined; formula: string | undefined }>();
    const positions = cells.map(({ ref }) => ({ ref, ...cellPosition(ref) }))
        .sort((a, b) => a.row - b.row || a.column - b.column);
    // Each read starts the engine, so touching cells are one block; the blank rectangle between sparse cells is never asked for.
    const blocks: { start: typeof positions[number]; end: typeof positions[number] }[] = [];
    const above = new Map<string, typeof blocks[number]>();
    for (let first = 0; first < positions.length;) {
        const start = positions[first]!;
        let last = first;
        while (positions[last + 1]?.row === start.row && positions[last + 1]!.column === positions[last]!.column + 1) last++;
        const end = positions[last]!;
        const columns = `${start.column}:${end.column}`;
        const block = above.get(columns);
        if (block?.end.row === start.row - 1) block.end = end;
        else {
            const opened = { start, end };
            blocks.push(opened);
            above.set(columns, opened);
        }
        first = last + 1;
    }
    for (const { start, end } of blocks) {
        for (const { a1, value, formula, displayText } of await readCells(run, file, escapedSheet, `${start.ref}:${end.ref}`)) {
            if (typeof a1 === 'string') evaluated.set(a1, {
                value: engineCellScalar(value), text: typeof displayText === 'string' ? displayText : undefined,
                formula: typeof formula === 'string' ? formula : undefined,
            });
        }
    }
    return evaluated;
}

/**
 * The question showed what the Agent read in each cell. A cell that holds something else is refused.
 * The engine reads it, as `inspect` does: the file itself keeps a shared formula in its first cell only.
 */
async function requireReadCells(run: BetterOffice, file: string, operations: readonly XlsxOperation[]): Promise<void> {
    const found: { sheet: string; ref: string; value: XlsxValue }[] = [];
    for (const { sheet, cells } of operations) {
        const read = cells.flatMap(({ ref, was }) => was === undefined ? [] : [{ ref: ref.toUpperCase(), was }]);
        if (!read.length) continue;
        const held = await evaluatedCells(run, file, sheet, read);
        for (const { ref, was } of read) {
            const cell = held.get(ref);
            const value = cell?.formula ? `=${cell.formula}` : cell?.value === undefined ? cell?.text ?? null : cell.value;
            if (value !== was) found.push({ sheet, ref, value });
        }
    }
    // An answered question passes on the message, not the details; the message names the cells and never what they hold.
    if (found.length) throw new PluginError({ code: 'hash_mismatch', details: { cells: found },
        message: `${found.map(({ sheet, ref }) => `${sheet} ${ref}`).join(', ')}: ${otherPresentContent}` });
}

export async function compareXlsx(
    run: BetterOffice, beforePath: string, afterPath: string, beforeBytes: Uint8Array, afterBytes: Uint8Array,
    operations: readonly XlsxOperation[], signal: AbortSignal,
): Promise<Pick<OfficeChange, 'changes' | 'consequences'>> {
    const before = await readWorkbook(beforeBytes, signal);
    const after = await readWorkbook(afterBytes, signal);
    if (before.size !== after.size) throw invalidWorkbook();
    await requireReadCells(run, beforePath, operations);
    const requested = new Map<string, Set<string>>();
    for (const { sheet, cells } of operations) {
        const refs = requested.get(sheet) ?? new Set<string>();
        for (const { ref } of cells) refs.add(ref.toUpperCase());
        requested.set(sheet, refs);
    }
    const changes: Delta[] = [];
    const consequences: { delta: Delta; sheet: string; ref: string; formula?: string }[] = [];
    for (const [sheet, oldSheet] of before) {
        const newSheet = after.get(sheet);
        if (!newSheet) throw invalidWorkbook();
        const compared: ComparedCell[] = [];
        for (const ref of new Set([...oldSheet.keys(), ...newSheet.keys()])) {
            const oldCell = oldSheet.get(ref);
            const newCell = newSheet.get(ref);
            const oldValue = oldCell?.value ?? null;
            const newValue = newCell?.value ?? null;
            if (oldValue === newValue && oldCell?.formula === newCell?.formula) continue;
            compared.push({ ref, before: oldValue, after: newValue, edited: requested.get(sheet)?.has(ref) ?? false,
                formula: newCell?.formula, sameFormula: oldCell?.formula === newCell?.formula });
        }
        if (!compared.length) continue;
        const [oldEvaluated, newEvaluated] = await Promise.all([
            evaluatedCells(run, beforePath, sheet, compared),
            evaluatedCells(run, afterPath, sheet, compared),
        ]);
        const oldLabels = labelsFor(oldSheet);
        const newLabels = labelsFor(newSheet);
        for (const cell of compared) {
            const { ref, formula } = cell;
            const oldEvaluation = oldEvaluated.get(ref);
            const newEvaluation = newEvaluated.get(ref);
            // Some editors omit cached formula values. Reading the actual scalar distinguishes a cache fill from a change.
            const before = cell.before === null && oldSheet.get(ref)?.formula !== undefined
                ? oldEvaluation?.value ?? null : cell.before;
            const after = cell.after === null && formula !== undefined ? newEvaluation?.value ?? null : cell.after;
            if (!cell.edited && cell.sameFormula && before === after) continue;
            const name = rowName(newLabels, ref) ?? rowName(oldLabels, ref);
            const beforeText = oldEvaluation?.text;
            const afterText = newEvaluation?.text;
            const delta: Delta = {
                place: { format: 'xlsx', sheet, range: ref }, label: `Sheet ${sheet}, ${ref}`, before, after,
                ...(name === undefined ? {} : { name }),
                ...(beforeText === undefined ? {} : { beforeText }),
                ...(afterText === undefined ? {} : { afterText }),
            };
            if (cell.edited) changes.push(delta);
            else consequences.push({ delta, sheet, ref, formula });
        }
    }
    return { changes, consequences: consequenceOrder(consequences).map(index => consequences[index]!.delta) };
}
