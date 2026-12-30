// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import home from '../../data/your-home.js';
import { renderEditorialHtml } from '../../editorialRenderer';

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });
const page = () => { document.body.innerHTML = renderEditorialHtml('your-home', home); };

it('has every chapter a jump link points to, and every id once', () => {
    page();
    const jumps = [...document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')].map((a) => a.getAttribute('href')!.slice(1));
    for (const id of [...jumps, 'arrange', 'cards', 'ask', 'look', 'phone', 'reset', 'sizes', 'faq']) expect(document.getElementById(id), id).not.toBeNull();
    const ids = [...document.querySelectorAll('[id]')].map((n) => n.id);
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
});

it('reads completely before a script runs', () => {
    page();
    for (const text of ['KEVIN?', 'Customizing Home', 'What would you like to see first?', 'croissants left', 'Snowy alps', 'Reset Home', 'Half, or a third when three stand together']) expect(document.body.textContent).toContain(text);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
    for (const b of document.querySelectorAll('.ed button')) expect(b.textContent!.trim() || b.getAttribute('aria-label'), b.outerHTML).toBeTruthy();
});

/** A scene in its settled state, as somebody who asked for less motion sees it. */
const SCENES = { arrange: () => import('./arrange.js'), cards: () => import('./tray.js'), ask: () => import('./balloon.js'), phone: () => import('./band.js') };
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
const button = (root: ParentNode, name: string) => [...root.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || b.textContent!).includes(name))!;
const says = (root: ParentNode) => root.querySelector('.sg-say span')!.textContent!;

it('moves a card with the arrow keys and fills the rows again', async () => {
    const section = await settled('arrange'), cards = () => [...section.querySelectorAll<HTMLElement>('.ar__g > li')], order = () => cards().map((c) => c.dataset.id);
    expect(cards().map((c) => c.style.getPropertyValue('--w'))).toEqual(['3', '3', '2', '2', '2', '6']);
    button(section, 'Move Limits').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(order()).toEqual(['prs', 'limits', 'checks', 'number', 'services', 'today']);
    button(section, 'Wide').click();
    expect(cards()[1].dataset.size).toBe('wide');
    // Limits takes a row of its own, so the card before it fills the whole row, too.
    expect(cards().map((c) => c.style.getPropertyValue('--w'))).toEqual(['6', '6', '2', '2', '2', '6']);
});

it('serves what is ticked', async () => {
    const section = await settled('cards'), box = button(section, 'PRs');
    box.click();
    expect(box.getAttribute('aria-checked')).toBe('true');
    expect(says(section)).toContain('PRs & Issues');
    expect(section.querySelectorAll('.tr__c > li:not([data-off])')).toHaveLength(4);
});

it('makes the card you ask for', async () => {
    const section = await settled('ask');
    button(section, 'The rain').click();
    expect(section.querySelector('.bn-n')!.textContent).toBe('18:00');
    expect(says(section)).toContain('rains on the terrace');
});

it('keeps the order in the lane', async () => {
    const section = await settled('phone');
    button(section, 'On your computer').click();
    expect(says(section)).toContain('side by side');
    expect([...section.querySelectorAll('.bd-l li')].map((x) => x.textContent)).toEqual(['Limits', 'PRs & Issues', 'Checks', 'Croissants', 'Local services', 'Today']);
});
