import { readFile } from 'node:fs/promises';
import { initWasm, openWorkbook } from '@betteroffice/xlsx';
import { expect, it, vi } from 'vitest';
import { computeSha256HexDigest } from '@happier-dev/plugin-sdk/protocol';
import type { OpenableContentRef, OpenableContentSaveResult, PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';

import type { OfficePlace } from '../../src/office/address.js';
import { createOfficeTyping } from '../../src/office/typing/createOfficeTyping.js';
import { xlsxTyping } from '../../src/office/typing/xlsx.js';
import type { OfficeMark, OfficeTypingAdapter } from '../../src/office/viewer/adapter.js';

type Value = string | number;
type Document = { cells: Record<string, Value>; paragraphs: string[] };
const ref: OpenableContentRef = { kind: 'workspaceFile', handle: 'doc' };
const cell = (range: string): OfficePlace => ({ format: 'xlsx', range, sheet: 'Prices' });
const para = (paragraph: number, text: string) => ({ format: 'docx', paragraph, text } as const);
const blank = { cells: { B6: 7, C6: 12, B7: 5 }, paragraphs: ['first', 'target', 'last'] };
const encode = (value: Document) => new TextEncoder().encode(JSON.stringify(value));
const decode = (value: Uint8Array): Document => JSON.parse(new TextDecoder().decode(value));
const revisionOf = (value: Uint8Array) => `workspace-file:${value.length}:${computeSha256HexDigest(value)}`;

async function setup(initial = blank, kept = false, canWrite?: () => boolean, by?: string) {
    const original = encode(initial);
    const openedRef: OpenableContentRef = kept ? { kind: 'artifact', handle: 'kept-original' } : ref;
    const latest: OpenableContentRef = { kind: 'artifact', handle: 'kept-latest' };
    const savedRef: OpenableContentRef = { kind: 'artifact', handle: 'kept-saved' };
    let bytes = original;
    function at(bound: OpenableContentRef) {
        return kept && bound.handle === openedRef.handle ? original : bytes;
    }
    let document = decode(bytes);
    let opened = decode(bytes);
    let reply: 'known' | 'lost' = 'known';
    let remainingRefusals = 0;
    const copies: Uint8Array[] = [];
    const publish = vi.fn();
    const host = {
        statOpenableContent: vi.fn<PluginUiHostApi['statOpenableContent']>(async bound => ({
            status: 'ready', sizeBytes: at(bound).length, contentClass: 'binary', mimeType: 'application/octet-stream',
            revision: revisionOf(at(bound)),
        })),
        readOpenableContent: vi.fn<PluginUiHostApi['readOpenableContent']>(async request => {
            const current = at(request.ref);
            return request.expectedRevision === revisionOf(current)
                ? { status: 'ready', revision: revisionOf(current), content: { kind: 'base64', base64: Buffer.from(current).toString('base64') } }
                : { status: 'changed' };
        }),
        saveOpenableContent: vi.fn<NonNullable<PluginUiHostApi['saveOpenableContent']>>(async request => {
            const saved = new Uint8Array(Buffer.from(request.base64, 'base64'));
            let result: OpenableContentSaveResult;
            const confirmed = { status: 'saved' as const, revision: revisionOf(saved), ...(kept ? { latest: savedRef } : {}) };
            if (request.as === 'copy') {
                copies.push(saved);
                result = { status: 'saved', revision: revisionOf(saved), name: 'copy' };
            } else if (request.expectedRevision !== revisionOf(bytes)) {
                result = { status: 'changed', ...(kept ? { latest } : {}), ...(by ? { by } : {}) };
            } else {
                bytes = saved;
                result = reply === 'lost' ? { status: 'unconfirmed', current: 'unknown', canApplyAgain: false }
                    : confirmed;
            }
            return result;
        }),
    };
    const asked: unknown[] = [];
    const adapter = {
        mark(marks: readonly OfficeMark[]) { asked.splice(0, asked.length, ...marks.map(({ kind, place }) => ({ kind, place }))); },
        async open(content) { document = decode(content); opened = decode(content); },
        async save() { return encode(document); },
        async read(place) {
            const value = place.format === 'xlsx' ? document.cells[place.range]
                : place.format === 'docx' ? document.paragraphs[place.paragraph] : undefined;
            if (value === undefined) return { ok: false, reason: 'unsupported' };
            return { ok: true, input: typeof value === 'number' ? 'number' : 'text', typed: String(value), shown: String(value),
                ...(place.format === 'xlsx' ? { cellValue: value } : {}) };
        },
        async edit(edit) {
            if (remainingRefusals > 0) {
                remainingRefusals -= 1;
                throw new Error('edit refused');
            }
            if (edit.kind === 'setCells') {
                for (const { ref, value } of edit.cells) if (typeof value === 'string' || typeof value === 'number') document.cells[ref] = value;
                document.cells.C6 = typeof document.cells.B6 === 'number' ? document.cells.B6 + 5 : '#VALUE!';
            } else if (edit.place.format === 'docx') {
                document.paragraphs[edit.place.paragraph] = edit.text;
            }
        },
        async following() {
            if (opened.cells.C6 === document.cells.C6) return [];
            return [{ place: cell('C6'), label: 'Prices, C6', before: String(opened.cells.C6),
                after: String(document.cells.C6), broken: document.cells.C6 === '#VALUE!', total: false }];
        },
        async paragraphs() {
            return document.paragraphs;
        },
    } satisfies OfficeTypingAdapter;
    const readFollowing = adapter.following;
    const following = vi.spyOn(adapter, 'following');
    await adapter.open(original);
    const typing = createOfficeTyping({ adapter, host, ref: openedRef, bytes: original, revision: revisionOf(original), locale: 'nl-NL', canWrite, onOpened: publish });
    return { typing, host, adapter, asked, holdFollowing: () => {
        const held = Promise.withResolvers<void>();
        following.mockImplementationOnce(async () => {
            const answer = readFollowing();
            await held.promise;
            return answer;
        });
        return held;
    }, copies, publish, openedRef, latest, savedRef, file: () => decode(bytes), viewer: () => document, lastBytes: () => bytes,
        external: (next: Document) => { bytes = encode(next); return revisionOf(bytes); },
        loseReply: () => { reply = 'lost'; }, refuseEdit: () => { remainingRefusals += 1; } };
}

it('keeps several drafts locally, drops a restored draft and cancels back to the exact original edition', async () => {
    const { typing, viewer, host, lastBytes, file } = await setup();
    const initialBytes = lastBytes();
    await typing.begin(cell('B6'));
    typing.type('19,50');
    await typing.begin(cell('B7'));
    typing.type('€19');
    await typing.begin(cell('B6'));
    expect(viewer().cells).toEqual({ B6: 19.5, B7: 19, C6: 24.5 });
    typing.type('7');
    await typing.begin(cell('B7'));
    expect(typing.get().drafts.map(draft => draft.place)).toEqual([cell('B7')]);
    await typing.cancel();
    expect(viewer()).toEqual(blank);
    expect(lastBytes()).toBe(initialBytes);
    expect(host.statOpenableContent).not.toHaveBeenCalled();
    expect(host.readOpenableContent).not.toHaveBeenCalled();
    expect(host.saveOpenableContent).not.toHaveBeenCalled();

    await typing.begin(cell('B6'));
    typing.type('€7.00');
    await typing.save();
    expect(typing.get().drafts).toEqual([]);
    expect(host.saveOpenableContent).not.toHaveBeenCalled();

    await typing.begin(cell('B6'));
    typing.type('19');
    await typing.save();
    expect(file().cells.B6).toBe(19);
    expect(host.saveOpenableContent).toHaveBeenCalledTimes(1);
    expect(host.saveOpenableContent.mock.calls[0][0].expectedRevision).toBe(revisionOf(initialBytes));
    expect(host.readOpenableContent).not.toHaveBeenCalled();
    await typing.begin(cell('B6'));
    typing.type('20');
    await typing.save();
    expect(file().cells.B6).toBe(20);
});

it('keeps a second writer, reapplies only to the reviewed revision, and copies the original draft after another conflict', async () => {
    const { typing, host, external, file, viewer, copies } = await setup();
    await typing.begin(cell('B6'));
    typing.type('19');
    external({ ...blank, cells: { B6: 9, C6: 14, B7: 25 } });
    await typing.save();
    expect(typing.get().phase).toMatchObject({ kind: 'changed', reviewing: false });
    expect(viewer().cells.B6).toBe(19);
    expect(file().cells.B7).toBe(25);
    await vi.waitFor(() => expect(typing.get().phase).toMatchObject({ kind: 'changed', reviewing: true, places: [{ now: '9' }] }));
    expect(host.statOpenableContent).toHaveBeenCalledTimes(1);
    expect(host.readOpenableContent).toHaveBeenCalledTimes(1);
    external({ ...blank, cells: { B6: 11, C6: 16, B7: 30 } });
    await typing.useMine();
    expect(typing.get().phase).toMatchObject({ kind: 'changed', reviewing: false });
    expect(file().cells.B7).toBe(30);
    await typing.reviewLatest();
    await typing.saveCopy();
    expect(decode(copies[0]).cells).toEqual({ B6: 19, C6: 24, B7: 5 });
    expect(file().cells).toEqual({ B6: 11, C6: 16, B7: 30 });
});

it.each([
    { title: 'the newer file already has the draft value', matching: true, second: false },
    { title: 'the newer file has a different value', matching: false, second: false },
    { title: 'only one of two drafts matches', matching: true, second: true },
])('reviews a changed kept file when $title', async ({ matching, second }) => {
    const { typing, host, external, latest, asked, publish, file, viewer } = await setup(blank, true, undefined, 'Sam');
    await typing.begin(cell('B6'));
    typing.type('19');
    if (second) {
        await typing.begin(cell('B7'));
        typing.type('21');
    }
    const cells = { B6: matching ? 19 : 9, C6: matching ? 24 : 14, B7: 25 };
    const revision = external({ ...blank, cells });
    await typing.save();
    await typing.reviewLatest();
    expect(host.saveOpenableContent).toHaveBeenCalledTimes(1);
    expect(viewer()).toEqual(file());
    if (matching && !second) {
        expect(typing.get()).toMatchObject({ phase: { kind: 'ready' }, drafts: [] });
        expect(asked).toEqual([]);
        expect(publish).toHaveBeenCalledWith(expect.objectContaining({ ref: latest, revision }), undefined);
    } else {
        const place = cell(second ? 'B7' : 'B6');
        const draft = { place, typed: second ? '21' : '19' };
        expect(typing.get().drafts).toEqual([expect.objectContaining(draft)]);
        expect(typing.get().phase).toMatchObject({ kind: 'changed', reviewing: true, by: 'Sam',
            places: [{ draft, now: second ? '25' : '9' }] });
        expect(asked).toEqual([{ kind: 'asked', place }]);
    }
});

it('tints the cell two people typed in until the person answers', async () => {
    const { typing, asked, external } = await setup();
    await typing.begin(cell('B6'));
    typing.type('19');
    external({ ...blank, cells: { B6: 9, C6: 14, B7: 25 } });
    await typing.save();
    await vi.waitFor(() => expect(typing.get().phase).toMatchObject({ kind: 'changed', reviewing: true }));
    expect(asked).toEqual([{ kind: 'asked', place: cell('B6') }]);
    await typing.useLatest();
    expect(asked).toEqual([]);
});

it('lets the person finish typing when somebody saves first, and shows both values at Save', async () => {
    const { typing, external, file, viewer } = await setup();
    await typing.begin(cell('B6'));
    typing.type('1');
    expect(typing.fileChanged(external({ ...blank, cells: { B6: 9, C6: 14, B7: 25 } }))).toBe(true);
    typing.type('19');
    expect(typing.get()).toMatchObject({ phase: { kind: 'ready' }, editing: { place: cell('B6') } });
    await typing.save();
    await vi.waitFor(() => expect(typing.get().phase).toMatchObject({ reviewing: true, places: [{ draft: { typed: '19' }, now: '9' }] }));
    expect(file().cells.B6).toBe(9);
    expect(viewer().cells.B6).toBe(9);
});

it('opens the version somebody saved meanwhile when the person cancels', async () => {
    const { typing, external, viewer, publish } = await setup();
    await typing.begin(cell('B6'));
    typing.type('19');
    const revision = external({ ...blank, cells: { B6: 9, C6: 14, B7: 25 } });
    typing.fileChanged(revision);
    await typing.cancel();
    expect(viewer().cells.B6).toBe(9);
    expect(typing.get()).toMatchObject({ phase: { kind: 'ready' }, drafts: [], editing: null });
    expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({ revision }), undefined);
});

