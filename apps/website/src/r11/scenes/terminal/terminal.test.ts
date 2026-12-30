// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import terminal from '../../data/terminal.js';
import { renderEditorialHtml } from '../../editorialRenderer';

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });

it('has every chapter a jump link, another page or a saved link points to', () => {
    document.body.innerHTML = renderEditorialHtml('terminal', terminal);
    const jumps = [...document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')].map((a) => a.getAttribute('href')!.slice(1));
    // Mobile links to #phone-terminal and the site's search data to #local-control.
    for (const id of [...jumps, 'phone-terminal', 'ask-a-line', 'local-control', 'home-away', 'tabs-splits', 'agent-tui', 'three-ways', 'spotlights', 'workspace-tabs', 'e2ee-seat']) expect(document.getElementById(id), id).not.toBeNull();
});

it('reads completely before a script runs', () => {
    document.body.innerHTML = renderEditorialHtml('terminal', terminal);
    for (const text of ['build-box', 'http://localhost:5173/', 'restic backup ~', 'Bash(pnpm test cakes)', '⌃C', 'pnpm test --watch', 'ERROR card declined, order 4021', 'happier attach', 'my_secret_recipes', 'Your Home is away. This Session', 'listen EADDRINUSE :::3000']) expect(document.body.textContent).toContain(text);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
    // A picture without a script still has a name for every control in it.
    for (const b of document.querySelectorAll('.ed button')) expect(b.textContent!.trim() || b.getAttribute('aria-label'), b.outerHTML).toBeTruthy();
});

/** A scene in its settled state, as somebody who asked for less motion sees it. */
async function settled(load: () => Promise<{ mount: (section: Element) => unknown }>, id: string) {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, addListener: () => {} }));
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    vi.resetModules();
    const { mount } = await load();
    document.body.innerHTML = renderEditorialHtml('terminal', terminal);
    const section = document.getElementById(id)!;
    mount(section);
    return section;
}

it('keeps your slips until the Home is back, and says what has to wait', async () => {
    const section = await settled(() => import('./crepes.js'), 'home-away'), says = () => section.querySelector('.tm-say span')!.textContent, slips = () => [...section.querySelectorAll<SVGElement>('.tcr__o')].filter((o) => o.style.opacity === '1').length;
    expect(slips()).toBe(3);
    section.querySelector<HTMLElement>('.tcr__c')!.click();
    expect(says()).toContain('Only what needs the Home has to wait');
    section.querySelector<HTMLElement>('.tm-go')!.click();
    expect(says()).toContain('Your Home is back.');
    expect(slips()).toBe(0);
});

it('asks about the line you chose', async () => {
    const section = await settled(() => import('./tomb.js'), 'ask-a-line');
    section.querySelectorAll<HTMLElement>('.ttb__k button')[1]!.click();
    expect(section.querySelector('.ttb__me q')!.textContent).toBe('ENOSPC: write, errno -28');
    expect(section.querySelector('.ttb__it')!.textContent).toContain('The disk is full.');
});
