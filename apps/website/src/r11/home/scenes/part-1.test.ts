// @vitest-environment jsdom
// What a press does in goal, steer, terminal and notch. Nothing may move here (reduced motion), so every press shows its outcome at once.
import { beforeAll, beforeEach, expect, it, vi } from 'vitest';

type Scene = { html: (scene: { id: string; more: string }) => string; mount: (section: Element) => unknown };
const load = async (name: string): Promise<{ el: HTMLElement; ready: Promise<unknown> }> => {
    const modules = import.meta.glob<Scene>('./*.js'), scene = await modules[`./${name}.js`]!();
    document.body.innerHTML = `<div class="scenes"><section class="sc sc--${name}">${scene.html({ id: name, more: '' })}</section></div>`;
    const el = document.querySelector<HTMLElement>('.sc')!;
    return { el, ready: Promise.resolve(scene.mount(el)) };
};
const button = (el: Element, text: string) => [...el.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent ?? '').includes(text))!;
/** A canvas that takes every drawing call: jsdom has none. */
const paper = () => new Proxy({}, { get: (_, key) => (key === 'measureText' ? () => ({ width: 40 }) : () => paper()), set: () => true });

beforeAll(() => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduce'), addEventListener() {}, removeEventListener() {} }));
    vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} });
    Object.defineProperty(document, 'fonts', { value: { ready: Promise.resolve() } });
    HTMLImageElement.prototype.decode = () => Promise.resolve();
    HTMLCanvasElement.prototype.getContext = paper as never;
});
beforeEach(() => { document.body.innerHTML = ''; });

it('says it isn’t done once somebody has looked in the cupboard', async () => {
    const { el, ready } = await load('goal');
    expect(el.textContent).toContain('And in there?');
    await ready;
    button(el, 'Look in the cupboard').click();
    expect(el.textContent).toContain('Not yet.');
});

it('offers three ways to call after it, by keyboard, too', async () => {
    const { el, ready } = await load('steer');
    await ready;
    for (const [text, when] of [['…and milk!', 'Now'], ['Then the post!', 'Afterwards'], ['Stop!', 'Instead']]) { expect(button(el, text!).textContent).toContain(when); button(el, text!).click(); }
});

it('answers in the terminal what was sent from the phone', async () => {
    const { el } = await load('terminal');
    const said = () => [...el.querySelectorAll('.tl__s [data-at]')].filter((n) => !(n as HTMLElement).hidden).map((n) => n.textContent).join(' ');
    expect(el.querySelector('.tl__s')?.textContent).toContain('happier claude');
    expect(said()).toBe('');
    button(el, 'Send from the phone').click();
    expect(said()).toContain('and on my old phone?');
    expect(said()).toContain('There too.');
});

it('shuts the notch with the answer, and you miss nothing of the film', async () => {
    const { el, ready } = await load('notch');
    await ready;
    expect(el.querySelector('.nt__is')?.hasAttribute('data-open')).toBe(true);
    button(el, 'Not yet').click();
    expect(el.querySelector('.nt__ask')?.textContent).toContain('It will wait');
    expect(el.querySelector('.nt__is')?.hasAttribute('data-open')).toBe(false);
    expect(el.querySelector('.nt__sub')?.textContent).toBe('Hello, little one.');
});
