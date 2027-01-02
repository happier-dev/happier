// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeAll, expect, it, onTestFinished, vi } from 'vitest';

import { createPricingWork } from '../../testkit/pricingWork.js';
import { DesignCanvasEditor, type DesignCanvasEditorProps } from '../editor/DesignCanvasEditor.js';
import type { DesignBuiltControls, DesignBuiltObservation, DesignBuiltPair } from './designBuiltView.js';

beforeAll(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); });
afterEach(() => { document.body.replaceChildren(); });

const work = createPricingWork();
const frameId = Object.keys(work.frames)[0]!;
const pair = (id: string, viewportId: string, label: string, width: number, height: number): DesignBuiltPair => ({
    id, frameId, viewportId, label, screen: { width, height }, design: { width, height },
    built: { width, height, top: 0, wholePage: true, source: { kind: 'browser' } },
});
const pairs = [pair('desk', 'desktop', 'Desktop', 1440, 900), pair('phone', 'mobile', 'Phone', 390, 844)];
const price: DesignBuiltObservation = { id: 'price', viewId: 'desk', text: 'The price is $20', place: { x: 0.6, y: 0.4, width: 0.1, height: 0.05 }, state: 'open' };
const version = (number: number, designVersion = 5) => ({ number, designVersion, createdAt: Date.now(), by: { name: 'Claude' }, bytes: 1_840_000 });

async function open(over: Partial<DesignBuiltControls>, options: { initialBuilt?: number; initialBuiltView?: string; chrome?: 'touch'; onDuplicate?: () => Promise<void>; share?: DesignCanvasEditorProps['share']; pageMachine?: DesignCanvasEditorProps['pageMachine']; place?: DesignCanvasEditorProps['place']; history?: DesignCanvasEditorProps['history']; elsewhere?: DesignCanvasEditorProps['elsewhere']; onNotice?: DesignCanvasEditorProps['onNotice'] } = {}) {
    const picture = vi.fn(async (number: number, viewId: string, side: string) => `blob:${number}-${viewId}-${side}`);
    const controls: DesignBuiltControls = { versions: [version(3), version(2, 4)], lastNumber: 3, open: async () => ({ pairs, observations: [price] }), picture, ...over };
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    onTestFinished(() => act(async () => root.unmount()));
    const render = (built: DesignBuiltControls, chrome: DesignCanvasEditorProps['chrome'] = options.chrome ?? 'studio') => act(async () => root.render(<DesignCanvasEditor work={work} title="Pricing" exportRevision={5} built={built} {...options} chrome={chrome} readCode={async () => ''} onEdit={() => {}} />));
    await render(controls);
    const button = (name: string) => [...container.querySelectorAll<HTMLElement>('button,[role=button],[role=menuitem],[role=menuitemradio]')]
        .find((item) => (item.getAttribute('aria-label') ?? item.textContent)?.trim() === name || item.querySelector('b')?.textContent === name);
    const press = async (name: string) => { const target = button(name); if (!target) throw new Error(`no ${name} in: ${container.textContent}`); await act(async () => target.click()); };
    return { container, picture, button, press, controls, render, text: () => container.textContent ?? '' };
}

it('opens the newest version from the bar and reads the two pictures of the shown size only', async () => {
    const page = await open({});
    expect(page.picture).not.toHaveBeenCalled();
    await page.press('Built 3');
    expect(page.text()).toContain('One thing is left');
    expect(page.picture.mock.calls.map((call) => call.slice(0, 3))).toEqual([[3, 'desk', 'design'], [3, 'desk', 'built']]);
    await page.press('Slider');
    expect(page.picture).toHaveBeenCalledTimes(2);
    await page.press('Phone');
    expect(page.picture.mock.calls.slice(2).map((call) => call.slice(0, 3))).toEqual([[3, 'phone', 'design'], [3, 'phone', 'built']]);
});

