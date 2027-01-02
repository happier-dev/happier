// @vitest-environment jsdom
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { HostedFileHead, HostedFileHeadPress, RenderContext } from '@happier-dev/plugin-sdk/ui';

import type { OfficeRemarks, OfficeSelection, OfficeWorkbookFind } from '../src/office/viewer/adapter.js';
import type { OfficeCannotType } from '../src/office/typing/typing.js';
import type { OfficeDocumentOptions } from '../src/office/page/useOfficeDocument.js';
import { officeSurface } from '../src/ui/office/OfficePage.js';
import { computeSha256HexDigest } from '@happier-dev/plugin-sdk/protocol';
import { createSurfaceContextFixture } from '../../../plugin-sdk/src/ui/surfaceContext.fixture.js';

const source = { kind: 'workspaceFile', workspaceId: 'ws', machineId: 'machine', path: 'prices.xlsx' } as const;
const file = { source, ref: { kind: 'workspaceFile', handle: 'opaque' }, format: 'xlsx' } as const;
const place = { format: 'xlsx', sheet: 'Prices', range: 'B4' } as const;
// The viewer fixture encodes its single cell directly. The typing owner passes these bytes to Files.
const workbook = (value: string) => new Uint8Array(Buffer.from(value, 'utf8'));
const artifactRevision = (version: number, bytes: Uint8Array) => `artifact:${version}:${computeSha256HexDigest(bytes)}`;
const lost = { id: 2, author: 'Ada', date: null, text: 'Nobody finds my place.', reply: false, resolved: false };
const roots = new Map<ReturnType<typeof createRoot>, HTMLElement>();

function pageIs(width: 'wide' | 'narrow') {
    window.matchMedia = vi.fn((query: string) => ({ matches: width === 'narrow' || !query.includes('max-width'), addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList);
}

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    pageIs('wide');
});

afterEach(async () => {
    await act(async () => { for (const root of roots.keys()) root.unmount(); });
    for (const container of roots.values()) container.remove();
    roots.clear();
    vi.unstubAllGlobals();
});

type Waiting = { change: object | null; opened: Promise<void> };
/** `review` is what the App answers about the kept letter's change. */
type Letter = Readonly<{ bytes: Uint8Array; review?: object; file: OfficeDocumentOptions['file']; makeTrackedCopy: OfficeDocumentOptions['makeTrackedCopy'] }>;

function fileFixture(find?: OfficeWorkbookFind, letter?: Letter, waiting?: Waiting, kept: boolean | { changeId: string } = false, versioned = false,
    sheet?: Readonly<{ cannot?: OfficeCannotType; locked?: boolean; counted?: boolean }>) {
    const openedFile = kept ? { ...file, source: { kind: 'artifact', artifactId: 'kept-file', revision: 'rev1' } as const, inspectArtifactReview: true as const,
        ref: { kind: 'artifact', handle: 'kept-file' } as const, ...(typeof kept === 'object' && kept) } : file;
    let bytes = letter?.bytes ?? workbook('12');
    const revisionAt = (version: number) => versioned ? artifactRevision(version, bytes) : 'rev' + version;
    let revision = revisionAt(1);
    let value = '12';
    let select: ((selection: OfficeSelection | null) => void) | undefined;
    let comment: ((pressed: OfficeRemarks | null, allPlaceless: boolean) => void) | undefined;
    let lostAll = false;
    let changed: (() => void) | undefined;
    let unreadable = false;
    let showSheet = (_current: number) => {};
    const review = letter?.review && Buffer.from(JSON.stringify(letter.review));
    let at: OfficeSelection | null = null;
    const saveOpenableContent = vi.fn<NonNullable<OfficeDocumentOptions['host']['saveOpenableContent']>>(async request => {
        expect(request.expectedRevision).toBe(revision);
        bytes = new Uint8Array(Buffer.from(request.base64, 'base64'));
        revision = revisionAt(2);
        return { status: 'saved', revision };
    });
    const host: OfficeDocumentOptions['host'] = {
        statOpenableContent: async ref => unreadable ? { status: 'unavailable', errorCode: 'endpoint_offline' }
            : { status: 'ready', sizeBytes: (ref.handle === 'review' && review || bytes).length, contentClass: 'binary', mimeType: 'application/octet-stream', revision },
        readOpenableContent: async ({ ref }) => ({ status: 'ready', revision, content: { kind: 'base64', base64: Buffer.from(ref.handle === 'review' && review || bytes).toString('base64') } }),
        executeAction: async (_action, input) => {
            if (!waiting?.change) return { kind: 'no_review' };
            if (!(input && typeof input === 'object' && 'operation' in input)) return { kind: 'review', state: 'prepared', change: waiting.change };
            const answered = waiting.change;
            waiting.change = null;
            bytes = workbook('12');
            revision = 'before';
            return { kind: 'undone', change: answered };
        },
        saveOpenableContent,
    };
    const loadAdapter: OfficeDocumentOptions['loadAdapter'] = async () => () => ({
        async open(content) { await waiting?.opened; value = Buffer.from(content).toString('utf8'); },
        onSelect(listener) { select = listener; return () => { select = undefined; }; },
        clearSelection() { at = null; select?.(null); },
        onRemarks(listener) { comment = listener; return () => { comment = undefined; }; },
        openRemarks() { comment?.({ rects: [], remarks: [], placeless: [lost] }, true); },
        closeRemarks() { comment?.(null, lostAll); },
        find,
        onParts: listener => { listener({ labels: ['Prices', 'Delivery'], current: 0 }); showSheet = current => listener({ labels: ['Prices', 'Delivery'], current }); return () => {}; }, showPart: async () => {}, goTo: async () => {}, mark: () => {}, dispose: () => {},
        async cannotType() { return sheet?.cannot ?? null; },
        async read() { if (sheet?.cannot || sheet?.locked) return { ok: false, reason: sheet.cannot?.reason ?? 'locked' };
            if (sheet?.counted) return { ok: true, input: 'number', typed: value, shown: '€' + value, cellValue: Number(value) };
            return { ok: true, input: letter ? 'lines' : 'text', typed: value, shown: value }; },
        async following() {
            return sheet?.counted && Number.isNaN(Number(value)) ? [{ place: { ...place, range: 'B9' }, label: 'Prices, B9', before: '€12', after: '#VALUE!', broken: true, total: true }] : [];
        },
        async formatNumber(_place, number) { return '€' + number; },
        async edit(edit) { if (edit.kind === 'setCells') value = String(edit.cells[0]?.value); if (edit.kind === 'replaceText') value = edit.text; },
        async save() { return workbook(value); },
    });
    return {
        saveOpenableContent,
        /** Somebody else wrote the file. */
        arrive: (text: string) => act(async () => { unreadable = false; bytes = workbook(text); revision = 'changed'; changed?.(); }),
        /** Somebody else wrote it, and it can't be read from here. */
        arriveUnreadable: () => act(async () => { unreadable = true; changed?.(); }),
        /** The same file can be read from here again. */
        comeBack: () => act(async () => { unreadable = false; changed?.(); }),
        select: (range: string = place.range) => act(async () => { at = { kind: 'cells', place: { ...place, range }, rects: [{ x: 20, y: 40, width: 90, height: 20 }] }; select?.(at); }),
        showSheet: (index: number) => act(async () => { showSheet(index); }),
        /** Somebody presses words that others commented. */
        pressComment: (pressed: OfficeRemarks) => act(async () => { comment?.(pressed, false); }),
        /** None of the letter's comments has a place to press. */
        loseComments: () => act(async () => { lostAll = true; comment?.(null, lostAll); }),
        /** The viewer goes back to the place it had in the edition before. */
        returnToPlace: () => act(async () => { if (at) select?.(at); }),
        /** The viewer names a pointed paragraph with the words it holds by now. */
        selectParagraph: () => act(async () => { select?.({ kind: 'paragraph', place: { format: 'docx', paragraph: 0, text: value }, rects: [{ x: 20, y: 40, width: 90, height: 20 }] }); }),
        async open(head: Partial<RenderContext['hostApi']> = {},
            surface = createSurfaceContextFixture({ target: { kind: 'project', projectKey: 'riverbank' } })) {
            const container = document.body.appendChild(document.createElement('div'));
            const root = createRoot(container);
            roots.set(root, container);
            const element = <T extends HTMLElement = HTMLElement>(id: string) => container.querySelector<T>('[data-testid="' + id + '"]');
            await act(async () => root.render(officeSurface({ file: openedFile, loadAdapter, watchFile(listener) { changed = listener; return () => { changed = undefined; }; }, ...letter && { file: letter.file, makeTrackedCopy: letter.makeTrackedCopy } })({
                surface,
                plugin: { id: 'com.acme.fixture', version: '1' }, signal: new AbortController().signal,
                hostApi: { ...host, ...head, async readResource() { throw new Error('Unexpected Resource read'); } } as RenderContext['hostApi'],
            })));
            await vi.waitFor(() => expect(element('office-page')?.dataset.viewer).toBe('ready'));
            return {
                element,
                press: (id: string) => act(async () => { element(id)!.click(); }),
                async type(text: string, id = 'office-typing-field') {
                    const field = element<HTMLInputElement | HTMLTextAreaElement>(id);
                    expect(field).not.toBeNull();
                    await act(async () => {
                        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, text);
                        field!.dispatchEvent(new Event('input', { bubbles: true }));
                    });
                },
                async close() {
                    await act(async () => root.unmount());
                    roots.delete(root);
                    container.remove();
                },
            };
        },
    };
}