it('closes the field at Save, so nothing typed afterwards is dropped silently', async () => {
    const { typing, file } = await setup();
    await typing.begin(cell('B6'));
    typing.type('19');
    const saved = typing.save();
    typing.type('195');
    expect(typing.get().editing).toMatchObject({ editable: { typed: '19' } });
    await saved;
    expect(file().cells.B6).toBe(19);
    expect(typing.get().phase).toEqual({ kind: 'saved' });
});

it('never writes an answer over a third version the person has not seen', async () => {
    const { typing, external, file } = await setup();
    await typing.begin(cell('B6'));
    typing.type('19');
    external({ ...blank, cells: { B6: 9, C6: 14, B7: 25 } });
    await typing.save();
    await vi.waitFor(() => expect(typing.get().phase).toMatchObject({ reviewing: true, places: [{ now: '9' }] }));
    const answered = typing.fileChanged(external({ ...blank, cells: { B6: 11, C6: 16, B7: 25 } }));
    expect(answered).toBe(true);
    // The press still belongs to the values shown before the third version arrived.
    await typing.useMine();
    expect(file().cells.B6).toBe(11);
    expect(typing.get().phase).toMatchObject({ reviewing: true, places: [{ draft: { typed: '19' }, now: '11' }] });
});

it('opens the newest version after a cancel or a saved copy, not the one read for comparing', async () => {
    const compared = await setup();
    await compared.typing.begin(cell('B6'));
    compared.typing.type('19');
    compared.external({ ...blank, cells: { B6: 9, C6: 14, B7: 25 } });
    await compared.typing.save();
    await vi.waitFor(() => expect(compared.typing.get().phase).toMatchObject({ reviewing: true }));
    compared.external({ ...blank, cells: { B6: 11, C6: 16, B7: 25 } });
    await compared.typing.cancel();
    expect(compared.viewer().cells.B6).toBe(11);

    const copied = await setup();
    await copied.typing.begin(cell('B6'));
    copied.typing.type('19');
    const copy = copied.typing.saveCopy();
    copied.typing.fileChanged(copied.external({ ...blank, cells: { B6: 11, C6: 16, B7: 25 } }));
    await copy;
    expect(copied.viewer().cells.B6).toBe(11);
});

