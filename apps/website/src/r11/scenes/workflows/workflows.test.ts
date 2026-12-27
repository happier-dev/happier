// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest';
import workflows from '../../data/workflows.js';
import { renderEditorialHtml } from '../../editorialRenderer';

afterEach(() => { document.body.innerHTML = ''; });

it('has every chapter a jump link or a saved link points to', () => {
    document.body.innerHTML = renderEditorialHtml('workflows', workflows);
    const jumps = [...document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')].map((a) => a.getAttribute('href')!.slice(1));
    expect(jumps.length).toBeGreaterThan(10);
    // Other pages link to these.
    for (const id of [...jumps, 'in-session', 'sentence', 'approvals', 'recipes', 'runs']) expect(document.getElementById(id), id).not.toBeNull();
});

it('reads completely before a script runs', () => {
    document.body.innerHTML = renderEditorialHtml('workflows', workflows);
    for (const text of ['and wait for my yes', 'All five passed. One pull request to read.', 'You started none of them.', 'The release notes are written. Publish them?', 'Two agents take opposing positions', 'Should the export keep emoji?']) expect(document.body.textContent).toContain(text);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
    expect(document.querySelectorAll('.tn h3')).toHaveLength(10);
});
