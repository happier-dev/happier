// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import page from '../../data/connect-your-assistant.js';
import { renderEditorialHtml } from '../../editorialRenderer';

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });
const show = () => { document.body.innerHTML = renderEditorialHtml('connect-your-assistant', page); };

it('keeps every chapter a saved link points to, once', () => {
    show();
    for (const id of ['ask', 'any', 'connect', 'access', 'keep-control', 'events', 'own-agents', 'two-directions', 'manage', 'connections', 'faq']) expect(document.getElementById(id), id).not.toBeNull();
    const ids = [...document.querySelectorAll('[id]')].map((n) => n.id);
    expect(new Set(ids).size).toBe(ids.length);
});

it('reads completely before a script runs', () => {
    show();
    for (const text of ['Keep the old CSV format?', 'unit_price', 'Connect Claude?', 'home.example.com/mcp', 'Turned off by you', 'Pull request #318 is ready', 'claude mcp login happier', 'Any MCP app']) expect(document.body.textContent).toContain(text);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

/** A scene in its settled state, as somebody who asked for less motion sees it. */
async function settled(name: 'trex' | 'ufo' | 'ski' | 'road', host: string) {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, addListener: () => {} }));
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    Object.defineProperty(document, 'fonts', { configurable: true, value: { ready: new Promise(() => {}) } });
    vi.resetModules();
    const { mount } = await { trex: () => import('./trex.js'), ufo: () => import('./ufo.js'), ski: () => import('./ski.js'), road: () => import('./road.js') }[name]();
    show();
    const section = document.querySelector<HTMLElement>(host)!;
    mount(section);
    return section;
}
const button = (root: ParentNode, name: string) => [...root.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || b.textContent!).includes(name))!;

it('gives the same hands to every assistant', async () => {
    const hero = await settled('trex', '[data-hero-stage]');
    button(hero, 'Cursor').click();
    expect(hero.querySelector('.crx')!.getAttribute('data-who')).toBe('cursor');
    expect(hero.querySelectorAll('.crx li')).toHaveLength(4);
});

it('lets nobody in before your yes', async () => {
    const section = await settled('ufo', '#any'), panes = () => section.querySelectorAll('.cuf__h > i[data-on]').length;
    button(section, 'Any MCP app').click();
    expect(section.textContent).toContain('Connect Any MCP app?');
    expect(panes()).toBe(1);
    button(section, 'Connect').click();
    expect(panes()).toBe(2);
});

it('opens a run you pick, and never the one you turned off', async () => {
    const section = await settled('ski', '#access'), sign = (name: string) => button(section, name).getAttribute('aria-pressed');
    expect(sign('Run a workflow')).toBe('false');
    button(section, 'Run a workflow').click();
    expect(sign('Run a workflow')).toBe('true');
    button(section, 'Full access').click();
    expect([sign('Stop a session'), sign('Delete a session')]).toEqual(['true', 'false']);
    button(section, 'Read only').click();
    expect(section.querySelectorAll('.csk__b[aria-pressed="true"]')).toHaveLength(0);
});

it('stops the asking when Happier tells it', async () => {
    const section = await settled('road', '#keep-control'), car = section.querySelector('.ccq')!;
    button(section, 'It keeps asking').click();
    expect(car.getAttribute('data-m')).toBe('ask');
    button(section, 'Happier tells it').click();
    expect(car.getAttribute('data-m')).toBe('tell');
    expect(section.querySelectorAll('.ccq__q[data-on]')).toHaveLength(0);
});
