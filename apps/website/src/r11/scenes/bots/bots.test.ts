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
    for (const id of [...jumps, 'make', 'knows', 'ask-happier', 'spotlights', 'proactive', 'pr-watch', 'workers', 'workers-more', 'bots-wall', 'gets', 'everything-else']) expect(document.getElementById(id), id).not.toBeNull();
});

it('reads completely before a script runs', () => {
    document.body.innerHTML = renderEditorialHtml('bots', bots);
    for (const text of ['Not on Mondays, sorry! From Tuesday at seven the ovens are on again.', 'Keep an eye on my shop', 'I need you here', 'Let delivery go out', 'Shall I set it up?', 'What changed?', 'Send rc.2 to the 38 testers?', 'It finds the cause, pushes the fix and replies.', 'A year later', 'You said so, once.', 'Rye & Co. is closed on Mondays.', 'Only you see it.', 'Your GitHub key', 'every three days', 'Push the fix and reply on #212?', 'Finds pages that no longer match the code', 'prerelease-check', 'List what is out of date and propose the first group.', 'Text only, one session for the link']) expect(document.body.textContent).toContain(text);
    // What a scene shows by itself later has to be there from the start: the answer with its Keep button, and the waiter's offer.
    for (const shown of ['.iv[data-ready]', '.iv__q[data-on]', '.iv__r[data-on]', '.mu__b[data-on]']) expect(document.querySelector(shown), shown).not.toBeNull();
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});
