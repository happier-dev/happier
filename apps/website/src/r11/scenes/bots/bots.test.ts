// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest';
import bots from '../../data/bots.js';
import { renderEditorialHtml } from '../../editorialRenderer';

afterEach(() => { document.body.innerHTML = ''; });

it('has every chapter a jump link or a saved link points to', () => {
    document.body.innerHTML = renderEditorialHtml('bots', bots);
    const jumps = [...document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')].map((a) => a.getAttribute('href')!.slice(1));
    expect(jumps.length).toBeGreaterThan(10);
    // Other pages and the docs link to these.
    for (const id of [...jumps, 'spotlights', 'proactive', 'pr-watch', 'workers', 'workers-more', 'bots-wall', 'gets', 'everything-else']) expect(document.getElementById(id), id).not.toBeNull();
});

it('reads completely before a script runs', () => {
    document.body.innerHTML = renderEditorialHtml('bots', bots);
    for (const text of ['Send rc.2 to the 38 testers?', 'It finds the cause, pushes the fix and replies.', 'A year later', 'You said so, once.', 'Rye & Co. is closed on Mondays.', 'Only you see it.', 'Your GitHub key', 'every three days', 'Push the fix and reply on #212?', 'Finds pages that no longer match the code', 'prerelease-check', 'List what is out of date and propose the first group.', 'Text only, one session for the link']) expect(document.body.textContent).toContain(text);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});
