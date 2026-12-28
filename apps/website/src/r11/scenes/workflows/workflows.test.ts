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
    for (const id of [...jumps, 'one-run', 'automations-everywhere', 'action-checks', 'run-used', 'in-session', 'sentence', 'approvals', 'recipes', 'runs']) expect(document.getElementById(id), id).not.toBeNull();
});

it('reads completely before a script runs', () => {
    document.body.innerHTML = renderEditorialHtml('workflows', workflows);
    for (const text of ['and wait for my yes', 'A deploy fails', 'When this turn finishes', 'JSON.parse(steps.list.stdout)', 'Two updates are live, one waits in a Task.', 'a judge says done', '0 agent turns', 'All five passed. One pull request to read.', 'You started none of them.', 'The release notes are written. Publish them?', 'Two agents take opposing positions', 'Should the export keep emoji?']) expect(document.body.textContent).toContain(text);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
    expect(document.querySelectorAll('.tn h3')).toHaveLength(10);
});