it('reviews and saves through the new kept-file handle while the original still reads its old edition', async () => {
    const { typing, host, external, file, openedRef, latest, savedRef, publish } = await setup(blank, true, undefined, 'Sam');
    await typing.begin(cell('B6'));
    typing.type('19');
    const revision = external({ ...blank, cells: { B6: 9, C6: 14, B7: 25 } });
    await typing.save();
    expect(typing.get().phase).toMatchObject({ kind: 'changed', reviewing: false, by: 'Sam' });
    await vi.waitFor(() => expect(typing.get().phase).toMatchObject({ kind: 'changed', reviewing: true, by: 'Sam', places: [{ now: '9' }] }));
    expect(host.statOpenableContent.mock.calls.map(([bound]) => bound)).toEqual([latest]);
    expect(host.readOpenableContent.mock.calls.map(([request]) => request.ref)).toEqual([latest]);
    await typing.useMine();
    expect(file().cells).toEqual({ B6: 19, B7: 25, C6: 24 });
    expect(host.saveOpenableContent.mock.calls[1][0]).toMatchObject({ ref: latest, expectedRevision: revision });
    await typing.begin(cell('B7'));
    typing.type('30');
    await typing.save();
    expect(host.saveOpenableContent.mock.calls.map(([request]) => request.ref)).toEqual([openedRef, latest, savedRef]);
    expect(publish).toHaveBeenLastCalledWith(
        expect.objectContaining({ ref: savedRef }),
        host.saveOpenableContent.mock.calls[2][0].expectedRevision,
    );
    expect(file().cells.B7).toBe(30);
});