it.each([undefined, 'Sam'])('publishes the Office typing journey and reopens the saved value (writer: %s)', async by => {
    const file = fileFixture(undefined, undefined, undefined, !!by);
    const setHead = vi.fn(async (_head: HostedFileHead | null) => {});
    let receive: ((press: HostedFileHeadPress) => void) | undefined;
    const host = {
        setHead,
        async onHeadPress(listener: (press: HostedFileHeadPress) => void) {
            receive = listener;
            return { dispose() { receive = undefined; } };
        },
    };
    const press = (event: HostedFileHeadPress) => act(async () => { receive!(event); });
    const page = await file.open(host);
    await vi.waitFor(() => expect(setHead).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'view', edit: true })));
    expect(page.element('office-edit')).toBeNull();

    await press({ press: 'edit' });
    expect(setHead).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'editing' }));
    await file.select();
    await page.type('19');
    expect(setHead).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'editing', unsaved: true }));
    const dirtyUpdates = setHead.mock.calls.length;
    await page.type('20');
    expect(setHead).toHaveBeenCalledTimes(dirtyUpdates);
    expect(page.element('office-typing-save')).toBeNull();
    expect(page.element('office-typing-cancel')).toBeNull();

    const pending = Promise.withResolvers<Awaited<ReturnType<typeof file.saveOpenableContent>>>();
    file.saveOpenableContent.mockImplementationOnce(() => pending.promise);
    await press({ press: 'save' });
    expect(setHead).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'saving', unsaved: true }));
    await act(async () => { pending.resolve({ status: 'changed', ...(by ? { by } : {}) }); });
    expect(page.element('office-typing-changed')?.textContent).toContain(`${by ?? 'Somebody'} changed this file. What you typed is kept.`);
    expect(page.element('office-typing-review')).toBeNull();
    expect(setHead).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'asks' }));
    expect(page.element('office-typing-which')?.textContent).toContain('You typed this');
    expect(page.element('office-typing-which')?.textContent).toContain(`${by ?? 'Somebody'} saved this`);

    await page.close();
    expect(setHead).toHaveBeenLastCalledWith(null);
    expect(receive).toBeUndefined();
    const second = await file.open(host);
    await press({ press: 'edit' });
    await file.select();
    await second.type('23');
    await press({ press: 'cancel' });
    expect(setHead).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'view', edit: true }));
    expect(file.saveOpenableContent).toHaveBeenCalledTimes(1);

    await press({ press: 'edit' });
    await file.select();
    await second.type('24');
    await press({ press: 'save' });
    await vi.waitFor(() => expect(setHead).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'view', edit: true })));
    expect(file.saveOpenableContent).toHaveBeenCalledTimes(2);
    await second.close();
    const reopened = await file.open(host);
    await press({ press: 'edit' });
    await file.select();
    expect(reopened.element<HTMLInputElement>('office-typing-field')?.value).toBe('24');
});

