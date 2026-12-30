// @vitest-environment jsdom
import { HAPPIER_CLOUD_PLANS_CATALOG_V1 as catalog } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';
import { afterEach, expect, it, vi } from 'vitest';
import voiceControl from '../../data/voice-control.js';
import { renderEditorialHtml } from '../../editorialRenderer';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); document.body.innerHTML = ''; });
const page = () => { document.body.innerHTML = renderEditorialHtml('voice-control', voiceControl); };

it('has every place a saved link points to', () => {
    page();
    // Other pages, the docs and older links use these.
    for (const id of ['show-me', 'marks', 'anywhere', 'in-happier', 'takes-you-there', 'changes-it', 'in-charge', 'away', 'phone', 'watch', 'your-model', 'and-then', 'faq']) expect(document.getElementById(id), id).not.toBeNull();
    const ids = [...document.querySelectorAll('[id]')].map((n) => n.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

it('names the other product once, in its dated question', () => {
    page();
    expect(document.body.textContent!.match(/Skydive/g)).toHaveLength(2);
    expect([...document.querySelectorAll('*')].filter((n) => !n.children.length && /Skydive/.test(n.textContent!)).every((n) => n.closest('#faq'))).toBe(true);
});

/** A scene in its settled state, as somebody who asked for less motion sees it. */
async function settled(name: 'karaoke' | 'lesson' | 'word' | 'mail') {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, addListener: () => {} }));
    vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
    vi.stubGlobal('ResizeObserver', class { observe() {} });
    Object.defineProperty(document, 'fonts', { configurable: true, value: { ready: new Promise(() => {}) } });
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    vi.resetModules();
    const { mount } = await { karaoke: () => import('./karaoke.js'), lesson: () => import('./lesson.js'), word: () => import('./word.js'), mail: () => import('./mail.js') }[name]();
    page();
    const root = name === 'mail' ? document.querySelector<HTMLElement>('[data-hero-stage]')! : document.getElementById({ karaoke: 'show-me', lesson: 'in-charge', word: 'in-happier' }[name])!;
    mount(root);
    return root;
}
const press = (root: ParentNode, selector: string) => root.querySelector<HTMLElement>(selector)!.click();

it('goes on to the next step only when you press the right button', async () => {
    const root = await settled('karaoke'), step = () => root.querySelector<HTMLElement>('.vka')!.dataset.step;
    press(root, '[data-do="2"]');
    expect(step()).toBe('0');
    for (const i of [0, 1, 2, 3]) press(root, `[data-do="${i}"]`);
    expect(step()).toBe('4');
    press(root, '[data-again]');
    press(root, '[data-auto]');
    expect(step()).toBe('4');
});

it('opens the barrier only after your yes', async () => {
    const root = await settled('lesson'), car = root.querySelector<HTMLElement>('.vle')!;
    expect(car.dataset.s).toBe('gate');
    expect(car.hasAttribute('data-open')).toBe(false);
    press(root, '[data-yes]');
    expect(car.dataset.s).toBe('sent');
    expect(root.querySelector('.vle__n span')!.textContent).toContain('It waited for your yes.');
});

it('takes the last word back first, and stops at the largest size', async () => {
    const root = await settled('word'), poster = root.querySelector<HTMLElement>('.vwo__p')!, words = [...root.querySelectorAll<HTMLElement>('.v-keys button')];
    for (let i = 0; i < 5; i++) words[0]!.click();
    expect(poster.dataset.big).toBe('3');
    press(root, '.vwo__s button');
    expect(poster.dataset.big).toBe('2');
});

it('draws the boomerang into the scene, not into the mark of Happier Voice', async () => {
    const drawn: HTMLCanvasElement[] = [];
    vi.stubGlobal('__HAPPIER_PUBLIC_PLANS__', { ...catalog.config, baseLimits: catalog.free.limits, voiceFeatures: { voice: { happierVoice: { enabled: true } } } });
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, addListener: () => {} }));
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    Object.defineProperty(document, 'fonts', { configurable: true, value: { ready: new Promise(() => {}) } });
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) { drawn.push(this); return null; });
    vi.resetModules();
    const { default: hosted } = await import('../../data/voice-control.js');
    document.body.innerHTML = renderEditorialHtml('voice-control', hosted);
    const root = document.getElementById('your-model')!;
    hosted.sections.find((s: { id: string }) => s.id === 'your-model').mount(root);
    expect(root.querySelectorAll('.v-keys button')).toHaveLength(4);
    expect(drawn).toContain(root.querySelector('.vbo > canvas'));
});

it('sends nothing until you say so', async () => {
    const root = await settled('mail'), said = () => root.querySelector('[data-vc-end]')!.textContent;
    press(root, '[data-vc-do="keep"]');
    expect(said()).toContain('Not sent');
    press(root, '[data-vc-again]');
    press(root, '[data-vc-do="send"]');
    expect(said()).toContain('Sent to Nora');
});