it('takes the existing file refresh into review and rebases Word only at an unambiguous original paragraph', async () => {
    const original = { ...blank, paragraphs: ['first', 'target', 'old duplicate'] };
    const { typing, external, file } = await setup(original);
    await typing.begin(para(1, 'target'));
    typing.type('my correction');
    await typing.begin(para(2, 'old duplicate'));
    typing.type('my duplicate correction');
    const changed = external({ ...blank, paragraphs: ['inserted', 'old duplicate', 'other', 'target', 'old duplicate'] });
    expect(typing.fileChanged(changed)).toBe(true);
    await typing.save();
    await typing.reviewLatest();
    expect(typing.get().phase).toMatchObject({ kind: 'changed', reviewing: true,
        places: [{ now: 'target' }, { now: null }] });
    await typing.useMine();
    expect(file().paragraphs).toEqual(['inserted', 'old duplicate', 'other', 'my correction', 'old duplicate']);
    expect(typing.get().drafts).toMatchObject([{ typed: 'my duplicate correction' }]);
    await typing.useLatest();
    expect(typing.get().drafts).toHaveLength(0);
});

const settle = () => new Promise<void>(resolve => setImmediate(resolve));

it.each(['save', 'saveCopy', 'cancel'] as const)('%s settles while a numeric hint is held and ignores its late answer', async action => {
    const { typing, holdFollowing, file, copies, viewer } = await setup();
    const hint = holdFollowing();
    await typing.begin(cell('B6'));
    typing.type('19');
    const done = typing[action]();
    try {
        await settle();
        expect(typing.get()).toMatchObject({ phase: { kind: action === 'cancel' ? 'ready' : 'saved' }, drafts: [], following: [] });
        expect(file().cells.B6).toBe(action === 'save' ? 19 : 7);
        expect(viewer().cells.B6).toBe(action === 'save' ? 19 : 7);
        if (action === 'saveCopy') expect(decode(copies[0]).cells.B6).toBe(19);
    } finally {
        hint.resolve();
        await done;
    }
    await settle();
    expect(typing.get().following).toEqual([]);
});

it.each([['the same cell keeps it', 'B6', [{ place: cell('B6'), typed: '19' }], '19'], ['no other cell gets it', 'B7', [], '5']] as const)(
    'typing while a pressed cell is still read: %s', async (_case, pressed, drafts, shown) => {
        const { typing, adapter } = await setup();
        await typing.begin(cell('B6'));
        const held = Promise.withResolvers<void>();
        const read = adapter.read;
        vi.spyOn(adapter, 'read').mockImplementationOnce(async place => {
            await held.promise;
            return read(place);
        });
        const press = typing.begin(cell(pressed));
        await settle();
        typing.type('19');
        await settle();
        held.resolve();
        await press;
        await settle();
        expect(typing.get().drafts).toMatchObject(drafts);
        expect(typing.get().editing).toMatchObject({ place: cell(pressed), editable: { ok: true, typed: shown } });
    });

it('keeps the newer hint when the older typed value finishes last', async () => {
    const { typing, holdFollowing } = await setup();
    const first = holdFollowing();
    const second = holdFollowing();
    await typing.begin(cell('B6'));
    typing.type('19');
    await settle();
    typing.type('20');
    await settle();
    try {
        expect(typing.get()).toMatchObject({ drafts: [{ typed: '20' }], following: [] });
        second.resolve();
        await settle();
        expect(typing.get().following).toMatchObject([{ after: '25' }]);
    } finally {
        first.resolve();
        second.resolve();
        await settle();
    }
    expect(typing.get().following).toMatchObject([{ after: '25' }]);
});

it('drops a held hint when a newer file edition arrives', async () => {
    const { typing, holdFollowing, external } = await setup();
    const hint = holdFollowing();
    await typing.begin(cell('B6'));
    typing.type('19');
    await settle();
    typing.fileChanged(external({ ...blank, cells: { B6: 9, C6: 14, B7: 25 } }));
    hint.resolve();
    await settle();
    expect(typing.get()).toMatchObject({ phase: { kind: 'ready' }, drafts: [{ typed: '19' }], following: [] });
});

it('leaves the typed draft and Save usable after a failed hint', async () => {
    const { typing, holdFollowing, file } = await setup();
    const hint = holdFollowing();
    await typing.begin(cell('B6'));
    typing.type('19');
    await settle();
    hint.reject(new Error('hint calculation failed'));
    await settle();
    expect(typing.get()).toMatchObject({ phase: { kind: 'ready' }, drafts: [{ typed: '19' }], following: [] });
    await typing.save();
    expect(file().cells.B6).toBe(19);
    expect(typing.get().phase).toEqual({ kind: 'saved' });
});

it('completes saving words while the answer is held and offers the correction when it arrives', async () => {
    const { typing, host, file, publish, holdFollowing } = await setup();
    const hint = holdFollowing();
    await typing.begin(cell('B6'));
    typing.type('19 per bag');
    expect(host.saveOpenableContent).not.toHaveBeenCalled();
    const saved = typing.save();
    try {
        expect(await Promise.race([saved.then(() => 'saved'), settle()])).toBe('saved');
        expect(file().cells.C6).toBe('#VALUE!');
        expect(publish).toHaveBeenCalledOnce();
        expect(typing.get().phase).toEqual({ kind: 'saved' });
    } finally {
        hint.resolve();
        await saved;
    }
    await settle();
    expect(typing.get().phase).toMatchObject({ kind: 'saved', broken: { words: { number: { typed: '19' } } } });
    await typing.useNumber();
    expect(file().cells).toEqual({ B6: 19, B7: 5, C6: 24 });
});