it('keeps the Not seen reason after a missing reference is drawn for a saved Built', async () => {
    const reason = 'This Session runs without the requester’s Account sign-in';
    const page = await open({ open: async () => ({
        pairs: [{ ...pairs[0]!, missing: { design: reason } }], observations: [],
    }) }, { initialBuilt: 3 });
    expect(page.container.querySelector('[role=heading]')?.textContent).toBe('Not seen');
    expect(page.text()).toContain(reason);
});

it('drops late pictures after switching pairs and shows only the final pair', async () => {
    const done = new Map<string, () => void>();
    const picture = vi.fn<DesignBuiltControls['picture']>((_number, id, side) => new Promise(resolve => {
        done.set(`${id}-${side}`, () => resolve(`blob:${id}-${side}`));
    }));
    const page = await open({ open: async () => ({ pairs, observations: [] }), picture }, { initialBuilt: 3 });
    await page.press('Phone');
    await act(async () => {
        done.get('phone-built')!();
        done.get('phone-design')!();
        done.get('desk-built')!();
        done.get('desk-design')!();
    });
    expect(picture.mock.calls.slice(0, 2).every(call => call[3].aborted)).toBe(true);
    expect([...page.container.querySelectorAll('img[src^="blob:"]')].map(img => img.getAttribute('src')).sort())
        .toEqual(['blob:phone-built', 'blob:phone-design']);
});

it.each(['picker', 'link'])('shows and comments on the exact saved picture chosen by %s', async (entry) => {
    const another = { ...pairs[0]!, id: 'alternate', label: 'Desktop alternate' };
    const prepareSay = vi.fn(() => async () => {});
    const page = await open({ open: async () => ({ pairs: [pairs[0]!, another], observations: [] }), prepareSay, audiences: ['design'] },
        { initialBuilt: 3, initialBuiltView: entry === 'link' ? another.id : undefined });
    if (entry === 'picker') await page.press(another.label);
    await page.press('Draw on it');
    await act(async () => page.container.querySelector('.dce-builtink.on')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    const field = page.container.querySelector('textarea')!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, 'Use this state'); field.dispatchEvent(new Event('input', { bubbles: true })); });
    await page.press('Comment');
    expect.soft([...page.container.querySelectorAll('img[src^="blob:"]')].map((image) => image.getAttribute('src')).sort()).toEqual(['blob:3-alternate-built', 'blob:3-alternate-design']);
    expect(prepareSay).toHaveBeenCalledWith(3, expect.objectContaining({ viewId: 'alternate', text: 'Use this state', to: 'design' }));
});

it.each(['link', 'list', 'latest'])('announces a new Built and follows it only from the previous latest (%s)', async (entry) => {
    const onNotice = vi.fn();
    const page = await open({ open: async (number) => ({ pairs: number === 4 ? [pairs[0]!, { ...pairs[1]!, id: 'next-phone' }] : pairs, observations: [] }) },
        { initialBuilt: entry === 'link' ? 2 : 3, onNotice });
    if (entry === 'list') {
        await page.press('Built 3');
        await page.press('Built 2');
    }
    await page.press('Phone');
    await page.render({ ...page.controls, versions: [version(4), ...page.controls.versions], lastNumber: 4 });
    expect(onNotice).toHaveBeenCalledWith('Built 4 is here');
    expect(page.container.querySelector('section')?.getAttribute('aria-label')).toBe(entry === 'latest' ? 'Built 4' : 'Built 2');
    if (entry === 'latest') expect(page.picture.mock.calls.slice(-2).map((call) => call.slice(0, 3))).toEqual([[4, 'next-phone', 'design'], [4, 'next-phone', 'built']]);
});

