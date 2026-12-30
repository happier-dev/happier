// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import store from '../../data/store.js';
import { renderEditorialHtml } from '../../editorialRenderer';
import { STORE_KINDS } from '../../storeKinds';

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });
const page = () => { document.body.innerHTML = renderEditorialHtml('store', store); };

it('has every chapter a jump link points to, and every id once', () => {
    page();
    const jumps = [...document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')].map((a) => a.getAttribute('href')!.slice(1));
    for (const id of [...jumps, 'try', 'yours', 'better', 'give', 'with-whom', 'people', 'everything', 'company', 'faq']) expect(document.getElementById(id), id).not.toBeNull();
    const ids = [...document.querySelectorAll('[id]')].map((n) => n.id);
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
});

it('reads completely before a script runs', () => {
    page();
    for (const text of ['Not in the box', 'Your accounts', 'The original has a pocket.', 'What others get', 'Only you hear it.', 'You follow Ana.', 'Rye & Co. Store']) expect(document.body.textContent).toContain(text);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
    for (const b of document.querySelectorAll('.ed button')) expect(b.textContent!.trim() || b.getAttribute('aria-label'), b.outerHTML).toBeTruthy();
});

/** A scene in its settled state, as somebody who asked for less motion sees it. */
const SCENES = { yours: () => import('./toys.js'), better: () => import('./rabbit.js'), 'with-whom': () => import('./sing.js'), people: () => import('./scent.js'), everything: () => import('./mix.js'), company: () => import('./shop.js') };
async function settled(id: keyof typeof SCENES) {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, addListener: () => {} }));
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    vi.resetModules();
    const { mount } = await SCENES[id]();
    page();
    const section = document.getElementById(id)!;
    mount(section);
    return section;
}
const press = (root: ParentNode, name: string) => [...root.querySelectorAll('button')].find((b) => b.textContent!.includes(name))!.click();
const says = (root: ParentNode) => root.querySelector('.sg-say span')!.textContent!;

it('says what stays with its maker once your batteries are out', async () => {
    const section = await settled('yours');
    press(section, 'Take them out');
    expect(says(section)).toContain('nothing starts by itself');
    press(section, 'Put your batteries in');
    expect(says(section)).toContain('Your accounts');
});

it('replaces your copy only when you take the newer one', async () => {
    const section = await settled('better');
    press(section, 'Keep mine');
    expect(says(section)).toContain('Nothing changes until you choose');
    press(section, 'Take the newer one');
    expect(says(section)).toContain('because you said');
});

it('goes as far as the people you choose', async () => {
    const section = await settled('with-whom'), cars = () => [...section.querySelectorAll<SVGElement>('.sn-v')].filter((v) => v.style.display !== 'none').map((v) => v.dataset.v);
    expect(cars()).toEqual(['3']);
    press(section, 'Only me');
    expect(cars()).toEqual(['0']);
    expect(says(section)).toContain('Only you hear it');
});

it('follows and stops following', async () => {
    const section = await settled('people');
    press(section, 'Stop following Ana');
    expect(says(section)).toContain('You don’t.');
});

it('has a bin for every kind of the Store, and links to the one you pressed', async () => {
    const section = await settled('everything'), bins = [...section.querySelectorAll('[data-k]')].map((b) => b.getAttribute('data-k'));
    expect(STORE_KINDS.map((k) => k.id).filter((id) => !bins.includes(id))).toEqual(['botTemplate', 'promptBundle']);
    press(section, 'Empty the bag');
    press(section, 'Crews');
    press(section, 'Crews');
    expect(section.querySelector('.px__l')!.textContent).toBe('In your bag: 2 Crews');
    expect(section.querySelector('.px__a a')!.getAttribute('href')).toBe('/store#kind-crew');
});