it('says that words wait in a kept file to an App that draws no head for it, and keeps its own buttons', async () => {
    const file = fileFixture(undefined, undefined, undefined, true);
    const setHead = vi.fn(async (_head: HostedFileHead | null) => {});
    const page = await file.open({ setHead });
    await page.press('office-edit');
    await file.select();
    await page.type('19');
    expect(setHead).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'editing', unsaved: true }));
    expect(page.element('office-typing-cancel')).not.toBeNull();

    await page.press('office-typing-save');
    await vi.waitFor(() => expect(setHead.mock.lastCall?.[0]?.mode ?? 'view').toBe('view'));
    expect(file.saveOpenableContent).toHaveBeenCalledOnce();
});

it('still says that words wait in a kept file when its computer comes back and a change has to be answered first', async () => {
    const waiting: Waiting = { opened: Promise.resolve(), change: {
        changeId: '0b0f3a7e-6f0f-4c0a-9a53-0d1f7f1f2a11', source: { kind: 'artifact', artifactId: 'kept-file', revision: 'rev1' },
        before: { sha256: 'a'.repeat(64) }, after: { sha256: 'b'.repeat(64) },
        changes: [{ place, label: 'Prices', before: 11, after: 12 }], consequences: [], notices: [],
    } };
    const file = fileFixture(undefined, undefined, waiting, true);
    const computerOff = createSurfaceContextFixture({ target: { kind: 'app' }, machineExecutionReady: false });
    let publish: ((next: typeof computerOff) => void) | undefined;
    const setHead = vi.fn(async (_head: HostedFileHead | null) => {});
    const waits = () => { const head = setHead.mock.lastCall?.[0]; return !!head && head.mode !== 'view' && head.unsaved === true; };
    const page = await file.open({ setHead,
        async watchContext(listener: NonNullable<typeof publish>) { publish = listener; return { async dispose() {} }; },
    }, computerOff);
    await page.press('office-edit');
    await file.select();
    await page.type('19');
    expect(waits()).toBe(true);

    await act(async () => { publish!(createSurfaceContextFixture({ target: { kind: 'app' }, machineExecutionReady: true })); });
    await vi.waitFor(() => expect(page.element('office-change-card')).not.toBeNull());
    expect(page.element('office-typing-field')).toBeNull();
    expect(waits()).toBe(true);
});

it('still says that words are unsaved while the computer is off, without Save, until it is back', async () => {
    const file = fileFixture();
    const setHead = vi.fn(async (_head: HostedFileHead | null) => {});
    let receive: ((press: HostedFileHeadPress) => void) | undefined;
    const page = await file.open({ setHead, async onHeadPress(listener: (press: HostedFileHeadPress) => void) { receive = listener; return { dispose() {} }; } });
    await act(async () => { receive!({ press: 'edit' }); });
    await file.select();
    await file.arriveUnreadable();
    expect(setHead.mock.lastCall?.[0]?.unsaved).toBeUndefined();
    await file.comeBack();
    await page.type('19');

    await file.arriveUnreadable();
    expect(setHead).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'view', unsaved: true }));
    expect(setHead.mock.lastCall?.[0]?.edit).toBeUndefined();

    await file.comeBack();
    expect(setHead).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'editing', unsaved: true }));
});

it('edits and saves a kept file with its own buttons in an App that asks for no report', async () => {
    const file = fileFixture(undefined, undefined, undefined, true);
    const page = await file.open();
    await page.press('office-edit');
    await file.select();
    await page.type('19');
    expect(page.element('office-typing-cancel')).not.toBeNull();
    await page.press('office-typing-save');
    await vi.waitFor(() => expect(page.element('office-edit')).not.toBeNull());
    expect(file.saveOpenableContent).toHaveBeenCalledOnce();
});

it('shows a file without a Project address to read, without Edit and without asking about changes', async () => {
    const executeAction = vi.fn(async () => ({ kind: 'no_review' }));
    const setHead = vi.fn(async (_head: HostedFileHead | null) => {});
    const file = fileFixture(undefined, { bytes: workbook('12'), makeTrackedCopy: undefined,
        file: { ref: { kind: 'workspaceFile', handle: 'opaque' }, format: 'xlsx', readOnlySnapshot: true } });
    const page = await file.open({ setHead, executeAction, onHeadPress: async () => ({ dispose() {} }) });
    await file.select();
    expect(setHead.mock.calls.some(([head]) => head && 'edit' in head && head.edit)).toBe(false);
    expect(page.element('office-edit')).toBeNull();
    expect(page.element('office-add-to-message')).toBeNull();
    expect(executeAction).not.toHaveBeenCalled();
    await page.close();
});

it('says so where somebody types when the device has no room for the newest words, also after a refused save', async () => {
    const lost = 'What you typed last is lost when you close this page.';
    const file = fileFixture();
    let room = true;
    const page = await file.open({ deviceState: async () => room ? { status: 'ready', value: null } : { status: 'unavailable', reason: 'storage_unavailable' } });
    await page.press('office-edit');
    await file.select();
    await page.type('19');
    await act(async () => { await new Promise(done => setTimeout(done, 500)); });
    expect(page.element('office-page')?.textContent).not.toContain(lost);

    room = false;
    await page.type('190');
    await vi.waitFor(() => expect(page.element('office-typing-hint')?.textContent).toBe(lost));
    file.saveOpenableContent.mockResolvedValueOnce({ status: 'unavailable' });
    await page.press('office-typing-save');
    await vi.waitFor(() => expect(page.element('office-typing-refused')?.textContent).toContain(lost));
    expect(page.element('office-typing-refused')?.textContent).not.toContain('What you typed is kept.');

    file.saveOpenableContent.mockResolvedValueOnce({ status: 'changed' });
    await page.press('office-typing-try-again');
    await vi.waitFor(() => expect(page.element('office-typing-changed')?.textContent).toContain(lost));
});