it('drops the saved words correction while opening the next field', async () => {
    const { typing, holdFollowing, adapter } = await setup();
    const hint = holdFollowing();
    await typing.begin(cell('B6'));
    typing.type('19 per bag');
    await typing.save();
    expect(typing.get().phase).toEqual({ kind: 'saved' });

    const read = adapter.read;
    const reading = Promise.withResolvers<void>();
    const releaseRead = Promise.withResolvers<void>();
    vi.spyOn(adapter, 'read').mockImplementationOnce(async place => {
        reading.resolve();
        await releaseRead.promise;
        return read(place);
    });
    const next = typing.begin(cell('B7'));
    try {
        await reading.promise;
        hint.resolve();
        await settle();
        expect(typing.get().phase).toEqual({ kind: 'saved' });
    } finally {
        releaseRead.resolve();
        await next;
    }
    expect(typing.get().editing).toMatchObject({ place: cell('B7'), editable: { typed: '5' } });
});

it('keeps the draft ready to retry when the computer goes away after pressing Save', async () => {
    let canWrite = true;
    const { typing, host, file, viewer } = await setup(blank, false, () => canWrite);
    await typing.begin(cell('B6'));
    typing.type('19');
    await settle();

    const saved = typing.save();
    expect(typing.get().phase.kind).toBe('saving');
    canWrite = false;
    await saved;
    expect(typing.get()).toMatchObject({ phase: { kind: 'ready' }, drafts: [{ typed: '19' }] });
    expect(host.saveOpenableContent).not.toHaveBeenCalled();
    expect(viewer().cells.B6).toBe(19);
    expect(file().cells.B6).toBe(7);

    canWrite = true;
    await typing.save();
    expect(typing.get()).toMatchObject({ phase: { kind: 'saved' }, drafts: [] });
    expect(file().cells.B6).toBe(19);
});

it('offers the words correction after retrying a save paused by an offline computer', async () => {
    let canWrite = true;
    const { typing, host, file, holdFollowing } = await setup(blank, false, () => canWrite);
    const hint = holdFollowing();
    await typing.begin(cell('B6'));
    typing.type('19 per bag');
    await settle();

    const saved = typing.save();
    canWrite = false;
    await saved;
    expect(typing.get()).toMatchObject({ phase: { kind: 'ready' }, drafts: [{ typed: '19 per bag' }] });
    expect(host.saveOpenableContent).not.toHaveBeenCalled();

    canWrite = true;
    await typing.save();
    expect(file().cells.C6).toBe('#VALUE!');
    expect(typing.get().phase).toEqual({ kind: 'saved' });
    hint.resolve();
    await settle();
    expect(typing.get().phase).toMatchObject({ kind: 'saved', broken: { words: { number: { typed: '19' } } } });
});

it('cancels after saving words while the answer is still held', async () => {
    const { typing, holdFollowing, viewer } = await setup();
    const hint = holdFollowing();
    await typing.begin(cell('B6'));
    typing.type('19 per bag');
    const saved = typing.save();
    try {
        await settle();
        const cancelled = typing.cancel();
        expect(await Promise.race([cancelled.then(() => 'cancelled'), settle()])).toBe('cancelled');
        expect(typing.get().phase).toEqual({ kind: 'ready' });
        expect(viewer().cells.B6).toBe('19 per bag');
    } finally {
        hint.resolve();
        await saved;
    }
    await settle();
    expect(typing.get().phase).toEqual({ kind: 'ready' });
});

it('leaves a newer revision to the page refresh while the saved words answer is held', async () => {
    const { typing, holdFollowing, external, publish } = await setup();
    const hint = holdFollowing();
    await typing.begin(cell('B6'));
    typing.type('19 per bag');
    const saved = typing.save();
    try {
        await settle();
        const newer = external({ ...blank, cells: { B6: 29, C6: 34, B7: 5 } });
        expect(typing.fileChanged(newer)).toBe(false);
    } finally {
        hint.resolve();
        await saved;
    }
    await settle();
    expect(publish).toHaveBeenCalledOnce();
    expect(typing.get().phase).toEqual({ kind: 'saved' });
});

it('omits restored formula ranges from later consequence reads', async () => {
    await initWasm();
    const seed = await readFile(new URL('../fixtures/office/sheet-plain.xlsx', import.meta.url));
    const workbook = openWorkbook(seed);
    const input = { format: 'xlsx', range: 'B6', sheet: 'Inputs' } as const;
    const readCells = vi.fn(workbook.readCells.bind(workbook));
    const adapter = xlsxTyping(() => ({
        readCells, applyEdits: workbook.applyEdits.bind(workbook),
        validateEdits: workbook.validateEdits.bind(workbook), exportStructured: workbook.exportStructured.bind(workbook),
    }));
    const edit = (value: number, ref: string = input.range) => ({
        kind: 'setCells', sheet: input.sheet, cells: [{ ref, value }],
    }) as const;
    try {
        const info = workbook.readCells({ ranges: [] });
        if (!info.ok) throw new Error(info.failure.code);
        const sheetId = info.sheets.find(sheet => sheet.name === input.sheet)!.sheetId;
        expect(workbook.applyEdits({ expectVersion: info.version, steps: [{ op: 'setCellInputs',
            target: { sheetId, range: { kind: 'a1', a1: 'B50:C50' } }, inputs: [['1', '=B50+1']],
        }] }).ok).toBe(true);
        adapter.opened(workbook.save(), new AbortController().signal);
        await adapter.edit(edit(19));
        expect(await adapter.following([edit(19)])).toEqual(expect.arrayContaining([
            expect.objectContaining({ place: { ...input, range: 'C6' } }),
        ]));
        await adapter.edit(edit(7));
        expect(await adapter.following([edit(7)])).toEqual([]);

        await adapter.edit(edit(2, 'B50'));
        readCells.mockClear();
        expect(await adapter.following([edit(2, 'B50')])).toMatchObject([{ place: { ...input, range: 'C50' }, after: '3' }]);
        const ranges = readCells.mock.calls.flatMap(([request]) => request.ranges);
        expect(ranges).toContainEqual({ sheetId, range: { kind: 'a1', a1: 'C50' } });
        expect(ranges).not.toContainEqual({ sheetId, range: { kind: 'a1', a1: 'C6' } });
    } finally {
        adapter.dispose();
        workbook.dispose();
    }
});