it('holds the exact linked comparison when a newer Built is announced', async () => {
    const onNotice = vi.fn();
    const page = await open({}, { initialBuilt: 3, initialBuiltView: 'phone', onNotice });
    await page.render({ ...page.controls, versions: [version(4), ...page.controls.versions], lastNumber: 4 });
    expect(onNotice).toHaveBeenCalledWith('Built 4 is here');
    expect(page.container.querySelector('section[aria-label="Built 3"]')).not.toBeNull();
    expect(page.container.querySelector('img[src="blob:3-phone-built"]')).not.toBeNull();
});

it.each(['Repair', 'Try again', 'Build again'])('follows a new Built after pressing %s from an exact link', async (action) => {
    const versions = [version(3, action === 'Build again' ? 4 : 5), version(2)];
    const request = vi.fn(async () => {});
    const page = await open({
        versions, onRepair: request, onTryAgain: request, onBuild: request,
        ...(action === 'Try again' ? { missed: { title: 'The app didn’t start', reason: 'It stopped.' } } : {}),
    }, { initialBuilt: 3, initialBuiltView: 'desk' });
    await page.press(action);
    expect(request).toHaveBeenCalledOnce();
    await page.render({ ...page.controls, missed: undefined, versions: [version(4), ...versions], lastNumber: 4 });
    expect(page.container.querySelector('section[aria-label="Built 4"]')).not.toBeNull();
});

it('follows the newest again after opening another Built from an exact link', async () => {
    const page = await open({}, { initialBuilt: 2, initialBuiltView: 'phone' });
    await page.press('Built 2');
    await page.press('Built 3');
    await page.render({ ...page.controls, versions: [version(4), ...page.controls.versions], lastNumber: 4 });
    expect(page.container.querySelector('section[aria-label="Built 4"]')).not.toBeNull();
});

it('follows the added picture when its Built is announced before the save returns', async () => {
    let finish!: (number: number) => void;
    const onAddPicture = vi.fn<NonNullable<DesignBuiltControls['onAddPicture']>>(() => new Promise(resolve => { finish = resolve; }));
    const missed = { title: 'The app didn’t start', reason: 'It stopped.' };
    const page = await open({ missed, onAddPicture }, { initialBuilt: 3, initialBuiltView: 'phone' });
    await page.press('Add a picture');
    const input = page.container.querySelector<HTMLInputElement>('section input[type=file]')!;
    const file = new File(['picture'], 'page.png', { type: 'image/png' });
    Object.defineProperty(input, 'files', { value: [file] });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(onAddPicture).toHaveBeenCalledWith(file, { number: 3, viewId: 'phone' });
    await page.render({ ...page.controls, missed: undefined, versions: [{ ...version(4), added: true }, ...page.controls.versions], lastNumber: 4 });
    expect(page.container.querySelector('section[aria-label="Built 4"]')).not.toBeNull();
    await act(async () => finish(4));
});

it('keeps the open Built, selected observation and slider when switching between desktop and phone', async () => {
    const another = { ...price, id: 'button', text: 'The button is too tall' };
    const read = vi.fn<DesignBuiltControls['open']>()
        .mockResolvedValueOnce({ pairs, observations: [price, another] })
        .mockImplementation(() => new Promise(() => {}));
    const page = await open({ open: read }, { initialBuilt: 3 });
    await page.press(another.text);
    await page.press('Slider');
    const slider = () => page.container.querySelector('[role=slider]');
    const initialSplit = slider()?.getAttribute('aria-valuenow');
    await act(async () => slider()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })));
    const split = slider()!.getAttribute('aria-valuenow');
    expect(split).not.toEqual(initialSplit);
    for (const chrome of ['touch', 'studio'] as const) {
        await page.render(page.controls, chrome);
        expect(read).toHaveBeenCalledOnce();
        expect(page.button(another.text)?.getAttribute('aria-pressed')).toBe('true');
        expect(slider()?.getAttribute('aria-valuenow')).toBe(split);
        expect(page.picture).toHaveBeenCalledTimes(2);
    }
});

