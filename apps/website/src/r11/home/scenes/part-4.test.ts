// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });

type Scene = { html: (words: { id: string; more: string }) => string; mount: (section: Element) => void };
// Every scene exports `html` as a function on Home and as a string on the feature pages, so the shared declaration can't name it.
const load = async (scene: Promise<unknown>) => (await scene) as Scene;
const SCENES = { 'tell-me-when': () => load(import('./tell-me-when.js')), visitors: () => load(import('./visitors.js')), repeat: () => load(import('./repeat.js')), slack: () => load(import('./slack.js')) };

/** A scene in its settled state, as somebody who asked for less motion sees it. */
async function settled(name: keyof typeof SCENES) {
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
    expect(section.textContent).toContain('It was the cushion');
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

it('asks once for the number that is missing, and then says the month as always', async () => {
    const { section, button } = await settled('repeat');
    const towns = () => [...section.querySelectorAll('.hwx__tv .hwx__t text')].map((n) => n.textContent), month = () => section.querySelector('.hwx__m b')!.textContent;
    expect([month(), towns().includes('?')]).toEqual(['August', false]);
    button.click();
    expect(month()).toBe('September');
    expect(towns().filter((n) => n === '?')).toHaveLength(1);
    expect(section.textContent).toContain('hasn’t rung');
    button.click();
    expect(towns()).not.toContain('?');
    // What was on last month is now one of the pictures beside it.
    expect(section.querySelector('li:last-child')!.textContent).toContain('August');
});

it('calls down the stairwell of the app you write in, and keeps the whole thread', async () => {
    const { section } = await settled('slack');
    expect([...section.querySelectorAll('.hst__b')].map((b) => b.textContent)).toEqual(['Maya@happier why did the nightly build fail?', 'HappierA test expected last year’s date. I fixed it on a branch and the build is green again. Merge it?', 'Maya/allow', 'HappierMerged. Tonight’s build will pass.']);
    section.querySelector<HTMLButtonElement>('[aria-label="Telegram"]')!.click();
    expect(section.querySelector('h2')!.textContent).toBe('Message an agentfrom Telegram.');
    expect(section.querySelector('.hst__sign')!.textContent).toBe('Build group');
});