it('says why a save was refused, offers what helps first, and still names the words unsaved', async () => {
    const file = fileFixture();
    const setHead = vi.fn(async (_head: HostedFileHead | null) => {});
    let receive: ((press: HostedFileHeadPress) => void) | undefined;
    const page = await file.open({ setHead, onHeadPress: async listener => { receive = listener; return { dispose() {} }; } });
    await vi.waitFor(() => expect(setHead).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'view', edit: true })));
    await act(async () => { receive!({ press: 'edit' }); });
    await file.select();
    await page.type('19');
    const answers = () => [...page.element('office-typing-refused')!.querySelectorAll('[role="button"], button')].map(button => button.textContent);

    file.saveOpenableContent.mockResolvedValueOnce({ status: 'unavailable' });
    await act(async () => { receive!({ press: 'save' }); });
    await vi.waitFor(() => expect(page.element('office-typing-refused')?.textContent).toContain('can’t be reached right now'));
    expect(answers()).toEqual(['Save a copy', 'Try again']);
    expect(setHead).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'asks', unsaved: true }));

    file.saveOpenableContent.mockResolvedValueOnce({ status: 'refused', errorCode: 'permission_denied' });
    await page.press('office-typing-try-again');
    await vi.waitFor(() => expect(page.element('office-typing-refused')?.textContent).toContain('this computer doesn’t allow changes here'));
    expect(answers()).toEqual(['Try again', 'Save a copy']);

    file.saveOpenableContent.mockResolvedValueOnce({ status: 'saved', revision: 'workspace-file:1:' + 'a'.repeat(64), name: 'Prices (copy).xlsx', topFolder: true });
    await page.press('office-typing-save-copy');
    await vi.waitFor(() => expect(page.element('office-typing-copied')?.textContent).toContain('Saved as Prices (copy).xlsx in the Project’s top folder'));
    expect(setHead.mock.lastCall?.[0]?.unsaved).toBeUndefined();
});

it("keeps Cancel and Save under the file on a narrow page, so the head has room for the file's name", async () => {
    pageIs('narrow');
    const file = fileFixture();
    const setHead = vi.fn(async (_head: HostedFileHead | null) => {});
    let receive: ((press: HostedFileHeadPress) => void) | undefined;
    const page = await file.open({ setHead, onHeadPress: async listener => { receive = listener; return { dispose() {} }; } });
    await vi.waitFor(() => expect(setHead).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'view', edit: true })));
    await act(async () => { receive!({ press: 'edit' }); });
    await file.select();
    await page.type('19');
    expect(setHead).toHaveBeenLastCalledWith({ mode: 'asks', unsaved: true });

    await page.press('office-typing-save');
    await vi.waitFor(() => expect(setHead).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'view', edit: true })));
    expect(file.saveOpenableContent).toHaveBeenCalledTimes(1);

    await act(async () => { receive!({ press: 'edit' }); });
    await file.select();
    await page.type('20');
    await page.press('office-typing-cancel');
    expect(setHead).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'view', edit: true }));
    expect(file.saveOpenableContent).toHaveBeenCalledTimes(1);
});

it("opens the pointed place for typing from a phone's bar", async () => {
    pageIs('narrow');
    const file = fileFixture();
    // An App without a pencil beside the file's name.
    const page = await file.open();
    await file.select();
    await vi.waitFor(() => expect(page.element('office-add-to-message')).not.toBeNull());
    expect(page.element('office-type')?.getAttribute('aria-label')).toBe('Type');
    expect(page.element('office-type')?.textContent).toBe('');
    await page.press('office-type');
    await vi.waitFor(() => expect(page.element<HTMLInputElement>('office-typing-field')?.value).toBe('12'));
});

it.each(['wide', 'narrow'] as const)('offers to type into one cell, not into several (%s)', async width => {
    pageIs(width);
    const file = fileFixture();
    const page = await file.open();
    await file.select('B4:B9');
    await vi.waitFor(() => expect(page.element('office-add-to-message')).not.toBeNull());
    expect(page.element('office-type')).toBeNull();
    await file.select();
    await vi.waitFor(() => expect(page.element('office-type')).not.toBeNull());
});

it.each(['wide', 'narrow'] as const)('offers no Edit for a workbook with macros, and says why as soon as it is open (%s)', async width => {
    pageIs(width);
    const file = fileFixture(undefined, undefined, undefined, false, false, { cannot: { reason: 'macros' } });
    const setHead = vi.fn(async (_head: HostedFileHead | null) => {});
    const page = await file.open({ setHead, async onHeadPress() { return { dispose() {} }; } });
    await vi.waitFor(() => expect(setHead).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'view' })));
    expect(setHead.mock.calls.some(([head]) => head?.edit)).toBe(false);
    await vi.waitFor(() => expect(page.element('office-typing-cannot')?.textContent).toBe('This workbook has macros, so it can only be viewed here.'));
    await file.select();
    await vi.waitFor(() => expect(page.element('office-type')).not.toBeNull());
    await page.press('office-type');
    await vi.waitFor(() => expect(page.element('office-typing-cannot')?.textContent).toBe('This workbook has macros, so it can only be viewed here.'));
    expect(page.element('office-typing-seat')).toBeNull();
    expect(setHead).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'view' }));
});

it('opens no typing in a protected sheet and says so over that sheet only', async () => {
    const file = fileFixture(undefined, undefined, undefined, false, false, { cannot: { reason: 'locked', sheet: 'Prices' } });
    const page = await file.open();
    await page.press('office-edit');
    await vi.waitFor(() => expect(page.element('office-typing-cannot')?.textContent).toContain('This sheet is protected'));
    expect(page.element('office-edit')).not.toBeNull();
    expect(page.element('office-typing-cancel')).toBeNull();
    await file.showSheet(1);
    expect(page.element('office-typing-cannot')).toBeNull();
});

it('says at the top, and nowhere else, that the cell somebody presses while typing is locked', async () => {
    const file = fileFixture(undefined, undefined, undefined, false, false, { locked: true });
    const page = await file.open();
    await page.press('office-edit');
    await vi.waitFor(() => expect(page.element('office-typing-cancel')).not.toBeNull());
    expect(page.element('office-typing-cannot')).toBeNull();
    await file.select();
    await vi.waitFor(() => expect(page.element('office-typing-cannot')?.textContent).toContain('This sheet is protected'));
    expect(page.element('office-typing-hint')).toBeNull();
});