it.each(['save', 'cancel'] as const)('can %s after a refused write while the words answer is held', async action => {
    const { typing, host, holdFollowing, file, viewer } = await setup();
    const hint = holdFollowing();
    const refusal = { status: 'refused', errorCode: 'permission_denied' } as const;
    host.saveOpenableContent.mockResolvedValueOnce(refusal);
    await typing.begin(cell('B6'));
    typing.type('19 per bag');
    const saved = typing.save();
    let next: Promise<void> | undefined;
    try {
        expect(await Promise.race([saved.then(() => 'refused'), settle()])).toBe('refused');
        expect(typing.get()).toMatchObject({ phase: { kind: 'refused', result: refusal }, drafts: [{ typed: '19 per bag' }] });
        expect(viewer().cells.B6).toBe('19 per bag');
        expect(file().cells.B6).toBe(7);
        next = typing[action]();
        expect(await Promise.race([next.then(() => 'done'), settle()])).toBe('done');
        expect(typing.get()).toMatchObject({ phase: { kind: action === 'save' ? 'saved' : 'ready' }, drafts: [] });
        expect(viewer().cells.B6).toBe(action === 'save' ? '19 per bag' : 7);
        expect(file().cells.B6).toBe(action === 'save' ? '19 per bag' : 7);
    } finally {
        hint.resolve();
        await saved;
        await next;
    }
});

it('finishes saving words without a broken card if the hint fails', async () => {
    const { typing, holdFollowing, file } = await setup();
    const hint = holdFollowing();
    await typing.begin(cell('B6'));
    typing.type('19 per bag');
    const saved = typing.save();
    await settle();
    hint.reject(new Error('hint calculation failed'));
    await saved;
    expect(file().cells.B6).toBe('19 per bag');
    expect(typing.get().phase).toEqual({ kind: 'saved' });
});

it('keeps an offered number as a draft if a second writer saves before Use number', async () => {
    const { typing, host, file, external } = await setup();
    await typing.begin(cell('B6'));
    typing.type('19 per bag');
    await typing.save();
    const other = { ...file(), cells: { ...file().cells, B7: 25 } };
    external(other);
    await typing.useNumber();
    expect(file()).toEqual(other);
    expect(typing.get()).toMatchObject({ phase: { kind: 'changed' }, drafts: [{ typed: '19' }] });
    await typing.reviewLatest();
    await typing.useMine();
    expect(file().cells).toEqual({ B6: 19, B7: 25, C6: 24 });
    expect(host.saveOpenableContent).toHaveBeenCalledTimes(3);
});

it('reconciles an unconfirmed replacement from stat and adopts the exact submitted bytes without replaying it', async () => {
    const { typing, host, publish, lastBytes, loseReply } = await setup();
    loseReply();
    await typing.begin(cell('B6'));
    typing.type('19');
    await typing.save();
    expect(typing.get().phase).toMatchObject({ kind: 'unconfirmed' });
    await typing.save();
    expect(host.saveOpenableContent).toHaveBeenCalledTimes(1);
    await typing.checkAgain();
    expect(typing.get().phase).toEqual({ kind: 'saved' });
    expect(publish).toHaveBeenCalledWith({ bytes: lastBytes(), revision: revisionOf(lastBytes()), ref }, revisionOf(encode(blank)));
    expect(host.saveOpenableContent).toHaveBeenCalledTimes(1);
    expect(host.readOpenableContent).not.toHaveBeenCalled();
});

it('retries a known original edition only when the person presses Save again', async () => {
    const { typing, host, file } = await setup();
    host.saveOpenableContent.mockResolvedValueOnce({ status: 'unconfirmed', current: 'original', canApplyAgain: false });
    await typing.begin(cell('B6'));
    typing.type('19');
    await typing.save();
    expect(typing.get().phase).toMatchObject({ kind: 'unconfirmed', current: 'original' });
    expect(file().cells.B6).toBe(7);
    expect(host.saveOpenableContent).toHaveBeenCalledTimes(1);
    await typing.save();
    expect(file().cells.B6).toBe(19);
    expect(typing.get().phase).toEqual({ kind: 'saved' });
});

it('retries Use mine against the reviewed edition after the host refuses it', async () => {
    const { typing, host, external, file } = await setup();
    await typing.begin(cell('B6'));
    typing.type('19');
    external({ ...blank, cells: { B6: 11, B7: 25, C6: 16 } });
    await typing.save();
    await typing.reviewLatest();
    host.saveOpenableContent.mockResolvedValueOnce({ status: 'refused', errorCode: 'permission_denied' });
    await typing.useMine();
    expect(typing.get().phase.kind).toBe('refused');
    await typing.save();
    expect(file().cells).toEqual({ B6: 19, B7: 25, C6: 24 });
    expect(typing.get().phase.kind).toBe('saved');
});

