// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest';
import page from '../../data/usage.js';
import { renderEditorialHtml } from '../../editorialRenderer';

const open = () => { document.body.innerHTML = renderEditorialHtml('usage', page); return document.body.textContent!.replace(/\s+/g, ' '); };
afterEach(() => { document.body.innerHTML = ''; });

it('keeps every place other pages and saved links point to', () => {
    open();
    for (const id of ['ecosystem', 'gets', 'pools', 'where-you-see-it', 'three-truths', 'prices', 'work-autopsy', 'outside-sources', 'compaction', 'more-views', 'everything-else', 'under-hood', 'faq']) expect(document.querySelectorAll(`#${id}`), id).toHaveLength(1);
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
