// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest';
import page from '../../data/app-testing.js';
import { renderEditorialHtml } from '../../editorialRenderer';

const open = () => { document.body.innerHTML = renderEditorialHtml('app-testing', page); return document.body.textContent!.replace(/\s+/g, ' '); };
afterEach(() => { document.body.innerHTML = ''; });

it('keeps every place other pages and saved links point to', () => {
    open();
    for (const id of ['how-it-works', 'spotlights', 'before-after', 'starting-state', 'repair', 'where', 'simulators', 'at-a-glance', 'overview', 'automation', 'more', 'faq']) expect(document.querySelectorAll(`#${id}`), id).toHaveLength(1);
});

it('reads completely before a script runs', () => {
    const said = open();
    for (const text of ['84 rows', 'Expected: still 42 rows', 'without a model', 'its own branch', 'caught in a local inbox', 'only a new run can turn the test green', 'Playwright', '.happier/workflows', 'as far as the phones know', 'send a push to the iPhone']) expect(said).toContain(text);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

it('names every control and starts each scene in one state', () => {
    open();
    const unnamed = [...document.querySelectorAll('button')].filter((b) => !(b.getAttribute('aria-label') || b.textContent)!.trim());
    expect(unnamed).toHaveLength(0);
    expect([...document.querySelectorAll('.at-c button')].map((b) => b.getAttribute('aria-pressed'))).toEqual(['false', 'false', 'false', 'true', 'false']);
    expect(document.querySelectorAll('.at-m li')).toHaveLength(5);
});