it('looks after a width change like a page that was opened at that width', async () => {
    const page = await open({}, { initialBuilt: 3, chrome: 'touch' });
    const sides = () => ['before', 'after'].filter((side) => page.container.querySelector(`[data-testid="design-built-${side}"]`));
    const flip = () => act(async () => page.container.querySelector<HTMLElement>('.dce-builtflip')!.click());
    // One at a time on a phone, both beside each other in a wide window.
    await flip();
    expect(sides()).toEqual(['before']);
    await page.render(page.controls, 'studio');
    expect(sides()).toEqual(['before', 'after']);
    await page.press('Slider');
    await page.press('Side by side');
    await page.render(page.controls, 'touch');
    expect(sides()).toEqual(['after']);
    // Another size picked in the wide window is no picked thing: the phone starts at its first one.
    await page.render(page.controls, 'studio');
    await page.press('Phone');
    await page.press('Desktop');
    expect(page.button(price.text)?.getAttribute('aria-pressed')).toBe('false');
    await page.render(page.controls, 'touch');
    expect(page.button(price.text)?.getAttribute('aria-pressed')).toBe('true');
    // All of it, once asked for, stays all of it.
    await page.press(price.text);
    for (const chrome of ['studio', 'touch'] as const) {
        await page.render(page.controls, chrome);
        expect(page.button(price.text)?.getAttribute('aria-pressed')).toBe('false');
    }
});

it('says where the plugin runs beside the design, not beside what was built', async () => {
    const page = await open({}, { pageMachine: { label: 'Studio Mac', open: () => {} } });
    expect(page.button('Plugin runs on Studio Mac')).toBeDefined();
    await page.press('Built 3');
    expect(page.button('Plugin runs on Studio Mac')).toBeUndefined();
    await page.press('Design');
    expect(page.button('Plugin runs on Studio Mac')).toBeDefined();
});

it('compares an agent’s picture as usual when nobody said where it was taken', async () => {
    const page = await open({ open: async () => ({ pairs: pairs.map((item) => ({ ...item, built: { ...item.built!, source: undefined } })), observations: [price] }), prepareSay: () => async () => {} }, { initialBuilt: 3 });
    expect(page.text()).toContain('Built 3');
    expect(page.text()).not.toContain('picture');
    expect(page.button('Draw on it')).toBeDefined();
});

it('keeps an answer on the thing it was given for, and takes it back', async () => {
    const onFine = vi.fn(async () => {});
    function use(state: DesignBuiltObservation['state']) { return { open: async () => ({ pairs, observations: [{ ...price, state }] }), onFine, onRepair: async () => {} }; }
    const left = await open(use('open'), { initialBuilt: 3 });
    await left.press('It’s fine so');
    expect(onFine).toHaveBeenLastCalledWith(3, 'price', true);
    const fine = await open(use('fine'), { initialBuilt: 3 });
    expect(fine.text()).toContain('As you wanted it');
    expect(fine.button('It’s fine so')).toBeUndefined();
    await fine.press('Look again');
    expect(onFine).toHaveBeenLastCalledWith(3, 'price', false);
});

it('takes an answer back after the design has changed, beside the version it was built from', async () => {
    const onFine = vi.fn(async () => {});
    const fine = { versions: [version(3, 4)], open: async () => ({ pairs, observations: [{ ...price, state: 'fine' as const }] }), onFine, onRepair: async () => {} };
    const page = await open(fine, { initialBuilt: 3 });
    expect(page.button('See today’s design')).toBeDefined();
    await page.press('See today’s design');
    await page.press('Look again');
    expect(onFine).toHaveBeenLastCalledWith(3, 'price', false);
    expect(page.button('See today’s design')).toBeDefined();
    expect((await open({ ...fine, onFine: undefined }, { initialBuilt: 3 })).button('Look again')).toBeUndefined();
});