it('repeats Use mine when the file could not be made the first time', async () => {
    const { typing, host, adapter, external, file } = await setup();
    await typing.begin(cell('B6'));
    typing.type('19');
    external({ ...blank, cells: { B6: 11, B7: 25, C6: 16 } });
    await typing.save();
    await typing.reviewLatest();
    host.saveOpenableContent.mockClear();
    vi.spyOn(adapter, 'save').mockRejectedValueOnce(new Error('the viewer could not write the file'));
    await typing.useMine();
    expect(typing.get().phase.kind).toBe('refused');
    expect(host.saveOpenableContent).not.toHaveBeenCalled();
    await Promise.all([typing.save(), typing.save()]);
    expect(host.saveOpenableContent).toHaveBeenCalledTimes(1);
    expect(file().cells).toEqual({ B6: 19, B7: 25, C6: 24 });
    expect(typing.get().phase.kind).toBe('saved');
});

it.each([false, true])('retries a refused copy without replacing the open file (reviewed: %s)', async reviewed => {
    const { typing, host, external, file, copies } = await setup();
    await typing.begin(cell('B6'));
    typing.type('19');
    if (reviewed) {
        external({ ...blank, cells: { B6: 11, B7: 25, C6: 16 } });
        await typing.save();
        await typing.reviewLatest();
    }
    host.saveOpenableContent.mockResolvedValueOnce({ status: 'refused', errorCode: 'permission_denied' });
    await typing.saveCopy();
    expect(typing.get().phase.kind).toBe('refused');
    if (!reviewed) typing.type('21');
    await typing.save();
    expect(copies.map(copy => decode(copy).cells)).toEqual([
        { B6: reviewed ? 19 : 21, B7: 5, C6: reviewed ? 24 : 26 },
    ]);
    expect(file().cells.B6).toBe(reviewed ? 11 : 7);
});

it.each([false, true])('checks an unconfirmed kept replacement through the guarded request (second writer: %s)', async changedAfter => {
    const { typing, host, external, publish, loseReply, lastBytes, latest } = await setup(blank, true);
    await typing.begin(cell('B6'));
    typing.type('19');
    loseReply();
    await typing.save();
    expect(typing.get().phase.kind).toBe('unconfirmed');
    if (changedAfter) external({ ...blank, cells: { ...blank.cells, B6: 11 } });
    await typing.checkAgain();
    expect(host.saveOpenableContent.mock.calls.map(([request]) => request)).toEqual(Array(2).fill(host.saveOpenableContent.mock.calls[0][0]));
    await typing.reviewLatest();
    expect(host.statOpenableContent.mock.calls[0][0]).toEqual(latest);
    if (changedAfter) {
        expect(typing.get().phase).toMatchObject({ kind: 'changed', places: [{ now: '11' }] });
    } else {
        expect(typing.get()).toMatchObject({ phase: { kind: 'ready' }, drafts: [] });
        expect(publish).toHaveBeenCalledWith(expect.objectContaining({ bytes: lastBytes(), ref: latest }), undefined);
    }
});

it('describes a lost copy explicitly and lets the person save a copy again', async () => {
    const { typing, host, copies, file } = await setup();
    await typing.begin(cell('B6'));
    typing.type('19');
    host.saveOpenableContent.mockResolvedValueOnce({ status: 'unconfirmed', current: 'unknown', canApplyAgain: false });
    await typing.saveCopy();
    expect(typing.get().phase).toMatchObject({ kind: 'unconfirmed', as: 'copy' });
    await typing.checkAgain();
    await typing.save();
    await typing.applyAgain();
    expect(host.saveOpenableContent).toHaveBeenCalledTimes(1);
    await typing.saveCopy();
    expect(copies.map(copy => decode(copy).cells.B6)).toEqual([19]);
    expect(file().cells.B6).toBe(7);
});

it.each(['save', 'saveCopy'] as const)('writes once when %s is pressed twice and its reply is lost or refused', async action => {
    for (const reply of [{ status: 'unconfirmed', current: 'original', canApplyAgain: false },
        { status: 'refused', errorCode: 'approval_required', approvalArtifactId: 'approval' }] as const) {
        const { typing, host } = await setup();
        await typing.begin(cell('B6'));
        typing.type('19');
        host.saveOpenableContent.mockResolvedValueOnce(reply);
        await Promise.all([typing[action](), typing[action]()]);
        expect(typing.get().phase.kind).toBe(reply.status);
        expect(typing.get().drafts).toMatchObject([{ typed: '19' }]);
        expect(host.saveOpenableContent).toHaveBeenCalledTimes(1);

        // Seeing that answer and pressing again twice is one more try.
        await Promise.all([typing[action](), typing[action]()]);
        expect(host.saveOpenableContent).toHaveBeenCalledTimes(2);
        expect(typing.get().phase.kind).toBe('saved');
    }
});

it('repeats a failed save with what the person typed last', async () => {
    const { typing, host, file } = await setup();
    await typing.begin(cell('B6'));
    typing.type('19');
    host.saveOpenableContent.mockRejectedValueOnce(new Error('connection lost'));
    host.statOpenableContent.mockResolvedValueOnce({ status: 'unavailable' });
    await typing.save();
    await typing.checkAgain();
    expect(typing.get().drafts).toMatchObject([{ typed: '19' }]);
    await typing.checkAgain();
    expect(typing.get().phase).toMatchObject({ kind: 'unconfirmed', current: 'original' });
    await Promise.all([typing.save(), typing.save()]);
    expect(file().cells.B6).toBe(19);
    expect(host.saveOpenableContent).toHaveBeenCalledTimes(2);
});

