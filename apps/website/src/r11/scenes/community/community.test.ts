// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import community from '../../data/community.js';
import { renderEditorialHtml } from '../../editorialRenderer';

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });
const page = () => { document.body.innerHTML = renderEditorialHtml('community', community); };

it('has every chapter a link points to, every id once, and a name on every control', () => {
    page();
    // Other pages link to these.
    for (const id of ['first', 'what', 'with-whom', 'your-page', 'kind', 'help', 'meet', 'faq']) expect(document.getElementById(id), id).not.toBeNull();
    const ids = [...document.querySelectorAll('[id]')].map((n) => n.id);
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
    for (const b of document.querySelectorAll('.ed button')) expect(b.textContent!.trim() || b.getAttribute('aria-label'), b.outerHTML).toBeTruthy();
    expect(document.querySelector('.st-do input')!.closest('label')!.textContent).toContain('Your name');
});

/** A scene in its settled state, as somebody who asked for less motion sees it. */
const SCENES = {
    first: () => import('./dots.js'),
    what: () => import('./swap.js'),
    'with-whom': () => import('./pools.js'),
    'your-page': () => import('./street.js'),
    kind: () => import('./phone.js'),
    help: () => import('./van.js'),
};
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
const press = (root: ParentNode, name: string) => [...root.querySelectorAll('button')].find((b) => b.textContent === name)!.click();
const says = (root: ParentNode) => root.querySelector('.sg-say span')!.textContent!.replace(/\u00a0/g, ' ');
const shown = (root: ParentNode, selector: string) => [...root.querySelectorAll<SVGElement>(selector)].filter((n) => n.style.visibility !== 'hidden').length;

it('gives everybody a pool of their own only when it is for everybody, and keeps the duck in yours', async () => {
    const section = await settled('with-whom');
    press(section, 'Only me');
    expect([shown(section, '.pl-a'), shown(section, '.pl-o')]).toEqual([0, 0]);
    press(section, 'One person');
    expect([shown(section, '.pl-a'), shown(section, '.pl-o')]).toEqual([1, 0]);
    press(section, 'My team');
    expect([shown(section, '.pl-a'), shown(section, '.pl-o')]).toEqual([6, 0]);
    press(section, 'Everybody');
    expect([shown(section, '.pl-a'), shown(section, '.pl-o')]).toEqual([0, 6]);
    expect(section.querySelectorAll('.pl-duck')).toHaveLength(1);
    expect(section.querySelector('.pl-o .pl-duck')).toBeNull();
});

it('writes your name on every shirt as plain text', async () => {
    const section = await settled('your-page'), field = section.querySelector('input')!;
    field.value = '<b>Mo'; field.dispatchEvent(new Event('input'));
    const names = [...section.querySelectorAll('.st-nm')].map((n) => n.firstElementChild!.textContent);
    expect(new Set(names)).toEqual(new Set(['<b>Mo']));
    expect(says(section)).toContain('From <b>Mo.');
    field.value = '  '; field.dispatchEvent(new Event('input'));
    expect(says(section)).toContain('From You.');
});

it('shows what each kind is good for, and leaves your card in your hand', async () => {
    const section = await settled('what');
    press(section, 'Theme');
    expect(says(section)).toContain('Theme: “Rainy day”, by Sam.');
    expect([shown(section, '.sw-c'), shown(section, '.sw-f')]).toEqual([1, 1]);
});

it('says what each press does', async () => {
    const first = await settled('first');
    press(first, 'Give it a hat');
    expect(says(first)).toContain('With a cowboy hat.');
    const help = await settled('help');
    press(help, 'Push harder');
    expect(says(help)).toContain('The van stays where it is.');
    press(help, 'Say what you see');
    expect(says(help)).toContain('The handbrake’s on.');
    const kind = await settled('kind');
    press(kind, 'Where’s my hat?');
    expect([...kind.querySelectorAll('.lp-q[data-on]')].map((q) => q.textContent)).toContain('On your head. Suits you.');
});
