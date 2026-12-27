// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import reviews from '../../data/reviews.js';
import { renderEditorialHtml } from '../../editorialRenderer';

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });
const page = () => { document.body.innerHTML = renderEditorialHtml('reviews', reviews); };

it('has every chapter a jump link or a saved link points to', () => {
    page();
    const jumps = [...document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')].map((a) => a.getAttribute('href')!.slice(1));
    expect(jumps.length).toBeGreaterThan(10);
    // Other pages, the docs and older links use these.
    for (const id of [...jumps, 'loop', 'decide-fix', 'walkthrough-tour', 'rounds', 'fixes', 'incoming-pr', 'trust', 'faq']) expect(document.getElementById(id), id).not.toBeNull();
});

it('reads completely before a script runs', () => {
    page();
    for (const text of ['The card number ends up in the log', 'Three problems worth fixing.', 'What people notice', 'One is still there, and one is new.', 'Pressing Refund twice pays twice.', 'All 290 files read.']) expect(document.body.textContent).toContain(text);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

it('says who noticed what when a reviewer sits out', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, addListener: () => {} }));
    vi.resetModules();
    const read = await import('./read.js');
    document.body.innerHTML = read.html;
    read.mount(document.body);
    const press = (name: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === name)!.click();
    press('DeepSec');
    expect(document.querySelector('p span')!.textContent).toBe('Two found. One goes live, and nobody noticed.');
    expect(document.querySelectorAll('li')[1].textContent).toContain('Nobody noticed');
    press('DeepSec');
    expect(document.querySelector('p span')!.textContent).toBe('Three problems worth fixing. You choose what happens next.');
});