it('adopts the approved bytes observed by refresh without a host read or another save', async () => {
    const { typing, host, external, publish, lastBytes } = await setup();
    await typing.begin(cell('B6'));
    typing.type('19');
    host.saveOpenableContent.mockResolvedValueOnce({ status: 'refused', errorCode: 'approval_required', approvalArtifactId: 'approval' });
    await typing.save();
    expect(typing.get().drafts).toMatchObject([{ typed: '19' }]);
    const request = host.saveOpenableContent.mock.calls[0][0];
    const revision = external(decode(Buffer.from(request.base64, 'base64')));
    expect(typing.fileChanged(revision)).toBe(true);
    await vi.waitFor(() => expect(typing.get().phase.kind).toBe('saved'));
    expect(typing.get().drafts).toEqual([]);
    expect(host.saveOpenableContent).toHaveBeenCalledTimes(1);
    expect(host.readOpenableContent).not.toHaveBeenCalled();
    expect(publish).toHaveBeenCalledWith({ bytes: lastBytes(), revision, ref }, revisionOf(encode(blank)));
});

it('keeps the last applied draft when the adapter rejects queued keystrokes', async () => {
    const { typing, viewer, host, refuseEdit } = await setup();
    await typing.begin(cell('B6'));
    typing.type('19');
    await typing.begin(cell('B6'));
    refuseEdit();
    refuseEdit();
    typing.type('20');
    typing.type('21');
    await vi.waitFor(() => expect(typing.get().editing?.editable).toMatchObject({ typed: '19' }));
    expect(typing.get()).toMatchObject({ phase: { kind: 'ready' }, drafts: [{ typed: '19' }] });
    expect(viewer().cells.B6).toBe(19);
    expect(host.saveOpenableContent).not.toHaveBeenCalled();
});

it('shows a typed host rejection as refused and retries the newer replacement draft', async () => {
    const { typing, host, file } = await setup();
    await typing.begin(cell('B6'));
    typing.type('19');
    host.saveOpenableContent.mockRejectedValueOnce({ code: 'permission_denied' });
    await typing.save();
    expect(typing.get().phase).toEqual({ kind: 'refused', result: { status: 'refused', errorCode: 'permission_denied' } });
    typing.type('21');
    await typing.save();
    expect(file().cells.B6).toBe(21);
});

it('says saved as soon as the file is, also while it is drawn anew and when that fails', async () => {
    const { typing, adapter, file, publish } = await setup();
    await typing.begin(para(1, 'target'));
    typing.type('We pay the postage');
    const drawing = Promise.withResolvers<void>();
    vi.spyOn(adapter, 'open').mockReturnValueOnce(drawing.promise);
    const saving = typing.save();
    await vi.waitFor(() => expect(typing.get()).toMatchObject({ phase: { kind: 'saved' }, drafts: [] }));
    expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({ revision: revisionOf(encode(file())) }), revisionOf(encode(blank)));
    const recorded = vi.spyOn(console, 'warn').mockImplementation(() => {});
    drawing.reject(new Error('the viewer is gone, "We pay the postage"'));
    await saving;
    expect(recorded.mock.calls.flat().join(' ')).not.toContain('postage');
    recorded.mockRestore();
    expect(typing.get()).toMatchObject({ phase: { kind: 'saved' }, drafts: [] });
    expect(file().paragraphs[1]).toBe('We pay the postage');
});

it('records where an unexpected failure came from without the words, and keeps them to be saved again', async () => {
    const { typing, adapter, file } = await setup();
    await typing.begin(para(1, 'target'));
    typing.type('We pay the postage');
    const recorded = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(adapter, 'save').mockRejectedValueOnce(new TypeError('no place for "We pay the postage"\nWe pay the postage'));
    await typing.save();
    const said = recorded.mock.calls.flat().join(' ');
    recorded.mockRestore();
    expect(said).toMatch(/office_typing_unavailable TypeError\s+at .*officeTyping\.test/su);
    expect(said).not.toContain('postage');
    expect(typing.get()).toMatchObject({ phase: { kind: 'refused' }, drafts: [{ typed: 'We pay the postage' }] });
    await typing.save();
    expect(file().paragraphs[1]).toBe('We pay the postage');
});

it('keeps the draft on denied approval and only adopts the portion subsequently approved', async () => {
    const { typing, host, external, viewer, file } = await setup();
    await typing.begin(cell('B6'));
    typing.type('19');
    host.saveOpenableContent.mockResolvedValueOnce({ status: 'refused', errorCode: 'approval_required', approvalArtifactId: 'denied' });
    await typing.save();
    host.saveOpenableContent.mockResolvedValueOnce({ status: 'refused', errorCode: 'permission_denied' });
    await typing.save();
    expect(typing.get().drafts).toMatchObject([{ typed: '19' }]);
    expect(file().cells.B6).toBe(7);
    host.saveOpenableContent.mockResolvedValueOnce({ status: 'refused', errorCode: 'approval_required', approvalArtifactId: 'approved' });
    await typing.save();
    const request = host.saveOpenableContent.mock.lastCall![0];
    typing.type('23');
    expect(typing.fileChanged(external(decode(Buffer.from(request.base64, 'base64'))))).toBe(true);
    await vi.waitFor(() => expect(typing.get()).toMatchObject({ phase: { kind: 'ready' }, drafts: [{ before: '19', typed: '23' }] }));
    expect(viewer().cells.B6).toBe(23);
    await typing.save();
    expect(file().cells.B6).toBe(23);
});
