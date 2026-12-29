// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import page from '../../data/usage.js';
import { renderEditorialHtml } from '../../editorialRenderer';

// Reduced motion: every press shows its result at once. The scenes read it when they load.
vi.hoisted(() => { Object.assign(globalThis, { matchMedia: () => ({ matches: true, addEventListener() {} }) }); });

const open = () => { document.body.innerHTML = renderEditorialHtml('usage', page); return document.body.textContent!.replace(/\s+/g, ' '); };
afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });

it('keeps every place other pages and saved links point to', () => {
    open();
    for (const id of ['ecosystem', 'gets', 'pools', 'where-you-see-it', 'three-truths', 'prices', 'work-autopsy', 'outside-sources', 'compaction', 'more-views', 'expiring', 'flow', 'month-card', 'everything-else', 'under-hood', 'faq']) expect(document.querySelectorAll(`#${id}`), id).toHaveLength(1);
});

it('reads completely before a script runs', () => {
    const said = open();
    for (const text of ['at 15% left', 'without ever buying credits automatically', 'never load balancing', '#2471', '$38', 'Nobody has looked into the bag', '180K tokens', 'Undo means undo', 'midnight UTC', 'never sent']) expect(said).toContain(text);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

it('names every control and starts each scene in one state', () => {
    open();
    const unnamed = [...document.querySelectorAll('button')].filter((b) => !(b.getAttribute('aria-label') || b.textContent)!.trim());
    expect(unnamed).toHaveLength(0);
    expect([...document.querySelectorAll('.us-h .us-keys button[aria-pressed="true"]')].map((b) => b.textContent)).toEqual(['Claude pool', 'Expiring first']);
});

it('adds the leaks up to what the Coach’s screenshot says', () => {
    open();
    const costs = [...document.querySelectorAll('.us-l__n span')].map((s) => Number(s.textContent!.match(/\d+/)![0]));
    expect(`$${costs.reduce((a, b) => a + b, 0)}`).toBe(document.querySelector('.us-l__t b')!.textContent);
});

const mount = (id: string) => {
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    open();
    const section = document.getElementById(id)!;
    page.sections.find((s: { id: string }) => s.id === id).mount(section);
    return section;
};

it('sends every one of the hundred lights from an agent through a project to one end', () => {
    open();
    const count = (k: number) => [...document.querySelectorAll(`#flow [data-k="${k}"] span`)].reduce((n, s) => n + Number(s.textContent), 0);
    expect([count(0), count(1), count(2)]).toEqual([100, 100, 100]);
});

it('uses up the week when agents get to work, and loses it when nobody does', () => {
    const section = mount('expiring'), said = () => section.querySelector('.mp-say [aria-live]')!.textContent;
    const press = (name: string) => [...section.querySelectorAll('button')].find((b) => b.textContent === name)!.click();
    press('Put agents on it');
    expect(said()).toContain('done');
    press('Leave it');
    expect(said()).toContain('38% is gone');
});

it('shows the month in the seven styles the App has', () => {
    const section = mount('month-card');
    expect([...section.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Daybreak', 'Sigil', 'Editorial', 'Glass', 'Holo', 'Skyline', 'Terminal']);
    expect(section.querySelectorAll('article')).toHaveLength(7);
});
