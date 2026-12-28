// @vitest-environment jsdom
import { expect, it } from 'vitest';
import terminal from '../../data/terminal.js';
import { renderEditorialHtml } from '../../editorialRenderer';

it('has every chapter a jump link, another page or a saved link points to', () => {
    document.body.innerHTML = renderEditorialHtml('terminal', terminal);
    const jumps = [...document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')].map((a) => a.getAttribute('href')!.slice(1));
    // Mobile links to #phone-terminal and the site's search data to #local-control.
    for (const id of [...jumps, 'phone-terminal', 'local-control', 'tabs-splits', 'agent-tui', 'three-ways', 'spotlights', 'workspace-tabs', 'e2ee-seat']) expect(document.getElementById(id), id).not.toBeNull();
});

it('reads completely before a script runs', () => {
    document.body.innerHTML = renderEditorialHtml('terminal', terminal);
    for (const text of ['build-box', 'http://localhost:5173/', 'restic backup ~', 'Bash(pnpm test cakes)', '⌃C', 'pnpm test --watch', 'ERROR card declined, order 4021', 'happier attach', 'my_secret_recipes']) expect(document.body.textContent).toContain(text);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
    // A picture without a script still has a name for every control in it.
    for (const b of document.querySelectorAll('.ed button')) expect(b.textContent!.trim() || b.getAttribute('aria-label'), b.outerHTML).toBeTruthy();
});
