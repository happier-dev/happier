// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import browser from '../../data/browser.js';
import { renderEditorialHtml } from '../../editorialRenderer';

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });
const page = () => { document.body.innerHTML = renderEditorialHtml('browser', browser); };

it('has every chapter a jump link or a saved link points to', () => {
    page();
    const jumps = [...document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')].map((a) => a.getAttribute('href')!.slice(1));
    expect(jumps.length).toBeGreaterThan(10);
    for (const id of [...jumps, 'ecosystem', 'capabilities', 'how-it-works', 'spotlights', 'local-services', 'take-control', 'mark-up', 'your-chrome', 'power-tabs', 'everything-else', 'under-the-hood', 'faq']) expect(document.getElementById(id), id).not.toBeNull();
});

it('reads completely before a script runs', () => {
    page();
    for (const text of ['Press anything on the page', 'MacBook Pro', 'Galaxy Tab S4', 'Select all squares with', 'POST /api/checkout', 'We’re not looking.', 'A silent clip, with every click and key in it.', 'Send to Happier', 'Why was this one paid twice?']) expect(document.body.textContent).toContain(text);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

/** A scene in its settled state, as somebody who asked for less motion sees it. */
async function settled(scene: 'desk' | 'frog' | 'robot' | 'pin' | 'xray' | 'movie') {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, addListener: () => {} }));
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    vi.resetModules();
    const { html, mount } = await { desk: () => import('./desk.js'), frog: () => import('./frog.js'), robot: () => import('./robot.js'), pin: () => import('./pin.js'), xray: () => import('./xray.js'), movie: () => import('./movie.js') }[scene]() as { html: string; mount: (el: HTMLElement) => void };
    document.body.innerHTML = html;
    mount(document.body);
    return (name: string) => [...document.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || b.textContent!).includes(name))!;
}

it('puts exactly what you point at into the message', async () => {
    const button = await settled('frog'), message = () => document.querySelector('.ps__q')!.textContent!;
    expect(message()).toContain('#1042');
    button('The chart').click();
    expect(message()).toContain('Orders this week');
    expect(message()).not.toContain('#1042');
    button('Console errors').click();
    expect(message()).toContain('POST /receipts 500');
    button('This tab').click();
    expect(message()).toContain('with a picture');
});

it('changes the thing you pressed, and only that', async () => {
    const button = await settled('desk'), site = document.querySelector<HTMLElement>('.sh')!;
    button('The headline').click();
    button('In French').click();
    expect(document.querySelector('[data-el="head"]')!.textContent).toBe('Frais à sept heures.');
    expect(site.dataset.order || '').toBe('');
    expect(document.querySelector('.dz__feed')!.textContent).toContain('In French');
    button('The order button').click();
    button('Yes, please').click();
    expect(document.querySelector('[data-el="order"]')!.textContent).toBe('Yes, please');
    expect(document.querySelector('[data-el="head"]')!.textContent).toBe('Frais à sept heures.');
});

it('lets only somebody who knows a croissant pass, then gives the page back', async () => {
    const button = await settled('robot'), state = () => document.querySelector<HTMLElement>('.rb')!.dataset.s;
    for (const b of document.querySelectorAll<HTMLButtonElement>('.rb__g button[aria-pressed="true"]')) b.click();
    button('The moon').click();
    button('Verify').click();
    expect(document.querySelector('.rb__v span')!.textContent).toBe('Look again: the moon?');
    button('The moon').click();
    for (const b of [...document.querySelectorAll<HTMLButtonElement>('.rb__g button')].filter((x) => x.getAttribute('aria-label')!.includes('croissant'))) b.click();
    button('Verify').click();
    expect(state()).toBe('passed');
    button('Hand back').click();
    expect(state()).toBe('back');
    expect(document.querySelector('.cz b')!.textContent).toBe('Claude is browsing');
});

it('never shows what was typed', async () => {
    const button = await settled('pin'), screen = () => document.querySelector('.pn__d')!.textContent;
    button('Delete').click();
    button('7').click();
    expect(document.querySelector<HTMLElement>('.pn')!.dataset.s).toBe('away');
    expect(screen()).not.toContain('7');
    button('OK').click();
    expect(screen()).toContain('Signed in');
});

it('hands the broken request to the agent', async () => {
    const button = await settled('xray');
    button('Attach to chat').click();
    expect(document.querySelector('.xr__d p')!.textContent).toContain('Claude mends cart-summary.tsx');
});

it('puts the clip in the conversation when you stop', async () => {
    const button = await settled('movie');
    button('Stop').click();
    expect(document.querySelector('.mv__c p span')!.textContent).toContain('order-button.mp4');
    button('Play again').click();
    expect(button('Stop')).toBeTruthy();
});