it('says Saved once the file holds what was typed, not before', async () => {
    const file = fileFixture();
    const page = await file.open();
    await file.select();
    await page.press('office-type');
    await vi.waitFor(() => expect(page.element('office-typing-field')).not.toBeNull());
    await page.type('19');
    const answer = Promise.withResolvers<Awaited<ReturnType<typeof file.saveOpenableContent>>>();
    file.saveOpenableContent.mockImplementationOnce(() => answer.promise);
    await page.press('office-typing-save');
    await vi.waitFor(() => expect(file.saveOpenableContent).toHaveBeenCalled());
    expect(page.element('office-kept')).toBeNull();
    await act(async () => { answer.resolve({ status: 'saved', revision: 'rev2' }); });
    await vi.waitFor(() => expect(page.element('office-kept')?.textContent).toBe('Saved'));
});

it('doesn’t leave Saved beside words that stop the total, and says when it counts again', async () => {
    const file = fileFixture(undefined, undefined, undefined, false, false, { counted: true });
    const page = await file.open();
    await file.select();
    await page.press('office-type');
    await vi.waitFor(() => expect(page.element('office-typing-field')).not.toBeNull());
    await page.type('about 19');
    await page.press('office-typing-save');
    await vi.waitFor(() => expect(page.element('office-typing-use-number')).not.toBeNull());
    expect(page.element('office-kept')).toBeNull();
    file.saveOpenableContent.mockImplementationOnce(async () => ({ status: 'saved', revision: 'rev3' }));
    await page.press('office-typing-use-number');
    await vi.waitFor(() => expect(page.element('office-kept')?.textContent).toBe('The total counts again'));
});

it('leaves the letters over a whole column free', async () => {
    pageIs('wide');
    const file = fileFixture();
    const page = await file.open();
    await file.select('B1:B1048576');
    await vi.waitFor(() => expect(page.element('office-add-to-message')).not.toBeNull());
    // The viewer's row of letters is 24 pixels high.
    expect(parseFloat(page.element('office-selection-bar')!.closest<HTMLElement>('[data-floating]')!.style.top)).toBeGreaterThan(24);
});

it("leaves a phone's bar to Copy once the pencil beside the file's name types at the pointed cell", async () => {
    pageIs('narrow');
    let press: ((value: HostedFileHeadPress) => void) | undefined;
    const workbookFile = fileFixture();
    const page = await workbookFile.open({
        setHead: vi.fn(async () => {}),
        onHeadPress: vi.fn(async listener => { press = listener; return { dispose() {} }; }),
    });
    await vi.waitFor(() => expect(press).toBeDefined());
    await workbookFile.select();
    expect(page.element('office-add-to-message')).not.toBeNull();
    expect(page.element('office-type')).toBeNull();
    await act(async () => { press!({ press: 'edit' }); });
    await vi.waitFor(() => expect(page.element<HTMLInputElement>('office-typing-field')?.value).toBe('12'));
});

it.each(['wide', 'narrow'] as const)('speaks of the change alone once it arrives, until somebody points again (%s)', async width => {
    pageIs(width);
    const waiting: Waiting = { opened: Promise.resolve(), change: null };
    const file = fileFixture(undefined, undefined, waiting);
    const page = await file.open();
    await file.select();
    await vi.waitFor(() => expect(page.element('office-add-to-message')).not.toBeNull());
    waiting.change = {
        changeId: '0b0f3a7e-6f0f-4c0a-9a53-0d1f7f1f2a11', source, before: { sha256: 'a'.repeat(64) }, after: { sha256: 'b'.repeat(64) },
        changes: [{ place, label: 'Prices', before: 12, after: 13 }], consequences: [], notices: [],
    };
    await file.arrive('13');
    await vi.waitFor(() => expect(page.element('office-change-card')).not.toBeNull());
    await file.returnToPlace();
    await vi.waitFor(() => expect(page.element('office-add-to-message')).toBeNull());
    // A further correction starts by pointing.
    await file.select();
    await vi.waitFor(() => expect(page.element('office-add-to-message')).not.toBeNull());
    expect(page.element('office-change-card')).not.toBeNull();
});

it.each(['wide', 'narrow'] as const)('leaves the field and its cursor alone while the paragraph it stands on changes (%s)', async width => {
    pageIs(width);
    const file = fileFixture(undefined, { bytes: workbook('Send us your order.'), makeTrackedCopy: undefined,
        file: { source: { ...source, path: 'letter.docx' }, ref: { kind: 'workspaceFile', handle: 'opaque' }, format: 'docx' } });
    const page = await file.open();
    await page.press('office-edit');
    await file.selectParagraph();
    const field = await vi.waitFor(() => {
        const element = page.element<HTMLTextAreaElement>('office-typing-field');
        expect(element?.value).toBe('Send us your order.');
        return element!;
    });
    await page.type('Send us your order. Bye');
    // After a pause in typing the viewer names the paragraph anew, with its new words.
    await file.selectParagraph();
    expect(page.element('office-typing-field')).toBe(field);
    await page.type('Send us your order. Bye now');
    expect(field.value).toBe('Send us your order. Bye now');
    // In the letter itself, also on a phone; the answers stand under it there.
    expect(field.closest('.office-document')).not.toBeNull();
    expect(page.element('office-typing-seat')?.querySelector('textarea') ?? null).toBeNull();
    if (width === 'narrow') expect(page.element('office-typing-seat')?.querySelector('[data-testid=office-typing-save]')).not.toBeNull();
});

it('keeps the local typing controls when the file host has no head methods', async () => {
    const file = fileFixture();
    const page = await file.open();
    await page.press('office-edit');
    await file.select();
    await page.type('19');
    expect(page.element<HTMLButtonElement>('office-typing-save')?.disabled).toBe(false);
    await page.press('office-typing-cancel');
    expect(page.element('office-edit')).not.toBeNull();
    expect(file.saveOpenableContent).not.toHaveBeenCalled();
});


