// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest';
import softwareFactory from '../../data/software-factory.js';
import { renderEditorialHtml } from '../../editorialRenderer';

const open = () => { document.body.innerHTML = renderEditorialHtml('software-factory', softwareFactory); return document.body.textContent!.replace(/\s+/g, ' '); };
afterEach(() => { document.body.innerHTML = ''; });

it('keeps every place other pages and saved links point to', () => {
    open();
    for (const id of ['drivers', 'assigned', 'goal', 'night', 'queue', 'attempts', 'delegate', 'verify', 'pr-arrival', 'loop', 'fleet', 'more', 'faq']) expect(document.querySelectorAll(`#${id}`), id).toHaveLength(1);
});

it('reads completely before a script runs', () => {
    const said = open();
    for (const text of ['agent-ok', 'Work a labelled queue claims each one in order', 'stops at PR opened', '22 of 24 match', 'Never two agents on one Task', 'Batch price lookups', 'logged as skipped, never replayed', 'pr-2493.preview.acme.dev', 'Merge pull request', '12 came in today, 9 are done', 'The third waits until there is room']) expect(said).toContain(text);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

it('names every control, and shows the pressed one of the four bells', () => {
    open();
    const unnamed = [...document.querySelectorAll('button')].filter((b) => !(b.getAttribute('aria-label') || b.textContent)!.trim());
    expect(unnamed).toHaveLength(0);
    expect([...document.querySelectorAll('.fy-b button')].map((b) => b.getAttribute('aria-pressed'))).toEqual(['true', 'false', 'false', 'false']);
    expect(document.querySelectorAll('.fy-n button')).toHaveLength(12);
});
