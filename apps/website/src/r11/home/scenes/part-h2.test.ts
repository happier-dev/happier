// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });

type Scene = { html: (words: { id: string; more: string }) => string; mount: (section: Element) => void };
// Every scene exports `html` as a function on Home and as a string on the feature pages, so the shared declaration can't name it.
const load = async (scene: Promise<unknown>) => (await scene) as Scene;
const SCENES = { limit: () => load(import('./limit.js')), issues: () => load(import('./issues.js')), questions: () => load(import('./questions.js')), five: () => load(import('./five.js')), store: () => load(import('./store.js')) };

/** A scene as somebody who asked for less motion sees it: every press goes straight to its result. */
async function settled(name: keyof typeof SCENES) {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {} }));
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    // The canvas is the drawing; the words beside it are what a scene says.
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(new Proxy({}, { get: () => () => {}, set: () => true }) as never);
    Object.defineProperty(document, 'fonts', { configurable: true, value: { ready: Promise.resolve() } });
    Image.prototype.decode = () => Promise.resolve();
    vi.resetModules();
    const { html, mount } = await SCENES[name]();
    document.body.innerHTML = `<section>${html({ id: name, more: '' })}</section>`;
    const section = document.querySelector('section')!;
    mount(section);
    await new Promise((done) => { setTimeout(done, 0); });
    const text = (selector: string) => [...section.querySelectorAll(selector)].map((n) => n.textContent);
    return { section, text, press: (label: string) => [...section.querySelectorAll('button')].find((b) => b.textContent === label || b.getAttribute('aria-label')?.startsWith(label))!.click() };
}

it('stops all twelve with one limit, and one press puts all of them on the other plan', async () => {
    const { text, press } = await settled('limit');
    expect(text('.tub__do b')).toEqual(['All twelve are at work']);
    press('Hit the limit');
    expect(text('.tub__do b')).toEqual(['All twelve stand still']);
    expect(text('.tub__p span')).toEqual(['Used up until 17:00', '78% left']);
    press('Use the Work plan');
    expect(text('.tub__do b')).toEqual(['All twelve are at work']);
});

it('closes every report of a problem when its one problem is fixed', async () => {
    const { section, text, press } = await settled('issues');
    expect(text('.lak__do b')).toEqual(['12 reports, 3 problems']);
    expect(section.querySelectorAll('.lak__r')).toHaveLength(12);
    press('Send an agent to each');
    expect(section.querySelectorAll('.lak__m[data-fixed]')).toHaveLength(3);
    expect(section.querySelectorAll('.lak__r[data-fixed]')).toHaveLength(12);
    expect(text('.lak__do b')).toEqual(['3 fixed, 12 reports closed']);
});

it('sends what you answered and leaves open what you skipped', async () => {
    const { section, text, press } = await settled('questions');
    const answer = (n: number) => section.querySelectorAll<HTMLButtonElement>('.plt__do button')[n]!.click();
    press('The lighter one');
    expect(text('.plt__do p')).toEqual(['1 of 5 answers sent']);
    [2, 2, 0, 0].forEach(answer);
    expect(text('.plt__do p')).toEqual(['3 answers sent, 2 still open']);
    expect(section.querySelectorAll('.plt__c[data-open]')).toHaveLength(2);
});

it('gives the other four exactly what the first one has', async () => {
    const { section, text, press } = await settled('five');
    press('Five more');
    expect(text('.five__do b')).toEqual(['1 of 5 is ready']);
    press('The same for the other four');
    expect(text('.five__do b')).toEqual(['5 of 5 are ready']);
    const wears = [...section.querySelectorAll('.five__k')].map((kid) => [...kid.querySelectorAll<SVGElement>('.five__w')].filter((x) => x.style.opacity === '1').map((x) => x.dataset.w));
    expect(new Set(wears.map(String)).size).toBe(1);
});

it('makes a copy of your own out of the one you take, and puts it beside theirs', async () => {
    const { section, text, press } = await settled('store');
    press('Take Night desk');
    expect(text('.sds__mine b')).toEqual(['Your Night desk']);
    expect(section.querySelector('.sds__free')!.hasAttribute('data-on')).toBe(false);
    press('Put yours on the shelf');
    expect(section.querySelector('.sds__free')!.hasAttribute('data-on')).toBe(true);
    expect(text('.sds__free .sds__t:not(.sds__room)')).toEqual(['Night deskBot by you']);
    expect(text('li button b')).toContain('Night desk');
});