it('finds and steps through workbook matches from the file head', async () => {
    const secondPlace = { format: 'xlsx', sheet: 'Inventory', range: 'E8' } as const;
    const reveal = vi.fn<OfficeWorkbookFind['reveal']>(async () => {});
    const clear = vi.fn();
    const file = fileFixture({ kind: 'workbook', reveal, clear,
        search: async (query, matchCase) => ({
            places: query === 'screw' && !matchCase ? [place, secondPlace] : [], truncated: false,
        }),
    });
    const setHead = vi.fn(async (_head: HostedFileHead | null) => {});
    let receive: ((press: HostedFileHeadPress) => void) | undefined;
    const page = await file.open({ setHead, async onHeadPress(listener) {
        receive = listener;
        return { dispose() {} };
    } });
    await vi.waitFor(() => expect(setHead).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'view', find: true })));
    await act(async () => { receive!({ press: 'find' }); });
    await page.type('screw', 'office-workbook-find.input');
    expect(reveal).toHaveBeenLastCalledWith(place);
    await page.press('office-workbook-find.next');
    expect(reveal).toHaveBeenLastCalledWith(secondPlace);
    clear.mockClear();
    await page.press('office-workbook-find.close');
    expect(page.element('office-workbook-find.input')).toBeNull();
    expect(clear).toHaveBeenCalled();
});

it('keeps Find and Edit in the file head while a change waits and while its Undo opens', async () => {
    const waiting: Waiting = { opened: Promise.resolve(), change: {
        changeId: '0b0f3a7e-6f0f-4c0a-9a53-0d1f7f1f2a11', source, before: { sha256: 'a'.repeat(64) }, after: { sha256: 'b'.repeat(64) },
        changes: [{ place, label: 'Prices', before: 11, after: 12 }], consequences: [], notices: [],
    } };
    const find: OfficeWorkbookFind = { kind: 'workbook', reveal: async () => {}, clear() {}, search: async () => ({ places: [], truncated: false }) };
    const file = fileFixture(find, undefined, waiting);
    const setHead = vi.fn(async (_head: HostedFileHead | null) => {});
    let receive: ((press: HostedFileHeadPress) => void) | undefined;
    const page = await file.open({ setHead, async onHeadPress(listener) {
        receive = listener;
        return { dispose() {} };
    } });
    const press = (event: HostedFileHeadPress) => act(async () => { receive!(event); });
    await vi.waitFor(() => expect(page.element('office-change-card')).not.toBeNull());
    const reading = { mode: 'view', edit: true, find: true };
    await vi.waitFor(() => expect(setHead).toHaveBeenLastCalledWith(reading));
    await press({ press: 'edit' });
    expect(page.element('office-said')?.textContent).toBe('Keep or undo the last change first');
    expect(setHead).toHaveBeenLastCalledWith(reading);
    await press({ press: 'find' });
    expect(page.element('office-workbook-find.input')).not.toBeNull();

    const opened = Promise.withResolvers<void>();
    waiting.opened = opened.promise;
    setHead.mockClear();
    await page.press('office-change-undo');
    await vi.waitFor(() => expect(page.element('office-workbook-find.input')).toBeNull());
    // The sheet that stood there stays until then.
    expect(page.element('office-page')?.dataset.viewer).toBe('ready');
    // Pressed before the earlier version is drawn: it answers as soon as that stands.
    await press({ press: 'edit' });
    await act(async () => { opened.resolve(); });
    await vi.waitFor(() => expect(setHead).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'editing' })));
    expect(setHead.mock.calls.slice(0, -1).every(([head]) => head?.mode === 'view' && head.edit && head.find)).toBe(true);
    expect(page.element('office-kept')?.textContent).toBe('As it was before');
});

it.each([
    { format: 'docx', ready: false, pending: false },
    { format: 'docx', ready: true, pending: true },
    { format: 'xlsx', ready: false, pending: false },
    { format: 'xlsx', ready: true, pending: true },
] as const)('saves a kept $format with computer ready=$ready, pending=$pending and checks the saved version on return', async ({ format, ready, pending }) => {
    const letter = format === 'docx';
    const original = letter ? 'Send us your order.' : '12';
    const typed = letter ? 'Send us your order by Friday.' : '19';
    const ref = { kind: 'artifact', handle: 'kept-file' } as const;
    const source = { kind: 'artifact', artifactId: 'kept-file', revision: '1' } as const;
    const file = fileFixture(undefined, letter ? { bytes: workbook(original), makeTrackedCopy: undefined,
        file: { source, ref, format: 'docx', inspectArtifactReview: true },
    } : undefined, undefined, true, true);
    const surface = createSurfaceContextFixture({ target: { kind: 'app' }, machineExecutionReady: ready, machineConnectionPending: pending });
    let publish: ((next: typeof surface) => void) | undefined;
    const executeAction = vi.fn(async () => ({ kind: 'no_review' }));
    const page = await file.open({ executeAction,
        async watchContext(listener: NonNullable<typeof publish>) { publish = listener; return { async dispose() {} }; },
    }, surface);
    const select = letter ? file.selectParagraph : file.select;
    expect(executeAction).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(page.element('office-edit')).not.toBeNull());
    await page.press('office-edit');
    await select();
    await vi.waitFor(() => expect(page.element<HTMLInputElement | HTMLTextAreaElement>('office-typing-field')?.value).toBe(original));
    await page.type(typed);
    await page.press('office-typing-save');
    await vi.waitFor(() => expect(page.element('office-edit')).not.toBeNull());
    expect(file.saveOpenableContent).toHaveBeenCalledTimes(1);
    expect(file.saveOpenableContent).toHaveBeenCalledWith(expect.objectContaining({
        ref, expectedRevision: artifactRevision(1, workbook(original)),
        base64: Buffer.from(typed).toString('base64'),
    }), expect.anything());
    expect(executeAction).not.toHaveBeenCalled();

    await act(async () => { publish!({ ...surface, machineExecutionReady: true, machineConnectionPending: false }); });
    await vi.waitFor(() => expect(executeAction).toHaveBeenCalledWith(expect.anything(), {
        source: { ...source, revision: '2' }, observedSha256: computeSha256HexDigest(workbook(typed)),
    }, expect.anything()));
    await page.press('office-edit');
    await select();
    await vi.waitFor(() => expect(page.element<HTMLInputElement | HTMLTextAreaElement>('office-typing-field')?.value).toBe(typed));
    expect(executeAction).toHaveBeenCalledTimes(1);
});

