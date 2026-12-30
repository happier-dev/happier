// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import office from '../../data/office-files.js';
import { renderEditorialHtml } from '../../editorialRenderer';

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });
const page = () => { document.body.innerHTML = renderEditorialHtml('office-files', office); };

it('has every chapter a jump link points to, and every id once', () => {
    page();
    const jumps = [...document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')].map((a) => a.getAttribute('href')!.slice(1));
    for (const id of [...jumps, 'point-and-say', 'total-follows', 'rest-stays', 'versions', 'faq']) expect(document.getElementById(id), id).not.toBeNull();
    const ids = [...document.querySelectorAll('[id]')].map((n) => n.id);
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
});

it('reads completely before a script runs', () => {
    page();
    for (const text of ['Dear Priya,', 'Sam changed this file.', 'Quote_really_final.docx', 'Orders must be received by Friday.', 'Only the scratch, please.', '1 of 40 changed prices']) expect(document.body.textContent).toContain(text);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
    for (const b of document.querySelectorAll('.ed button')) expect(b.textContent!.trim() || b.getAttribute('aria-label'), b.outerHTML).toBeTruthy();
});

/** A scene in its settled state, as somebody who asked for less motion sees it. */
const SCENES = {
    'point-and-say': () => import('./conga.js'),
    'total-follows': () => import('./walruses.js'),
    'many-changes': () => import('./prices.js'),
    'rest-stays': () => import('./gallery.js'),
    'somebody-was-faster': () => import('./pool.js'),
    versions: () => import('./lineup.js'),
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
const button = (root: ParentNode, name: string) => [...root.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || b.textContent!).includes(name))!;
const says = (root: ParentNode) => root.querySelector('.of-say span')!.textContent!;

it('counts the total and the half again when a price changes', async () => {
    const section = await settled('total-follows');
    button(section, 'Change Bread').click();
    // Delivery is €19 from the start: 52 + 96 + 24 + 19.
    expect(says(section)).toBe('Bread is €52. The total is now €191. It was €187.');
    expect(section.querySelector('.wl__w--half .wl-v')!.textContent).toBe('€95.50');
});

it('takes a change back with Undo, and settles it with Keep', async () => {
    const section = await settled('point-and-say'), file = section.querySelector<HTMLElement>('[data-f="0"]')!;
    expect(file.dataset.s).toBe('done');
    button(file, 'Undo').click();
    expect(file.dataset.s).toBe('undone');
    button(section, 'Word').click();
    expect(file.hidden).toBe(true);
});

it('puts all forty prices back at once', async () => {
    const section = await settled('many-changes'), app = section.querySelector<HTMLElement>('.mc')!;
    button(section, 'Next change').click();
    expect(section.querySelector('.mc__k small')!.textContent).toBe('2 of 40 changed prices');
    button(section, 'Undo all').click();
    expect(app.dataset.s).toBe('undone');
    expect(section.querySelector('.mc__say')!.textContent).toBe('All 40 prices are as they were.');
});

it('repaints the whole wall only when somebody means well', async () => {
    const section = await settled('rest-stays'), changed = () => section.querySelectorAll('.gy__p[data-bad]').length;
    expect(changed()).toBe(0);
    button(section, 'Somebody who means well').click();
    expect(changed()).toBe(7);
    button(section, 'Only the place').click();
    expect(changed()).toBe(0);
});

it('lets you choose between two towels, and steps out with an earlier version', async () => {
    const pool = await settled('somebody-was-faster');
    button(pool, 'Save mine as a copy').click();
    expect(says(pool)).toContain('two files');
    const lineup = await settled('versions');
    button(lineup, 'Version 5').click();
    expect(says(lineup)).toContain('Tuesday, 14:20');
});
