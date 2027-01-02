import { act, createElement } from 'react';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initWasm, openPresentation } from '@betteroffice/pptx';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { JSDOM } from 'jsdom';
import { createRoot } from 'react-dom/client';
import { zipSync, strToU8, strFromU8, unzipSync } from 'fflate';
import { afterEach, expect, it, vi } from 'vitest';
import { PluginError } from '@happier-dev/plugin-sdk';
import { computeSha256HexDigest, revisionFromWorkspaceStat } from '@happier-dev/plugin-sdk/protocol';
import { useOfficeDocument, type OfficeDocumentOptions } from '../src/office/page/useOfficeDocument.js';
import { activate, manifest, PLUGIN_MANIFEST } from '../src/manifest.js';
import { OfficeInspectResultSchema } from '../src/office/contracts.js';
import { OFFICE_ACTION_IDS } from '../src/office/officeActionIds.js';
import { pptxTyping } from '../src/office/typing/pptx.js';
import { readOfficeFile } from '../src/office/page/readOfficeFile.js';
import type { OfficeAdapter, OfficeSelection } from '../src/office/viewer/adapter.js';
import { officeSurface } from '../src/ui/office/OfficePage.js';
import { createTrackedCopy, type RuntimeLoader } from '../src/office/createTrackedCopy.js';
import { createSurfaceContextFixture } from '../../../plugin-sdk/src/ui/surfaceContext.fixture.js';
import type { PluginUiHostApi, RenderContext, SurfaceContext } from '@happier-dev/plugin-sdk/ui';

const createHostedContext = vi.hoisted(() => vi.fn<() => Promise<RenderContext>>());
vi.mock('@happier-dev/plugin-sdk/ui/client', async importOriginal => ({
    ...await importOriginal<typeof import('@happier-dev/plugin-sdk/ui/client')>(),
    createPluginUiRenderContext: createHostedContext,
}));

async function openHostedPage(launchInput?: RenderContext['launchInput'], fail = false, host: Partial<RenderContext['hostApi']> = {}) {
    const { openOffice } = await import('../src/ui/hosted-web/office-xlsx/entry.js');
    dom = new JSDOM('<main id="office"></main>');
    vi.stubGlobal('window', dom.window);
    window.matchMedia = vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} }) as MediaQueryList);
    vi.stubGlobal('document', dom.window.document);
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const controller = new AbortController();
    const surface = createSurfaceContextFixture({ colorScheme: 'light' });
    let update: ((value: SurfaceContext) => void) | undefined;
    if (fail) createHostedContext.mockRejectedValueOnce(new Error('Host unavailable'));
    else createHostedContext.mockResolvedValueOnce({ surface, launchInput, signal: controller.signal,
        plugin: { id: 'com.acme.fixture', version: '1' }, hostApi: {
            async readResource() { throw new Error('Unexpected Resource read'); },
            async watchContext(listener: (value: SurfaceContext) => void) { update = listener; return { async dispose() {} }; },
            ...host,
        } as RenderContext['hostApi'],
    });
    await act(async () => { await openOffice(); });
    return { surface, setContext: (next: SurfaceContext) => act(async () => { update?.(next); }),
        close: () => act(async () => { controller.abort(); }) };
}

it('updates the hosted document theme and language while the page is open', async () => {
    const page = await openHostedPage();
    try {
        const element = document.documentElement;
        expect(element.style.getPropertyValue('--happier-plugin-color-canvas')).toBe(page.surface.theme.colors.canvas);
        expect(element.style.colorScheme).toBe('light');
        await page.setContext({ ...page.surface, locale: 'fr', colorScheme: 'dark', translations: {
            'plugins.documentPreviews.chooseFile': 'Choisissez un fichier',
        }, theme: {
            ...page.surface.theme, colors: { ...page.surface.theme.colors, canvas: '#123456' },
        } });
        expect(element.style.getPropertyValue('--happier-plugin-color-canvas')).toBe('#123456');
        expect(element.style.colorScheme).toBe('dark');
        expect(element.lang).toBe('fr');
        expect(document.getElementById('office')?.textContent).toBe('Choisissez un fichier');
    } finally { await page.close(); }
});

it.each([
    [undefined, false, 'Choose a file in Files'],
    [{ ref: { kind: 'workspaceFile', handle: 'opaque' }, workspaceFile: { workspaceId: 'ws', machineId: 'machine', path: 'report.doc' } }, false, 'Choose a file in Files'],
    // The file is chosen; only its Project's address is still missing.
    [{ kind: 'workspaceFile', handle: 'opaque' }, false, 'Reading file'],
    [undefined, true, 'Preview unavailable'],
] as const)('shows a hosted page fallback when it cannot open %j', async (input, failure, text) => {
    const page = await openHostedPage(input, failure);
    try { expect(document.getElementById('office')?.textContent).toContain(text); }
    finally { await page.close(); }
});

it('reads a file that has no Project address through its reference', async () => {
    const ref = { kind: 'workspaceFile', handle: 'opaque' } as const;
    const statOpenableContent = vi.fn(async () => ({ status: 'unavailable' as const }));
    const page = await openHostedPage({ ...ref, ref, readOnlySnapshot: true }, false, { statOpenableContent });
    try {
        await vi.waitFor(() => expect(statOpenableContent).toHaveBeenCalledWith(ref, expect.anything()));
        expect(document.querySelector('.office-page')).not.toBeNull();
        expect(document.querySelector('[data-testid="document-preview-loading"]')).toBeNull();
    } finally { await page.close(); }
});

const source = { kind: 'workspaceFile', workspaceId: 'ws', machineId: 'machine', path: 'prices.xlsx' } as const;
const file = { source, ref: { kind: 'workspaceFile', handle: 'opaque' }, format: 'xlsx' } as const;

it('routes workbooks, Word and PowerPoint to their hosted viewers and preserves the quick previews', () => {
    const workspaceFile = { workspaceId: source.workspaceId, machineId: source.machineId, path: 'Prices.XLSM' };
    expect(readOfficeFile({ launchInput: { ref: file.ref, workspaceFile } })).toEqual({
        ...file, source: { ...workspaceFile, kind: 'workspaceFile' },
    });
    const deck = { ...workspaceFile, path: 'Slides.PPTX' };
    expect(readOfficeFile({ launchInput: { ref: file.ref, workspaceFile: deck } })).toEqual({
        ref: file.ref, source: { ...deck, kind: 'workspaceFile' }, format: 'pptx',
    });
    const viewers = PLUGIN_MANIFEST.contributes.openableContentViewers;
    for (const kind of ['project', 'session', 'app']) {
        expect(viewers?.find(viewer => viewer.id === `xlsx-${kind}-file-viewer`)?.extensions).toContain('.xlsm');
    }
    for (const kind of ['project', 'session', 'app']) {
        for (const format of ['docx', 'pptx', 'xlsx']) {
            const view = PLUGIN_MANIFEST.contributes.ui?.views.find(candidate => candidate.id === `${format}-${kind}-file`);
            const hosted = format === 'pptx' ? kind === 'app' ? 'office-pptx-kept' : 'office-pptx'
                : format === 'xlsx' && kind === 'app' ? 'office-xlsx-kept'
                : format === 'xlsx' || kind !== 'app' ? `office-${format}` : undefined;
            expect(view).toMatchObject(hosted ? { renderer: hosted, fallbackRenderers: [format] }
                : { renderer: kind === 'app' && format === 'docx' ? 'office-kept-word' : format });
        }
    }
    expect(viewers?.find(viewer => viewer.id === 'xlsx-app-file-viewer')?.mimeTypes).toContain('application/vnd.ms-excel.sheet.macroEnabled.12');
});
it('carries the exact kept deck warning in the hosted launch', () => {
    const ref = { kind: 'artifact', handle: 'opaque' };
    const source = { kind: 'artifact', artifactId: 'slides', revision: '2' };
    const launchInput = { ref, source, format: 'pptx', writable: true };
    expect(readOfficeFile({ launchInput: { ...launchInput, previousPictureMayRemain: true } })).toEqual({
        ref, source, format: 'pptx', inspectArtifactReview: true, previousPictureMayRemain: true,
    });
    expect(readOfficeFile({ launchInput: { ...launchInput, previousPictureMayRemain: false } })).toEqual({
        ref, source, format: 'pptx', inspectArtifactReview: true,
    });
});
it('opens a kept workbook on the page that reviews its changes, and only asks about them where it can be changed', () => {
    const ref = { kind: 'artifact', handle: 'opaque' };
    const source = { kind: 'artifact', artifactId: 'prices', revision: '3' };
    expect(readOfficeFile({ launchInput: { ref, source, format: 'xlsx', writable: true } })).toEqual({
        ref, source, format: 'xlsx', inspectArtifactReview: true,
    });
    expect(readOfficeFile({ launchInput: { ref, source, format: 'xlsx', writable: false } })).toEqual({ ref, source, format: 'xlsx' });
});

const changeId = 'c0d0e0f0-1234-1234-1234-123456789012';
const places = ['Prices', 'Other'].map(sheet => ({ format: 'xlsx' as const, sheet, range: 'B4' }));
const sheetPart = 'xl/worksheets/sheet1.xml';
const workbookWithValue = (cell: string) => zipSync({
    'xl/workbook.xml': strToU8('<workbook xmlns:r="urn:rel"><sheets><sheet name="Prices" r:id="rId1"/></sheets></workbook>'),
    'xl/_rels/workbook.xml.rels': strToU8('<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>'),
    [sheetPart]: strToU8(`<worksheet><sheetData><row><c r="B4"><v>${cell}</v></c></row></sheetData></worksheet>`),
});
const workbook = workbookWithValue('12');
const change = {
    changeId, source, before: { sha256: 'a'.repeat(64) }, after: { sha256: 'b'.repeat(64) },
    changes: places.map(place => ({ place, label: place.sheet, before: 12, after: 13 })),
    consequences: [], notices: [],
};

const mounted: Array<ReturnType<typeof createRoot>> = [];
let dom: JSDOM | undefined;
afterEach(async () => {
    await act(async () => { mounted.splice(0).forEach(root => root.unmount()); });
    dom?.window.close();
    dom = undefined;
    vi.unstubAllGlobals();
});

async function setup(input: 'text' | 'number' = 'text') {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    dom = new JSDOM();
    vi.stubGlobal('window', dom.window);
    vi.stubGlobal('document', dom.window.document);
    let watch: ((changeId?: string) => void) | undefined;
    const container = document.createElement('div');
    let bytes = workbook;
    let revision = 'rev1';
    const stat = vi.fn<OfficeDocumentOptions['host']['statOpenableContent']>(async () => ({
        status: 'ready', sizeBytes: bytes.length, contentClass: 'binary', mimeType: 'application/octet-stream', revision,
    }));
    const read = vi.fn<OfficeDocumentOptions['host']['readOpenableContent']>(async () => ({
        status: 'ready', revision, content: { kind: 'base64', base64: Buffer.from(bytes).toString('base64') },
    }));
    const action = vi.fn<OfficeDocumentOptions['host']['executeAction']>(async () => ({ kind: 'no_review' }));
    let cell = '12';
    const open = vi.fn(async (loaded: Uint8Array) => {
        const sheet = unzipSync(loaded)[sheetPart];
        if (sheet) cell = strFromU8(sheet).match(/<v>([^<]*)<\/v>/)?.[1] ?? '';
    });
    const goTo = vi.fn(async (_place: typeof places[number]) => {});
    const dispose = vi.fn();
    const mark = vi.fn<OfficeAdapter['mark']>();
    const following = vi.fn<NonNullable<OfficeAdapter['following']>>(async () => []);
    let select: ((selection: OfficeSelection | null) => void) | undefined;
    const loadAdapter = vi.fn<OfficeDocumentOptions['loadAdapter']>(async () => () => ({
        open, goTo, dispose,
        onSelect(listener) { select = listener; return () => { select = undefined; }; }, onParts: () => () => {}, showPart: async () => {},
        mark,
        async read() { return { ok: true, input, typed: cell, shown: cell }; },
        following,
        async edit(edit) {
            if (edit.kind === 'setCells') cell = String(edit.cells[0].value);
            else cell = edit.text;
        },
        async save() { return workbookWithValue(cell); },
    }));
    const save = vi.fn<NonNullable<OfficeDocumentOptions['host']['saveOpenableContent']>>(async request => {
        expect(request.expectedRevision).toBe(revision);
        revision = `saved-edition-${computeSha256HexDigest(Buffer.from(request.base64, 'base64'))}`;
        bytes = new Uint8Array(Buffer.from(request.base64, 'base64'));
        return { status: 'saved', revision };
    });
    const options: OfficeDocumentOptions = {
        file, container, host: { statOpenableContent: stat, readOpenableContent: read, executeAction: action, saveOpenableContent: save }, loadAdapter,
        watchFile(listener) {
            watch = listener;
            return () => { watch = undefined; };
        },
    };
    let current!: ReturnType<typeof useOfficeDocument>;
    function Probe() { current = useOfficeDocument(options); return null; }
    let root: ReturnType<typeof createRoot>;
    return {
        options, stat, read, action, open, goTo, mark, dispose, loadAdapter, save, following,
        view: () => current,
        select: (selection: OfficeSelection | null) => act(async () => { select?.(selection); }),
        async mount() {
            root = createRoot(document.createElement('div'));
            mounted.push(root);
            await act(async () => root.render(createElement(Probe)));
            await settle(() => expect(current.content.status).not.toBe('loading'));
        },
        changeFile: (changeId?: string, nextRevision = 'rev2') => act(async () => { revision = nextRevision; watch?.(changeId); }),
        notifyFile: () => act(async () => { watch?.(); }),
        close: () => act(async () => { mounted.splice(mounted.indexOf(root), 1); root.unmount(); }),
        setBytes: (value: Uint8Array) => { bytes = value; },
    };
}

it.each([
    ['English', "Not available on this Machine. It's Restricted."],
    ['French', 'Indisponible sur cette machine. Elle est restreinte.'],
])('shows the Restricted Machine refusal once on the Office page in %s', async (_language, sentence) => {
    const page = await setup();
    window.matchMedia = vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} }) as MediaQueryList);
    const refusal = Promise.withResolvers<never>();
    page.action.mockImplementation(() => refusal.promise);
    const setHead = vi.fn<NonNullable<RenderContext['hostApi']['setHead']>>(async () => {});
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    mounted.push(root);
    await act(async () => root.render(officeSurface({ loadAdapter: page.loadAdapter, file })({
        surface: createSurfaceContextFixture({ target: { kind: 'project', projectKey: 'kiln' } }),
        plugin: { id: 'happier.document-previews', version: '1' }, signal: new AbortController().signal,
        hostApi: { ...page.options.host, setHead, async onHeadPress() { return { dispose() {} }; },
            readResource: vi.fn<PluginUiHostApi['readResource']>() } as RenderContext['hostApi'],
    })));
    await settle(() => expect(setHead).toHaveBeenLastCalledWith(expect.objectContaining({ edit: true })));
    await act(async () => refusal.reject(new PluginError({
        code: 'requester_account_material_unavailable', message: sentence,
        failureCause: { phase: 'execution_authorization', errorClass: 'Error', errorCode: 'requester_account_material_unavailable',
            nativeErrorReason: 'restricted_machine', httpStatus: null },
    })));
    await settle(() => {
        expect(container.textContent?.split(sentence)).toHaveLength(2);
        if (_language === 'French') expect(container.textContent).not.toContain("Not available on this Machine. It's Restricted.");
        expect(setHead.mock.lastCall?.[0]?.edit).toBeUndefined();
        expect(container.querySelector('[data-testid="office-edit"]')).toBeNull();
    });
});

it('keeps the opened workbook and its review during an outage and opens the next edition on recovery', async () => {
    const page = await setup();
    page.action.mockResolvedValue({ kind: 'review', state: 'prepared', change });
    await page.mount();
    await settle(() => expect(page.view().review?.state).toBe('prepared'));
    const selection = { kind: 'cells', place: places[0], rects: [], cells: [{ ref: 'B4', value: 12, text: '12' }] } as const;
    await page.select(selection);
    const opened = page.view();

    page.action.mockResolvedValue({ kind: 'review', state: 'could_not_check', code: 'machine_offline' });
    page.stat.mockResolvedValueOnce({ status: 'unavailable', errorCode: 'machine_offline' });
    await page.changeFile();
    expect(page.view()).toMatchObject({ computerAway: true });
    expect(page.view().content).toBe(opened.content);
    expect(page.view().review).toBe(opened.review);
    expect(page.view().selection).toEqual(selection);
    expect(page.open).toHaveBeenCalledTimes(1);

    page.action.mockResolvedValue({ kind: 'no_review' });
    page.setBytes(workbookWithValue('13'));
    await page.changeFile();
    await settle(() => expect(page.view()).toMatchObject({ computerAway: false, content: { status: 'ready', revision: 'rev2' } }));

    page.stat.mockResolvedValueOnce({ status: 'unavailable', errorCode: 'permission_denied' });
    await page.changeFile();
    expect(page.view().content.status).toBe('failed');
});

async function settle(assertion: () => void) {
    await vi.waitFor(async () => { await act(async () => {}); assertion(); });
}

