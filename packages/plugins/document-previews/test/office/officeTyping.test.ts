import { expect, it, vi } from 'vitest';
import { computeSha256HexDigest } from '@happier-dev/plugin-sdk/protocol';
import type { OpenableContentRef, OpenableContentSaveResult, PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';

import type { OfficePlace } from '../../src/office/address.js';
import { createOfficeTyping } from '../../src/office/typing/createOfficeTyping.js';
import type { OfficeTypingAdapter } from '../../src/office/viewer/adapter.js';

type Value = string | number;
type Document = { cells: Record<string, Value>; paragraphs: string[] };
const ref: OpenableContentRef = { kind: 'workspaceFile', handle: 'doc' };
const cell = (range: string): OfficePlace => ({ format: 'xlsx', range, sheet: 'Prices' });
const para = (paragraph: number, text: string) => ({ format: 'docx', paragraph, text } as const);
const blank = { cells: { B6: 7, C6: 12, B7: 5 }, paragraphs: ['first', 'target', 'last'] };
const encode = (value: Document) => new TextEncoder().encode(JSON.stringify(value));
const decode = (value: Uint8Array): Document => JSON.parse(new TextDecoder().decode(value));
const revisionOf = (value: Uint8Array) => `workspace-file:${value.length}:${computeSha256HexDigest(value)}`;

async function setup(initial = blank, kept = false) {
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
            } else if (kept && revisionOf(saved) === revisionOf(bytes)) {
                result = confirmed;
            } else if (request.expectedRevision !== revisionOf(bytes)) {
                result = { status: 'changed', ...(kept ? { latest } : {}) };
            } else {
                bytes = saved;
                result = reply === 'lost' ? { status: 'unconfirmed', current: 'unknown', canApplyAgain: false }
                    : confirmed;
            }
            return result;
        }),
    };
    const asked: unknown[] = [];
    const adapter: OfficeTypingAdapter = {
        mark(marks) { asked.splice(0, asked.length, ...marks.map(({ kind, place }) => ({ kind, place }))); },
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
    };
    await adapter.open(original);
    const typing = createOfficeTyping({ adapter, host, ref: openedRef, bytes: original, revision: revisionOf(original), locale: 'nl-NL', onOpened: publish });
    return { typing, host, asked, copies, publish, openedRef, latest, savedRef, file: () => decode(bytes), viewer: () => document, lastBytes: () => bytes,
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
    expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({ revision }));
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
    const { typing, host, external, file, openedRef, latest, savedRef, publish } = await setup(blank, true);
    await typing.begin(cell('B6'));
    typing.type('19');
    const revision = external({ ...blank, cells: { B6: 9, C6: 14, B7: 25 } });
    await typing.save();
    expect(typing.get().phase).toMatchObject({ kind: 'changed', reviewing: false });
    await vi.waitFor(() => expect(typing.get().phase).toMatchObject({ kind: 'changed', reviewing: true, places: [{ now: '9' }] }));
    expect(host.statOpenableContent.mock.calls.map(([bound]) => bound)).toEqual([latest]);
    expect(host.readOpenableContent.mock.calls.map(([request]) => request.ref)).toEqual([latest]);
    await typing.useMine();
    expect(file().cells).toEqual({ B6: 19, B7: 25, C6: 24 });
    expect(host.saveOpenableContent.mock.calls[1][0]).toMatchObject({ ref: latest, expectedRevision: revision });
    await typing.begin(cell('B7'));
    typing.type('30');
    await typing.save();
    expect(host.saveOpenableContent.mock.calls.map(([request]) => request.ref)).toEqual([openedRef, latest, savedRef]);
    expect(publish).toHaveBeenLastCalledWith(expect.objectContaining({ ref: savedRef }));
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

it('keeps words through Save, reports breakage, and applies the offered number explicitly', async () => {
    const { typing, host, file } = await setup();
    await typing.begin(cell('B6'));
    typing.type('19 per bag');
    expect(host.saveOpenableContent).not.toHaveBeenCalled();
    await typing.save();
    expect(file().cells.C6).toBe('#VALUE!');
    expect(typing.get().phase).toMatchObject({ kind: 'saved', broken: { words: { number: { typed: '19' } } } });
    await typing.useNumber();
    expect(file().cells).toEqual({ B6: 19, B7: 5, C6: 24 });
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
    expect(publish).toHaveBeenCalledWith({ bytes: lastBytes(), revision: revisionOf(lastBytes()), ref });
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
    const { typing, host, external, publish, loseReply, lastBytes, latest, savedRef } = await setup(blank, true);
    await typing.begin(cell('B6'));
    typing.type('19');
    loseReply();
    await typing.save();
    expect(typing.get().phase.kind).toBe('unconfirmed');
    if (changedAfter) external({ ...blank, cells: { ...blank.cells, B6: 11 } });
    await typing.checkAgain();
    expect(host.saveOpenableContent.mock.calls.map(([request]) => request)).toEqual(Array(2).fill(host.saveOpenableContent.mock.calls[0][0]));
    if (changedAfter) {
        await typing.reviewLatest();
        expect(typing.get().phase).toMatchObject({ kind: 'changed', places: [{ now: '11' }] });
        expect(host.statOpenableContent.mock.calls[0][0]).toEqual(latest);
    } else {
        expect(typing.get().phase.kind).toBe('saved');
        expect(publish).toHaveBeenCalledWith(expect.objectContaining({ bytes: lastBytes(), ref: savedRef }));
        expect(host.statOpenableContent).not.toHaveBeenCalled();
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
    expect(publish).toHaveBeenCalledWith({ bytes: lastBytes(), revision, ref });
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
