import { act } from 'react';
import { JSDOM } from 'jsdom';
import { createRoot } from 'react-dom/client';
import { strToU8, zipSync } from 'fflate';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PluginError } from '@happier-dev/plugin-sdk';
import type { PluginUiHostApi, RenderContext, SurfaceContext } from '@happier-dev/plugin-sdk/ui';
import { OfficeInspectResultSchema, OfficeSettleInputSchema, OfficeSettleResultSchema } from '../src/office/contracts.js';
import { OFFICE_ACTION_IDS } from '../src/office/officeActionIds.js';
import type { OfficeAdapter, OfficeMark, OfficeParts } from '../src/office/viewer/adapter.js';
import { officeSurface } from '../src/ui/office/OfficePage.js';
import { createSurfaceContextFixture } from '../../../plugin-sdk/src/ui/surfaceContext.fixture.js';

const groupId = 'f'.repeat(64);
const checkout = { workspaceId: 'ws', machineId: 'machine' };
const prices = { kind: 'workspaceFile' as const, ...checkout, path: 'suppliers/prices.xlsx' };
const letter = { kind: 'workspaceFile' as const, ...checkout, path: 'office/Letter to our shops.docx' };
const openDay = { kind: 'workspaceFile' as const, ...checkout, path: 'office/Open day.pptx' };
const slides = { kind: 'artifact' as const, artifactId: 'slides', revision: '4' };
const changeIds = { prices: 'c0d0e0f0-1234-1234-1234-123456789011', letter: 'c0d0e0f0-1234-1234-1234-123456789012', slides: 'c0d0e0f0-1234-1234-1234-123456789013' };
const cell = (sheet: string) => ({ format: 'xlsx' as const, sheet, range: 'B4' });
const paragraph = { format: 'docx' as const, paragraph: 3, text: 'See you on 26 April' };
const slide = { format: 'pptx' as const, slide: 3, shapeId: '2', text: '26 April' };
const entries = [
    { changeId: changeIds.prices, source: prices, name: 'prices.xlsx', place: cell('Prices'), label: 'Sheet Prices, B4' },
    { changeId: changeIds.prices, source: prices, name: 'prices.xlsx', place: cell('Delivery'), label: 'Sheet Delivery, B4' },
    { changeId: changeIds.letter, source: letter, name: 'Letter to our shops.docx', place: paragraph, label: 'P4' },
    { changeId: changeIds.slides, source: slides, name: 'Open day', place: slide, label: '2' },
];
const change = (extra: object = { groupId }) => ({
    changeId: changeIds.prices, source: prices, before: { sha256: 'a'.repeat(64) }, after: { sha256: 'b'.repeat(64) },
    changes: [{ place: cell('Prices'), label: 'Sheet Prices, B4', name: 'Porcelain', before: 24, after: 19 },
        { place: cell('Delivery'), label: 'Sheet Delivery, B4', name: 'A full lorry', before: 1240, after: 1190 }],
    consequences: [], notices: [], ...extra,
});
const workbook = zipSync({
    'xl/workbook.xml': strToU8('<workbook xmlns:r="urn:rel"><sheets><sheet name="Prices" r:id="rId1"/></sheets></workbook>'),
    'xl/_rels/workbook.xml.rels': strToU8('<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>'),
    'xl/worksheets/sheet1.xml': strToU8('<worksheet><sheetData><row><c r="B4"><v>19</v></c></row></sheetData></worksheet>'),
});

let dom: JSDOM | undefined;
const mounted: ReturnType<typeof createRoot>[] = [];
afterEach(async () => {
    await act(async () => { mounted.splice(0).forEach(root => root.unmount()); });
    dom?.window.close();
    dom = undefined;
    vi.unstubAllGlobals();
});
async function settled(assertion: () => void) {
    await vi.waitFor(async () => { await act(async () => {}); assertion(); });
}
const inSession: SurfaceContext['target'] = { kind: 'session', sessionId: 'session-1', project: { projectKey: 'shop',
    checkout: { id: 'ws', serverId: 'home', machineId: 'machine', rootPath: '/work/shop' } } as never };