it('says why an answer was not kept', async () => {
    const page = await open({ onFine: async () => { throw new Error('This Home is offline.'); } }, { initialBuilt: 3 });
    await page.press('It’s fine so');
    expect(page.container.querySelector('[role=alert]')?.textContent).toContain('This Home is offline.');
});

it('shows Repair is in progress immediately and permits another attempt after a refusal', async () => {
    let refuse!: (error: Error) => void;
    const onRepair = vi.fn(() => new Promise<void>((_resolve, reject) => { refuse = reject; }));
    const page = await open({ onRepair }, { initialBuilt: 3 });
    const button = page.button('Repair') as HTMLButtonElement;
    await page.press('Repair');
    expect(button.disabled).toBe(true);
    expect(button.querySelector('.dce-spin')).not.toBeNull();
    await page.press('Repair');
    expect(onRepair).toHaveBeenCalledOnce();
    await act(async () => refuse(new Error('The computer is offline.')));
    expect(page.container.querySelector('[role=alert]')?.textContent).toContain('The computer is offline.');
    expect(button.disabled).toBe(false);
    expect(button.querySelector('.dce-spin')).toBeNull();
});

it('offers nothing to decide to somebody who may only look', async () => {
    const page = await open({ onlyLook: true }, { initialBuilt: 3 });
    expect(page.text()).toContain('Only people who can edit this design decide.');
    expect((await open({}, { initialBuilt: 3 })).text()).not.toContain('Only people who can edit');
    for (const name of ['Repair', 'It’s fine so', 'Change the design', 'Draw on it']) expect(page.button(name)).toBeUndefined();
});

it('keeps what somebody who may only look can do under More, and no empty menu', async () => {
    const onDuplicate = vi.fn(async () => {});
    const page = await open({ onlyLook: true }, { initialBuilt: 3, onDuplicate });
    await page.press('More');
    await page.press('Copy to');
    expect(onDuplicate).toHaveBeenCalledOnce();
    expect((await open({ onlyLook: true }, { initialBuilt: 3 })).button('More')).toBeUndefined();
});

it.each(['More', 'Pricing: rename or link to a Project'])('shows the design with its versions when Version history is chosen under %s', async (menu) => {
    const history = { list: async () => ({ current: { headerVersion: 1, bodyVersion: 1 }, versions: [] }), read: vi.fn(), restore: vi.fn() };
    const place = { listProjects: async () => ({ projects: [], complete: true }), onRename: vi.fn(), onPlace: vi.fn() };
    const page = await open({}, { initialBuilt: 3, history, place });
    await page.press(menu);
    await page.press('Version history');
    expect(page.container.querySelector('[role=dialog][aria-label=History]')).not.toBeNull();
    expect(page.container.querySelector('section[aria-label="Built 3"]')).toBeNull();
    // A page of its own for what was built has no design canvas to show them beside.
    expect((await open({}, { initialBuilt: 3, history, elsewhere: { design: vi.fn() } })).button('More')).toBeUndefined();
});

it('keeps More in its place on a phone while its sheet is open, and closes the sheet with it', async () => {
    const page = await open({}, { chrome: 'touch', share: [{ id: 'link', label: 'Share', description: 'Get a link', icon: 'link', onSelect() {} }] });
    const corner = () => page.container.querySelector('.dce-ttop > button:last-child')?.getAttribute('aria-label');
    const sheet = () => page.container.querySelector('[role=dialog][aria-label="More"]');
    expect(corner()).toBe('More');
    await page.press('More');
    expect(sheet()).not.toBeNull();
    expect(corner()).toBe('More');
    await page.press('More');
    expect(sheet()).toBeNull();
});

it('says that a linked version was deleted instead of opening another one', async () => {
    const page = await open({ versions: [version(3)] }, { initialBuilt: 2 });
    expect(page.text()).toContain('Built 2 was deleted');
    expect(page.picture).not.toHaveBeenCalled();
    await page.press('Open Built 3');
    expect(page.text()).toContain('One thing is left');
});

