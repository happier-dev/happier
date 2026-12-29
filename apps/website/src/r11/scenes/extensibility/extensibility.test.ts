// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import extensibility from '../../data/extensibility.js';
import { renderEditorialHtml } from '../../editorialRenderer';

const open = () => { document.body.innerHTML = renderEditorialHtml('extensibility', extensibility); return document.body.textContent!.replace(/\s+/g, ' '); };
afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });

it('keeps every place other pages and saved links point to', () => {
    open();
    for (const id of ['start', 'dev', 'types', 'tests', 'tools', 'events', 'surface-map', 'templates', 'embed', 'look', 'spot-themes', 'spot-design', 'publish', 'catalog', 'faq']) expect(document.querySelectorAll(`#${id}`), id).toHaveLength(1);
});

it('reads completely before a script runs', () => {
    const said = open();
    for (const text of ['happier plugins create', 'happier plugins test .', 'New provider', 'A day · data, no runtime code', 'Signature checked', 'Release trains', 'Plugins are trusted code', 'connectedAccountDescriptors', "container: 'appPage'", 'Change the writing on order 1042?', 'happier.embed.createCredential']) expect(said).toContain(text);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

it('joins every choice to the panel it opens', () => {
    open();
    const tabs = [...document.querySelectorAll('[role="tab"]')];
    expect(tabs).toHaveLength(30);
    for (const tab of tabs) expect(document.getElementById(tab.getAttribute('aria-controls')!), tab.id).not.toBeNull();
});

it('names every control', () => {
    open();
    expect([...document.querySelectorAll('button')].filter((b) => !(b.getAttribute('aria-label') || b.textContent)!.trim())).toHaveLength(0);
});

it('puts the agent into the shop you press, with that shop’s chat', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, addListener: () => {} }));
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    vi.resetModules();
    const { mount } = await import('./counter.js');
    open();
    const section = document.querySelector<HTMLElement>('#embed')!, shown = () => [...section.querySelectorAll('.bl__t [data-s]:not([aria-hidden]), .bl__f > [data-s]:not([aria-hidden]) .aui-you')].map((n) => n.textContent);
    mount(section);
    expect(shown()[0]).toBe('Ask the bakery');
    [...section.querySelectorAll('button')].find((b) => b.textContent === 'A repair shop')!.click();
    expect(shown()).toEqual(['Workshop', 'Is my green bike ready? I can’t make it before seven.']);
});
