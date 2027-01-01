// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import page from '../../data/app-testing.js';
import { renderEditorialHtml } from '../../editorialRenderer';

const open = () => { document.body.innerHTML = renderEditorialHtml('app-testing', page); return document.body.textContent!.replace(/\s+/g, ' '); };
afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });

it('keeps every place other pages and saved links point to', () => {
    open();
    for (const id of ['scenarios', 'carry-on', 'nobody-there', 'how-it-works', 'spotlights', 'before-after', 'starting-state', 'repair', 'where', 'simulators', 'at-a-glance', 'overview', 'automation', 'more', 'faq']) expect(document.querySelectorAll(`#${id}`), id).toHaveLength(1);
});

it('reads completely before a script runs', () => {
    const said = open();
    for (const text of ['84 rows', 'Expected: still 42 rows', 'without a model', 'its own branch', 'caught in a test inbox', 'only a new run can turn the test green', 'Playwright', '.happier/workflows', 'as far as the phones know', 'send a push to the iPhone']) expect(said).toContain(text);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

it('names every control and starts each scene in one state', () => {
    open();
    const unnamed = [...document.querySelectorAll('button')].filter((b) => !(b.getAttribute('aria-label') || b.textContent)!.trim());
    expect(unnamed).toHaveLength(0);
    expect([...document.querySelectorAll('.at-c button')].map((b) => b.getAttribute('aria-pressed'))).toEqual(['false', 'false', 'false', 'true', 'false']);
    expect(document.querySelectorAll('.at-m li')).toHaveLength(5);
});

it('keeps what a visitor does in the small app as steps, and runs the same steps again', () => {
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {} }));
    open();
    const section = document.getElementById('scenarios')!, find = <T extends Element>(q: string) => section.querySelector<T>(q)!, steps = () => [...section.querySelectorAll('.at-r ol li')].map((l) => `${l.querySelector('b')!.textContent}: ${l.querySelector('span')!.textContent}`);
    expect(steps()).toHaveLength(5);
    page.sections.find((s: { id: string }) => s.id === 'scenarios').mount(section);
    find<HTMLButtonElement>('[data-f="big"]').click();
    find<HTMLButtonElement>('[data-m]').click();
    find<HTMLButtonElement>('[data-n]').click();
    const field = find<HTMLInputElement>('.at-r__top input');
    field.value = 'Pizza & <wine>';
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    find<HTMLButtonElement>('[data-f="food"]').click();
    expect(steps()).toEqual(['Open “Big dining”: 6 transactions', 'Choose Rename: The name turns into a field', 'Type “Pizza & <wine>”: The field says “Pizza & <wine>”', 'Confirm the new name: Still 6 transactions', 'Open “Groceries over $50”: 14 transactions']);
    find<HTMLButtonElement>('.at-r__go').click();
    expect(find('.at-r__is').textContent).toBe('Running without AI: 0 of 5');
    expect(steps()).toHaveLength(5);
});