it.each([
    { state: 'prepared', answers: ['office-change-keep', 'office-change-undo'] },
    { state: 'original', answers: ['office-change-apply-again'] },
] as const)('keeps a waiting $state review read-only when its computer goes away', async ({ state, answers }) => {
    const source = { kind: 'artifact', artifactId: 'kept-file', revision: 'rev1' } as const;
    const surface = createSurfaceContextFixture({ target: { kind: 'app' }, machineExecutionReady: false });
    let publish: ((next: typeof surface) => void) | undefined;
    let receive: ((press: HostedFileHeadPress) => void) | undefined;
    const setHead = vi.fn(async (_head: HostedFileHead | null) => {});
    const executeAction = vi.fn().mockResolvedValue({ kind: 'review', state, change: { changeId: '0b0f3a7e-6f0f-4c0a-9a53-0d1f7f1f2a11', source,
        before: { sha256: 'a'.repeat(64) }, after: { sha256: 'b'.repeat(64) },
        changes: [{ place, label: 'Prices', before: 11, after: 12 }], consequences: [], notices: [] } });
    const page = await fileFixture(undefined, undefined, undefined, true).open({ executeAction, setHead,
        async onHeadPress(listener) { receive = listener; return { dispose() {} }; },
        async watchContext(listener: NonNullable<typeof publish>) { publish = listener; return { async dispose() {} }; },
    }, surface);
    expect(executeAction).not.toHaveBeenCalled();
    expect(page.element('office-change-card')).toBeNull();

    await act(async () => { publish!({ ...surface, machineExecutionReady: true }); });
    await vi.waitFor(() => {
        for (const answer of answers) expect(page.element<HTMLButtonElement>(answer)?.disabled).toBe(false);
    });
    expect(executeAction).toHaveBeenCalledTimes(1);

    await act(async () => { publish!(surface); });
    for (const answer of answers) {
        expect(page.element<HTMLButtonElement>(answer)?.disabled).toBe(true);
        await page.press(answer);
    }
    expect(setHead).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'view', edit: true }));
    await act(async () => { receive!({ press: 'edit' }); });
    expect(page.element('office-said')?.textContent).toBe('Keep or undo the last change first');
    expect(page.element('office-typing-field')).toBeNull();
    expect(executeAction).toHaveBeenCalledTimes(1);
});

it('leaves a kept sheet editable when an automatic check times out without a known change', async () => {
    const file = fileFixture(undefined, undefined, undefined, true);
    const setHead = vi.fn(async (_head: HostedFileHead | null) => {});
    let receive: ((press: HostedFileHeadPress) => void) | undefined;
    const executeAction = vi.fn().mockRejectedValue(Object.assign(new Error('Timed out'), { code: 'timeout' }));
    const page = await file.open({
        executeAction, setHead, async onHeadPress(listener) { receive = listener; return { dispose() {} }; },
    });
    await vi.waitFor(() => expect(page.element('office-review-state')?.dataset.state).toBe('could_not_check'));
    expect(page.element('office-review-state')?.textContent).toContain('Check again');
    expect(setHead).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'view', edit: true }));
    await act(async () => { receive!({ press: 'edit' }); });
    await file.select();
    await page.type('19');
    await act(async () => { receive!({ press: 'save' }); });
    expect(file.saveOpenableContent).toHaveBeenCalledWith(expect.objectContaining({ base64: Buffer.from('19').toString('base64') }), expect.anything());
});

it('blocks typing when checking a known kept-sheet change times out', async () => {
    const changeId = '0b0f3a7e-6f0f-4c0a-9a53-0d1f7f1f2a11';
    const file = fileFixture(undefined, undefined, undefined, { changeId });
    let receive: ((press: HostedFileHeadPress) => void) | undefined;
    const executeAction = vi.fn().mockRejectedValue(Object.assign(new Error('Timed out'), { code: 'timeout' }));
    const page = await file.open({
        executeAction, setHead: async () => {}, async onHeadPress(listener) { receive = listener; return { dispose() {} }; },
    });
    await vi.waitFor(() => expect(page.element('office-review-state')?.dataset.state).toBe('could_not_check'));
    expect(executeAction).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ changeId }), expect.anything());
    expect(page.element('office-review-state')?.textContent).toContain('Check again');
    await act(async () => { receive!({ press: 'edit' }); });
    await file.select();
    expect(page.element('office-typing-field')).toBeNull();
    expect(page.element('office-said')?.textContent).toBe('Keep or undo the last change first');
});

it("puts a letter's copy with tracked changes into the file's menu and says how each try went", async () => {
    const bytes = new Uint8Array(await readFile(join(import.meta.dirname, 'office/fixtures/word-section-marks.docx')));
    const sha256 = computeSha256HexDigest(bytes);
    const source = { kind: 'artifact', artifactId: 'letter', revision: 'rev1' } as const;
    const make = vi.fn<NonNullable<OfficeDocumentOptions['makeTrackedCopy']>>()
        .mockResolvedValueOnce({ code: 'could_not_load' }).mockResolvedValue({ bytes: Uint8Array.of(0x50, 0x4b).buffer });
    const file = fileFixture(undefined, { bytes, makeTrackedCopy: make, file: {
        source, ref: { kind: 'artifact', handle: 'now' }, reviewRef: { kind: 'artifact', handle: 'review' }, format: 'docx',
    }, review: { beforeRef: { kind: 'artifact', handle: 'before' },
        change: { changeId: '0b0f3a7e-6f0f-4c0a-9a53-0d1f7f1f2a11', source, before: { sha256, revision: 'rev0' },
            after: { sha256, revision: 'rev1' }, changes: [], consequences: [], notices: [] },
    } });
    const setHead = vi.fn(async (_head: HostedFileHead | null) => {});
    let receive: ((press: HostedFileHeadPress) => void) | undefined;
    const page = await file.open({ setHead, async onHeadPress(listener) {
        receive = listener;
        return { dispose() {} };
    } });
    const row = { id: 'word-copy', label: 'Copy with tracked changes', detail: 'For somebody who works in Word', busy: false };
    await vi.waitFor(() => expect(setHead).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'view', menu: [row] })));
    expect(make).not.toHaveBeenCalled();

    await act(async () => { receive!({ press: 'menu', id: row.id }); });
    await vi.waitFor(() => expect(page.element('office-said')?.textContent).toBe('Couldn’t load what the copy needs. Try again from the menu.'));
    expect(setHead).toHaveBeenCalledWith(expect.objectContaining({ menu: [{ ...row, busy: true }] }));
    expect(setHead).toHaveBeenLastCalledWith(expect.objectContaining({ menu: [row] }));
    expect(file.saveOpenableContent).not.toHaveBeenCalled();

    const saved = Promise.withResolvers<Awaited<ReturnType<typeof file.saveOpenableContent>>>();
    file.saveOpenableContent.mockReturnValue(saved.promise);
    await act(async () => { receive!({ press: 'menu', id: row.id }); });
    expect(page.element('office-said')?.textContent).toBe('Making the copy…');
    await act(async () => { saved.resolve({ status: 'saved', revision: 'copy', name: 'Letter, with changes.docx' }); });
    await vi.waitFor(() => expect(page.element('office-said')?.textContent).toBe('Saved as Letter, with changes.docx'));
    expect(file.saveOpenableContent).toHaveBeenCalledWith(expect.objectContaining({ as: 'copy' }), expect.anything());
});