it('asks before a version goes and deletes only then', async () => {
    const onDelete = vi.fn(async () => {});
    const page = await open({ onDelete }, { initialBuilt: 2 });
    await page.press('Built 2');
    await page.press('Delete Built 2…');
    expect(onDelete).not.toHaveBeenCalled();
    await page.press('Delete Built 2');
    expect(onDelete).toHaveBeenCalledExactlyOnceWith(2);
});

it('starts with Build this or an own picture when nothing was built', async () => {
    const onBuild = vi.fn(async () => {});
    const page = await open({ versions: [], lastNumber: 0, onBuild, onAddPicture: async () => 1, canAddCurrentPicture: true });
    await page.press('Built');
    expect(page.text()).toContain('Nothing built yet');
    expect(page.button('Add a picture')).toBeDefined();
    await page.press('Build this');
    expect(onBuild).toHaveBeenCalledOnce();
});

it('says which Built a first added picture became, and claims nothing about it', async () => {
    const onNotice = vi.fn();
    const page = await open({ versions: [], lastNumber: 0, canAddCurrentPicture: true, onAddPicture: async () => 1 }, { onNotice });
    await page.press('Built');
    await page.render({ ...page.controls, versions: [{ ...version(1), by: { name: 'Sam', you: true }, added: true }], lastNumber: 1, open: async () => ({ pairs: [pairs[1]!], observations: [] }) });
    expect(onNotice).toHaveBeenCalledExactlyOnceWith('Your picture is Built 1');
    expect(page.container.querySelector('section [role=heading]')?.textContent).toBe('Built 1');
});

it('offers no drawing on a person’s own picture, nor while the last look failed', async () => {
    const prepareSay = () => async () => {};
    const own: DesignBuiltPair = { ...pairs[0]!, built: { ...pairs[0]!.built!, source: { kind: 'added' } } };
    expect((await open({ prepareSay }, { initialBuilt: 3 })).button('Draw on it')).toBeDefined();
    expect((await open({ prepareSay, open: async () => ({ pairs: [own], observations: [] }) }, { initialBuilt: 3 })).button('Draw on it')).toBeUndefined();
    expect((await open({ prepareSay, missed: { title: 'The app didn’t start', reason: 'It stopped.' } }, { initialBuilt: 3 })).button('Draw on it')).toBeUndefined();
});

it('allows drawing and keeps Repair on a good view beside a failed one', async () => {
    const missed = { title: 'The app didn’t start', reason: 'It stopped.', appliesTo: (id: string) => id === 'phone' };
    const prepareSay = vi.fn(() => async () => {});
    const page = await open({ prepareSay, missed, onRepair: async () => {} }, { initialBuilt: 3 });
    expect(page.button('Repair')).toBeDefined();
    expect(page.button('Draw on it')).toBeDefined();
    await page.press('Phone');
    expect(page.button('Draw on it')).toBeUndefined();
});

it('keeps the place of a comment on the design', async () => {
    const page = await open({ open: async () => ({ pairs, observations: [], comments: [{ id: 'seen', viewId: 'desk', text: 'Say how much is in it', place: { x: 0.6, y: 0.4, width: 0.1, height: 0.05 }, mine: true, cleared: false }] }) }, { initialBuilt: 3 });
    const side = (name: string) => page.container.querySelector(`[data-testid="design-built-${name}"]`)!.querySelector('[aria-label="Comment: Say how much is in it"]');
    expect(side('before')).not.toBeNull();
    expect(side('after')).toBeNull();
});

