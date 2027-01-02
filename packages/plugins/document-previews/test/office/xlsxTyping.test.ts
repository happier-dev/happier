import { readFile } from 'node:fs/promises';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { initWasm, openWorkbook } from '@betteroffice/xlsx';
import { beforeAll, expect, it } from 'vitest';

import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';

import { createOfficeTyping } from '../../src/office/typing/createOfficeTyping.js';
import { readCellInput } from '../../src/office/typing/cellInput.js';
import { xlsxTyping } from '../../src/office/typing/xlsx.js';

const input = { format: 'xlsx', sheet: 'Inputs', range: 'B6' } as const;

beforeAll(async () => { await initWasm(); });

async function withWorkbook(path: string, run: (typing: ReturnType<typeof xlsxTyping>, save: () => Uint8Array) => Promise<void>,
    prepare = (file: Uint8Array): Uint8Array => file) {
    const bytes = prepare(await readFile(new URL(path, import.meta.url)));
    const workbook = openWorkbook(bytes);
    const typing = xlsxTyping(() => workbook);
    typing.opened(bytes, new AbortController().signal);
    try {
        await run(typing, () => workbook.save());
    } finally {
        typing.dispose();
        workbook.dispose();
    }
}

it('keeps the original format and follows real workbook calculations through number and words edits', async () => {
    await withWorkbook('../fixtures/office/sheet-plain.xlsx', async (typing, save) => {
        const base = await typing.read(input);
        expect(base).toMatchObject({ ok: true, input: 'number', cellValue: 7 });
        if (!base.ok) throw new Error('Expected a writable number');
        for (const [typed, value] of [['19', 19], ['19,50', 19.5], ['19.50', 19.5], ['€19', 19], ['1.234,50', 1234.5]] as const) {
            expect(readCellInput(typed, base, 'nl-NL').value).toBe(value);
        }
        expect(readCellInput('1,234', base, 'nl-NL').value).toBe(1.234);
        expect(readCellInput('1,234', base, 'en-US').value).toBe(1234);
        const edit = (value: string | number) => ({
            kind: 'setCells', sheet: input.sheet, cells: [{ ref: input.range, value }],
        }) as const;
        const decimal = edit(readCellInput('19,50', base, 'nl-NL').value);
        await typing.edit(decimal);
        expect(await typing.following([decimal])).toEqual(expect.arrayContaining([
            expect.objectContaining({ place: { format: 'xlsx', sheet: 'Inputs', range: 'C6' }, broken: false }),
            expect.objectContaining({ place: { format: 'xlsx', sheet: 'Summary', range: 'A1' } }),
        ]));

        const saved = save();
        const reopened = openWorkbook(saved);
        const readback = xlsxTyping(() => reopened);
        readback.opened(saved, new AbortController().signal);
        try {
            expect(await readback.read(input)).toMatchObject({ ok: true, cellValue: 19.5, numberFormat: base.numberFormat });
        } finally {
            readback.dispose();
            reopened.dispose();
        }

        const words = readCellInput('19 per bag', base, 'nl-NL');
        expect(words).toEqual({ value: '19 per bag', words: { number: { typed: '19', shown: '19' } } });
        await typing.edit(edit(words.value));
        expect(await typing.following([edit(words.value)])).toEqual(expect.arrayContaining([
            expect.objectContaining({ place: { format: 'xlsx', sheet: 'Inputs', range: 'C6' }, broken: true }),
        ]));
        await typing.edit(edit(7));
        expect(await typing.following([edit(7)])).toEqual([]);
    });
});

it('refuses locked cells, formula cells and macros before typing', async () => {
    await withWorkbook('../fixtures/office/sheet-protected.xlsx', async typing => {
        expect(await typing.read(input)).toEqual({ ok: false, reason: 'locked' });
    });
    await withWorkbook('../fixtures/office/sheet-plain.xlsx', async typing => {
        expect(await typing.read({ ...input, range: 'C6' })).toEqual({ ok: false, reason: 'formula' });
    });
    await withWorkbook('./fixtures/sheet-macro.xlsm', async typing => {
        expect(await typing.read(input)).toEqual({ ok: false, reason: 'macros' });
    });
});

/** The same protected workbook, with B6 left open for typing. */
function withOpenCell(bytes: Uint8Array) {
    const parts = unzipSync(bytes);
    const change = (path: string, from: string, to: string) => {
        const text = strFromU8(parts[path]!);
        expect(text).toContain(from);
        parts[path] = strToU8(text.replace(from, to));
    };
    change('xl/styles.xml', '<cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>',
        '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyProtection="1"><protection locked="0"/></xf>');
    change('xl/worksheets/sheet1.xml', '<c r="B6">', '<c r="B6" s="1">');
    return zipSync(parts);
}

