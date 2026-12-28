// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest';
import extensibility from '../../data/extensibility.js';
import { renderEditorialHtml } from '../../editorialRenderer';

const open = () => { document.body.innerHTML = renderEditorialHtml('extensibility', extensibility); return document.body.textContent!.replace(/\s+/g, ' '); };
afterEach(() => { document.body.innerHTML = ''; });

it('keeps every place other pages and saved links point to', () => {
    open();
    for (const id of ['start', 'dev', 'types', 'tests', 'tools', 'events', 'surface-map', 'templates', 'look', 'spot-themes', 'spot-design', 'publish', 'catalog', 'faq']) expect(document.querySelectorAll(`#${id}`), id).toHaveLength(1);
});

it('reads completely before a script runs', () => {
    const said = open();
    for (const text of ['happier plugins create', 'happier plugins test .', 'New provider', 'A day · data, no runtime code', 'Signature checked', 'Release trains', 'Plugins are trusted code', 'connectedAccountDescriptors', "container: 'appPage'"]) expect(said).toContain(text);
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
