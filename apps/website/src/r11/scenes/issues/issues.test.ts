// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import issues from '../../data/issues.js';
import { renderEditorialHtml } from '../../editorialRenderer';

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });
const page = () => { document.body.innerHTML = renderEditorialHtml('issues', issues); };

it('has every chapter a jump link or a saved link points to', () => {
    page();
    const jumps = [...document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')].map((a) => a.getAttribute('href')!.slice(1));
    expect(jumps.length).toBeGreaterThan(10);
    for (const id of [...jumps, 'sources-wall', 'gets', 'handoff', 'explain-evidence', 'custom-actions', 'bulk', 'merge-readiness', 'pr-watch', 'error-to-fix', 'tasks', 'organise', 'shipped', 'source-writes', 'security-findings', 'more', 'under-hood', 'faq']) expect(document.getElementById(id), id).not.toBeNull();
});

it('reads completely before a script runs', () => {
    page();
    for (const text of ['Review requested', 'Investigate sends right away', 'Who it happened to stays with you.', 'Fix with a test first', '11 started, 1 is unclear.', 'Here it is: restoreCart', 'Push 1 commit and reply?', 'Blocked: 1 required check failed', 'Nothing is written until you press OK.', '12 issues, 3 agents, 1 answer.', 'Woof. All day. Woof.', 'Issue closed', '212 of 214 work']) expect(document.body.textContent).toContain(text);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

/** A scene in its settled state, as somebody who asked for less motion sees it. */
async function settled(scene: 'giraffe' | 'sieve') {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, addListener: () => {} }));
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    vi.resetModules();
    const { html, mount } = await { giraffe: () => import('./giraffe.js'), sieve: () => import('./sieve.js') }[scene]();
    document.body.innerHTML = html;
    mount(document.body);
    return (name: string) => [...document.querySelectorAll('button')].find((b) => b.textContent!.includes(name))!;
}
const says = () => document.querySelector('.is-say span')!.textContent;

it('shows the person only to you, and never adds them to the message', async () => {
    const button = await settled('sieve');
    expect(document.body.textContent).not.toContain('jonas@example.com');
    button('Show event user details').click();
    expect(document.querySelector('.sv__k')!.textContent).toContain('jonas@example.com');
    expect(document.querySelector('.sv__m')!.textContent).not.toContain('@');
    button('First seen').click();
    expect(document.body.textContent).not.toContain('@example.com');
});

it('changes Sentry only after your yes', async () => {
    const button = await settled('giraffe');
    button('Resolve').click();
    expect(says()).toContain('only after your yes');
    button('Cancel').click();
    expect(says()).toContain('Nothing changed in Sentry.');
    [...document.querySelectorAll<HTMLButtonElement>('[data-yes]')].at(-1)!.click();
    expect(says()).toContain('Resolved in Sentry.');
});