it('starts each size on a phone at its first difference', async () => {
    const menu: DesignBuiltObservation = { id: 'menu', viewId: 'phone', text: 'The menu is on the left', place: { x: 0.05, y: 0.02, width: 0.1, height: 0.02 }, state: 'open' };
    const page = await open({ open: async () => ({ pairs, observations: [price, menu] }) }, { initialBuilt: 3, chrome: 'touch' });
    const looked = () => [...page.container.querySelectorAll('.chg[aria-pressed=true]')].map((item) => item.querySelector('b')?.textContent);
    expect(looked()).toEqual(['The price is $20']);
    await page.press('Phone');
    expect(looked()).toEqual(['The menu is on the left']);
    expect([...page.container.querySelectorAll('.dce-builtleft .num')].map((item) => item.textContent)).toEqual(['1', '2']);
});

it('keeps the number of a wide thing in the closer look on a phone', async () => {
    const header: DesignBuiltObservation = { id: 'header', viewId: 'desk', text: 'The header is too high', place: { x: 0.12, y: 0.1, width: 0.5, height: 0.22 }, state: 'open' };
    const page = await open({ open: async () => ({ pairs, observations: [header] }) }, { initialBuilt: 3, chrome: 'touch' });
    expect(page.button('See all of it')).toBeDefined();
    expect(page.button('1: The header is too high')).toBeDefined();
});

it('closes the list of versions on a phone at a press beside it, and opens the one chosen in it', async () => {
    const page = await open({}, { initialBuilt: 3, chrome: 'touch' });
    const list = () => page.container.querySelector('[role=dialog]');
    await page.press('Built 3');
    expect(list()?.textContent).toContain('What was built');
    await act(async () => page.container.querySelector<HTMLElement>('.dce-builtshut')!.click());
    expect(list()).toBeNull();
    await page.press('Built 3');
    await page.press('Built 2');
    expect(list()).toBeNull();
    expect(page.container.querySelector('section')?.getAttribute('aria-label')).toBe('Built 2');
});

it.each(['studio', 'touch'] as const)('fills names into the open Built list in %s without replacing rows', async chrome => {
    const onListOpen = vi.fn(async () => {});
    const newest = version(3);
    const { by, ...older } = version(2);
    const page = await open({ versions: [newest, older], onListOpen }, { initialBuilt: 3, ...(chrome === 'touch' ? { chrome } : {}) });
    expect(onListOpen).not.toHaveBeenCalled();
    await page.press('Built 3');
    expect(onListOpen).toHaveBeenCalledOnce();
    const rows = () => [...document.querySelectorAll('.dce-builtlist button')];
    const [first, second] = rows();
    expect(second?.textContent).not.toContain('Claude');
    await page.render({ ...page.controls, versions: [newest, { ...older, by }] }, chrome);
    expect(rows()[0]).toBe(first);
    expect(rows()[1]).toBe(second);
    expect(second?.textContent).toContain('Claude');
    expect(onListOpen).toHaveBeenCalledOnce();
});

it('says what an older version had, since when it is right, and offers no answers there', async () => {
    const page = await open({ open: async () => ({ pairs, observations: [{ ...price, rightSince: 3 }, { ...price, id: 'two', state: 'repairing' }] }), onRepair: async () => {}, onFine: async () => {} }, { initialBuilt: 2 });
    expect(page.text()).toContain('Two things were different');
    expect(page.text()).toContain('Right since Built 3');
    expect(page.text()).toContain('Being repaired in the newest, Built 3');
    expect(page.button('Repair')).toBeUndefined();
});

it('says repaired after a failed look only for the marks whose repair waits for a look', async () => {
    const missed = { title: 'The app didn’t start', reason: 'It stopped.' };
    const button: DesignBuiltObservation = { ...price, id: 'button', text: 'The button is too tall' };
    const heading = async (observations: DesignBuiltObservation[]) => {
        const page = await open({ missed, open: async () => ({ pairs, observations }), onRepair: async () => {} }, { initialBuilt: 3 });
        return { said: page.container.querySelector('[role=heading]')?.textContent, text: page.text(), repair: page.button('Repair') };
    };
    expect(await heading([price, button])).toMatchObject({ said: 'Two things are left', text: expect.not.stringContaining('not looked at yet'), repair: expect.anything() });
    expect(await heading([{ ...price, state: 'repaired' }, button])).toMatchObject({ said: 'One thing is left', text: expect.stringContaining('Repaired, not looked at yet'), repair: expect.anything() });
    expect(await heading([{ ...price, state: 'repaired' }])).toMatchObject({ said: 'One thing is repaired, not looked at yet', repair: undefined });
});