it('shows Before from the verified kept Word pair, then preserves Keep after History trims the earlier edition', async () => {
    const page = await setup();
    window.matchMedia = vi.fn(() => ({
        matches: false, addEventListener() {}, removeEventListener() {},
    }) as MediaQueryList);
    const before = zipSync({ 'word/document.xml': strToU8('<document>Earlier wording</document>') });
    const after = zipSync({ 'word/document.xml': strToU8('<document>Later wording</document>') });
    const source = { kind: 'artifact', artifactId: 'letter', revision: '7' } as const;
    const ref = { kind: 'artifact', handle: 'exact-after' } as const;
    const beforeRef = { kind: 'artifact', handle: 'exact-before' } as const;
    const change = {
        changeId, source,
        before: { revision: '6', sha256: computeSha256HexDigest(before) },
        after: { revision: '7', sha256: computeSha256HexDigest(after) },
        changes: [{ place: { format: 'docx' as const, paragraph: 1, text: 'Earlier wording' },
            label: 'Paragraph 2', before: 'Earlier wording', after: 'Later wording' }],
        consequences: [], notices: [],
    };
    const reviewRef = { kind: 'artifact', handle: 'review' } as const;
    const bound = readOfficeFile({ launchInput: { ref, source, reviewRef, writable: true } });
    if (!bound) throw new Error('Expected the mounted kept Word view');
    let trimmed = false;
    let kept = false;
    const edition = (handle: string) => handle === beforeRef.handle ? { bytes: before, revision: 'artifact:6:before' }
        : handle === reviewRef.handle ? { bytes: strToU8(JSON.stringify({ change, beforeRef })), revision: 'review' }
        : { bytes: after, revision: 'artifact:7:after' };
    page.stat.mockImplementation(async ref => {
        if (trimmed && ref.handle === beforeRef.handle) return { status: 'unavailable', errorCode: 'artifact_revision_unavailable' };
        const { bytes, revision } = edition(ref.handle);
        return { status: 'ready', sizeBytes: bytes.length, contentClass: 'binary',
            mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', revision };
    });
    page.read.mockImplementation(async ({ ref }) => {
        const { bytes, revision } = edition(ref.handle);
        return { status: 'ready', revision, content: { kind: 'base64', base64: Buffer.from(bytes).toString('base64') } };
    });
    page.action.mockImplementation(async (_identity, input) => {
        if (input && typeof input === 'object' && 'operation' in input) {
            if (!trimmed) {
                trimmed = true;
                throw Object.assign(new Error('Earlier version unavailable'), { code: 'not_found' });
            }
            kept = true;
            return { kind: 'kept' };
        }
        if (kept) return { kind: 'no_review', notices: ['earlier_version_gone'] };
        return { kind: 'review', state: 'prepared', change: { ...change, notices: trimmed ? ['earlier_version_gone'] : [] } };
    });
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    mounted.push(root);
    await act(async () => root.render(officeSurface({ file: bound, loadAdapter: page.loadAdapter })({
        surface: createSurfaceContextFixture({ colorScheme: 'light' }),
        plugin: { id: 'com.acme.fixture', version: '1' },
        signal: new AbortController().signal,
        hostApi: { ...page.options.host, readResource: vi.fn<PluginUiHostApi['readResource']>(),
            async watchContext() { return { async dispose() {} }; } } as RenderContext['hostApi'],
    })));
    const find = (testId: string) => container.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`);
    await settle(() => expect(page.mark).toHaveBeenLastCalledWith(expect.arrayContaining([
        expect.objectContaining({ kind: 'change', before: 'Earlier wording' }),
    ])));
    expect(page.read.mock.calls.some(([request]) => request.ref.handle === beforeRef.handle)).toBe(true);
    await act(async () => { find('office-change-undo')?.click(); });
    await settle(() => {
        expect(page.mark).toHaveBeenLastCalledWith(expect.arrayContaining([
            expect.objectContaining({ kind: 'change', before: null }),
        ]));
        expect(find('office-change-undo')).toBeNull();
        expect(find('office-change-keep')).not.toBeNull();
    });
    await act(async () => { find('office-change-keep')?.click(); });
    await settle(() => expect(find('office-change-card')).toBeNull());
    expect(kept).toBe(true);
    expect(find('office-kept')?.closest('[role=status]')?.textContent).toBe('Kept');
    await act(async () => { find('office-kept')?.dispatchEvent(new window.Event('animationend', { bubbles: true })); });
    expect(find('office-kept')).toBeNull();
});

it('keeps the workbook cells readable in the hosted quick preview when the interactive viewer fails', async () => {
    const page = await setup();
    page.open.mockRejectedValueOnce(new Error('Interactive viewer unavailable'));
    window.matchMedia = vi.fn(() => ({
        matches: false, addEventListener() {}, removeEventListener() {},
    }) as MediaQueryList);
    const controller = new AbortController();
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    mounted.push(root);
    const renderOffice = officeSurface({ file, loadAdapter: page.loadAdapter });
    await act(async () => root.render(renderOffice({
        surface: createSurfaceContextFixture({ colorScheme: 'light' }),
        plugin: { id: 'com.acme.fixture', version: '1' },
        signal: controller.signal,
        hostApi: { ...page.options.host,
            async readResource() { throw new Error('Unexpected Resource read'); },
            async watchContext() { return { async dispose() {} }; },
        } as RenderContext['hostApi'],
    })));
    await settle(() => expect(container.querySelector('.office-page')?.getAttribute('data-viewer')).toBe('failed'));
    await settle(() => {
        const preview = container.querySelector<HTMLIFrameElement>('iframe[title="Prices"]');
        expect(preview?.hasAttribute('sandbox')).toBe(true);
        expect(new window.DOMParser().parseFromString(preview!.srcdoc, 'text/html').body.textContent).toContain('12');
    });
});

it.each(['ready', 'failed'] as const)('opens the row of an edit at its place, and says when the file was changed after it, with the viewer %s', async viewer => {
    const editions = { first: workbookWithValue('13'), second: workbookWithValue('14') };
    for (const now of ['first', 'second'] as const) {
        const page = await setup();
        window.matchMedia = vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} }) as MediaQueryList);
        page.setBytes(editions[now]);
        if (viewer === 'failed') page.open.mockRejectedValueOnce(Object.assign(new Error(), { code: 'worker_unavailable' }));
        const container = document.body.appendChild(document.createElement('div'));
        const root = createRoot(container);
        mounted.push(root);
        const surface = createSurfaceContextFixture({ colorScheme: 'light' });
        const launchInput = { fileViewerPosition: { place: places[0], sha256: computeSha256HexDigest(editions.first) } };
        const hostApi = { ...page.options.host,
            async readResource() { throw new Error('Unexpected Resource read'); },
            async watchContext() { return { async dispose() {} }; },
        } as RenderContext['hostApi'];
        await act(async () => root.render(officeSurface({ file, loadAdapter: page.loadAdapter, watchFile: page.options.watchFile })({
            surface, launchInput, plugin: { id: 'com.acme.fixture', version: '1' }, signal: new AbortController().signal, hostApi,
        })));
        await settle(() => expect(container.querySelector('.office-page')?.getAttribute('data-viewer')).toBe(viewer));
        const said = () => container.querySelector('[data-testid="office-changed-since-edit"]')?.textContent ?? null;
        expect(said()).toBe(now === 'first' ? null : 'This file was changed after this edit. You see it as it is now.');
        expect(page.goTo.mock.calls).toEqual(viewer === 'ready' && now === 'first' ? [[places[0]]] : []);
        if (viewer === 'ready' && now === 'first') {
            // The file changes while it stays open: the person sees that happen, and the row they pressed was right.
            page.setBytes(editions.second);
            await page.changeFile();
            await settle(() => expect(page.open).toHaveBeenCalledTimes(2));
            expect(said()).toBeNull();
            expect(page.goTo).toHaveBeenCalledTimes(1);
        }
    }
});

it('draws the cells a piece in the chat names when that piece opens the workbook', async () => {
    const page = await setup();
    window.matchMedia = vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} }) as MediaQueryList);
    const reveal = vi.fn(async () => {});
    const create = await page.loadAdapter();
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    mounted.push(root);
    await act(async () => root.render(officeSurface({
        file, loadAdapter: async () => (...at) => ({ ...create(...at), find: { kind: 'workbook', reveal, clear() {}, search: async () => null } }),
        watchFile: page.options.watchFile,
    })({
        surface: createSurfaceContextFixture({ colorScheme: 'light' }), launchInput: { fileViewerPosition: places[0] },
        plugin: { id: 'com.acme.fixture', version: '1' }, signal: new AbortController().signal,
        hostApi: { ...page.options.host,
            async readResource() { throw new Error('Unexpected Resource read'); },
            async watchContext() { return { async dispose() {} }; },
        } as RenderContext['hostApi'],
    })));
    await settle(() => expect(container.querySelector('.office-page')?.getAttribute('data-viewer')).toBe('ready'));
    expect(reveal).toHaveBeenCalledExactlyOnceWith(places[0]);
});

it('shows the picture before once while a change waits, and takes it away with the change', async () => {
    const page = await setup();
    window.matchMedia = vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} }) as MediaQueryList);
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    mounted.push(root);
    const source = { kind: 'workspaceFile', workspaceId: 'ws1', machineId: 'machine1', path: 'open-day.pptx' } as const;
    const picture = { ...change, source, changes: [{ place: { format: 'pptx' as const, slide: 0, shapeId: 'slide:0:256:shape:1' },
        label: 'Slide 1, the picture', part: 'picture' as const, before: 'A plate', after: 'A plate' }] };
    let waiting = true;
    page.action.mockImplementation(async (_ref, input) => input && typeof input === 'object' && 'pictureBefore' in input
        ? null : waiting ? { kind: 'review', state: 'prepared', change: picture } : { kind: 'no_review' });
    let changed: (() => void) | undefined;
    const loadAdapter: OfficeDocumentOptions['loadAdapter'] = async () => {
        const create = await page.loadAdapter();
        return (...args) => ({ ...create(...args), onParts(listener) { listener({ labels: ['One'], current: 0 }); return () => {}; } });
    };
    await act(async () => root.render(officeSurface({ loadAdapter, file: { ...file, source, format: 'pptx' },
        watchFile: listener => { changed = listener; return () => {}; } })({
        surface: createSurfaceContextFixture({ target: { kind: 'project', projectKey: 'kiln' } }),
        plugin: { id: 'com.acme.fixture', version: '1' }, signal: new AbortController().signal,
        hostApi: { ...page.options.host, readResource: vi.fn<PluginUiHostApi['readResource']>() } as RenderContext['hostApi'],
    })));
    const shown = (id: string) => container.querySelectorAll(`[data-testid="${id}"]`).length;
    await settle(() => expect([shown('office-slide-before'), shown('office-change-card')]).toEqual([1, 1]));

    // While its computer is off, what the picture shows can be read and not changed.
    const words = () => container.querySelector<HTMLInputElement>('[data-testid="office-picture-description"]');
    expect(words()?.readOnly).toBe(false);
    page.stat.mockResolvedValueOnce({ status: 'unavailable', errorCode: 'machine_offline' });
    await act(async () => { changed?.(); });
    await settle(() => expect(words()?.readOnly).toBe(true));

    waiting = false;
    await act(async () => { changed?.(); });
    await settle(() => expect(shown('office-change-card')).toBe(0));
    expect(shown('office-slide-before')).toBe(0);
});

it.each([
    [[4], 'The one before is still in the file, on slide 4.'],
    [[2, 4], 'The one before is still in the file, on slides 2 and 4.'],
    [undefined, 'The previous picture may still be inside this file.'],
])('says where the picture before still stands: %j', async (slides, sentence) => {
    const page = await setup();
    window.matchMedia = vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} }) as MediaQueryList);
    const source = { kind: 'workspaceFile', workspaceId: 'ws1', machineId: 'machine1', path: 'open-day.pptx' } as const;
    page.action.mockImplementation(async (_ref, input) => input && typeof input === 'object' && 'pictureBefore' in input ? null
        : { kind: 'review', state: 'prepared', previousPictureMayRemain: true, change: { ...change, source, changes: [{
            place: { format: 'pptx' as const, slide: 0, shapeId: 'slide:0:256:shape:1' }, label: 'Slide 1, the picture', part: 'picture' as const,
            before: 'A plate', after: 'A plate', pictureBefore: { part: 'ppt/media/image1.jpg', ...(slides ? { slides } : {}) } }] } });
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    mounted.push(root);
    await act(async () => root.render(officeSurface({ loadAdapter: page.loadAdapter, file: { ...file, source, format: 'pptx' } })({
        surface: createSurfaceContextFixture({ target: { kind: 'project', projectKey: 'kiln' } }),
        plugin: { id: 'com.acme.fixture', version: '1' }, signal: new AbortController().signal,
        hostApi: { ...page.options.host, readResource: vi.fn<PluginUiHostApi['readResource']>() } as RenderContext['hostApi'],
    })));
    await settle(() => expect(container.querySelector('[data-testid="office-notice:previousPictureMayRemain"]')?.textContent).toBe(sentence));
});

it('says that the text of a slide is new and the other slides are not, for one change', async () => {
    const page = await setup();
    window.matchMedia = vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} }) as MediaQueryList);
    const source = { kind: 'workspaceFile', workspaceId: 'ws1', machineId: 'machine1', path: 'open-day.pptx' } as const;
    const text = (slide: number) => ({ place: { format: 'pptx' as const, slide, shapeId: `slide:${slide}:256:shape:0` },
        label: `Slide ${slide + 1}, the title`, before: 'Open day', after: 'Spring open day' });
    const deck = page.loadAdapter;
    const loadAdapter: OfficeDocumentOptions['loadAdapter'] = async () => {
        const create = await deck();
        return (...args) => ({ ...create(...args), onParts(listener) { listener({ labels: ['One', 'Two'], current: 0 }); return () => {}; } });
    };
    const card = async (changes: ReturnType<typeof text>[]) => {
        page.action.mockResolvedValue({ kind: 'review', state: 'prepared', change: { ...change, source, changes } });
        const container = document.body.appendChild(document.createElement('div'));
        const root = createRoot(container);
        mounted.push(root);
        await act(async () => root.render(officeSurface({ loadAdapter, file: { ...file, source, format: 'pptx' } })({
            surface: createSurfaceContextFixture({ target: { kind: 'project', projectKey: 'kiln' } }),
            plugin: { id: 'com.acme.fixture', version: '1' }, signal: new AbortController().signal,
            hostApi: { ...page.options.host, readResource: vi.fn<PluginUiHostApi['readResource']>() } as RenderContext['hostApi'],
        })));
        await settle(() => expect(container.querySelector('[data-testid="office-change-place"]')).not.toBeNull());
        return container.querySelector('[data-testid="office-change-place"]')!.textContent;
    };
    expect(await card([text(0)])).toBe('The text is newThe other slides are as they were.');
    expect(await card([text(0), text(1)])).not.toContain('The other slides');
});

it.each([
    ['a phone', true, 'machine_unavailable', 'This computer didn’t answer.'],
    ['a wide page', false, 'interaction_disabled', 'The change couldn’t be sent yet.'],
] as const)('keeps the chosen picture on %s when it is turned away, says why, and saves it with Try again', async (_where, narrow, reason, sentence) => {
    const page = await setup();
    window.matchMedia = vi.fn(() => ({ matches: narrow, addEventListener() {}, removeEventListener() {} }) as MediaQueryList);
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    mounted.push(root);
    let answers = false;
    const operationPlace = { format: 'pptx' as const, slideNumber: 1, shapeId: 'slide:0:256:shape:1', picture: '1' };
    const edits: unknown[] = [];
    page.action.mockImplementation(async (_ref, input) => {
        const refusal = new PluginError({ code: 'unavailable', diagnostics: [{ code: `plugin_surface_contributed_action_unavailable:${reason}`, severity: 'error' }] });
        if (input && typeof input === 'object' && 'address' in input && !('operations' in input)) {
            if (!answers && narrow) throw refusal;
            return { kind: 'inspected', address: input.address, picture: { description: '', replaceable: true }, operationPlace };
        }
        if (!input || typeof input !== 'object' || !('operations' in input)) return { kind: 'no_review' };
        edits.push(input.operations);
        if (!answers) throw refusal;
        return { kind: 'edited', change };
    });
    const loadAdapter: OfficeDocumentOptions['loadAdapter'] = async () => {
        const create = await page.loadAdapter();
        return (...args) => ({ ...create(...args), onParts(listener) { listener({ labels: ['One'], current: 0 }); return () => {}; } });
    };
    await act(async () => root.render(officeSurface({ loadAdapter, file: { ...file, source: { ...source, path: 'open-day.pptx' }, format: 'pptx' } })({
        surface: createSurfaceContextFixture({ target: { kind: 'project', projectKey: 'kiln', checkout: { serverId: 'home', machineId: 'machine', workspaceId: 'workspace', rootPath: '/home/nora/little-kiln' } } }),
        plugin: { id: 'com.acme.fixture', version: '1' }, signal: new AbortController().signal,
        hostApi: { ...page.options.host, readResource: vi.fn<PluginUiHostApi['readResource']>() } as RenderContext['hostApi'],
    })));
    const control = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    await settle(() => expect(control('office-page')?.dataset.viewer).toBe('ready'));
    const place = { format: 'pptx' as const, slide: 0, shapeId: 'slide:0:256:shape:1' };
    await page.select({ kind: 'picture', place, rects: [] });
    const chooses = async (bytes: Uint8Array<ArrayBuffer>) => {
        await act(async () => { control('office-another-picture')!.click(); });
        // Each way says what comes next; on a wide page the bar stays above them, and a second press closes them.
        expect(control('office-picture-from-device')?.querySelector('small')?.textContent).toBe('Its own window for pictures opens');
        expect(control('office-picture-from-files')?.querySelector('small')?.textContent).toBe('little-kiln');
        expect(control('office-another-picture') === null).toBe(narrow);
        if (!narrow) {
            expect(control('office-another-picture')?.getAttribute('aria-expanded')).toBe('true');
            await act(async () => { control('office-another-picture')!.click(); });
            expect(control('office-picture-choice')).toBeNull();
            expect(control('office-another-picture')?.getAttribute('aria-expanded')).toBe('false');
            await act(async () => { control('office-another-picture')!.click(); });
        }
        const input = control('office-picture-input') as HTMLInputElement;
        Object.defineProperty(input, 'files', { configurable: true, value: [new File([bytes], 'new.png')] });
        await act(async () => { input.dispatchEvent(new window.Event('change', { bubbles: true })); });
    };
    // A file that is no picture: a phone keeps only Another picture beside the sentence, so both can be read.
    await chooses(new TextEncoder().encode('no picture'));
    await settle(() => expect(control('office-selection-status')).not.toBeNull());
    expect(control('office-another-picture')).not.toBeNull();
    expect([control('office-add-to-message') === null, control('office-picture-describe') === null]).toEqual([narrow, narrow]);

    await chooses(new Uint8Array(await readFile(new URL('./office/fixtures/new.png', import.meta.url))));
    await settle(() => expect(control('office-selection-status')?.textContent).toBe(`${sentence} Your picture is still here.`));
    expect(control('office-picture-input')).toBeNull();
    // A phone's bar holds the sentence and the one press that helps.
    expect([control('office-add-to-message') === null, control('office-another-picture') === null]).toEqual([narrow, narrow]);

    answers = true;
    await act(async () => { control('office-picture-again')!.click(); });
    await settle(() => expect(control('office-picture-again')).toBeNull());
    expect(edits).toHaveLength(narrow ? 1 : 2);
    for (const edit of edits) expect(edit).toEqual([{ kind: 'replacePicture', place: operationPlace, image: { kind: 'sent', base64: expect.any(String) } }]);
    expect(container.textContent).not.toContain('still here');
});

it('tells an App that draws no head for a kept file what is pointed at, once for each place', async () => {
    const page = await setup();
    window.matchMedia = vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} }) as MediaQueryList);
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    mounted.push(root);
    const setHead = vi.fn<NonNullable<PluginUiHostApi['setHead']>>(async () => {});
    const kept = { kind: 'artifact', artifactId: 'prices', revision: '3' } as const;
    await act(async () => root.render(officeSurface({ file: { ...file, source: kept, ref: { kind: 'artifact', handle: 'opaque' } }, loadAdapter: page.loadAdapter })({
        surface: createSurfaceContextFixture({ target: { kind: 'app' } }),
        plugin: { id: 'com.acme.fixture', version: '1' }, signal: new AbortController().signal,
        hostApi: { ...page.options.host, setHead, readResource: vi.fn<PluginUiHostApi['readResource']>() } as RenderContext['hostApi'],
    })));
    await settle(() => expect(container.querySelector('.office-page')?.getAttribute('data-viewer')).toBe('ready'));
    expect(setHead).not.toHaveBeenCalled();
    const cells = { kind: 'cells' as const, place: places[0], cells: [{ ref: 'B4', value: 12, text: '€12' }] };
    await page.select({ ...cells, rects: [] });
    expect(setHead.mock.calls).toEqual([[{ mode: 'view', selection: { attachmentLocalId: 'office-selection', value: expect.objectContaining({
        value: { address: expect.objectContaining({ source: kept, sha256: computeSha256HexDigest(workbook), place: places[0] }), outline: [], cells: cells.cells },
    }) } }]]);
    // The sheet scrolls under the same cell.
    await page.select({ ...cells, rects: [{ x: 1, y: 40, width: 10, height: 10 }] });
    expect(setHead).toHaveBeenCalledTimes(1);
    await page.select(null);
    expect(setHead).toHaveBeenLastCalledWith(null);
});

it('copies the pointed cells as rows and columns, an empty cell included', async () => {
    const page = await setup();
    window.matchMedia = vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} }) as MediaQueryList);
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    mounted.push(root);
    const writeClipboard = vi.fn<PluginUiHostApi['writeClipboard']>().mockResolvedValue(undefined);
    await act(async () => root.render(officeSurface({ file, loadAdapter: page.loadAdapter })({
        surface: createSurfaceContextFixture({ target: { kind: 'project', projectKey: 'riverbank' } }),
        plugin: { id: 'com.acme.fixture', version: '1' }, signal: new AbortController().signal,
        hostApi: { ...page.options.host, readResource: vi.fn<PluginUiHostApi['readResource']>(), writeClipboard } as RenderContext['hostApi'],
    })));
    await settle(() => expect(container.querySelector('.office-page')?.getAttribute('data-viewer')).toBe('ready'));
    await page.select({ kind: 'cells', place: places[0], rects: [], cells: [
        { ref: 'B4', value: 14, text: '€14' }, { ref: 'C4', value: 4, text: '4' }, { ref: 'C5', value: 3, text: '3' },
    ] });
    await act(async () => { container.querySelector<HTMLElement>('[data-testid="office-copy"]')!.click(); });
    expect(writeClipboard).toHaveBeenCalledWith('€14\t4\n\t3');
});

it('copies the pointed picture where the App has a clipboard for one, and says so when it is refused', async () => {
    const page = await setup();
    window.matchMedia = vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} }) as MediaQueryList);
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    mounted.push(root);
    const png = Buffer.from('iVBORw0KGgo=', 'base64');
    const drawing = vi.fn(async () => new Blob([png], { type: 'image/png' }));
    const loadAdapter: OfficeDocumentOptions['loadAdapter'] = async () => {
        const create = await page.loadAdapter();
        return (...args) => ({ ...create(...args), onParts(listener) { listener({ labels: ['One'], current: 0, drawing }); return () => {}; } });
    };
    const Surface = officeSurface({ loadAdapter, file: { ...file, source: { ...source, path: 'open-day.pptx' }, format: 'pptx' } });
    const show = (writeClipboardImage?: PluginUiHostApi['writeClipboardImage']) => act(async () => root.render(Surface({
        surface: createSurfaceContextFixture({ target: { kind: 'project', projectKey: 'kiln' } }),
        plugin: { id: 'com.acme.fixture', version: '1' }, signal: new AbortController().signal,
        hostApi: { ...page.options.host, readResource: vi.fn<PluginUiHostApi['readResource']>(), writeClipboardImage } as RenderContext['hostApi'],
    })));
    const copy = () => container.querySelector<HTMLElement>('[data-testid="office-copy"]');
    const place = { format: 'pptx' as const, slide: 0, shapeId: 'slide:0:256:shape:1' };
    await show();
    await settle(() => expect(container.querySelector('.office-page')?.getAttribute('data-viewer')).toBe('ready'));
    await page.select({ kind: 'picture', place, rects: [] });
    expect(container.querySelector('[data-testid="office-another-picture"]')).not.toBeNull();
    expect(copy()).toBeNull();
    const write = vi.fn<NonNullable<PluginUiHostApi['writeClipboardImage']>>().mockResolvedValue(undefined);
    await show(write);
    await act(async () => { copy()!.click(); });
    expect(drawing).toHaveBeenCalledWith(place);
    expect(write).toHaveBeenCalledWith(png.toString('base64'));
    expect(container.textContent).toContain('Copied');
    write.mockRejectedValueOnce(new Error('refused'));
    await act(async () => { copy()!.click(); });
    expect(container.textContent).toContain('Couldn’t copy this here.');
});

it('offers the files of its computer for a picture in a kept deck while that computer answers', async () => {
    const page = await setupKept('pptx');
    page.hold(2, workbook);
    window.matchMedia = vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} }) as MediaQueryList);
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    mounted.push(root);
    const loadAdapter: OfficeDocumentOptions['loadAdapter'] = async () => {
        const create = await page.loadAdapter();
        return (...args) => ({ ...create(...args), onParts(listener) { listener({ labels: ['One'], current: 0 }); return () => {}; } });
    };
    const Surface = officeSurface({ loadAdapter, file: page.options.file });
    const pickWorkspaceFile = vi.fn<PluginUiHostApi['pickWorkspaceFile']>(async () => ({ kind: 'cancelled' }));
    const surface = createSurfaceContextFixture({ target: { kind: 'app' }, machineExecutionReady: false });
    let publish: ((next: SurfaceContext) => void) | undefined;
    const hostApi = { ...page.options.host, pickWorkspaceFile, readResource: vi.fn<PluginUiHostApi['readResource']>(),
        async watchContext(listener: NonNullable<typeof publish>) { publish = listener; return { async dispose() {} }; },
    } as unknown as RenderContext['hostApi'];
    await act(async () => root.render(Surface({ surface, hostApi,
        plugin: { id: 'com.acme.fixture', version: '1' }, signal: new AbortController().signal })));
    const control = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    await settle(() => expect(container.querySelector('.office-page')?.getAttribute('data-viewer')).toBe('ready'));
    await page.select({ kind: 'picture', place: { format: 'pptx', slide: 0, shapeId: 'slide:0:256:shape:1' }, rects: [] });
    await act(async () => { control('office-another-picture')!.click(); });
    expect(control('office-picture-from-device')).not.toBeNull();
    expect(control('office-picture-from-files')).toBeNull();
    await act(async () => { publish!({ ...surface, machineExecutionReady: true }); });
    await settle(() => expect(control('office-picture-from-files')).not.toBeNull());
    await act(async () => { control('office-picture-from-files')!.click(); });
    expect(pickWorkspaceFile).toHaveBeenCalledWith(expect.objectContaining({ content: true }));
    expect(control('office-picture-choice')).toBeNull();
});

it('lists every place of a change and goes to the one that is chosen', async () => {
    const page = await setup();
    window.matchMedia = vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} }) as MediaQueryList);
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    mounted.push(root);
    page.action.mockResolvedValue({ kind: 'review', state: 'prepared', change });
    await act(async () => root.render(officeSurface({ file, loadAdapter: page.loadAdapter })({
        surface: createSurfaceContextFixture({ target: { kind: 'project', projectKey: 'riverbank' } }),
        plugin: { id: 'com.acme.fixture', version: '1' }, signal: new AbortController().signal,
        hostApi: { ...page.options.host, readResource: vi.fn<PluginUiHostApi['readResource']>() } as RenderContext['hostApi'],
    })));
    const press = (id: string) => act(async () => { container.querySelector<HTMLElement>(`[data-testid="${id}"]`)!.click(); });
    await settle(() => expect(container.querySelector('[data-testid="office-change-place"]')).not.toBeNull());
    await press('office-change-place');
    expect(container.querySelectorAll('[data-testid^="office-change-row:"]')).toHaveLength(change.changes.length);
    expect(page.goTo).not.toHaveBeenCalled();
    await press('office-change-row:1');
    expect(page.goTo).toHaveBeenLastCalledWith(places[1]);
    expect(container.querySelector('[data-testid="office-change-list"]')).toBeNull();
    expect(document.activeElement?.getAttribute('data-testid')).toBe('office-change-place');
    await press('office-change-place');
    expect(container.querySelector('[aria-current]')?.getAttribute('data-testid')).toBe('office-change-row:1');
});

it('opens the chooser from the Project workbook even with a Session composer open elsewhere', async () => {
    const page = await setup();
    window.matchMedia = vi.fn(() => ({
        matches: false, addEventListener() {}, removeEventListener() {},
    }) as MediaQueryList);
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    mounted.push(root);
    const activeComposer = async () => ({ kind: 'session' as const, sessionId: 'other-session' });
    const readResource = vi.fn<PluginUiHostApi['readResource']>();
    const readComposer = vi.fn<PluginUiHostApi['readComposer']>(async () => ({ status: 'composerUnavailable' }));
    const updateEntityDragDrop = vi.fn<PluginUiHostApi['updateEntityDragDrop']>(async command =>
        command.kind === 'mentionInComposer' ? { accepted: true, outcome: { status: 'applied' } } : { accepted: true });
    await act(async () => root.render(officeSurface({ file, loadAdapter: page.loadAdapter })({
        surface: createSurfaceContextFixture({ target: { kind: 'project', projectKey: 'riverbank' } }),
        plugin: { id: 'com.acme.fixture', version: '1' },
        signal: new AbortController().signal,
        hostApi: { ...page.options.host, activeComposer, readResource, readComposer, updateEntityDragDrop } as RenderContext['hostApi'],
    })));
    await settle(() => expect(container.querySelector('.office-page')?.getAttribute('data-viewer')).toBe('ready'));
    await page.select({ kind: 'cells', place: places[0], rects: [], cells: [{ ref: 'B4', value: 12, text: '12' }] });
    const add = container.querySelector<HTMLButtonElement>('[data-testid="office-add-to-message"]');
    expect(add).not.toBeNull();
    await act(async () => { add!.click(); });
    expect(updateEntityDragDrop).toHaveBeenCalledWith(expect.objectContaining({ kind: 'mentionInComposer' }));
    expect(readComposer).not.toHaveBeenCalled();
});

it('puts a copy of a kept letter beside the message when only a colleague\'s computer can edit it', async () => {
    const page = await setup();
    window.matchMedia = vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} }) as MediaQueryList);
    const letter = zipSync({ 'word/document.xml': strToU8('<document>Orders must be received by 27 March.</document>') });
    const sha256 = computeSha256HexDigest(letter);
    const source = { kind: 'artifact', artifactId: 'letter', revision: '7' } as const;
    const ref = { kind: 'artifact', handle: 'letter-7' } as const;
    page.stat.mockResolvedValue({ status: 'ready', sizeBytes: letter.length, contentClass: 'binary',
        mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', revision: 'artifact:7' });
    page.read.mockResolvedValue({ status: 'ready', revision: 'artifact:7', content: { kind: 'base64', base64: Buffer.from(letter).toString('base64') } });
    const place = { format: 'docx', paragraph: 3, text: 'Orders must be received by 27 March.' } as const;
    const chooseSession = vi.fn(async () => ({ kind: 'sessionAddress', session: { sessionId: 'chosen' } }));
    const attach = vi.fn(async (request: { sessionId?: string }) => request.sessionId
        ? { status: 'attached', workspaceId: 'letters', machineId: 'colleague-computer', path: 'uploads/Letter.docx', sha256 }
        : { status: 'chooseSession' });
    const applyComposer = vi.fn(async (_composer: unknown, _transaction: unknown) => ({ status: 'applied', revision: 2 }));
    let message: ((snapshot: { attachments: readonly { key: string }[] }) => void) | undefined;
    const watchComposer = vi.fn(async (_composer: unknown, listener: typeof message) => {
        message = listener;
        return { dispose: () => { message = undefined; } };
    });
    const point = async (launchInput: Parameters<typeof readOfficeFile>[0]['launchInput'],
        target: Parameters<typeof createSurfaceContextFixture>[0]['target'] = { kind: 'app' }) => {
        const bound = readOfficeFile({ launchInput });
        if (!bound) throw new Error('Expected the mounted letter');
        const container = document.body.appendChild(document.createElement('div'));
        const root = createRoot(container);
        mounted.push(root);
        await act(async () => root.render(officeSurface({ file: bound, loadAdapter: page.loadAdapter })({
            surface: createSurfaceContextFixture({ target }), launchInput,
            plugin: { id: 'com.acme.fixture', version: '1' }, signal: new AbortController().signal,
            hostApi: { ...page.options.host, attachOpenableContentToSession: attach, selectActionInput: chooseSession,
                activeComposer: async () => null, readResource: vi.fn(), applyComposer, watchComposer, focusComposer: async () => null,
                readComposer: async () => ({ status: 'ready', snapshot: { revision: 1 } }) } as unknown as RenderContext['hostApi'],
        })));
        await settle(() => expect(container.querySelector('.office-page')?.getAttribute('data-viewer')).toBe('ready'));
        await page.select({ kind: 'paragraph', place, rects: [{ x: 14, y: 20, width: 200, height: 48 }], cells: [] });
        await act(async () => { container.querySelector<HTMLButtonElement>('[data-testid="office-add-to-message"]')!.click(); });
        return container;
    };
    const kept = { ref, source, name: 'Letter.docx' };
    const wide = await point({ ...kept, writable: true });
    // The message names the same paragraph in the copy, and which letter the copy was made from.
    await settle(() => expect(applyComposer).toHaveBeenCalledWith({ kind: 'session', sessionId: 'chosen' }, expect.objectContaining({
        operations: [expect.objectContaining({ value: expect.objectContaining({ value: expect.objectContaining({ address: expect.objectContaining({
            sha256, place, source: { kind: 'workspaceFile', workspaceId: 'letters', machineId: 'colleague-computer', path: 'uploads/Letter.docx',
                keptFrom: { artifactId: 'letter', revision: '7', sha256 } },
        }) }) }) })],
    })));
    expect(attach.mock.calls.map(([request]) => request.sessionId)).toEqual([undefined, 'chosen']);
    // On a wide page the place stays named at the file after it is in the message.
    await settle(() => expect(wide.querySelector('[data-testid="office-add-to-message"]')?.getAttribute('aria-busy')).not.toBe('true'));
    expect(wide.querySelector('[data-testid="office-add-to-message"]')).not.toBeNull();
    // Writing the message changes nothing here; once it is sent, nothing is pointed at any more.
    await settle(() => expect(message).toBeDefined());
    const key = (applyComposer.mock.calls[0]![1] as { operations: readonly [{ value: { key: string } }] }).operations[0].value.key;
    await act(async () => { message!({ attachments: [{ key }] }); });
    expect(wide.querySelector('[data-testid="office-add-to-message"]')).not.toBeNull();
    await act(async () => { message!({ attachments: [] }); });
    await settle(() => expect(wide.querySelector('[data-testid="office-add-to-message"]')).toBeNull());
    expect(message).toBeUndefined();
    // The viewer names the place anew when it moves on the screen; only pointing at it again brings the bar back.
    await page.select({ kind: 'paragraph', place, rects: [], cells: [] });
    expect(wide.querySelector('[data-testid="office-add-to-message"]')).toBeNull();
    // A deck's viewer keeps every click to itself.
    const viewer = wide.querySelector<HTMLElement>('.office-viewer')!;
    const part = viewer.appendChild(document.createElement('i'));
    viewer.addEventListener('click', event => event.stopPropagation(), { capture: true, once: true });
    await act(async () => { part.click(); });
    part.remove();
    expect(wide.querySelector('[data-testid="office-add-to-message"]')).not.toBeNull();
    // On a phone the message field takes the bar's room; the place keeps its frame until the message is sent.
    window.matchMedia = vi.fn(() => ({ matches: true, addEventListener() {}, removeEventListener() {} }) as MediaQueryList);
    applyComposer.mockClear();
    const phone = await point({ ...kept, writable: true });
    await settle(() => expect(message).toBeDefined());
    await settle(() => expect(phone.querySelector('[data-testid="office-add-to-message"]')).toBeNull());
    expect(phone.querySelector('.office-paragraph-frame')).not.toBeNull();
    await act(async () => { message!({ attachments: [] }); });
    await settle(() => expect(phone.querySelector('.office-paragraph-frame')).toBeNull());
    window.matchMedia = vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} }) as MediaQueryList);
    attach.mockClear();
    // Somebody who can't save the letter sends no copy of it anywhere.
    await point(kept);
    expect(attach).not.toHaveBeenCalled();
    // "Now shorter", pointed at in the copy while its first correction waits: still for that letter, from that edition.
    applyComposer.mockClear();
    const copied = { workspaceId: 'letters', machineId: 'colleague-computer', path: 'uploads/Letter.docx' };
    const inCopy = { kind: 'workspaceFile', ...copied, keptFrom: { artifactId: 'letter', revision: '7', sha256: 'c'.repeat(64) } } as const;
    const correctionOf = (before: string) => page.action.mockResolvedValue({ kind: 'review', state: 'prepared', change: { changeId, source: inCopy,
        before: { sha256: before }, after: { sha256 }, consequences: [], notices: [],
        changes: [{ place, label: 'Paragraph 4', before: 'Orders by 27 March.', after: place.text }] } });
    const openCopy = () => point({ ref: { kind: 'workspaceFile', handle: 'opened-copy' }, workspaceFile: copied }, { kind: 'session', sessionId: 'chosen' });
    correctionOf('c'.repeat(64));
    const first = await openCopy();
    await settle(() => expect(applyComposer).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
        operations: [expect.objectContaining({ value: expect.objectContaining({ value: expect.objectContaining({
            address: expect.objectContaining({ sha256, place, source: inCopy }) }) }) })],
    })));
    expect(first.textContent).toContain('Everything else is as it was.');
    expect(first.textContent).toContain('Keep puts this into your letter.');
    // Somebody typed in the copy before this correction: Keep brings that too, and the card says so.
    correctionOf('d'.repeat(64));
    const later = await openCopy();
    expect(later.textContent).not.toContain('Everything else is as it was.');
    expect(later.textContent).toContain('Keep puts this into your letter, with the earlier changes in this copy.');
});

it('opens a kept Workspace Word change and reads its pair only to produce a separate tracked copy', { timeout: 60_000 }, async () => {
    const page = await setup();
    const before = await readFile(new URL('./office/fixtures/word-section-marks.docx', import.meta.url));
    const parts = unzipSync(before);
    const documentPart = 'word/document.xml';
    parts[documentPart] = strToU8(strFromU8(parts[documentPart]!).replace('>before<', '>after<'));
    const saved = zipSync(parts);
    const afterSha256 = computeSha256HexDigest(saved);
    const trackedCopy = { changeId, afterSha256, hadPriorRevisions: true };
    page.options.file = { ...file, source: { ...source, path: 'report.docx' }, format: 'docx', authorName: 'Change author' };
    // The page's requests for the runtime, answered from the installed package.
    vi.stubGlobal('fetch', async (url: URL) => new Response(await readFile(url)));
    const runtime = new URL('./wasm/', import.meta.resolve('docxodus/core'));
    const make = vi.fn(createTrackedCopy(runtime, () => import(/* @vite-ignore */ new URL('_framework/dotnet.js', runtime).href) as Promise<RuntimeLoader>));
    page.options.makeTrackedCopy = make;
    page.setBytes(saved);
    let kept = false;
    const workspaceChange = { ...change, source: page.options.file.source, after: { sha256: afterSha256 } };
    const readPair = vi.fn(() => ({
        kind: 'docx_copy_pair', beforeBase64: before.toString('base64'), afterBase64: Buffer.from(saved).toString('base64'),
    }));
    page.action.mockImplementation(async (_ref, request) => {
        if (request && typeof request === 'object' && 'copyPair' in request) {
            expect(request).toEqual({ changeId, copyPair: { afterSha256 }, source: page.options.file.source });
            return readPair();
        }
        if (request && typeof request === 'object' && 'operation' in request) return { kind: 'kept' };
        if (!kept) return { kind: 'review', state: 'prepared', change: workspaceChange, trackedCopy };
        if (request && typeof request === 'object' && 'changeId' in request && request.changeId === changeId) {
            return { kind: 'no_review', trackedCopy };
        }
        return { kind: 'no_review' };
    });

    await page.mount();
    await settle(() => expect(page.view().trackedCopy).toEqual(trackedCopy));
    expect(page.view().review?.change?.changeId).toBe(changeId);
    kept = true;
    await act(async () => page.view().keep());
    await act(async () => page.view().checkReview());
    await act(async () => page.view().checkReview());
    expect(page.view().review).toBeNull();
    expect(page.view().trackedCopy).toEqual(trackedCopy);
    expect(page.action).toHaveBeenLastCalledWith(expect.anything(), {
        source: page.options.file.source, observedSha256: afterSha256, changeId,
    }, expect.anything());
    expect(readPair).not.toHaveBeenCalled();
    expect(make).not.toHaveBeenCalled();
    page.save.mockResolvedValueOnce({ status: 'saved', revision: 'copy-edition', name: 'Report, with changes.docx' });
    await expect(page.view().copyTrackedChanges()).resolves.toEqual({ status: 'saved', name: 'Report, with changes.docx' });
    const [request] = page.save.mock.calls[0]!;
    expect(request).toMatchObject({ ref: file.ref, expectedRevision: 'rev1', as: 'copy', copyNameSuffix: ', with changes' });
    const xml = strFromU8(unzipSync(Buffer.from(request.base64, 'base64'))[documentPart]!);
    expect(xml).toContain('<w:del ');
    expect(xml).toContain('<w:ins ');
    expect(xml).toContain('Change author');
    expect(page.view().content).toMatchObject({ status: 'ready', revision: 'rev1', sha256: afterSha256 });
});

it('shows only the copy option and the older marks warning after reopening kept Workspace Word', async ({ onTestFinished }) => {
    const page = await setup();
    window.matchMedia = vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} }) as MediaQueryList);
    const data = await mkdtemp(join(tmpdir(), 'office-page-kept-word-'));
    onTestFinished(() => rm(data, { force: true, recursive: true }));
    const person = { requesterAccount: { accountId: 'word-requester' }, surface: 'ui' } as const;
    const wordFile = { ...file, source: { ...source, path: 'report.docx' }, format: 'docx' } as const;
    const before = await readFile(new URL('./office/fixtures/word-section-marks.docx', import.meta.url));
    const parts = unzipSync(before);
    const documentPart = 'word/document.xml';
    parts[documentPart] = strToU8(strFromU8(parts[documentPart]!).replace('>before<', '>after<'));
    const after = zipSync(parts);
    page.setBytes(after);
    const runtime = new URL('./wasm/', import.meta.resolve('docxodus/core'));
    const makeTrackedCopy = createTrackedCopy(runtime,
        () => import(/* @vite-ignore */ new URL('_framework/dotnet.js', runtime).href) as Promise<RuntimeLoader>);

    // Begin with an Agent's saved, unanswered change on disk. Keep and reopening go through the real Actions.
    const directory = join(data, computeSha256HexDigest(strToU8(person.requesterAccount.accountId)), changeId);
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, 'before.docx'), before);
    await writeFile(join(directory, 'change.json'), JSON.stringify({
        changeId, source: wordFile.source,
        before: { sha256: computeSha256HexDigest(before) }, after: { sha256: computeSha256HexDigest(after) },
        changes: [{ place: { format: 'docx', paragraph: 0, text: 'Trial sentence before.' },
            label: 'Paragraph 1', before: 'Trial sentence before.', after: 'Trial sentence after.' }],
        consequences: [], notices: ['tracked_marks_present'],
    }));
    const kit = await createPluginTestkit({ manifest, module: { activate }, services: {
        fs: { async getPluginDataDirectory() { return data; } },
        worktreeEnvironment: { async admitCheckout() { return { async readFiles() { return [after]; } }; } },
    } as Parameters<typeof createPluginTestkit>[0]['services'] });
    onTestFinished(() => kit.dispose());
    page.action.mockImplementation((ref, input) => kit.invokeAction(typeof ref === 'string' ? ref : ref.localId, input, person));
    const setHead = vi.fn<NonNullable<RenderContext['hostApi']['setHead']>>(async () => {});
    const context: RenderContext = {
        surface: createSurfaceContextFixture({ target: { kind: 'project', projectKey: 'kiln' } }),
        plugin: { id: 'happier.document-previews', version: '1' }, signal: new AbortController().signal,
        hostApi: { ...page.options.host, setHead, async onHeadPress() { return { dispose() {} }; },
            readResource: vi.fn<PluginUiHostApi['readResource']>() } as RenderContext['hostApi'],
    };
    const container = document.body.appendChild(document.createElement('div'));
    const control = (id: string) => container.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);
    const open = async () => {
        const root = createRoot(container);
        mounted.push(root);
        await act(async () => root.render(officeSurface({ file: wordFile, loadAdapter: page.loadAdapter, makeTrackedCopy })(context)));
        return root;
    };

    const first = await open();
    await settle(() => expect(control('office-change-keep')).not.toBeNull());
    expect(page.mark).toHaveBeenLastCalledWith([expect.objectContaining({ kind: 'change' })]);
    await settle(() => expect(setHead.mock.lastCall?.[0]?.menu).toContainEqual(
        expect.objectContaining({ id: 'word-copy' }),
    ));
    await act(async () => { control('office-change-keep')!.click(); });
    await settle(() => expect(control('office-change-card')).toBeNull());
    await act(async () => { first.unmount(); });
    mounted.splice(mounted.indexOf(first), 1);

    setHead.mockClear();
    page.action.mockClear();
    page.mark.mockClear();
    await open();
    await settle(() => expect(setHead.mock.lastCall?.[0]?.menu).toEqual([expect.objectContaining({
        id: 'word-copy', label: 'Copy with tracked changes', detail: expect.stringMatching(/Accept All.*Reject All/u),
    })]));
    expect(page.action).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
        source: wordFile.source, observedSha256: computeSha256HexDigest(after),
    }, expect.anything());
    for (const id of ['office-change-card', 'office-change-keep', 'office-change-undo', 'office-change-place']) {
        expect(control(id)).toBeNull();
    }
    expect(page.mark.mock.calls.flatMap(([marks]) => marks)).toEqual([]);
});

it.each([false, true])('uses only mounted Artifact History refs for tracked copy with the computer off (wrong before edition %s)', async wrongBefore => {
    const page = await setup();
    const before = await readFile(new URL('./office/fixtures/word-section-marks.docx', import.meta.url));
    const parts = unzipSync(before);
    const documentPart = 'word/document.xml';
    parts[documentPart] = strToU8(strFromU8(parts[documentPart]!).replace('>before<', '>after<'));
    const after = zipSync(parts);
    const artifact = { kind: 'artifact', artifactId: 'letter', revision: 'edition-after' } as const;
    const afterRef = { kind: 'artifact', handle: 'opaque-after' } as const;
    const beforeRef = { kind: 'artifact', handle: 'opaque-before' } as const;
    const reviewRef = { kind: 'artifact', handle: 'opaque-review' } as const;
    page.options.file = { source: artifact, ref: afterRef, reviewRef, authorName: 'Shown name', format: 'docx' };
    const review = strToU8(JSON.stringify({ beforeRef, change: { changeId, source: artifact,
        before: { sha256: computeSha256HexDigest(before), revision: 'edition-before' },
        after: { sha256: computeSha256HexDigest(after), revision: 'edition-after' },
        changes: [], consequences: [], notices: ['tracked_marks_present'] } }));
    page.setBytes(after);
    page.action.mockRejectedValue(new Error('The computer is off'));
    page.options.watchFile = undefined;
    const make = vi.fn<NonNullable<typeof page.options.makeTrackedCopy>>()
        .mockResolvedValueOnce({ code: 'could_not_load' })
        .mockResolvedValueOnce({ code: 'could_not_compare' })
        .mockResolvedValue({ bytes: Uint8Array.of(0x50, 0x4b).buffer });
    page.options.makeTrackedCopy = make;
    const priorBytes = wrongBefore ? Buffer.from(after) : before;
    const held = (handle: string) => handle === beforeRef.handle ? priorBytes : handle === reviewRef.handle ? review : after;
    page.stat.mockImplementation(async ref => ({
        status: 'ready', sizeBytes: held(ref.handle).length,
        contentClass: 'binary', mimeType: 'application/octet-stream',
        revision: ref.handle === beforeRef.handle ? 'edition-before' : ref.handle === reviewRef.handle ? 'review' : 'edition-after',
    }));
    page.read.mockImplementation(async ({ ref, expectedRevision }) => ({
        status: 'ready', revision: expectedRevision,
        content: { kind: 'base64', base64: Buffer.from(held(ref.handle)).toString('base64') },
    }));
    page.save.mockResolvedValue({ status: 'saved', revision: 'copy-edition', name: 'Letter, with changes.docx' });

    await page.mount();
    await settle(() => expect(page.view().trackedCopy).toMatchObject({ hadPriorRevisions: true }));
    expect(page.read.mock.calls.map(([request]) => request.ref)).toEqual([afterRef, reviewRef]);
    expect(make).not.toHaveBeenCalled();
    const copied = await page.view().copyTrackedChanges();
    expect(page.action).not.toHaveBeenCalled();
    expect(page.read.mock.calls.map(([request]) => request.ref)).toEqual([afterRef, reviewRef, beforeRef, afterRef]);
    if (wrongBefore) {
        expect(copied).toEqual({ status: 'failed' });
        expect(make).not.toHaveBeenCalled();
        expect(page.save).not.toHaveBeenCalled();
    } else {
        expect(copied).toEqual({ status: 'failed', code: 'could_not_load' });
        expect(page.save).not.toHaveBeenCalled();
        await expect(page.view().copyTrackedChanges()).resolves.toEqual({ status: 'failed', code: 'could_not_compare' });
        expect(page.save).not.toHaveBeenCalled();
        await expect(page.view().copyTrackedChanges()).resolves.toEqual({ status: 'saved', name: 'Letter, with changes.docx' });
        expect(make).toHaveBeenLastCalledWith({
            before: Uint8Array.from(before).buffer,
            after: Uint8Array.from(after).buffer,
            author: 'Shown name',
        }, { signal: expect.any(AbortSignal) });
        expect(page.save).toHaveBeenCalledWith(expect.objectContaining({
            ref: afterRef, expectedRevision: 'edition-after', as: 'copy', copyNameSuffix: ', with changes',
        }), expect.anything());
    }
});

/** A kept file as the App serves it: one ref for its newest version, one for what that version says about its change. */
async function setupKept(format: 'xlsx' | 'docx' | 'pptx', options: { writable?: boolean } = {}) {
    const page = await setup();
    const ref = { kind: 'artifact', handle: 'kept' } as const;
    const reviewRef = { kind: 'artifact', handle: 'kept-review' } as const;
    const hash = (bytes: Uint8Array) => computeSha256HexDigest(bytes);
    const versions = new Map<number, Uint8Array>();
    let newest = 2;
    let review: object = {};
    let unreadable: Awaited<ReturnType<typeof page.stat>> | undefined;
    const answer = (handle: string) => {
        if (handle === reviewRef.handle) {
            const bytes = strToU8(JSON.stringify(review));
            return { bytes, revision: `review:${hash(bytes)}` };
        }
        const version = handle === ref.handle ? newest : Number(handle.replace('version-', ''));
        const bytes = versions.get(version)!;
        return { bytes, revision: `artifact:${version}:${hash(bytes)}` };
    };
    page.stat.mockImplementation(async asked => {
        if (unreadable && asked.handle === ref.handle) return unreadable;
        const { bytes, revision } = answer(asked.handle);
        return { status: 'ready', sizeBytes: bytes.length, contentClass: 'binary', mimeType: 'application/octet-stream', revision };
    });
    page.read.mockImplementation(async request => {
        const { bytes, revision } = answer(request.ref.handle);
        return revision === request.expectedRevision
            ? { status: 'ready', revision, content: { kind: 'base64', base64: Buffer.from(bytes).toString('base64') } } : { status: 'changed' };
    });
    const source = { kind: 'artifact', artifactId: 'kept-file', revision: '2' } as const;
    page.options.file = { ref, source, format, ...(format === 'docx' ? { reviewRef } : {}), ...(options.writable === false ? {} : { inspectArtifactReview: true as const }) };
    function advance(version: number, named: object = {}) {
        newest = version;
        review = named;
        unreadable = undefined;
    }
    return { ...page, ref, source, advance,
        hold(version: number, bytes: Uint8Array) { versions.set(version, bytes); },
        /** What the App tells the page; `version` is what it reads then. */
        async arrives(version: number, named: object = {}) { advance(version, named); await page.notifyFile(); },
        async cannotRead(result: NonNullable<typeof unreadable>) { unreadable = result; await page.notifyFile(); },
        readable() { unreadable = undefined; },
        revision: (version: number) => `artifact:${version}:${hash(versions.get(version)!)}`,
        changeTo: (version: number, change: object = {}) => ({
            changeId, source: { ...source, revision: String(version - 1) }, before: { revision: String(version - 1), sha256: hash(versions.get(version - 1)!) },
            after: { sha256: hash(versions.get(version)!) }, changes: [], consequences: [], notices: [], ...change,
        }),
    };
}

it.each(['docx', 'xlsx'] as const)('offers Apply again for an unanswered kept %s change on reopen', async format => {
    const page = await setupKept(format);
    window.matchMedia = vi.fn(() => ({
        matches: false, addEventListener() {}, removeEventListener() {},
    }) as MediaQueryList);
    const before = format === 'docx' ? zipSync({ 'word/document.xml': strToU8('<document>Before</document>') }) : workbook;
    const after = format === 'docx' ? zipSync({ 'word/document.xml': strToU8('<document>After</document>') }) : workbookWithValue('19');
    page.hold(2, before);
    page.hold(3, after);
    const delta = format === 'docx' ? { place: { format, paragraph: 0, text: 'Before' }, label: 'Paragraph 1', before: 'Before', after: 'After' }
        : { place: places[0], label: 'Prices B4', before: 12, after: 19 };
    const pending = page.changeTo(3, { changes: [delta] });
    const published = { ...pending, after: { ...pending.after, revision: '3' } };
    page.action.mockImplementation(async (_identity, input) => {
        if (input && typeof input === 'object' && 'operation' in input) {
            expect(input).toEqual({ changeId, operation: { kind: 'applyAgain' } });
            page.advance(3, { change: published, beforeRef: { kind: 'artifact', handle: 'version-2' } });
            return { kind: 'edited', change: published };
        }
        if (input && typeof input === 'object' && 'observedSha256' in input && input.observedSha256 === pending.before.sha256) {
            return { kind: 'review', state: 'original', change: pending };
        }
        return { kind: 'review', state: 'prepared', change: published };
    });
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    mounted.push(root);
    const file = readOfficeFile({ launchInput: { ...page.options.file, writable: true } });
    if (!file) throw new Error('Expected the mounted kept Office page');
    await act(async () => root.render(officeSurface({
        file, loadAdapter: page.loadAdapter, watchFile: page.options.watchFile,
    })({
        surface: createSurfaceContextFixture({ colorScheme: 'light' }),
        plugin: { id: 'com.acme.fixture', version: '1' },
        signal: new AbortController().signal,
        hostApi: { ...page.options.host, readResource: vi.fn<PluginUiHostApi['readResource']>(),
            async watchContext() { return { async dispose() {} }; } } as RenderContext['hostApi'],
    })));
    const find = (id: string) => container.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);
    await settle(() => expect(find('office-change-apply-again')).not.toBeNull());
    expect(page.action.mock.calls.map(([, input]) => input)).toEqual([
        { source: page.source, observedSha256: pending.before.sha256 },
    ]);

    // A watch invalidation for the same edition is not another opening.
    await page.notifyFile();
    expect(page.action).toHaveBeenCalledTimes(1);

    await act(async () => { find('office-change-apply-again')?.click(); });
    await settle(() => {
        expect(find('office-change-apply-again')).toBeNull();
        expect(find('office-change-undo')).not.toBeNull();
        expect(find('office-change-keep')).not.toBeNull();
    });
    expect(page.action.mock.calls.map(([, input]) => input)).toEqual([
        { source: page.source, observedSha256: pending.before.sha256 },
        { changeId, operation: { kind: 'applyAgain' } },
        { source: { ...page.source, revision: '3' }, observedSha256: pending.after.sha256 },
    ]);
});

it('checks again after leaving an unanswered draft and reports a failed kept-file press', async () => {
    const page = await setupKept('xlsx');
    page.hold(2, workbook);
    page.hold(3, workbookWithValue('19'));
    const first = page.changeTo(3);
    const second = { ...first, changeId: '4bef3a94-b26b-4d02-975d-8152aaf014f0' };
    page.action.mockResolvedValueOnce({ kind: 'review', state: 'original', change: first });
    await page.mount();
    await settle(() => expect(page.view().review?.change?.changeId).toBe(first.changeId));
    page.action.mockResolvedValueOnce({ kind: 'kept' }).mockResolvedValueOnce({ kind: 'review', state: 'original', change: second });
    await act(async () => { await page.view().keep(); });
    expect(page.view().review?.change?.changeId).toBe(second.changeId);

    page.action.mockRejectedValueOnce(Object.assign(new Error('Timed out'), { code: 'timeout' }))
        .mockResolvedValueOnce({ kind: 'review', state: 'original', change: second });
    await act(async () => { await page.view().applyAgain(); });
    expect(page.view().review).toMatchObject({ state: 'original', code: 'timeout' });
});

it.each(['returned', 'thrown'] as const)('shows Check again after a ready kept-file review failure is %s', async mode => {
    const page = await setupKept('xlsx');
    page.hold(2, workbook);
    if (mode === 'returned') page.action.mockResolvedValueOnce({ kind: 'review', state: 'could_not_check', code: 'machine_offline' });
    else page.action.mockRejectedValueOnce(Object.assign(new Error('Timed out'), { code: 'timeout' }));
    await page.mount();
    await settle(() => expect(page.view().review?.state).toBe('could_not_check'));
    page.action.mockResolvedValueOnce({ kind: 'no_review' });
    await act(async () => { await page.view().checkReview(); });
    expect(page.view().review).toBeNull();
    expect(page.action).toHaveBeenCalledTimes(2);
});

it.each(['docx', 'xlsx'] as const)('checks a kept %s file once on opening and once after the computer returns', async format => {
    const page = await setupKept(format);
    const bytes = format === 'docx' ? zipSync({ 'word/document.xml': strToU8('<document>Words</document>') }) : workbook;
    page.hold(2, bytes);
    await page.cannotRead({ status: 'unavailable', errorCode: 'machine_offline' });
    await page.mount();
    expect(page.action).not.toHaveBeenCalled();
    await page.arrives(2);
    await settle(() => expect(page.view().viewer.status).toBe('ready'));
    expect(page.action.mock.calls.map(([, input]) => input)).toEqual([
        { source: page.source, observedSha256: computeSha256HexDigest(bytes) },
    ]);
    expect(page.view().review).toBeNull();

    await page.cannotRead({ status: 'unavailable', errorCode: 'machine_offline' });
    expect(page.action).toHaveBeenCalledTimes(1);
    await page.arrives(2);
    expect(page.action).toHaveBeenCalledTimes(2);
    await page.notifyFile();
    expect(page.action).toHaveBeenCalledTimes(2);
    expect(page.view().review).toBeNull();
});

it('keeps Undo of a kept file at work until its restored version is drawn in the same viewer', async () => {
    const page = await setupKept('xlsx');
    page.hold(2, workbookWithValue('13'));
    page.hold(3, workbook);
    page.action.mockResolvedValueOnce({ kind: 'review', state: 'prepared', change: { ...change, source: page.source } });
    await page.mount();
    await settle(() => expect(page.view().review?.state).toBe('prepared'));
    page.action.mockResolvedValueOnce({ kind: 'undone', change: { ...change, source: page.source } });
    await act(async () => { await page.view().undo(); });
    // The computer has answered; the Home's new version reaches this App a moment later.
    expect(page.view().review).toMatchObject({ state: 'prepared', busy: 'undo' });
    expect(page.view().viewer).toEqual({ status: 'ready' });

    await page.arrives(3);
    await settle(() => expect(page.view().review).toBeNull());
    expect(page.view().content).toMatchObject({ status: 'ready', revision: page.revision(3) });
    expect(page.open).toHaveBeenLastCalledWith(workbook);
    expect(page.loadAdapter).toHaveBeenCalledTimes(1);
    expect(page.dispose).not.toHaveBeenCalled();
    expect(page.view().source).toEqual({ ...page.source, revision: '3' });
    expect(page.action.mock.lastCall?.[1]).toMatchObject({ source: { ...page.source, revision: '3' } });
});

it.each([
    { status: 'unavailable', errorCode: 'endpoint_offline' }, { status: 'unavailable' },
    // What a busy or failing Home answers, and a failure without a cause of its own.
    { status: 'unavailable', errorCode: 'service_unavailable' }, { status: 'unavailable', errorCode: 'artifact_content_unavailable' },
    { status: 'unavailable', errorCode: 'database_transaction_timeout' },
    // The App decides who may still read: this is also the answer for a version that was replaced meanwhile.
    { status: 'unavailable', errorCode: 'artifact_not_found' },
    { status: 'unavailable', errorCode: 'action_failed' }, { status: 'tooLarge', sizeBytes: 900_000_000 }, { status: 'unsupported' },
] as const)('keeps the drawn kept slide when its next version is $status ($errorCode), and opens that on Retry', async unreadable => {
    const page = await setupKept('pptx', { writable: false });
    page.hold(2, workbook);
    page.hold(3, workbookWithValue('14'));
    await page.mount();
    await settle(() => expect(page.view().viewer).toEqual({ status: 'ready' }));
    const shown = page.view().content;
    await page.cannotRead(unreadable);
    await settle(() => expect(page.view().unshown).not.toBeNull());
    expect(page.view().content).toBe(shown);
    expect(page.view().viewer).toEqual({ status: 'ready' });
    expect(page.open).toHaveBeenCalledTimes(1);
    page.readable();
    await page.arrives(3);
    await settle(() => expect(page.view().content).toMatchObject({ status: 'ready', revision: page.revision(3) }));
    expect(page.view().unshown).toBeNull();
    // A plain reader gets every version without a computer being asked.
    expect(page.action).not.toHaveBeenCalled();
});

it('ends the page of a kept file whose ref the App has ended', async () => {
    const page = await setupKept('pptx');
    page.hold(2, workbook);
    await page.mount();
    await settle(() => expect(page.view().viewer).toEqual({ status: 'ready' }));
    await page.cannotRead({ status: 'cancelled' });
    await settle(() => expect(page.view().content).toEqual({ status: 'failed', code: 'cancelled' }));
});

it('says that a kept file’s newer version can’t be shown while words typed on the one before stay', async () => {
    const page = await setupKept('xlsx');
    page.hold(2, workbook);
    page.hold(3, workbookWithValue('14'));
    await page.mount();
    await settle(() => expect(page.view().typing?.get().canSave).toBe(true));
    const typing = page.view().typing!;
    await act(async () => { await typing.begin(places[0]); typing.type('mine'); });
    await page.cannotRead({ status: 'tooLarge', sizeBytes: 900_000_000 });
    await settle(() => expect(page.view().unshown).toMatchObject({ code: 'tooLarge' }));
    expect(typing.get()).toMatchObject({ drafts: [{ typed: 'mine' }] });
    expect(page.view().content).toMatchObject({ status: 'ready', revision: page.revision(2) });
    await page.arrives(3);
    await settle(() => expect(page.view().unshown).toBeNull());
    expect(typing.get()).toMatchObject({ drafts: [{ typed: 'mine' }] });
});

it('ends Undo when words typed meanwhile were the first to open the restored version', async () => {
    const page = await setupKept('xlsx');
    page.options.host.deviceState = async () => ({ status: 'unavailable', reason: 'storage_unavailable' });
    page.hold(2, workbookWithValue('13'));
    page.hold(3, workbook);
    page.action.mockResolvedValueOnce({ kind: 'review', state: 'prepared', change: { ...change, source: page.source } });
    await page.mount();
    await settle(() => expect(page.view().review?.state).toBe('prepared'));
    await settle(() => expect(page.view().typing?.get().canSave).toBe(true));
    const typing = page.view().typing!;
    await act(async () => { await typing.begin(places[0]); typing.type('12'); });
    // This device couldn't keep the words, so nothing may take them off the page.
    await settle(() => expect(typing.get()).toMatchObject({ onlyHere: true }));
    page.action.mockResolvedValueOnce({ kind: 'undone', change: { ...change, source: page.source } });
    await act(async () => { await page.view().undo(); });
    await page.arrives(3);
    expect(page.view()).toMatchObject({ review: { busy: 'undo' }, content: { revision: page.revision(2) } });

    // The restored file already says what was typed, so typing opens it itself.
    page.save.mockResolvedValueOnce({ status: 'changed', latest: page.ref });
    await act(async () => { await typing.save(); });
    await settle(() => expect(page.view().content).toMatchObject({ revision: page.revision(3) }));
    await settle(() => expect(page.view().review).toBeNull());
    expect(typing.get().drafts).toEqual([]);
});

it('keeps the words typed in a kept file beside somebody else’s newer version, also while the page is hidden', async () => {
    const page = await setupKept('xlsx');
    page.hold(2, workbook);
    page.hold(3, workbookWithValue('14'));
    page.hold(4, workbookWithValue('15'));
    await page.mount();
    await settle(() => expect(page.view().typing?.get().canSave).toBe(true));
    const typing = page.view().typing!;
    await act(async () => { await typing.begin(places[0]); typing.type('mine'); });
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    await page.arrives(3);
    await page.arrives(4);
    expect(typing.get()).toMatchObject({ drafts: [{ typed: 'mine' }] });
    expect(page.view().content).toMatchObject({ revision: page.revision(2) });
    page.save.mockImplementationOnce(async request => {
        expect(request).toMatchObject({ ref: page.ref, expectedRevision: page.revision(2) });
        return { status: 'changed', latest: page.ref, by: 'Sam' };
    });
    await act(async () => { await typing.save(); });
    await settle(() => expect(typing.get()).toMatchObject({ phase: { kind: 'changed', reviewing: true, by: 'Sam', places: [{ draft: { typed: 'mine' }, now: '15' }] } }));
});

it('draws only the last of two versions that follow each other while the first is being read', async () => {
    const page = await setupKept('pptx', { writable: false });
    const last = workbookWithValue('14');
    for (const [version, bytes] of [[2, workbook], [3, workbookWithValue('13')], [4, last]] as const) page.hold(version, bytes);
    await page.mount();
    await settle(() => expect(page.view().viewer).toEqual({ status: 'ready' }));
    const late = Promise.withResolvers<void>();
    const read = page.read.getMockImplementation()!;
    page.read.mockImplementationOnce(async (request, options) => { await late.promise; return read(request, options); });
    await page.arrives(3);
    await page.arrives(4);
    await act(async () => { late.resolve(); });
    await settle(() => expect(page.view().content).toMatchObject({ status: 'ready', revision: page.revision(4) }));
    expect(page.open.mock.calls.map(([bytes]) => bytes)).toEqual([workbook, last]);
    expect(page.view().unshown).toBeNull();
});

it('takes the change of each kept letter with its version: after Keep its copy stays offered, a typed version has none', async () => {
    const page = await setupKept('docx');
    const letter = (words: string) => zipSync({ 'word/document.xml': strToU8(`<document>${words}</document>`) });
    for (const [version, words] of [[2, 'First'], [3, 'Second'], [4, 'Typed'], [5, 'Fourth']] as const) page.hold(version, letter(words));
    const copied = vi.fn<NonNullable<OfficeDocumentOptions['makeTrackedCopy']>>(async () => ({ bytes: strToU8('copy').buffer as ArrayBuffer }));
    page.options.makeTrackedCopy = copied;
    await page.mount();
    await settle(() => expect(page.view().viewer).toEqual({ status: 'ready' }));
    expect(page.action.mock.calls.map(([, input]) => input)).toEqual([
        { source: page.source, observedSha256: computeSha256HexDigest(letter('First')) },
    ]);

    const second = page.changeTo(3, { changes: [{ place: { format: 'docx', paragraph: 0, text: 'First' }, label: 'Paragraph 1', before: 'First', after: 'Second' }] });
    page.action.mockResolvedValueOnce({ kind: 'review', state: 'prepared', change: second });
    await page.arrives(3, { change: second, beforeRef: { kind: 'artifact', handle: 'version-2' } });
    await settle(() => expect(page.view().review).toMatchObject({ state: 'prepared', change: { changes: [{ before: 'First' }] } }));
    expect(page.action.mock.lastCall?.[1]).toEqual({ source: { ...page.source, revision: '3' }, observedSha256: second.after.sha256 });
    page.action.mockResolvedValueOnce({ kind: 'kept' });
    await act(async () => { await page.view().keep(); });
    expect(page.view().review).toBeNull();
    expect(page.view().trackedCopy).not.toBeNull();
    page.save.mockResolvedValueOnce({ status: 'saved', revision: 'copy', name: 'Letter, with changes.docx' });
    await act(async () => { await expect(page.view().copyTrackedChanges()).resolves.toMatchObject({ status: 'saved' }); });
    expect(copied.mock.lastCall?.[0]).toMatchObject({ before: Uint8Array.from(letter('First')).buffer, after: Uint8Array.from(letter('Second')).buffer });

    await page.arrives(4);
    await settle(() => expect(page.view().content).toMatchObject({ revision: page.revision(4) }));
    expect(page.view().review).toBeNull();
    expect(page.view().trackedCopy).toBeNull();

    // History no longer has the version before this change: that is said, and nothing offers to go back.
    const fourth = page.changeTo(5);
    page.action.mockResolvedValueOnce({ kind: 'review', state: 'prepared', change: fourth });
    await page.arrives(5, { change: fourth, beforeFailure: 'earlier_version_gone' });
    await settle(() => expect(page.view().review?.change?.notices).toContain('earlier_version_gone'));
    expect(page.view().earlierVersionGone).toBe(true);
    expect(page.view().trackedCopy).toBeNull();
    expect(page.loadAdapter).toHaveBeenCalledTimes(1);
});

it('opens the preview and viewer from one returned body and follows a new edition only while open', async () => {
    const page = await setup();
    await page.mount();
    expect(page.view().content).toMatchObject({ status: 'ready', revision: 'rev1', preview: { parts: [{ label: 'Prices' }] } });
    expect(page.stat).toHaveBeenCalledTimes(1);
    expect(page.read).toHaveBeenCalledTimes(1);
    expect(page.open).toHaveBeenCalledWith(workbook);
    await page.changeFile();
    await settle(() => expect(page.view().content).toMatchObject({ status: 'ready', revision: 'rev2' }));
    expect(page.read).toHaveBeenCalledTimes(2);
    expect(page.loadAdapter).toHaveBeenCalledTimes(1);
    await page.close();
    await page.changeFile();
    expect(page.read).toHaveBeenCalledTimes(2);
    expect(page.dispose).toHaveBeenCalledTimes(1);
});

it.for([
    { name: 'b.pptx', scenario: 'plain', pictureEdit: 'none', warning: undefined, rejectRecord: true },
    { name: 'b.pptx', scenario: 'inspection unavailable', pictureEdit: 'none', warning: undefined, rejectRecord: true, rejectInspect: true },
    { name: 'b.pptx', scenario: 'inspection in progress', pictureEdit: 'retained', warning: true, delayInspect: true },
    { name: 'b.pptx', scenario: 'record refused once', pictureEdit: 'retained', warning: true, rejectRecord: true },
    { name: 'a.pptx', scenario: 'clean replacement', pictureEdit: 'clean', warning: undefined },
    { name: 'b.pptx', scenario: 'undone replacement', pictureEdit: 'undone', warning: undefined },
] as const)(
    'saves typed words in a Workspace deck with $scenario and preserves the picture outcome on reopen',
    async (scenario, { onTestFinished }) => {
        const { name, pictureEdit, warning } = scenario;
        let rejectRecord = 'rejectRecord' in scenario;
        let rejectInspect = 'rejectInspect' in scenario;
        const delayedInspect = 'delayInspect' in scenario ? Promise.withResolvers<void>() : undefined;
        const readyToSave = Promise.withResolvers<void>();
        const effects: Array<'typedSave' | 'save'> = [];
        let inspections = 0;
        await initWasm();
        const directory = await mkdtemp(join(tmpdir(), 'office-page-typed-picture-'));
        onTestFinished(() => rm(directory, { recursive: true, force: true }));
        const page = await setup();
        const deckSource = { ...source, path: name };
        page.options.file = { ...file, source: deckSource, format: 'pptx' };
        const fixture = (path: string) => readFile(new URL('./office/fixtures/' + path, import.meta.url));
        let bytes = new Uint8Array(await fixture(name));
        const sha256 = () => computeSha256HexDigest(bytes);
        const revision = () => revisionFromWorkspaceStat(bytes.length, sha256());
        const person = { requesterAccount: { accountId: 'requester' }, surface: 'ui' } as const;
        const kit = await createPluginTestkit({ manifest, module: { activate }, services: {
            fs: { async getPluginDataDirectory() { return directory; } },
            worktreeEnvironment: { async admitCheckout() { return {
                async readFiles() { return [bytes]; },
                async replaceFile(request: { expectedHash: string; bytes: Uint8Array }) {
                    if (request.expectedHash !== sha256()) return { success: false, errorCode: 'hash_mismatch' };
                    bytes = new Uint8Array(request.bytes);
                    return { success: true, hash: sha256() };
                },
            }; } },
        } as Parameters<typeof createPluginTestkit>[0]['services'] });
        onTestFinished(() => kit.dispose());
        const picture = { format: 'pptx', slide: 0, shapeId: 'slide:0:256:shape:1' } as const;
        if (pictureEdit !== 'none') {
            const address = { v: 1, source: deckSource, place: picture, label: 'Picture', sha256: sha256() };
            const inspected = OfficeInspectResultSchema.parse(await kit.invokeAction(OFFICE_ACTION_IDS.inspect, { address }, person));
            if (inspected.kind !== 'inspected' || !('picture' in inspected) || !inspected.operationPlace) throw new Error('Picture place unavailable');
            await expect(kit.invokeAction(OFFICE_ACTION_IDS.edit, {
                changeId,
                address,
                operations: [{ kind: 'replacePicture', place: inspected.operationPlace,
                    image: { kind: 'sent', base64: (await fixture('new.png')).toString('base64') } }],
            }, person)).resolves.toMatchObject({ kind: 'edited' });
        }
        if (pictureEdit === 'undone') {
            await expect(kit.invokeAction(OFFICE_ACTION_IDS.settle, { changeId, operation: { kind: 'undo' } }, person))
                .resolves.toMatchObject({ kind: 'undone' });
        }
        page.options.host = {
            async statOpenableContent() {
                return { status: 'ready', sizeBytes: bytes.length, contentClass: 'binary', revision: revision() };
            },
            async readOpenableContent() {
                return { status: 'ready', revision: revision(), content: { kind: 'base64', base64: Buffer.from(bytes).toString('base64') } };
            },
            async saveOpenableContent(request) {
                effects.push('save');
                expect(request.expectedRevision).toBe(revision());
                bytes = new Uint8Array(Buffer.from(request.base64, 'base64'));
                return { status: 'saved', revision: revision() };
            },
            async executeAction(ref, input) {
                const id = typeof ref === 'string' ? ref : ref.localId;
                if (input && typeof input === 'object' && 'typedSave' in input) {
                    expect(id).toBe(OFFICE_ACTION_IDS.settle);
                    effects.push('typedSave');
                    if (rejectRecord) {
                        rejectRecord = false;
                        throw new PluginError({ code: 'permission_denied' });
                    }
                }
                if (id === OFFICE_ACTION_IDS.inspect) {
                    inspections += 1;
                    if (rejectInspect) {
                        rejectInspect = false;
                        throw new PluginError({ code: 'unavailable' });
                    }
                    if (delayedInspect && inspections === 1) {
                        const result = await kit.invokeAction(id, input, person);
                        await delayedInspect.promise;
                        return result;
                    }
                }
                return kit.invokeAction(id, input, person);
            },
        };
        let deck: ReturnType<typeof openPresentation>;
        const load = page.options.loadAdapter;
        page.options.loadAdapter = async () => {
            const create = await load();
            return (...args) => ({
                ...create(...args),
                ...pptxTyping(() => ({
                    async readContent(request) { return deck.readContent(request); },
                    async validateEdits(request) { return deck.validateEdits(request); },
                    async applyEdits(request) { return deck.applyEdits(request); },
                    async handleAsync() { return { insertParagraphBreak: async (story, index) => deck.insertParagraphBreak(story, index) }; },
                })),
                async open(content) { deck?.dispose(); deck = openPresentation(content); },
                async save() {
                    const content = deck.save();
                    readyToSave.resolve();
                    return content;
                },
                dispose() { deck?.dispose(); },
            });
        };
        await page.mount();
        await settle(() => expect(page.view().typing?.get().canSave).toBe(true));
        if (!delayedInspect && !('rejectInspect' in scenario)) {
            await act(async () => { await page.view().checkReview(); });
            expect(page.view().review?.state).toBe(pictureEdit === 'retained' || pictureEdit === 'clean' ? 'prepared' : undefined);
            expect(page.view().previousPictureMayRemain).toBe(warning);
        }
        const place = { ...picture, shapeId: 'slide:0:256:shape:0' };
        const title = 'Title typed after replacing the picture';
        const typing = page.view().typing!;
        const before = revision();
        await act(async () => { await typing.begin(place); typing.type(title); });
        if (delayedInspect) {
            let saving!: Promise<void>;
            try {
                await act(async () => { saving = typing.save(); await readyToSave.promise; });
                expect(typing.get().phase.kind).toBe('saving');
                expect([...effects]).toEqual([]);
                expect(inspections).toBe(1);
            } finally {
                await act(async () => { delayedInspect.resolve(); await saving; });
            }
        } else {
            await act(async () => { await typing.save(); });
        }
        if (warning && 'rejectRecord' in scenario) {
            expect(typing.get()).toMatchObject({ phase: { kind: 'refused' }, drafts: [{ typed: title }] });
            expect(effects).toEqual(['typedSave']);
            expect(revision()).toBe(before);
            await act(async () => { await typing.save(); });
            expect(effects).toEqual(['typedSave', 'typedSave', 'save']);
        } else {
            expect(effects).toEqual(warning ? ['typedSave', 'save'] : ['save']);
        }
        expect(typing.get().phase.kind).toBe('saved');
        await act(async () => { await page.view().checkReview(); });
        expect.soft(page.view().previousPictureMayRemain).toBe(warning);
        const other = { ...person, requesterAccount: { accountId: 'other-requester' } };
        await expect(kit.invokeAction(OFFICE_ACTION_IDS.inspect, { source: deckSource, observedSha256: sha256() }, other))
            .resolves.toEqual({ kind: 'no_review' });
        await page.close();
        await page.mount();
        await act(async () => { await page.view().checkReview(); });
        expect.soft(page.view().previousPictureMayRemain).toBe(warning);
        await act(async () => { await page.view().typing!.begin(place); });
        expect(page.view().typing!.get().editing).toMatchObject({ editable: { shown: title } });
    },
);

it('routes an outside revision to typing without reading or reopening over a draft', async () => {
    const page = await setup();
    await page.mount();
    await settle(() => expect(page.view().typing?.get().canSave).toBe(true));
    const typing = page.view().typing!;
    await act(async () => { await typing.begin(places[0]); typing.type('mine'); });
    await page.changeFile();
    expect(typing.get()).toMatchObject({ phase: { kind: 'ready' }, drafts: [{ typed: 'mine' }] });
    expect(page.view().content).toMatchObject({ status: 'ready', revision: 'rev1' });
    expect(page.stat).toHaveBeenCalledTimes(2);
    expect(page.read).toHaveBeenCalledTimes(1);
    expect(page.open).toHaveBeenCalledTimes(1);
});

it('uses the returned revision on the next typing Save and reads the saved value when the page reopens', async () => {
    const page = await setup();
    await page.mount();
    await settle(() => expect(page.view().typing?.get().canSave).toBe(true));
    const typing = page.view().typing!;
    await act(async () => { await typing.begin(places[0]); typing.type('19'); await typing.save(); });
    const first = await page.save.mock.results[0]!.value;
    await act(async () => { await typing.begin(places[0]); typing.type('20'); await typing.save(); });
    const second = await page.save.mock.results[1]!.value;
    expect(first.status).toBe('saved');
    expect(second.status).toBe('saved');
    if (first.status !== 'saved' || second.status !== 'saved') throw new Error('Expected both saves to succeed');
    expect(page.save.mock.calls.map(([request]) => request.expectedRevision)).toEqual(['rev1', first.revision]);
    expect(typing.get()).toMatchObject({ phase: { kind: 'saved' }, drafts: [] });
    expect(page.view().content).toMatchObject({ status: 'ready', revision: second.revision });
    expect(page.stat).toHaveBeenCalledTimes(3);
    expect(page.read).toHaveBeenCalledTimes(1);

    await page.close();
    await page.mount();
    await settle(() => expect(page.view().typing?.get().canSave).toBe(true));
    const reopened = page.view().typing!;
    expect(page.read).toHaveBeenLastCalledWith(expect.objectContaining({ ref: file.ref, expectedRevision: second.revision }), expect.anything());
    await act(async () => { await reopened.begin(places[0]); });
    expect(reopened.get()).toMatchObject({ drafts: [], editing: { editable: { shown: '20' } } });
});

/** A device that keeps what the page writes, as the App's store does for one Account. */
function deviceStore() {
    const values = new Map<string, unknown>();
    const deviceState = vi.fn<PluginUiHostApi['deviceState']>(async request => {
        if (request.operation === 'write') values.set(request.key, structuredClone(request.value));
        if (request.operation === 'remove') values.delete(request.key);
        return { status: 'ready', value: request.operation === 'read' ? structuredClone(values.get(request.key)) as null ?? null : null };
    });
    return { values, deviceState, writes: () => deviceState.mock.calls.filter(([request]) => request.operation === 'write') };
}

const typedPlaces = {
    xlsx: places[0],
    docx: { format: 'docx', paragraph: 3, text: '12' },
    pptx: { format: 'pptx', slide: 0, shapeId: 'title', text: '12' },
} as const;

it.each(['xlsx', 'docx', 'pptx'] as const)('gives typed words back to each new page of the same %s file until they are saved', async format => {
    const page = await setup();
    const device = deviceStore();
    page.options.file = { ...file, format };
    page.options.host.deviceState = device.deviceState;
    const place = typedPlaces[format];
    const open = async () => {
        await page.mount();
        await settle(() => expect(page.view().typing?.get().canSave).toBe(true));
        return page.view().typing!;
    };
    const wide = await open();
    await act(async () => { await wide.begin(place, 'Porcelain'); for (const text of ['m', 'mi', 'min', 'mine']) wide.type(text); });
    expect(device.writes()).toEqual([]);
    // The App replaces the page when the width crosses to a phone's, and again on the way back.
    await page.close();
    expect(device.writes()).toHaveLength(1);
    const phone = await open();
    await settle(() => expect(phone.get()).toMatchObject({ phase: { kind: 'ready' }, drafts: [{ place, label: 'Porcelain', typed: 'mine' }],
        editing: { place, editable: { typed: 'mine' } } }));
    await act(async () => { phone.type('mine too'); });
    await page.close();
    const again = await open();
    await settle(() => expect(again.get().drafts).toMatchObject([{ typed: 'mine too' }]));

    // The same words in a kept result or another file stay there.
    await page.close();
    page.options.file = { ...page.options.file, source: { ...source, path: 'other.xlsx' } };
    const other = await open();
    expect(other.get().drafts).toEqual([]);
    await page.close();
    page.options.file = { ...page.options.file, source };

    const last = await open();
    await settle(() => expect(last.get().drafts).toHaveLength(1));
    await act(async () => { await last.save(); });
    expect(page.save).toHaveBeenCalledOnce();
    expect(last.get()).toMatchObject({ phase: { kind: 'saved' }, drafts: [] });
    await page.close();
    expect(device.values.size).toBe(0);
    expect((await open()).get().drafts).toEqual([]);
});

it('asks before words from an earlier version go over a newer one, and leaves nothing after the answer', async () => {
    const page = await setup();
    const device = deviceStore();
    page.options.host.deviceState = device.deviceState;
    const open = async () => {
        await page.mount();
        await settle(() => expect(page.view().typing?.get().canSave).toBe(true));
        return page.view().typing!;
    };
    const first = await open();
    await act(async () => { await first.begin(places[0]); first.type('19'); });
    await page.close();
    page.setBytes(workbookWithValue('15'));
    await page.changeFile(undefined, 'theirs');
    for (const _page of ['wide', 'phone']) {
        const typing = await open();
        await settle(() => expect(typing.get().phase).toMatchObject({ kind: 'changed', reviewing: true,
            places: [{ draft: { typed: '19' }, now: '15' }] }));
        expect(page.save).not.toHaveBeenCalled();
        await page.close();
    }
    const answered = await open();
    await settle(() => expect(answered.get().phase.kind).toBe('changed'));
    // A copy would hold somebody else's version without these words, also when the file changes once more.
    expect(answered.get().noCopy).toBe(true);
    page.setBytes(workbookWithValue('16'));
    await page.changeFile(undefined, 'theirs again');
    await settle(() => expect(answered.get().phase).toMatchObject({ reviewing: true, places: [{ draft: { typed: '19' }, now: '16' }] }));
    expect(answered.get().noCopy).toBe(true);
    await act(async () => { await answered.useLatest(); });
    expect(device.values.size).toBe(0);
    await page.close();

});

it.each([
    { format: 'xlsx', typed: '21.0', written: '21' }, { format: 'docx', typed: 'Come on Tuesday', written: 'Come on Tuesday' },
] as const)('asks nothing about words in a $format file whose save got through while its page went away', async ({ format, typed, written }) => {
    const page = await setup(format === 'xlsx' ? 'number' : 'text');
    const device = deviceStore();
    page.options.host.deviceState = device.deviceState;
    page.options.file = { ...file, format };
    const place = typedPlaces[format];
    const load = page.options.loadAdapter;
    page.options.loadAdapter = async () => {
        const create = await load();
        return (...input) => {
            const adapter = create(...input);
            const words = async () => { const read = await adapter.read!(place); return read.ok ? read.typed : ''; };
            return format === 'docx' ? { ...adapter, paragraphs: async () => ['', '', '', await words()] }
                : { ...adapter, read: async (...at) => { const read = await adapter.read!(...at); return read.ok ? { ...read, cellValue: Number(read.typed) } : read; } };
        };
    };
    const open = async () => {
        await page.mount();
        await settle(() => expect(page.view().typing?.get().canSave).toBe(true));
        return page.view().typing!;
    };
    const saving = await open();
    await act(async () => { await saving.begin(place); saving.type(typed); });
    await page.close();
    expect(device.values.size).toBe(1);
    page.setBytes(workbookWithValue(written));
    await page.changeFile(undefined, 'mine-saved');
    const after = await open();
    await settle(() => expect(device.values.size).toBe(0));
    expect(after.get()).toMatchObject({ phase: { kind: 'ready' }, drafts: [] });
});

it.each([
    { what: 'also stand in another paragraph', now: ['None', '', '', '12'] },
    { what: 'moved into their place', now: ['', '', '', 'None', '12'] },
])('still asks about unsaved words of a letter when the same words $what', async ({ now }) => {
    const page = await setup('text');
    const device = deviceStore();
    page.options.host.deviceState = device.deviceState;
    page.options.file = { ...file, format: 'docx' };
    const load = page.options.loadAdapter;
    page.options.loadAdapter = async () => {
        const create = await load();
        return (...input) => ({ ...create(...input), paragraphs: async () => now });
    };
    const open = async () => {
        await page.mount();
        await settle(() => expect(page.view().typing?.get().canSave).toBe(true));
        return page.view().typing!;
    };
    const first = await open();
    await act(async () => { await first.begin(typedPlaces.docx); first.type('None'); });
    await page.close();
    await page.changeFile(undefined, 'theirs');
    const after = await open();
    await settle(() => expect(after.get().phase).toMatchObject({ kind: 'changed', places: [{ draft: { typed: 'None' }, now: '12' }] }));
    expect(device.values.size).toBe(1);
});

it.each(['cancel', 'saveCopy'] as const)('leaves no typed words on the device after %s', async answer => {
    const page = await setup();
    const device = deviceStore();
    page.options.host.deviceState = device.deviceState;
    page.save.mockResolvedValue({ status: 'saved', revision: 'copy', name: 'copy.xlsx' });
    await page.mount();
    await settle(() => expect(page.view().typing?.get().canSave).toBe(true));
    const typing = page.view().typing!;
    await act(async () => { await typing.begin(places[0]); typing.type('19'); await new Promise(resolve => setTimeout(resolve, 500)); });
    expect(device.values.size).toBe(1);
    await act(async () => { await typing[answer](); });
    expect(device.values.size).toBe(0);
    await page.close();
    expect(device.values.size).toBe(0);
});

it('says when the device has no room for the typed words', async () => {
    const page = await setup();
    page.options.host.deviceState = async () => ({ status: 'unavailable', reason: 'storage_unavailable' });
    await page.mount();
    await settle(() => expect(page.view().typing?.get().canSave).toBe(true));
    const typing = page.view().typing!;
    await act(async () => { await typing.begin(places[0]); typing.type('19'); });
    await settle(() => expect(typing.get()).toMatchObject({ onlyHere: true, drafts: [{ typed: '19' }] }));
});

it('keeps typed words out of other files when their own file can no longer be opened', async () => {
    const page = await setup();
    const device = deviceStore();
    page.options.host.deviceState = device.deviceState;
    await page.mount();
    await settle(() => expect(page.view().typing?.get().canSave).toBe(true));
    await act(async () => { await page.view().typing!.begin(places[0]); page.view().typing!.type('19'); });
    await page.close();

    page.read.mockResolvedValueOnce({ status: 'unavailable', errorCode: 'access_denied' });
    await page.mount();
    expect(page.view()).toMatchObject({ content: { status: 'failed', code: 'access_denied' }, typing: null });
    await page.close();

    page.options.file = { ...file, source: { ...source, path: 'my own prices.xlsx' } };
    await page.mount();
    await settle(() => expect(page.view().typing?.get().canSave).toBe(true));
    expect(page.view().typing!.get().drafts).toEqual([]);
});

it.each(['newer edition', 'own save'] as const)('handles notification of %s while reopening a typed save', async notice => {
    const page = await setup('number');
    await page.mount();
    await settle(() => expect(page.view().viewer.status).toBe('ready'));
    const typing = page.view().typing!;
    const answer = Promise.withResolvers<Awaited<ReturnType<NonNullable<OfficeAdapter['following']>>>>();
    page.following.mockReturnValueOnce(answer.promise);
    await act(async () => { await typing.begin(places[0]); typing.type('19 per bag'); });

    const reopening = Promise.withResolvers<void>();
    const releaseOpen = Promise.withResolvers<void>();
    const open = page.open.getMockImplementation()!;
    page.open.mockImplementationOnce(async bytes => {
        reopening.resolve();
        await releaseOpen.promise;
        await open(bytes);
    });
    let saved!: Promise<void>;
    await act(async () => { saved = typing.save(); await reopening.promise; });
    const result = await page.save.mock.results[0]!.value;
    if (result.status !== 'saved') throw new Error('Expected the save to succeed');
    try {
        if (notice === 'newer edition') {
            page.setBytes(workbookWithValue('29'));
            await page.changeFile(undefined, 'rev3');
        } else {
            await page.notifyFile();
        }
        // The save is answered; the page follows the file from here on, whatever is still being drawn.
        await settle(() => expect(page.view().content).toMatchObject({ status: 'ready', revision: notice === 'newer edition' ? 'rev3' : result.revision }));
        expect(typing.get().phase.kind).toBe('saved');
        expect(page.read).toHaveBeenCalledTimes(notice === 'newer edition' ? 2 : 1);
    } finally {
        await act(async () => { releaseOpen.resolve(); await saved; });
        await act(async () => {
            answer.resolve([{ place: places[1], label: 'Total', before: '17', after: '#VALUE!', broken: true, total: true }]);
        });
    }

    if (notice === 'newer edition') {
        expect(page.view().content).toMatchObject({ status: 'ready', revision: 'rev3' });
        expect(page.view().viewer.status).toBe('ready');
        expect(page.view().typing).not.toBe(typing);
        expect(page.view().typing?.get().phase).toEqual({ kind: 'ready' });
        expect(typing.get().phase).toEqual({ kind: 'saved' });
    } else {
        expect(page.view().content).toMatchObject({ status: 'ready', revision: result.revision });
        expect(page.view().typing).toBe(typing);
        expect(page.stat).toHaveBeenCalledTimes(3);
        expect(page.read).toHaveBeenCalledTimes(1);
        expect(page.open).toHaveBeenCalledTimes(2);
        expect(page.action).toHaveBeenLastCalledWith(expect.anything(), {
            source, observedSha256: computeSha256HexDigest(Buffer.from(page.save.mock.calls[0]![0].base64, 'base64')),
        }, expect.anything());
        expect(typing.get().phase).toMatchObject({ kind: 'saved', broken: { words: { number: { typed: '19' } } } });
        expect(page.view().review).toBeNull();
    }
});

it.each([
    { status: 'refused', errorCode: 'permission_denied' },
    { status: 'unconfirmed', current: 'unknown', canApplyAgain: false },
] as const)('keeps the typing draft when a $status save is followed by a file-watch update', async result => {
    const page = await setup();
    await page.mount();
    await settle(() => expect(page.view().typing?.get().canSave).toBe(true));
    const typing = page.view().typing!;
    page.save.mockResolvedValueOnce(result);
    await act(async () => { await typing.begin(places[0]); typing.type('19'); await typing.save(); });
    expect(typing.get()).toMatchObject({ phase: { kind: result.status }, drafts: [{ typed: '19' }] });
    page.setBytes(workbookWithValue('25'));
    await page.changeFile();
    expect(page.view().typing).toBe(typing);
    expect(typing.get().drafts).toMatchObject([{ before: '12', typed: '19' }]);
    expect(page.view().content).toMatchObject({ status: 'ready', revision: 'rev1' });
    // A refused draft is shown beside the newer file; an unsettled save waits for its own answer.
    expect(page.read).toHaveBeenCalledTimes(result.status === 'refused' ? 2 : 1);
});

it.each(['refusal', 'exception'] as const)('shows a workbook review after an inspection %s only when a change was requested', async failure => {
    const page = await setup();
    const code = failure === 'refusal' ? 'office_checkout_unavailable' : 'unavailable';
    if (failure === 'refusal') page.action.mockResolvedValue({ kind: 'review', state: 'could_not_check', code });
    else page.action.mockRejectedValue(Object.assign(new Error(), { code }));

    await page.mount();
    await act(async () => { await page.view().checkReview(); });
    expect(page.view().content).toMatchObject({ status: 'ready', preview: { parts: [{ label: 'Prices' }] } });
    expect(page.view().review).toBeNull();

    await page.changeFile(changeId);
    await settle(() => expect(page.view().review).toMatchObject({ state: 'could_not_check', code }));
    await act(async () => { await page.view().checkReview(); });
    expect(page.action).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ source, changeId }), expect.anything());
});

it.each(['prepared', 'original', 'changed', 'could_not_check'] as const)('reopens a review in the owner’s %s state', async state => {
    const page = await setup();
    page.action.mockResolvedValue({ kind: 'review', state, change, ...(state === 'could_not_check' ? { code: 'access_denied' } : {}) });
    await page.mount();
    await settle(() => expect(page.view().review).toMatchObject({ state, change }));
    expect(page.action).toHaveBeenCalledWith(expect.anything(), {
        source, observedSha256: expect.stringMatching(/^[0-9a-f]{64}$/),
    }, expect.anything());
    if (state === 'prepared') {
        await act(async () => { await page.view().nextChange(); await page.view().previousChange(); });
        expect(page.goTo.mock.calls).toEqual([[places[1]], [places[0]]]);
    }
    await act(async () => {
        await (state === 'original' ? page.view().undo() : page.view().applyAgain());
    });
    expect(page.action).toHaveBeenCalledTimes(1);
});

it.each(['load', 'start'] as const)('keeps the usable preview if the adapter cannot %s', async mode => {
    const page = await setup();
    const failure = Object.assign(new Error(), { code: 'worker_unavailable' });
    if (mode === 'load') page.loadAdapter.mockRejectedValueOnce(failure);
    else page.open.mockRejectedValueOnce(failure);
    await page.mount();
    expect(page.view().content).toMatchObject({ status: 'ready', preview: { parts: [{ label: 'Prices' }] } });
    await settle(() => expect(page.view().viewer).toEqual({ status: 'failed', code: 'worker_unavailable' }));
});

it.each([['<f>B4*2</f>', true], ['<f>B4*2</f><v>24</v>', false]] as const)(
    'says in the simple view why the result of %s is not there', async (cell, said) => {
        const page = await setup();
        window.matchMedia = vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} }) as MediaQueryList);
        page.open.mockRejectedValueOnce(Object.assign(new Error(), { code: 'worker_unavailable' }));
        const files = unzipSync(workbook);
        files[sheetPart] = strToU8(new TextDecoder().decode(files[sheetPart]).replace('</row>', `<c r="C4">${cell}</c></row>`));
        page.read.mockResolvedValue({ status: 'ready', revision: 'rev1',
            content: { kind: 'base64', base64: Buffer.from(zipSync(files)).toString('base64') } });
        const container = document.body.appendChild(document.createElement('div'));
        const root = createRoot(container);
        mounted.push(root);
        await act(async () => root.render(officeSurface({ file, loadAdapter: page.loadAdapter })({
            surface: createSurfaceContextFixture({ colorScheme: 'light' }),
            plugin: { id: 'com.acme.fixture', version: '1' },
            signal: new AbortController().signal,
            hostApi: { ...page.options.host,
                async readResource() { throw new Error('Unexpected Resource read'); },
                async watchContext() { return { async dispose() {} }; },
            } as RenderContext['hostApi'],
        })));
        await settle(() => expect(container.querySelector('.office-quick iframe')).not.toBeNull());
        expect(Boolean(container.querySelector('[data-testid="document-preview-results-missing"]')?.textContent)).toBe(said);
    });

it.each([['office_viewer_slow', 'took too long to load'], ['worker_unavailable', 'simple view']] as const)(
    'says why the simple view stays after %s, and starts the viewer again without reading the file again', async (code, words) => {
        const page = await setup();
        window.matchMedia = vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} }) as MediaQueryList);
        page.open.mockRejectedValueOnce(Object.assign(new Error(), { code }));
        const container = document.body.appendChild(document.createElement('div'));
        const root = createRoot(container);
        mounted.push(root);
        await act(async () => root.render(officeSurface({ file, loadAdapter: page.loadAdapter })({
            surface: createSurfaceContextFixture({ colorScheme: 'light' }),
            plugin: { id: 'com.acme.fixture', version: '1' },
            signal: new AbortController().signal,
            hostApi: { ...page.options.host,
                async readResource() { throw new Error('Unexpected Resource read'); },
                async watchContext() { return { async dispose() {} }; },
            } as RenderContext['hostApi'],
        })));
        await settle(() => expect(container.querySelector('.office-note')?.textContent).toContain(words));
        expect(container.querySelector('.office-quick')).not.toBeNull();
        const reads = page.read.mock.calls.length;
        await act(async () => { [...container.querySelectorAll<HTMLElement>('.office-note [role=button], .office-note button')].find(button => button.textContent === 'Retry')!.click(); });
        await settle(() => expect(container.querySelector('.office-page')?.getAttribute('data-viewer')).toBe('ready'));
        expect(page.open).toHaveBeenCalledTimes(2);
        expect(page.read).toHaveBeenCalledTimes(reads);
        expect(container.querySelector('.office-note')).toBeNull();
    });

it('says that the file can’t be shown when neither the viewer nor the simple view opens it, and Retry opens it', async () => {
    const page = await setup();
    window.matchMedia = vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} }) as MediaQueryList);
    page.loadAdapter.mockRejectedValueOnce(new TypeError('Failed to fetch dynamically imported module'));
    page.read.mockResolvedValue({ status: 'ready', revision: 'rev1',
        content: { kind: 'base64', base64: Buffer.from(zipSync({ 'word/document.xml': strToU8('<w:document/>') })).toString('base64') } });
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    mounted.push(root);
    await act(async () => root.render(officeSurface({ file, loadAdapter: page.loadAdapter })({
        surface: createSurfaceContextFixture({ colorScheme: 'light' }),
        plugin: { id: 'com.acme.fixture', version: '1' },
        signal: new AbortController().signal,
        hostApi: { ...page.options.host,
            async readResource() { throw new Error('Unexpected Resource read'); },
            async watchContext() { return { async dispose() {} }; },
        } as RenderContext['hostApi'],
    })));
    await settle(() => expect(container.querySelector('.office-page')?.getAttribute('data-viewer')).toBe('failed'));
    expect(container.querySelector('[data-testid="document-preview-loading"]')).toBeNull();
    expect(container.querySelector('.office-note')).toBeNull();
    const failed = container.querySelector('[data-testid="office-viewer-failed"]');
    expect(failed?.textContent).toContain('Preview unavailable');
    await act(async () => { [...container.querySelectorAll<HTMLElement>('[role=button], button')].find(button => button.textContent === 'Retry')!.click(); });
    await settle(() => expect(container.querySelector('.office-page')?.getAttribute('data-viewer')).toBe('ready'));
    expect(container.querySelector('[data-testid="office-viewer-failed"]')).toBeNull();
});

it.each(['access_denied', 'tooLarge', 'office_password'] as const)('surfaces %s before starting the adapter', async code => {
    const page = await setup();
    if (code === 'access_denied') page.read.mockResolvedValueOnce({ status: 'unavailable', errorCode: code });
    if (code === 'tooLarge') page.stat.mockResolvedValueOnce({ status: 'tooLarge', sizeBytes: 10_000_001 });
    if (code === 'office_password') page.setBytes(Buffer.concat([
        Buffer.from('d0cf11e0a1b11ae1', 'hex'), Buffer.from('EncryptedPackage\0EncryptionInfo\0', 'utf16le'),
    ]));
    await page.mount();
    expect(page.view().content).toMatchObject({ status: 'failed', code });
    expect(page.loadAdapter).not.toHaveBeenCalled();
});

it('says what helps with a file that has a password', async () => {
    const page = await setup();
    window.matchMedia = vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} }) as MediaQueryList);
    page.setBytes(Buffer.concat([
        Buffer.from('d0cf11e0a1b11ae1', 'hex'), Buffer.from('EncryptedPackage\0EncryptionInfo\0', 'utf16le'),
    ]));
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    mounted.push(root);
    await act(async () => root.render(officeSurface({ file, loadAdapter: page.loadAdapter })({
        surface: createSurfaceContextFixture({ colorScheme: 'light' }),
        plugin: { id: 'com.acme.fixture', version: '1' },
        signal: new AbortController().signal,
        hostApi: { ...page.options.host,
            async readResource() { throw new Error('Unexpected Resource read'); },
            async watchContext() { return { async dispose() {} }; },
        } as RenderContext['hostApi'],
    })));
    await settle(() => expect(container.querySelector('[data-testid="office-unavailable"]')?.textContent)
        .toBe('This file has a passwordUse the file menu to download the original. Saved without the password, it opens here too.'));
});

it('discovers the review of the next edited edition while the earlier review is open', async () => {
    const page = await setup();
    const next = { ...change, changeId: '01234567-1234-1234-1234-123456789012' };
    page.action.mockResolvedValueOnce({ kind: 'review', state: 'prepared', change });
    await page.mount();
    await settle(() => expect(page.view().review?.change).toEqual(change));
    page.action.mockResolvedValueOnce({ kind: 'review', state: 'prepared', change: next });
    await page.changeFile();
    await settle(() => expect(page.view().review?.change).toEqual(next));
    expect(page.action.mock.calls[1][1]).toEqual({ source, observedSha256: expect.any(String) });
});

it('reconciles an unconfirmed Undo against the newly read bytes and permits explicit apply again', async () => {
    const page = await setup();
    page.action.mockResolvedValueOnce({ kind: 'review', state: 'prepared', change });
    await page.mount();
    await settle(() => expect(page.view().review).toMatchObject({ state: 'prepared' }));
    page.action.mockRejectedValueOnce(Object.assign(new Error(), { code: 'reply_lost' }));
    page.action.mockResolvedValueOnce({ kind: 'review', state: 'original', change });
    await act(async () => { await page.view().undo(); });
    expect(page.view().review).toMatchObject({ state: 'original', code: 'reply_lost', busy: null });
    expect(page.action.mock.calls.map(([, input]) => input)).toEqual([
        expect.objectContaining({ source }), { changeId, source, operation: { kind: 'undo' } },
        expect.objectContaining({ source, changeId }),
    ]);
});

it.each([
    ['Total', 'The total is now 38. It was 48.'], ['Delivery', 'Delivery is now 38. It was 48.'],
])('says what followed in the row %s', async (name, sentence) => {
    const page = await setup();
    window.matchMedia = vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} }) as MediaQueryList);
    page.action.mockResolvedValue({ kind: 'review', state: 'prepared', change: { ...change, changes: [change.changes[0]!], consequences: [{ ...change.changes[0]!, name, before: 48, after: 38 }] } });
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    mounted.push(root);
    await act(async () => root.render(officeSurface({ file: page.options.file, loadAdapter: page.loadAdapter })({
        surface: createSurfaceContextFixture({ colorScheme: 'light' }), plugin: { id: 'com.acme.fixture', version: '1' }, signal: new AbortController().signal,
        hostApi: { ...page.options.host, readResource: vi.fn<PluginUiHostApi['readResource']>() } as RenderContext['hostApi'],
    })));
    await settle(() => expect(container.querySelector('[data-testid="office-change-follows"]')?.textContent).toBe(sentence));
});

it('shows Undo at work from the press until the restored edition is drawn', async () => {
    const page = await setup();
    window.matchMedia = vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} }) as MediaQueryList);
    page.action.mockResolvedValueOnce({ kind: 'review', state: 'prepared', change });
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    mounted.push(root);
    await act(async () => root.render(officeSurface({ file: page.options.file, loadAdapter: page.loadAdapter })({
        surface: createSurfaceContextFixture({ colorScheme: 'light' }), plugin: { id: 'com.acme.fixture', version: '1' },
        signal: new AbortController().signal, hostApi: { ...page.options.host, readResource: vi.fn<PluginUiHostApi['readResource']>(),
            async watchContext() { return { async dispose() {} }; } } as RenderContext['hostApi'],
    })));
    const find = (testId: string) => container.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
    await settle(() => expect(find('office-change-undo')).not.toBeNull());

    const answered = Promise.withResolvers<{ kind: 'undone'; change: typeof change }>();
    const drawn = Promise.withResolvers<void>();
    page.action.mockImplementationOnce(() => answered.promise);
    // Nobody watches this file: the page has to read it again by itself.
    await page.changeFile();
    page.open.mockImplementationOnce(() => drawn.promise);
    const working = () => {
        expect(find('office-change-undo')?.getAttribute('aria-busy')).toBe('true');
        expect(find('office-change-keep')?.getAttribute('aria-busy')).not.toBe('true');
    };
    const actions = page.action.mock.calls.length;
    await act(async () => { find('office-change-undo')!.click(); });
    working();
    await act(async () => { answered.resolve({ kind: 'undone', change }); });
    await settle(() => expect(page.open).toHaveBeenCalledTimes(2));
    working();
    await act(async () => { find('office-change-undo')!.click(); find('office-change-keep')!.click(); });
    expect(page.action.mock.calls.slice(actions).filter(([, input]) => input && typeof input === 'object' && 'operation' in input)).toHaveLength(1);
    await act(async () => { drawn.resolve(); });
    await settle(() => expect(find('office-change-card')).toBeNull());
});

it('keeps the word about the picture before on the card until the restored deck is drawn', async () => {
    const page = await setup();
    page.options.watchFile = undefined;
    page.action.mockResolvedValueOnce({ kind: 'review', state: 'prepared', previousPictureMayRemain: true, change });
    await page.mount();
    await settle(() => expect(page.view()).toMatchObject({ review: { state: 'prepared' }, previousPictureMayRemain: true }));
    const drawn = Promise.withResolvers<void>();
    page.action.mockResolvedValueOnce({ kind: 'undone', change });
    await page.changeFile();
    page.open.mockImplementationOnce(() => drawn.promise);
    let undo!: Promise<void>;
    act(() => { undo = page.view().undo(); });
    await settle(() => expect(page.open).toHaveBeenCalledTimes(2));
    expect(page.view()).toMatchObject({ review: { busy: 'undo' }, previousPictureMayRemain: true });
    await act(async () => { drawn.resolve(); await undo; });
    expect(page.view().review).toBeNull();
    expect(page.view().previousPictureMayRemain).toBeUndefined();
});

it('says that the picture before may remain only together with the card of a changed deck', async () => {
    const page = await setup();
    page.options.file = { ...file, format: 'pptx' };
    page.action.mockResolvedValueOnce({ kind: 'no_review' });
    await page.mount();
    await settle(() => expect(page.view().viewer.status).toBe('ready'));
    const drawn = Promise.withResolvers<void>();
    page.open.mockImplementationOnce(() => drawn.promise);
    const asked = page.action.mock.calls.length;
    page.action.mockResolvedValueOnce({ kind: 'review', state: 'prepared', previousPictureMayRemain: true, change });
    await page.changeFile();
    await settle(() => expect(page.action.mock.calls.length).toBeGreaterThan(asked));
    await act(async () => { await new Promise(done => setTimeout(done)); });
    // The slide from before still stands there.
    expect(page.view()).toMatchObject({ review: null, previousPictureMayRemain: undefined });
    await act(async () => { drawn.resolve(); });
    await settle(() => expect(page.view()).toMatchObject({ review: { state: 'prepared' }, previousPictureMayRemain: true }));
});

it('says that the change is undone only once the restored letter is drawn, also while other words wait unsaved', async () => {
    const page = await setup('text');
    page.options.file = { ...file, format: 'docx' };
    page.options.host.deviceState = deviceStore().deviceState;
    // Nobody watches this file: the page has to read it again by itself.
    page.options.watchFile = undefined;
    page.action.mockResolvedValueOnce({ kind: 'review', state: 'prepared', change });
    await page.mount();
    await settle(() => expect(page.view().review?.state).toBe('prepared'));
    await act(async () => { await page.view().typing!.begin(typedPlaces.docx); page.view().typing!.type('Unsaved'); });
    const drawn = Promise.withResolvers<void>();
    page.action.mockResolvedValueOnce({ kind: 'undone', change });
    await page.changeFile();
    page.open.mockImplementationOnce(() => drawn.promise);
    let undo!: Promise<void>;
    act(() => { undo = page.view().undo(); });
    await settle(() => expect(page.open).toHaveBeenCalledTimes(2));
    expect(page.view().review).toMatchObject({ state: 'prepared', busy: 'undo' });
    await act(async () => { drawn.resolve(); await undo; });
    expect(page.view().review).toBeNull();
    expect(page.view().typing!.get().drafts).toMatchObject([{ typed: 'Unsaved' }]);
});

it('says that the change is undone only once the restored letter is drawn when Undo was pressed before the changed one stood there', async () => {
    const page = await setup('text');
    page.options.file = { ...file, format: 'docx' };
    page.action.mockResolvedValueOnce({ kind: 'no_review' });
    await page.mount();
    await settle(() => expect(page.view().viewer.status).toBe('ready'));
    const changed = Promise.withResolvers<void>();
    const restored = Promise.withResolvers<void>();
    page.open.mockImplementationOnce(() => changed.promise).mockImplementationOnce(() => restored.promise);
    const asked = page.action.mock.calls.length;
    page.action.mockResolvedValueOnce({ kind: 'review', state: 'prepared', change });
    await page.changeFile();
    await settle(() => expect(page.action.mock.calls.length).toBeGreaterThan(asked));
    await act(async () => { await new Promise(done => setTimeout(done)); });
    page.action.mockResolvedValueOnce({ kind: 'undone', change });
    let undo!: Promise<void>;
    act(() => { undo = page.view().undo(); });
    await page.changeFile(undefined, 'rev3');
    await act(async () => { changed.resolve(); });
    await settle(() => expect(page.open).toHaveBeenCalledTimes(3));
    expect(page.view().review).toMatchObject({ state: 'prepared', busy: 'undo' });
    await act(async () => { restored.resolve(); await undo; });
    expect(page.view().review).toBeNull();
});

it.each(['drawn', 'not drawn'] as const)('says what is new only once the changed letter is %s', async outcome => {
    const page = await setup('text');
    page.options.file = { ...file, format: 'docx' };
    page.action.mockResolvedValueOnce({ kind: 'no_review' });
    await page.mount();
    await settle(() => expect(page.view().viewer.status).toBe('ready'));
    const changed = Promise.withResolvers<void>();
    page.open.mockImplementationOnce(() => changed.promise);
    const asked = page.action.mock.calls.length;
    page.action.mockResolvedValueOnce({ kind: 'review', state: 'prepared', change });
    await page.changeFile();
    await settle(() => expect(page.action.mock.calls.length).toBeGreaterThan(asked));
    await act(async () => { await new Promise(done => setTimeout(done)); });
    // The words from before still stand on the page.
    expect(page.view().review).toBeNull();
    expect(page.mark.mock.lastCall?.[0] ?? []).toEqual([]);
    await act(async () => { if (outcome === 'drawn') changed.resolve(); else changed.reject(new Error('not drawn')); });
    await settle(() => expect(page.view().review?.state).toBe('prepared'));
    expect(page.view().viewer.status).toBe(outcome === 'drawn' ? 'ready' : 'failed');
});

it('waits to announce a new Word change until the letter can show the earlier words', async () => {
    const page = await setup();
    const source = { ...file.source, path: 'letter.docx' };
    const place = { format: 'docx', paragraph: 0, text: 'New words' } as const;
    page.options.file = { ...file, source, format: 'docx' };
    await page.mount();
    await settle(() => expect(page.view().viewer.status).toBe('ready'));
    const earlierWordsDrawn = Promise.withResolvers<void>();
    page.mark.mockImplementation(marks => {
        if (marks.some(mark => mark.kind === 'change')) return earlierWordsDrawn.promise;
    });
    page.action.mockResolvedValueOnce({ kind: 'review', state: 'prepared', change: {
        ...change, source, changes: [{ place, label: 'Paragraph 1', before: 'Old words', after: place.text }],
    } });
    await page.notifyFile();
    await settle(() => expect(page.mark.mock.lastCall?.[0]).toContainEqual(expect.objectContaining({ place, before: 'Old words' })));
    expect(page.view().viewer.status).toBe('ready');
    expect(page.view().review).toBeNull();

    await act(async () => earlierWordsDrawn.resolve());
    expect(page.view().review?.state).toBe('prepared');
});

it.each(['drawn', 'not drawn'] as const)('says what is new in a letter just opened only once it is %s', async outcome => {
    const page = await setup('text');
    page.options.file = { ...file, format: 'docx' };
    const first = Promise.withResolvers<void>();
    page.open.mockImplementationOnce(() => first.promise);
    page.action.mockResolvedValueOnce({ kind: 'review', state: 'prepared', change });
    await page.mount();
    await settle(() => expect(page.action).toHaveBeenCalled());
    await settle(() => expect(page.open).toHaveBeenCalled());
    await act(async () => { await new Promise(done => setTimeout(done)); });
    // Only the quick picture stands, and it can't show what changed.
    expect(page.view().review).toBeNull();
    await act(async () => { if (outcome === 'drawn') first.resolve(); else first.reject(new Error('not drawn')); });
    await settle(() => expect(page.view().review?.state).toBe('prepared'));
    expect(page.view().viewer.status).toBe(outcome === 'drawn' ? 'ready' : 'failed');
    expect(page.mark.mock.lastCall?.[0]).toContainEqual(expect.objectContaining({ kind: 'change', current: true }));
});

it('offers Undo again by itself, without the old refusal, once the computer that refused it is back', async () => {
    const page = await setup();
    page.options.file = { ...file, format: 'docx' };
    page.action.mockResolvedValueOnce({ kind: 'review', state: 'prepared', change });
    await page.mount();
    await settle(() => expect(page.view().review?.state).toBe('prepared'));
    page.action.mockRejectedValueOnce(Object.assign(new Error('not ready'), { code: 'plugin_action_unavailable' }));
    page.stat.mockResolvedValueOnce({ status: 'unavailable', errorCode: 'machine_offline' });
    await act(async () => { await page.view().undo(); });
    expect(page.view()).toMatchObject({ computerAway: true, review: { state: 'prepared', code: 'plugin_action_unavailable' } });
    page.action.mockResolvedValueOnce({ kind: 'review', state: 'prepared', change });
    await page.notifyFile();
    await settle(() => expect(page.view()).toMatchObject({ computerAway: false, review: { state: 'prepared', busy: null } }));
    expect(page.view().review!.code).toBeUndefined();
    page.action.mockResolvedValueOnce({ kind: 'undone', change }).mockResolvedValueOnce({ kind: 'no_review' });
    await act(async () => { await page.view().undo(); });
    await settle(() => expect(page.view().review).toBeNull());
});

it.each([
    ['docx', 'word-section-marks.docx'], ['pptx', 'a.pptx'], ['xlsx', '../../fixtures/office/workbook-review-before.xlsx'],
] as const)('keeps the ready %s viewer visible until the newer edition is drawn', async (format, fixture) => {
    const page = await setup();
    page.options.file = { ...file, source: { ...source, path: fixture }, format };
    page.setBytes(await readFile(new URL(`./office/fixtures/${fixture}`, import.meta.url)));
    await page.mount();
    await settle(() => expect(page.view().viewer.status).toBe('ready'));

    const opened = Promise.withResolvers<void>();
    page.open.mockImplementationOnce(() => opened.promise);
    try {
        await page.changeFile();
        await settle(() => expect(page.open).toHaveBeenCalledTimes(2));
        expect(page.view().viewer.status).toBe('ready');
    } finally {
        await act(async () => { opened.resolve(); });
    }
    expect(page.view().content).toMatchObject({ status: 'ready', revision: 'rev2' });
});
