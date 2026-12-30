// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest';
import page from '../../data/providers.js';
import { renderEditorialHtml } from '../../editorialRenderer';

const open = () => { document.body.innerHTML = renderEditorialHtml('providers', page); return document.body.textContent!.replace(/\s+/g, ' '); };
afterEach(() => { document.body.innerHTML = ''; });

it('keeps every place other pages and saved links point to', () => {
    open();
    for (const id of ['provider-wall', 'gets', 'runs-through', 'spotlights', 'managed-gateway', 'local-models', 'account-pools', 'provider-tabs', 'everything-else', 'under-hood', 'faq']) expect(document.querySelectorAll(`#${id}`), id).toHaveLength(1);
});

it('reads completely before a script runs', () => {
    const said = open();
    for (const text of ['Runs through', '5h 62% left', '$41.80 credits left', 'Never bills your own login', 'never your sign-in tokens', 'leaves out embedding-only models', '15% quota left', 'request logging and caching switched off']) expect(said).toContain(text);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

it('names every control and starts each scene in one state', () => {
    open();
    const unnamed = [...document.querySelectorAll('button')].filter((b) => !(b.getAttribute('aria-label') || b.textContent)!.trim());
    expect(unnamed).toHaveLength(0);
    expect([...document.querySelectorAll('.mp-b button')].map((b) => b.getAttribute('aria-pressed'))).toEqual(['true', 'false', 'false']);
    expect(document.querySelectorAll('.mp-b article[data-on]')).toHaveLength(1);
    expect(document.querySelectorAll('.mp-k button[aria-pressed="true"]')).toHaveLength(1);
});
