// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });

type Scene = { html: (words: { id: string; more: string }) => string; mount: (section: Element) => void };
// Every scene exports `html` as a function on Home and as a string on the feature pages, so the shared declaration can't name it.
const load = async (scene: Promise<unknown>) => (await scene) as Scene;
const SCENES = { 'tell-me-when': () => load(import('./tell-me-when.js')), visitors: () => load(import('./visitors.js')), repeat: () => load(import('./repeat.js')) };

/** A scene in its settled state, as somebody who asked for less motion sees it. */
async function settled(name: 'tell-me-when' | 'visitors' | 'repeat') {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {} }));
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    vi.resetModules();
    const { html, mount } = await SCENES[name]();
    document.body.innerHTML = `<section>${html({ id: name, more: '' })}</section>`;
    const section = document.querySelector('section')!;
    mount(section);
    return { section, button: section.querySelector('button')! };
}

it('tells you that it has gone quiet, and then what it was', async () => {
    const { section, button } = await settled('tell-me-when');
    expect(section.textContent).toContain('It has gone quiet');
    button.click();
    expect(section.textContent).toContain('It was the teddy');
});

it('gives the better door to everybody, and takes it back for another test', async () => {
    const { section, button } = await settled('visitors');
    const signs = () => [...section.querySelectorAll('.hdo__d p')].map((p) => p.textContent);
    expect(signs()[0]).toMatch(/^A\d+ of \d+ came in$/);
    button.click();
    expect(signs()).toEqual(['Bfor everybody', 'Bfor everybody']);
    button.click();
    expect(signs()[0]).toMatch(/^A\d+ of/);
});

it('asks for the one who is missing, and takes the picture once he has come', async () => {
    const { section, button } = await settled('repeat');
    button.click();
    expect(section.textContent).toContain('Where is he?');
    expect(section.querySelector('li:last-child')!.hasAttribute('data-taken')).toBe(false);
    button.click();
    expect(section.textContent).toContain('3.1 m');
    expect(section.querySelector('li:last-child')!.hasAttribute('data-taken')).toBe(true);
});