/** The workbook of an answer that also changed a letter and a kept deck, on a computer that still holds all of them. */
async function open({ target = inSession, position, own = change(), group = entries, others = [], unread = 0, deck, word, active = true }: { active?: boolean; word?: { changeId?: string }; unread?: number; deck?: typeof openDay; target?: SurfaceContext['target']; position?: object; own?: ReturnType<typeof change>; group?: typeof entries; others?: readonly object[] } = {}) {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    dom = new JSDOM('<main></main>');
    vi.stubGlobal('window', dom.window);
    vi.stubGlobal('URL', class extends URL { static createObjectURL = (blob: Blob) => `blob:${blob.type}:${blob.size}`; static revokeObjectURL = () => {}; });
    vi.stubGlobal('document', dom.window.document);
    window.matchMedia = vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList);
    /** What is still open of the answer, and what the computer says when it is asked to settle it. */
    const computer = { open: group, unread, own: own as ReturnType<typeof change> | null, settle: [] as object[][],
        /** What the computer still works at before it answers. */
        settling: undefined as Promise<void> | undefined, looking: undefined as Promise<void> | undefined, nothingOpen: 0 };
    let fileChanged: ((id?: string) => void) | undefined;
    const settles: unknown[] = [];
    const groups: unknown[] = [];
    const opened: unknown[] = [];
    const asked: string[] = [];
    const picturesRead: unknown[] = [];
    let openFails: unknown;
    const executeAction = vi.fn(async (action: unknown, input?: unknown) => {
        if (action === 'workspace.tabs.open') {
            if (openFails) throw openFails;
            opened.push(input);
            return { ok: true };
        }
        const { localId } = action as { localId: string };
        if (localId === OFFICE_ACTION_IDS.settle) {
            settles.push(OfficeSettleInputSchema.parse(input));
            if (!('groupId' in (input as object))) { computer.own = null; return { kind: 'kept' }; }
            await computer.settling;
            // The computer says of each file it names which one it is.
            const files = (computer.settle.shift() ?? []).map(file => 'name' in file ? { source: entries.find(entry => entry.name === file.name)?.source, ...file } : file);
            return OfficeSettleResultSchema.parse({ kind: 'settled_group', files });
        }
        if ('groupId' in (input as object)) {
            groups.push(input);
            return OfficeInspectResultSchema.parse({ kind: 'review_group', changes: computer.open, unreadableFileCount: computer.unread });
        }
        if ('pictureBefore' in (input as object)) {
            picturesRead.push(input);
            return { kind: 'picture_before', contentType: 'image/png', base64: 'b2xk' };
        }
        // Another change is asked for by its id alone.
        if (!('source' in (input as object))) {
            const { changeId } = input as { changeId: string };
            const other = others.find(other => (other as { changeId: string }).changeId === changeId);
            if (!other) throw new PluginError({ code: 'unavailable' });
            asked.push(changeId);
            return OfficeInspectResultSchema.parse({ kind: 'review', state: 'changed', change: other });
        }
        await computer.looking;
        if (!computer.own) computer.nothingOpen++;
        return OfficeInspectResultSchema.parse(computer.own ? { kind: 'review', state: 'prepared', change: computer.own } : { kind: 'no_review' });
    });
    let showParts: ((parts: OfficeParts) => void) | undefined;
    const sheets = deck ? ['One', 'Two', 'Three', 'Four'] : ['Prices', 'Delivery'];
    const goTo = vi.fn<OfficeAdapter['goTo']>(async place => {
        if (place.format === 'xlsx') showParts?.({ labels: sheets, current: sheets.indexOf(place.sheet) } as OfficeParts);
        if (place.format === 'pptx') showParts?.({ labels: sheets, current: place.slide } as OfficeParts);
    });
    const mark = vi.fn<OfficeAdapter['mark']>();
    /** What stood in a letter when it was first drawn. */
    const drawnFirst: (readonly OfficeMark[])[] = [];
    const notify = vi.fn(async (_message: string) => {});
    const root = createRoot(document.querySelector('main')!);
    mounted.push(root);
    const hostApi = {
        executeAction, notify, async activeComposer() { return { kind: 'session', sessionId: 'session-1' }; },
        statOpenableContent: async () => ({ status: 'ready', sizeBytes: workbook.length, contentClass: 'binary', mimeType: 'application/octet-stream', revision: 'rev1' }),
        readOpenableContent: async () => ({ status: 'ready', revision: 'rev1', content: { kind: 'base64', base64: Buffer.from(workbook).toString('base64') } }),
        readResource: vi.fn<PluginUiHostApi['readResource']>(),
    } as unknown as RenderContext['hostApi'];
    await act(async () => root.render(officeSurface({
        file: { ref: { kind: 'workspaceFile', handle: 'opaque' }, source: word ? letter : deck ?? prices, format: word ? 'docx' : deck ? 'pptx' : 'xlsx', ...word },
        watchFile(listener) { fileChanged = listener; return () => {}; },
        loadAdapter: async () => () => ({
            async open(_bytes, openingMarks) {
                showParts?.({ labels: sheets, current: 0 } as OfficeParts);
                if (!openingMarks) return;
                let marks: Promise<readonly OfficeMark[]> = Promise.resolve([]);
                openingMarks(next => { marks = next; });
                drawnFirst.push(await marks);
            }, goTo, dispose() {}, mark,
            onSelect: () => () => {}, onParts(listener) { showParts = listener; return () => {}; }, async showPart() {},
        }),
    })({
        surface: createSurfaceContextFixture({ target, accountScope: { serverId: 'home', accountId: 'me' } }),
        plugin: { id: 'happier.document-previews', version: '1' }, signal: new AbortController().signal, activity: { active },
        ...(position ? { launchInput: { fileViewerPosition: position } } : {}), hostApi,
    } as RenderContext)));
    const find = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    return {
        computer, settles, groups, opened, asked, picturesRead, goTo, mark, drawnFirst, notify, find, text: () => document.querySelector('main')!.textContent ?? '',
        press: (id: string) => act(async () => { (find(id) ?? expect.fail(`${id} isn't on the page`)).click(); }),
        elsewhere: (current: number) => act(async () => { showParts?.({ labels: sheets, current } as OfficeParts); }),
        openFails(error: unknown) { openFails = error; },
        fileChanged: () => act(async () => { fileChanged?.(); }),
    };
}
const count = (page: Awaited<ReturnType<typeof open>>) => page.find('office-change-place')?.querySelector('small')?.textContent;