it('says before anybody types whether a workbook or its sheet takes no typing at all', async () => {
    await withWorkbook('./fixtures/sheet-macro.xlsm', async typing => {
        expect(await typing.cannotType('Inputs')).toEqual({ reason: 'macros' });
    });
    await withWorkbook('../fixtures/office/sheet-plain.xlsx', async typing => {
        expect(await typing.cannotType('Inputs')).toBeNull();
    });
    await withWorkbook('../fixtures/office/sheet-protected.xlsx', async typing => {
        expect(await typing.cannotType('Inputs')).toEqual({ reason: 'locked', sheet: 'Inputs' });
        // Only the sheet that is protected.
        expect(await typing.cannotType('Summary')).toBeNull();
    });
    await withWorkbook('../fixtures/office/sheet-protected.xlsx', async typing => {
        expect(await typing.cannotType('Inputs')).toBeNull();
        expect(await typing.read(input)).toMatchObject({ ok: true });
        expect(await typing.read({ ...input, range: 'B7' })).toEqual({ ok: false, reason: 'locked' });
    }, withOpenCell);
});

it('leaves a restored blank cell empty when another draft is saved', async () => {
    const bytes = await readFile(new URL('../fixtures/office/sheet-plain.xlsx', import.meta.url));
    const signal = new AbortController().signal;
    let workbook = openWorkbook(bytes);
    let submitted: Uint8Array | undefined;
    const adapter = {
        ...xlsxTyping(() => workbook),
        async open(content: Uint8Array) {
            workbook.dispose();
            workbook = openWorkbook(content);
            adapter.opened(content, signal);
        },
        async save() { return workbook.save(); },
    };
    const host = {
        async saveOpenableContent(request) {
            submitted = new Uint8Array(Buffer.from(request.base64, 'base64'));
            return { status: 'saved', revision: 'saved-revision' };
        },
        async statOpenableContent() { throw new Error('unexpected stat'); },
        async readOpenableContent() { throw new Error('unexpected read'); },
    } satisfies Pick<PluginUiHostApi, 'saveOpenableContent' | 'statOpenableContent' | 'readOpenableContent'>;
    try {
        adapter.opened(bytes, signal);
        const typing = createOfficeTyping({ adapter, host, ref: { kind: 'artifact', handle: 'opened' },
            bytes, revision: 'opened-revision', locale: 'nl-NL' });
        await typing.begin({ ...input, range: 'B50' });
        typing.type('temporary');
        typing.type('');
        await typing.begin(input);
        typing.type('19');
        await typing.save();
        expect(submitted).toBeDefined();
        const sheets = workbook.readCells({ ranges: [] });
        if (!sheets.ok) throw new Error('Expected to read workbook sheets');
        const result = workbook.readCells({ ranges: [{ sheetId: sheets.sheets[0].sheetId, range: { kind: 'a1', a1: 'B50' } }] });
        expect(result).toMatchObject({ ok: true, ranges: [{ cells: [[{ value: { kind: 'empty' } }]] }] });
    } finally {
        adapter.dispose();
        workbook.dispose();
    }
});

it.each([['"€"0', '€19'], ['"€"0.00', '€19.00']])('offers the number as the saved cell displays it with %s', async (format, shown) => {
    const original = openWorkbook(await readFile(new URL('../fixtures/office/sheet-plain.xlsx', import.meta.url)));
    original.setNumberFormat(0, input.range, { type: 'custom', pattern: format });
    const bytes = original.save();
    original.dispose();
    const signal = new AbortController().signal;
    let workbook = openWorkbook(bytes);
    const adapter = {
        ...xlsxTyping(() => workbook),
        async open(content: Uint8Array) {
            workbook.dispose();
            workbook = openWorkbook(content);
            adapter.opened(content, signal);
        },
        async save() { return workbook.save(); },
    };
    const host = {
        async saveOpenableContent() { return { status: 'saved', revision: 'saved-revision' }; },
        async statOpenableContent() { throw new Error('unexpected stat'); },
        async readOpenableContent() { throw new Error('unexpected read'); },
    } satisfies Pick<PluginUiHostApi, 'saveOpenableContent' | 'statOpenableContent' | 'readOpenableContent'>;
    let unsubscribe: (() => void) | undefined;
    try {
        adapter.opened(bytes, signal);
        const typing = createOfficeTyping({ adapter, host, ref: { kind: 'artifact', handle: 'opened' },
            bytes, revision: 'opened-revision', locale: 'nl-NL' });
        await typing.begin(input);
        const correction = Promise.withResolvers<void>();
        unsubscribe = typing.subscribe(() => {
            const { phase } = typing.get();
            if (phase.kind === 'saved' && phase.broken) correction.resolve();
        });
        typing.type('19 per bag');
        await typing.save();
        expect(await adapter.read(input, 'current')).toMatchObject({ shown: '19 per bag' });
        await correction.promise;
        expect(typing.get().phase).toMatchObject({
            kind: 'saved', broken: { words: { number: { typed: '19', shown } } },
        });
        await typing.useNumber();
        expect(await adapter.read(input, 'current')).toMatchObject({ shown });
    } finally {
        unsubscribe?.();
        adapter.dispose();
        workbook.dispose();
    }
});