it('says that answers from other versions could not be read, and only then', async () => {
    const missing = 'Answers from other versions could not all be read. Something accepted or repaired may show as open.';
    expect((await open({ open: async () => ({ pairs, observations: [price], answersMissing: true }) }, { initialBuilt: 3 })).text()).toContain(missing);
    expect((await open({ open: async () => ({ pairs, observations: [], answersMissing: true }) }, { initialBuilt: 3 })).text()).not.toContain(missing);
    expect((await open({}, { initialBuilt: 3 })).text()).not.toContain(missing);
});

it('shows the whole picture on a phone once what was drawn on an older version is sent', async () => {
    const page = await open({ prepareSay: () => async () => {} }, { initialBuilt: 2, chrome: 'touch' });
    expect(page.button('See all of it')).toBeDefined();
    await page.press('Draw on it');
    await act(async () => page.container.querySelector<SVGSVGElement>('.dce-builtink.on')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    const field = page.container.querySelector('textarea')!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, 'Say how many'); field.dispatchEvent(new Event('input', { bubbles: true })); });
    await page.press('Repair');
    expect(page.container.querySelector('textarea')).toBeNull();
    expect(page.container.querySelector('.chg[aria-pressed=true]')).toBeNull();
    expect(page.button('See all of it')).toBeUndefined();
});

it.each(['older link', 'latest from the bar'])('keeps a drawing on its Built until sent (%s)', async (entry) => {
    const prepareSay = vi.fn(() => async () => {});
    const onNotice = vi.fn();
    const older = entry === 'older link';
    const page = await open({ prepareSay, partAt: () => 'Basket' }, { initialBuilt: older ? 2 : undefined, onNotice });
    if (!older) await page.press('Built 3');
    await page.press('Draw on it');
    const ink = page.container.querySelector<SVGSVGElement>('.dce-builtink.on')!;
    vi.spyOn(ink, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1440, 900));
    const pointer = (type: string, x: number, y: number) => act(async () => { ink.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y })); });
    await pointer('pointerdown', 720, 90);
    await pointer('pointermove', 864, 180);
    await pointer('pointerup', 864, 180);
    expect(page.container.querySelector('[role=dialog]')?.getAttribute('aria-label')).toBe('Basket');
    if (older) expect(page.text()).toContain('The repair goes into the newest, Built 3, and comes back as Built 4.');
    const newer = { ...page.controls, versions: [version(4), ...page.controls.versions], lastNumber: 4 };
    await page.render(newer);
    expect(page.container.querySelector('[role=dialog]')).not.toBeNull();
    expect(onNotice).not.toHaveBeenCalled();
    expect(page.container.querySelector('section')?.getAttribute('aria-label')).toBe(older ? 'Built 2' : 'Built 3');
    const field = page.container.querySelector('textarea')!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, ' Say how many\n'); field.dispatchEvent(new Event('input', { bubbles: true })); });
    await page.press('Repair');
    expect(prepareSay).toHaveBeenCalledWith(older ? 2 : 3, expect.objectContaining({ viewId: 'desk', drawing: [[[0.5, 0.1], [0.6, 0.2]]], text: ' Say how many\n', to: 'agent' }));
    expect(page.container.querySelector('section')?.getAttribute('aria-label')).toBe(older ? 'Built 2' : 'Built 4');
    expect(onNotice).toHaveBeenCalledWith('Built 4 is here');
});