it("opens a letter's comments from the file's menu only while none of them has a place to press", async () => {
    const bytes = new Uint8Array(await readFile(join(import.meta.dirname, 'office/fixtures/word-section-marks.docx')));
    const letter = fileFixture(undefined, { bytes, makeTrackedCopy: undefined, file: { ...file, format: 'docx' } as OfficeDocumentOptions['file'] });
    const setHead = vi.fn(async (_head: HostedFileHead | null) => {});
    let receive: ((press: HostedFileHeadPress) => void) | undefined;
    const page = await letter.open({ setHead, async onHeadPress(listener) {
        receive = listener;
        return { dispose() {} };
    } });
    await letter.selectParagraph();
    expect(setHead.mock.calls.flatMap(([head]) => head?.mode === 'view' ? head.menu ?? [] : [])).toEqual([]);
    await letter.loseComments();
    await vi.waitFor(() => expect(setHead).toHaveBeenLastCalledWith(expect.objectContaining({ menu: [{ id: 'word-comments', label: 'Comments' }] })));
    await act(async () => { receive!({ press: 'menu', id: 'word-comments' }); });
    const panel = page.element('office-remarks')!;
    expect(panel.textContent).toContain('Nobody finds my place.');
    expect(panel.querySelector('button')).toBeNull();
    await act(async () => { panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(page.element('office-remarks')).toBeNull();
    await vi.waitFor(() => expect(setHead).toHaveBeenLastCalledWith(expect.objectContaining({ menu: [{ id: 'word-comments', label: 'Comments' }] })));
});

function commentedLetter(bytes: Uint8Array): Letter {
    const source = { kind: 'artifact', artifactId: 'letter', revision: 'rev1' } as const;
    return { bytes, makeTrackedCopy: vi.fn(), file: { format: 'docx', source, ref: { kind: 'artifact', handle: 'letter' }, reviewRef: { kind: 'artifact', handle: 'review' } },
        review: { beforeRef: { kind: 'artifact', handle: 'before' }, change: { changeId: '0b0f3a7e-6f0f-4c0a-9a53-0d1f7f1f2a11', source,
            before: { sha256: 'a'.repeat(64), revision: 'rev0' }, after: { sha256: computeSha256HexDigest(bytes), revision: 'rev1' }, changes: [], consequences: [], notices: [] } } };
}

it.each(['wide', 'narrow'] as const)('reads the comments at the pressed words above the Word menu\'s own rows, and closes back to the bar (%s)', async width => {
    pageIs(width);
    const bytes = workbook('Every piece travels in paper.');
    const letter = fileFixture(undefined, commentedLetter(bytes));
    const page = await letter.open();
    await letter.selectParagraph();
    expect(page.element('office-remarks')).toBeNull();
    const words = 'Is paper enough?\nThe mugs are heavy. '.repeat(20).trim();
    await letter.pressComment({ rects: [{ x: 20, y: 40, width: 90, height: 20 }], remarks: [
        { id: 0, author: 'Nora', date: '2026-03-05T09:00:00Z', text: words, reply: false, resolved: true },
        { id: 1, author: 'Kim', date: null, text: 'Two layers.', reply: true, resolved: false },
    ], placeless: [{ id: 2, author: 'Ada', date: null, text: 'Nobody finds my place.', reply: false, resolved: false }] });
    const menu = page.element('office-remarks')!;
    expect(menu.contains(document.activeElement)).toBe(true);
    const [first, reply, placeless] = menu.querySelectorAll<HTMLElement>('[data-testid="office-remark-words"]');
    expect(first!.textContent).toContain('Nora');
    expect(first!.textContent).toContain('2026');
    expect(first!.querySelector('p')!.textContent).toBe(words);
    expect(reply!.textContent).toBe('KimTwo layers.');
    expect(reply!.dataset.reply).toBe('true');
    expect(first!.textContent).toContain('Resolved');
    // It isn't about the pressed words, and says so.
    expect(placeless!.previousElementSibling!.textContent).toBe('Not at a place in the text');
    // Read only: nothing here answers or resolves, and only the menu's own row can be pressed.
    expect([...menu.querySelectorAll('button')].map(button => button.dataset.testid)).toEqual(['office-remarks-row:word-copy']);
    await act(async () => { menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(page.element('office-remarks')).toBeNull();
    expect(page.element('office-selection-bar')!.closest('[hidden]')).toBeNull();
});

it('leaves the comments open while a newer version of the letter cannot be read, and closes them when it is drawn', async () => {
    const letter = fileFixture(undefined, commentedLetter(workbook('Every piece travels in paper.')));
    const page = await letter.open();
    await letter.pressComment({ rects: [{ x: 20, y: 40, width: 90, height: 20 }], placeless: [],
        remarks: [{ id: 0, author: 'Nora', date: null, text: 'Is paper enough?', reply: false, resolved: false }] });
    await letter.arriveUnreadable();
    await vi.waitFor(() => expect(page.element('office-newer-not-shown')).not.toBeNull());
    expect(page.element('office-remarks')?.textContent).toContain('Is paper enough?');

    // They belong to the version that is gone; its words may no longer carry them.
    await letter.arrive('Every piece travels in straw.');
    await vi.waitFor(() => expect(page.element('office-newer-not-shown')).toBeNull());
    expect(page.element('office-remarks')).toBeNull();
    await vi.waitFor(() => expect(page.element('office-page')?.dataset.viewer).toBe('ready'));
});