it.each([
    { change: 'insertion', match: 'unique', relocatedRow: 7 },
    { change: 'insertion', match: 'duplicate', relocatedRow: 7 },
    { change: 'insertion', match: 'missing', relocatedRow: 7 },
    { change: 'removal', match: 'unique', relocatedRow: 5 },
] as const)('reviews the named row after $change ($match)', async ({ change, match, relocatedRow }) => {
    const seed = openWorkbook(await readFile(new URL('../fixtures/office/sheet-plain.xlsx', import.meta.url)));
    const info = seed.readCells({ ranges: [] });
    if (!info.ok) throw new Error(info.failure.code);
    const sheetId = info.sheets.find(sheet => sheet.name === input.sheet)!.sheetId;
    const target = (a1: string) => ({ sheetId, range: { kind: 'a1' as const, a1 } });
    const name = 'Porcelain';
    expect(seed.applyEdits({ expectVersion: info.version, steps: [
        { op: 'setCellInputs', target: target('A6'), inputs: [[name]] },
    ] }).ok).toBe(true);
    const bytes = seed.save();
    seed.dispose();
    const signal = new AbortController().signal;
    let workbook = openWorkbook(bytes);
    const adapter = {
        ...xlsxTyping(() => workbook),
        async open(content: Uint8Array) {
            workbook.dispose();
            workbook = openWorkbook(content);
            adapter.opened(content, signal);
        },
        async save() { return workbook.save(); },
    };
    const external = openWorkbook(bytes);
    try {
        adapter.opened(bytes, signal);
        const original = external.readCells({ ranges: [target('A6')] });
        if (!original.ok) throw new Error(original.failure.code);
        const shifted = external.applyEdits({ expectVersion: original.version, steps: [change === 'insertion'
            ? { op: 'insertRows', target: target('A6'), position: 'above' }
            : { op: 'deleteRows', target: target('A5') },
        ] });
        if (!shifted.ok) throw new Error(JSON.stringify(shifted.failure));
        const moved = external.applyEdits({ expectVersion: external.version(), steps: [
            { op: 'setCellInputs', target: target('A6:B6'), inputs: [[match === 'duplicate' ? 'Other product' : 'New product', '11']] },
            ...(match === 'unique' ? [] : [{ op: 'setCellInputs' as const, target: target(match === 'duplicate' ? 'A8' : 'A7'),
                inputs: [[match === 'duplicate' ? name : 'Replacement product']] }]),
        ] });
        if (!moved.ok) throw new Error(JSON.stringify(moved.failure));
        let current = external.save();
        const host = {
            async statOpenableContent() { return { status: 'ready', revision: 'moved', sizeBytes: current.length, contentClass: 'binary' }; },
            async readOpenableContent() { return { status: 'ready', revision: 'moved', content: { kind: 'base64', base64: Buffer.from(current).toString('base64') } }; },
            async saveOpenableContent(request) {
                if (request.expectedRevision !== 'moved') return { status: 'changed' };
                current = new Uint8Array(Buffer.from(request.base64, 'base64'));
                return { status: 'saved', revision: 'saved' };
            },
        } satisfies Pick<PluginUiHostApi, 'statOpenableContent' | 'readOpenableContent' | 'saveOpenableContent'>;
        const typing = createOfficeTyping({ adapter, host, ref: { kind: 'workspaceFile', handle: 'workbook' },
            bytes, revision: 'original', locale: 'nl-NL' });
        await typing.begin(input);
        typing.type('19');
        await typing.save();
        await typing.reviewLatest();
        const relocatedRange = `B${relocatedRow}`;
        const relocated = await adapter.read({ ...input, range: relocatedRange }, 'current');
        if (!relocated.ok) throw new Error('Expected to read the moved price');
        expect(typing.get().phase).toMatchObject({ kind: 'changed', reviewing: true, places: [{
            now: match === 'unique' ? relocated.shown : null,
        }] });
        await typing.useMine();
        expect(typing.get().drafts.map(draft => draft.typed)).toEqual(match === 'unique' ? [] : ['19']);
        const saved = openWorkbook(current);
        try {
            const cells = saved.readCells({ ranges: [target('B6'), target(relocatedRange)] });
            expect(cells).toMatchObject({ ok: true, ranges: [
                { cells: [[{ value: { kind: 'number', value: 11 } }]] },
                { cells: [[{ value: { kind: 'number', value: match === 'unique' ? 19 : 7 } }]] },
            ] });
        } finally { saved.dispose(); }
    } finally {
        adapter.dispose();
        workbook.dispose();
        external.dispose();
    }
});