describe('one answer that changed several files', () => {
    it('counts over all of them, and Next goes on into the other file at its place', async () => {
        const page = await open();
        await settled(() => expect(count(page)).toBe('1 of 4 changes'));
        await page.press('office-change-next');
        expect(count(page)).toBe('2 of 4 changes');
        expect(page.goTo).toHaveBeenLastCalledWith(cell('Delivery'));
        expect(page.find('office-change-place')?.textContent).toContain('A full lorry');
        expect(page.opened).toEqual([]);
        await page.press('office-change-next');
        await settled(() => expect(page.opened).toEqual([{ mode: 'preview', file: {
            target: { kind: 'session', sessionId: 'session-1', serverId: 'home' }, rootPath: '/work/shop', path: letter.path,
            filePosition: { pluginId: 'happier.document-previews', position: paragraph },
        } }]));
        // This page keeps its own place, for when the person comes back to it.
        expect(count(page)).toBe('2 of 4 changes');
    });

    it('opens a file of a Project page through its checkout, and a kept file beside its conversation', async () => {
        const page = await open({ target: { kind: 'project', projectKey: 'shop' } });
        await settled(() => expect(count(page)).toBe('1 of 4 changes'));
        await page.press('office-change-place');
        await page.press('office-change-row:2');
        await settled(() => expect(page.opened).toEqual([{ resource: { kind: 'workspace_file', ...checkout, path: letter.path,
            filePosition: { pluginId: 'happier.document-previews', position: paragraph } } }]));
        await page.press('office-change-place');
        await page.press('office-change-row:3');
        await settled(() => expect(page.opened).toHaveLength(2));
        const link = new URL((page.opened[1] as { href: string }).href, 'https://happier.test');
        expect(link.pathname).toBe('/session/session-1');
        expect(Object.fromEntries(link.searchParams)).toEqual({ serverId: 'home', details: 'artifact', artifactId: 'slides',
            filePosition: JSON.stringify({ pluginId: 'happier.document-previews', position: slide }) });
    });

    it('says so when the other file cannot be opened', async () => {
        const page = await open();
        await settled(() => expect(count(page)).toBe('1 of 4 changes'));
        page.openFails(new PluginError({ code: 'unavailable' }));
        await page.press('office-change-next');
        await page.press('office-change-next');
        await settled(() => expect(page.find('office-change-card')?.textContent).toContain('Couldn’t open Letter to our shops.'));
    });

    it('starts at the place the file was opened at', async () => {
        const page = await open({ position: cell('Delivery') });
        await settled(() => expect(count(page)).toBe('2 of 4 changes'));
        expect(page.find('office-change-place')?.textContent).toContain('A full lorry');
    });

    it('keeps the count while the person looks at another sheet, and says where the change is', async () => {
        const page = await open();
        await settled(() => expect(count(page)).toBe('1 of 4 changes'));
        await page.elsewhere(1);
        expect(count(page)).toBe('1 of 4, in Prices');
    });

    it('lists every place under the name of its file', async () => {
        const page = await open();
        await settled(() => expect(count(page)).toBe('1 of 4 changes'));
        await page.press('office-change-place');
        const list = page.find('office-change-list')!;
        expect([...list.querySelectorAll('h3')].map(heading => heading.textContent)).toEqual(['prices', 'Letter to our shops', 'Open day']);
        expect(page.find('office-change-row:1')?.textContent).toContain('1240');
        expect(page.find('office-change-row:2')?.textContent).toBe('“See you on 26 April”');
    });

    it('says old and new words of an earlier change in the same file, and of the other files once they are listed', async () => {
        const earlier = 'c0d0e0f0-1234-1234-1234-123456789014';
        const porcelain = { ...change(), changeId: earlier, changes: change().changes.slice(0, 1) };
        const deck = { ...change(), changeId: changeIds.slides, source: slides,
            changes: [{ place: slide, label: '2', before: 'See you on 25 April', after: 'See you on 26 April' }] };
        const page = await open({ group: [{ ...entries[0]!, changeId: earlier }, ...entries.slice(1)], others: [porcelain, deck],
            own: { ...change(), changes: change().changes.slice(1) } });
        await settled(() => expect(count(page)).toBe('2 of 4, in Delivery'));
        await page.press('office-change-previous');
        expect(count(page)).toBe('1 of 4 changes');
        expect(page.find('office-change-place')?.querySelector('p')?.textContent).toBe('Porcelain 24 19');
        expect(page.asked).toEqual([earlier]);
        await page.press('office-change-place');
        expect(page.find('office-change-row:0')?.textContent).toBe('Porcelain2419');
        expect(page.find('office-change-row:1')?.textContent).toBe('A full lorry12401190');
        await settled(() => expect(page.find('office-change-row:3')?.textContent).toBe('New text on slide 4'));
        // The letter's change couldn't be read: its place still says which one it is.
        expect(page.find('office-change-row:2')?.textContent).toBe('“See you on 26 April”');
    });

    it.each([['Back from the later change', undefined, ['office-change-previous']],
        ['a press in the list', undefined, ['office-change-place', 'office-change-row:0']],
        ['opening the file there', cell('Prices'), []]])('marks an earlier change in the same file after %s', async (_way, position, presses) => {
        const earlier = 'c0d0e0f0-1234-1234-1234-123456789014';
        const page = await open({ position, group: [{ ...entries[0]!, changeId: earlier }, ...entries.slice(1)], own: { ...change(), changes: change().changes.slice(1) },
            others: [{ ...change(), changeId: earlier, changes: change().changes.slice(0, 1) }] });
        await settled(() => expect(page.find('office-change-card')).not.toBeNull());
        for (const id of presses) await page.press(id);
        await settled(() => expect(count(page)).toBe('1 of 4 changes'));
        const marks = page.mark.mock.lastCall![0].map(({ place, before, current }) => ({ place, before, current }));
        expect(marks).toEqual([{ place: cell('Delivery'), before: 1240, current: false }, { place: cell('Prices'), before: 24, current: true }]);
        await page.press('office-change-next');
        await settled(() => expect(page.mark.mock.lastCall![0].map(mark => mark.current)).toEqual([true, false]));
    });

    it('draws only the later of two changes at one place', async () => {
        const earlier = 'c0d0e0f0-1234-1234-1234-123456789014';
        const page = await open({ group: [{ ...entries[0]!, changeId: earlier }, entries[0]!, ...entries.slice(2)],
            own: { ...change(), changes: [{ ...change().changes[0]!, before: 19, after: 17 }] },
            others: [{ ...change(), changeId: earlier, changes: change().changes.slice(0, 1) }] });
        await settled(() => expect(count(page)).toBe('2 of 4 changes'));
        await page.press('office-change-previous');
        await settled(() => expect(count(page)).toBe('1 of 4 changes'));
        expect(page.mark.mock.lastCall![0]).toMatchObject([{ place: cell('Prices'), before: 19, after: 17, current: true }]);
    });

    it('shows the picture an earlier change of the same deck replaced', async () => {
        const earlier = 'c0d0e0f0-1234-1234-1234-123456789014';
        const picture = { format: 'pptx' as const, slide: 0, shapeId: 'slide:0:256:shape:1' };
        const title = { format: 'pptx' as const, slide: 0, shapeId: 'slide:0:256:shape:2', text: 'Open day, 26 April' };
        const replaced = { ...change(), changeId: earlier, source: openDay, changes: [{ place: picture, label: 'Slide 1, the picture', part: 'picture',
            before: 'A plate', after: 'A bowl', pictureBefore: { part: 'ppt/media/image1.png' } }] };
        const page = await open({ deck: openDay, others: [replaced],
            own: { ...change(), source: openDay, changes: [{ place: title, label: '2', before: 'Open day, 25 April', after: title.text }] } as never,
            group: [{ changeId: earlier, source: openDay, name: 'Open day.pptx', place: picture, label: '1' },
                { changeId: changeIds.prices, source: openDay, name: 'Open day.pptx', place: title, label: '2' }, entries[2]!] as never });
        await settled(() => expect(count(page)).toBe('2 of 3 changes'));
        expect(page.find('office-slide-before')?.textContent).toContain('Open day, 25 April');
        expect(page.picturesRead).toEqual([]);
        await page.press('office-change-previous');
        await settled(() => expect(page.find('office-picture-before')?.getAttribute('src')).toBe('blob:image/png:3'));
        expect(page.picturesRead).toEqual([{ changeId: earlier, pictureBefore: picture, source: openDay }]);
        // What the picture shows belongs to the answer that is being asked about.
        expect(page.find('office-picture-description')).toMatchObject({ value: 'A bowl', readOnly: true });
        await page.press('office-change-next');
        await settled(() => expect(page.find('office-slide-before')?.textContent).toContain('Open day, 25 April'));
        expect(page.find('office-picture-before')).toBeNull();
    });

    it('draws a letter that one answer changed twice with both changes at once', async () => {
        const earlier = 'c0d0e0f0-1234-1234-1234-123456789014';
        const greeting = { format: 'docx' as const, paragraph: 0, text: 'Dear shops' };
        const written = (changeId: string, place: typeof paragraph, before: string) => ({ ...change(), changeId, source: letter,
            changes: [{ place, label: `P${place.paragraph + 1}`, before, after: place.text }] }) as never;
        const entry = (changeId: string, place: typeof paragraph) => ({ changeId, source: letter, name: 'Letter to our shops.docx', place, label: 'P' }) as never;
        const page = await open({ word: { changeId: changeIds.letter }, own: written(changeIds.letter, paragraph, 'See you on 25 April'),
            group: [entry(earlier, greeting), entry(changeIds.letter, paragraph), entries[0]!], others: [written(earlier, greeting, 'Dear all')] });
        await settled(() => expect(count(page)).toBe('2 of 3 changes'));
        const words = (marks: readonly OfficeMark[] | undefined) => marks?.map(({ place, before, current }) => [(place as typeof paragraph).paragraph, before, current]);
        expect(page.drawnFirst.map(words)).toEqual([[[3, 'See you on 25 April', true], [0, 'Dear all', false]]]);
        for (const [marks] of page.mark.mock.calls) expect(words(marks)).toEqual(words(page.drawnFirst[0]));

        await page.press('office-change-previous');
        await settled(() => expect(words(page.mark.mock.lastCall?.[0])).toEqual([[3, 'See you on 25 April', false], [0, 'Dear all', true]]));
        await page.press('office-change-next');
        await settled(() => expect(words(page.mark.mock.lastCall?.[0])).toEqual([[3, 'See you on 25 April', true], [0, 'Dear all', false]]));

        page.computer.settle.push(['Letter to our shops.docx', 'prices.xlsx'].map(name => ({ name, status: 'done' })));
        page.computer.own = null;
        page.computer.open = [];
        await page.press('office-change-undo');
        await settled(() => expect(page.find('office-change-card')).toBeNull());
        expect(page.mark.mock.lastCall![0]).toEqual([]);
    });

    it.each(['undo', 'keep'] as const)('takes every mark of two changes in one workbook away with one %s', async kind => {
        const earlier = 'c0d0e0f0-1234-1234-1234-123456789014';
        const page = await open({ group: [{ ...entries[0]!, changeId: earlier }, entries[1]!, entries[2]!], own: { ...change(), changes: change().changes.slice(1) },
            others: [{ ...change(), changeId: earlier, changes: change().changes.slice(0, 1) }] });
        await settled(() => expect(page.mark.mock.lastCall?.[0]).toHaveLength(2));
        page.computer.settle.push(['prices.xlsx', 'Letter to our shops.docx'].map(name => ({ name, status: 'done' })));
        page.computer.own = null;
        page.computer.open = [];
        await page.press(`office-change-${kind}`);
        await settled(() => expect(page.find('office-change-card')).toBeNull());
        expect(page.settles).toEqual([{ groupId, operation: { kind } }]);
        expect(page.mark.mock.lastCall![0]).toEqual([]);
    });

    it('undoes all with one press, names the file somebody changed, and Try again does only what is left', async () => {
        const page = await open();
        await settled(() => expect(count(page)).toBe('1 of 4 changes'));
        page.computer.settle.push([{ name: 'prices.xlsx', status: 'done' }, { name: 'Letter to our shops.docx', status: 'changed_meanwhile', code: 'hash_mismatch' },
            { name: 'Open day', status: 'done' }]);
        page.computer.own = null;
        page.computer.open = [entries[2]!];
        await page.press('office-change-undo');
        await settled(() => expect(page.find('office-answer-left')?.textContent).toContain('Two files are back'));
        expect(page.settles).toEqual([{ groupId, operation: { kind: 'undo' } }]);
        expect(page.find('office-answer-left')?.textContent).toContain('Letter to our shops stays as it is. It was changed since.');
        expect(page.find('office-change-card')).toBeNull();

        page.computer.settle.push([{ name: 'Letter to our shops.docx', status: 'changed_meanwhile', code: 'hash_mismatch' }]);
        await page.press('office-answer-again');
        await settled(() => expect(page.find('office-answer-left')?.textContent).toContain('The later change is still in Letter to our shops. It stays as it is.'));
        expect(page.find('office-answer-left')?.textContent).toContain('Two files are back');

        await page.press('office-answer-open');
        await settled(() => expect(page.opened).toHaveLength(1));

        page.computer.settle.push([{ name: 'Letter to our shops.docx', status: 'done' }]);
        page.computer.open = [];
        await page.press('office-answer-again');
        await settled(() => expect(page.find('office-answer-left')).toBeNull());
        expect(page.settles).toHaveLength(3);
        // The file that was tried again comes to the front, and it is said there.
        await settled(() => expect(page.notify.mock.calls).toEqual([['Letter to our shops is as it was']]));
        expect(page.opened).toHaveLength(2);
        expect(page.opened[1]).toEqual(page.opened[0]);
        expect(page.find('office-kept')).toBeNull();
    });

    it('goes to the last file without a word in an App that offers a file page no notices', async () => {
        const page = await open();
        await settled(() => expect(count(page)).toBe('1 of 4 changes'));
        page.notify.mockRejectedValue(new PluginError({ code: 'unsupported_method' }));
        page.computer.settle.push([{ name: 'prices.xlsx', status: 'done' }, { name: 'Letter to our shops.docx', status: 'changed_meanwhile', code: 'hash_mismatch' }],
            [{ name: 'Letter to our shops.docx', status: 'done' }]);
        page.computer.own = null;
        page.computer.open = [entries[2]!];
        await page.press('office-change-undo');
        await settled(() => expect(page.find('office-answer-left')).not.toBeNull());
        page.computer.open = [];
        await page.press('office-answer-again');
        await settled(() => expect(page.opened).toHaveLength(1));
        await settled(() => expect(page.find('office-answer-left')).toBeNull());
        expect(page.text()).not.toMatch(/as it was|couldn.t/iu);
    });

    it('says that the last file is back also when that file cannot be opened', async () => {
        const page = await open();
        await settled(() => expect(count(page)).toBe('1 of 4 changes'));
        page.computer.settle.push([{ name: 'prices.xlsx', status: 'done' }, { name: 'Letter to our shops.docx', status: 'changed_meanwhile', code: 'hash_mismatch' }],
            [{ name: 'Letter to our shops.docx', status: 'done' }]);
        page.computer.own = null;
        page.computer.open = [entries[2]!];
        await page.press('office-change-undo');
        await settled(() => expect(page.find('office-answer-left')).not.toBeNull());
        page.openFails(new PluginError({ code: 'unavailable' }));
        page.computer.open = [];
        await page.press('office-answer-again');
        await settled(() => expect(page.notify.mock.calls).toEqual([['Letter to our shops is as it was']]));
        expect(page.find('office-answer-left')).toBeNull();
    });

    it('says on this page that the last file is back, and opens nothing, while the person looks at something else', async () => {
        const page = await open({ active: false });
        await settled(() => expect(count(page)).toBe('1 of 4 changes'));
        page.computer.settle.push([{ name: 'prices.xlsx', status: 'done' }, { name: 'Letter to our shops.docx', status: 'changed_meanwhile', code: 'hash_mismatch' }],
            [{ name: 'Letter to our shops.docx', status: 'done' }]);
        page.computer.own = null;
        page.computer.open = [entries[2]!];
        await page.press('office-change-undo');
        await settled(() => expect(page.find('office-answer-left')).not.toBeNull());
        page.computer.open = [];
        await page.press('office-answer-again');
        await settled(() => expect(page.find('office-kept')?.textContent).toBe('Letter to our shops is as it was'));
        expect(page.opened).toEqual([]);
        expect(page.notify).not.toHaveBeenCalled();
    });

    it('says how many files one Undo put back', async () => {
        const page = await open();
        await settled(() => expect(count(page)).toBe('1 of 4 changes'));
        page.computer.settle.push(['prices.xlsx', 'Letter to our shops.docx', 'Open day'].map(name => ({ name, status: 'done' })));
        page.computer.own = null;
        page.computer.open = [];
        await page.press('office-change-undo');
        await settled(() => expect(page.text()).toContain('3 files are as they were'));
        expect(page.find('office-answer-left')).toBeNull();
    });

    it('keeps the bar when this file is back on the page before the computer has answered for all of them, and then says it', async () => {
        const page = await open();
        await settled(() => expect(count(page)).toBe('1 of 4 changes'));
        page.computer.settle.push(['prices.xlsx', 'Letter to our shops.docx', 'Open day'].map(name => ({ name, status: 'done' })));
        const answer = Promise.withResolvers<void>();
        page.computer.settling = answer.promise;
        await page.press('office-change-undo');
        page.computer.own = null;
        page.computer.open = [];
        await page.fileChanged();
        await settled(() => expect(page.computer.nothingOpen).toBe(1));
        await act(async () => {});
        expect(count(page)).toBe('1 of 4 changes');
        answer.resolve();
        await settled(() => expect(page.find('office-kept')?.textContent).toBe('3 files are as they were'));
        expect(page.find('office-change-card')).toBeNull();
    });

    it('keeps the bar as it is until the words from before are drawn', async () => {
        const page = await open();
        await settled(() => expect(count(page)).toBe('1 of 4 changes'));
        page.computer.settle.push(['prices.xlsx', 'Letter to our shops.docx', 'Open day'].map(name => ({ name, status: 'done' })));
        const drawn = Promise.withResolvers<void>();
        page.computer.looking = drawn.promise;
        page.computer.own = null;
        page.computer.open = [];
        const read = page.groups.length;
        await page.press('office-change-undo');
        await settled(() => expect(page.groups.length).toBeGreaterThan(read));
        expect(count(page)).toBe('1 of 4 changes');
        drawn.resolve();
        await settled(() => expect(page.find('office-change-card')).toBeNull());
        expect(page.find('office-kept')?.textContent).toBe('3 files are as they were');
    });

    it('never names a file the person may not see, and keeps the reason of one they may not change', async () => {
        const page = await open();
        await settled(() => expect(count(page)).toBe('1 of 4 changes'));
        page.computer.settle.push([{ name: 'prices.xlsx', status: 'done' }, { status: 'not_reachable', code: 'access_denied' },
            { name: 'Open day', status: 'not_reachable', code: 'access_denied' }]);
        page.computer.own = null;
        page.computer.open = [entries[3]!];
        await page.press('office-change-undo');
        await settled(() => expect(page.find('office-answer-left')?.textContent).toContain('One file is back'));
        const words = page.find('office-answer-left')!.textContent!;
        expect(words).toContain('Open day stays as it is. You can’t change it.');
        expect(words).toContain('One file can’t be reached right now.');
        expect(words).not.toContain('Letter');
        await page.press('office-answer-leave');
        expect(page.find('office-answer-left')).toBeNull();
        expect(page.settles).toHaveLength(1);
    });

    it('keeps all with one press', async () => {
        const page = await open();
        await settled(() => expect(count(page)).toBe('1 of 4 changes'));
        page.computer.settle.push(entries.slice(1).map(({ name }) => ({ name, status: 'done' })));
        page.computer.own = null;
        page.computer.open = [];
        await page.press('office-change-keep');
        await settled(() => expect(page.find('office-change-card')).toBeNull());
        expect(page.settles).toEqual([{ groupId, operation: { kind: 'keep' } }]);
        expect(page.find('office-kept')?.textContent).toBe('Kept');
    });

    it('claims nothing when the answer was settled from another page in the meantime', async () => {
        const page = await open();
        await settled(() => expect(count(page)).toBe('1 of 4 changes'));
        page.computer.own = null;
        page.computer.open = [];
        await page.press('office-change-undo');
        await settled(() => expect(page.find('office-change-card')).toBeNull());
        expect(page.find('office-kept')).toBeNull();
        expect(page.find('office-answer-left')).toBeNull();
    });

    it('says how many files could not be read, and still answers for all', async () => {
        const page = await open({ group: entries.slice(0, 2), unread: 1 });
        await settled(() => expect(count(page)).toBe('1 of 2 changes'));
        expect(page.find('office-change-card')?.textContent).toContain('One file can’t be reached right now.');
        page.computer.settle.push([{ name: 'prices.xlsx', status: 'done' }, { status: 'not_reachable', code: 'office_checkout_unavailable' }]);
        page.computer.own = null;
        page.computer.open = [];
        await page.press('office-change-undo');
        await settled(() => expect(page.find('office-answer-left')?.textContent).toContain('One file is back'));
        expect(page.settles).toEqual([{ groupId, operation: { kind: 'undo' } }]);
        expect(page.find('office-answer-left')?.textContent).toContain('One file can’t be reached right now.');
    });

    const nextYear = { ...prices, path: 'archive/2026/prices.xlsx' };
    const twoOfOneName = [entries[0]!, { ...entries[2]!, source: nextYear, name: 'prices.xlsx', place: cell('Prices'), label: 'Sheet Prices, B4' }];

    it.each(['archive/2026/prices.xlsx', 'archive\\2026\\prices.xlsx'])('lists two files of the same name each under its own name with the folder that tells them apart: %s', async path => {
        const page = await open({ group: [twoOfOneName[0]!, { ...twoOfOneName[1]!, source: { ...nextYear, path } }, entries[3]!] });
        await settled(() => expect(count(page)).toBe('1 of 3 changes'));
        await page.press('office-change-place');
        expect([...page.find('office-change-list')!.querySelectorAll('h3')].map(heading => heading.textContent)).toEqual(['suppliers/prices', '2026/prices', 'Open day']);
    });

    it.each([['still open', twoOfOneName.slice(1)], ['not to be read any more', []]])('opens the one of two files of the same name that stayed, %s', async (_when, left) => {
        const page = await open({ group: twoOfOneName });
        await settled(() => expect(count(page)).toBe('1 of 2 changes'));
        page.computer.settle.push([{ name: 'prices.xlsx', status: 'done' }, { name: 'prices.xlsx', source: nextYear, status: 'changed_meanwhile', code: 'hash_mismatch' }],
            [{ name: 'prices.xlsx', source: nextYear, status: 'done' }]);
        page.computer.own = null;
        page.computer.open = left;
        await page.press('office-change-undo');
        await settled(() => expect(page.find('office-answer-left')?.textContent).toContain('2026/prices stays as it is. It was changed since.'));
        await page.press('office-answer-open');
        await settled(() => expect(page.opened).toMatchObject([{ file: { path: nextYear.path } }]));
        page.computer.open = [];
        await page.press('office-answer-again');
        await settled(() => expect(page.opened).toMatchObject([{ file: { path: nextYear.path } }, { file: { path: nextYear.path } }]));
    });

    it('says that a picture from before may remain only in the file it remains in', async () => {
        const page = await open({ group: twoOfOneName });
        await settled(() => expect(count(page)).toBe('1 of 2 changes'));
        page.computer.settle.push([{ name: 'prices.xlsx', status: 'done' }, { name: 'prices.xlsx', source: nextYear, status: 'done', previousPictureMayRemain: true }]);
        page.computer.own = null;
        page.computer.open = [];
        await page.press('office-change-keep');
        await settled(() => expect(page.find('office-change-card')).toBeNull());
        expect(page.find('office-previous-picture')).toBeNull();
    });

    it('leaves the bar of an answer that changed one file as it was', async () => {
        const page = await open({ own: change() });
        await settled(() => expect(count(page)).toBe('1 of 4 changes'));
        await act(async () => { mounted.splice(0).forEach(root => root.unmount()); });
        const single = await open({ own: change({}) });
        await settled(() => expect(count(single)).toBe('1 of 2 changes'));
        expect(single.groups).toEqual([]);
        await single.press('office-change-keep');
        expect(single.settles).toEqual([{ changeId: changeIds.prices, operation: { kind: 'keep' }, source: prices }]);
    });

    it('asks a group whose changes are all in this file as today', async () => {
        const all = entries.slice(0, 2);
        entries.splice(0, entries.length, ...all);
        const page = await open();
        await settled(() => expect(count(page)).toBe('1 of 2 changes'));
        await page.press('office-change-keep');
        expect(page.settles).toEqual([{ changeId: changeIds.prices, operation: { kind: 'keep' }, source: prices }]);
    });
});
