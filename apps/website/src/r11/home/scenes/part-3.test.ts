// @vitest-environment jsdom
// What a press does in testing, sandbox, approvals and undo. Nothing may move here (reduced motion), so every press shows its outcome at once.
import { beforeAll, expect, it, vi } from 'vitest';

type Scene = { html: (scene: { id: string; more: string }) => string; mount: (section: Element) => unknown };
const load = async (name: string) => {
    const modules = import.meta.glob<Scene>('./*.js'), scene = await modules[`./${name}.js`]!();
    document.body.innerHTML = `<div class="scenes"><section class="sc sc--${name}">${scene.html({ id: name, more: '' })}</section></div>`;
    const el = document.querySelector<HTMLElement>('.sc')!;
    await scene.mount(el); return el;
};
const buttons = (el: Element) => [...el.querySelectorAll('button')], names = (el: Element) => buttons(el).map((b) => b.textContent);
/** A canvas that takes every drawing call: jsdom has none. */
const paper = (): unknown => new Proxy({}, { get: (_, key) => (key === 'measureText' ? () => ({ width: 40 }) : () => paper()), set: () => true });

beforeAll(() => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduce'), addEventListener() {}, removeEventListener() {} }));
    vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} });
    Object.defineProperty(document, 'fonts', { value: { ready: Promise.resolve() } });
    HTMLImageElement.prototype.decode = () => Promise.resolve();
    HTMLCanvasElement.prototype.getContext = paper as never;
    HTMLCanvasElement.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 1440, 900);
});

it('takes the mess back, and makes it again', async () => {
    const el = await load('undo'), [press] = buttons(el);
    expect(press!.textContent).toBe('Put it back');
    expect(el.textContent).toContain('an email or a payment, stays');
    press!.click(); expect(press!.textContent).toBe('Press it again');
    press!.click(); expect(press!.textContent).toBe('Put it back');
});

it('brings one good plate over only after a yes, then offers a fresh copy', async () => {
    const el = await load('sandbox'), [press] = buttons(el);
    expect(press!.textContent).toBe('Keep the good one');
    press!.click(); expect(press!.textContent).toBe('Give it a fresh copy');
    press!.click(); expect(press!.textContent).toBe('Keep the good one');
});

it('names the move that failed and can do each one again', async () => {
    const el = await load('testing'), result = () => buttons(el).map((b) => b.dataset.r);
    expect(names(el)).toEqual(['Arms up', 'Dance a little', 'Run for the bus', 'Sit down']);
    expect(result()).toEqual(['ok', 'ok', 'ok', 'no']);
    expect(el.querySelector('.tro__s')?.textContent).toBe('Only the mirror saw it.');
    buttons(el)[0]!.click(); expect(el.querySelector('.tro__s')?.textContent).toBe('It looks fine. Now move.');
});

it('lets the note decide: a call, a yes at once, or no', async () => {
    const el = await load('approvals'), evening = el.querySelector<HTMLElement>('.sit')!.dataset, line = (i: number) => el.querySelectorAll<HTMLButtonElement>('.sit__note button')[i]!;
    expect([0, 1, 2].map((i) => line(i).textContent)).toEqual(['go ahead', 'ring us', 'no']);
    expect(evening.ring).toBe('1');
    el.querySelector<HTMLButtonElement>('.sit__call button')!.click();
    expect([evening.ring, evening.ice]).toEqual(['0', '1']);
    // Haircuts: from "no" to "go ahead", and nobody is rung.
    line(2).click();
    expect(line(2).getAttribute('aria-label')).toContain('go ahead');
    expect([evening.ring, evening.hair]).toEqual(['0', '1']);
    line(2).click(); expect([evening.ring, evening.hair]).toEqual(['1', '0']);
    line(2).click(); expect([evening.ring, evening.hair, evening.sad]).toEqual(['0', '0', '0']);
});
