// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import built from '../../data/built-as-designed.js';
import { renderEditorialHtml } from '../../editorialRenderer';

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });
const page = () => { document.body.innerHTML = renderEditorialHtml('built-as-designed', built); };

it('has every chapter a jump link points to, and every id once', () => {
    page();
    const jumps = [...document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')].map((a) => a.getAttribute('href')!.slice(1));
    for (const id of [...jumps, 'compare', 'where-it-runs', 'every-size', 'not-seen', 'what-does-not-count', 'three-rounds', 'versions', 'faq']) expect(document.getElementById(id), id).not.toBeNull();
    const ids = [...document.querySelectorAll('[id]')].map((n) => n.id);
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
});

it('reads completely before a script runs, with a name on every button', () => {
    page();
    expect(document.querySelectorAll('h1')).toHaveLength(1);
    for (const text of ['Your shop has a fourth bread', 'Not seen', 'One corner is left', 'What you’d see', 'Can it look at my real iPhone?']) expect(document.body.textContent).toContain(text);
    for (const b of document.querySelectorAll('.ed button:not([aria-hidden])')) expect(b.textContent!.trim() || b.getAttribute('aria-label'), b.outerHTML).toBeTruthy();
});

/** A scene in its settled state, as somebody who asked for less motion sees it. */
const SCENES = {
    TOP: () => import('./unveil.js'),
    compare: () => import('./compare.js'),
    'where-it-runs': () => import('./safari.js'),
    'every-size': () => import('./bears.js'),
    'not-seen': () => import('./dusk.js'),
    'what-does-not-count': () => import('./frames.js'),
    'three-rounds': () => import('./tent.js'),
    versions: () => import('./room.js'),
};
async function settled(id: keyof typeof SCENES) {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, addListener: () => {} }));
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    vi.resetModules();
    const { mount } = await SCENES[id]();
    page();
    const section = id === 'TOP' ? document.querySelector('.ed-hero')! : document.getElementById(id)!;
    mount(section);
    return section;
}
const button = (root: ParentNode, name: string) => [...root.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || b.textContent!).includes(name))!;
const says = (root: ParentNode) => root.querySelector('.bd-say span')!.textContent!;

it.each([['repair', 'Repair', 'Looks like the design', 'off the page'], ['fine', 'It’s fine so', 'As you wanted it', 'won’t come up again'], ['change', 'Change the design', 'Looks like the design', 'in the design, too']])('answers what is left with "%s"', async (state, label, title, result) => {
    const section = await settled('compare'), app = section.querySelector<HTMLElement>('.bdc')!;
    expect(app.dataset.s).toBe('left');
    button(section, label).click();
    expect(app.dataset.s).toBe(state);
    expect(section.querySelector('.bdc-b b')!.textContent).toBe(title);
    expect(section.querySelector('.bdc-e')!.textContent).toContain(result);
});

it('opens the earlier version, and moves the divider from the keyboard', async () => {
    const section = await settled('compare'), range = section.querySelector('input')!;
    button(section, 'Built 1').click();
    expect(section.querySelector('.bdc-b b')!.textContent).toBe('Three things were different');
    range.value = '20'; range.dispatchEvent(new Event('input'));
    expect(section.querySelector<HTMLElement>('.bdc-p')!.style.getPropertyValue('--x')).toBe('20.00%');
});

it('calls somebody only for the horse in the drawing', async () => {
    const hero = await settled('TOP');
    expect(hero.querySelector('.uv')!.hasAttribute('data-full')).toBe(true);
    button(hero, 'Built 1').click();
    expect(hero.querySelector('.uv')!.hasAttribute('data-full')).toBe(false);
    expect(says(hero)).toContain('Five legs');
});

it('says "Not seen" until the blind is up', async () => {
    const section = await settled('not-seen'), tag = () => section.querySelector('[data-t="4"]')!.textContent;
    expect(tag()).toBe('Cooker off');
    button(section, 'Once more').click();
    expect(tag()).toBe('Not seen');
    expect(says(section)).toContain('The blind is down');
    button(section, 'Pull the blind up').click();
    expect(tag()).toBe('Cooker off');
});

it('gives every place, size, picture and age its own answer', async () => {
    const said: string[] = [];
    for (const [id, names] of [['where-it-runs', ['Website', 'iPhone app', 'Android app', 'Desktop app', 'A real phone']], ['every-size', ['Desktop', 'Tablet', 'Mobile']], ['what-does-not-count', ['The picture it comes with', 'Yours']], ['three-rounds', ['Another round', 'It’s fine so']], ['versions', ['At five', 'At fifteen', 'At nine']]] as const) {
        const section = await settled(id);
        for (const name of names) { button(section, name).click(); said.push(says(section)); }
    }
    expect(new Set(said).size).toBe(said.length);
});
