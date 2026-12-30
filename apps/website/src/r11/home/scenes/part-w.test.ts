// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';

beforeEach(() => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, addListener: () => {} }));
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    vi.resetModules();
});
type Scene = { html: (words: { id: string; more: string }) => string; mount: (el: Element) => void };
const put = async (scene: Promise<unknown>) => { const { html, mount } = (await scene) as Scene; document.body.innerHTML = `<section>${html({ id: 'x', more: '' })}</section>`; const el = document.querySelector('section')!; mount(el); return el; };
const press = (el: Element, name: string) => { const b = [...el.querySelectorAll('button')].find((x) => x.textContent === name)!; b.click(); return b.getAttribute('aria-pressed'); };

it('the cat lies where the tests run', async () => {
    const el = await put(import('./heavy.js')), at = () => (el.querySelector('.hhv__cat') as HTMLElement).style.transform.match(/translate\((-?[\d.]+)px/)![1], warm = () => [...el.querySelectorAll('.hhv__heat')].findIndex((h) => h.hasAttribute('data-on'));
    const seen = ['On your laptop', 'On studio', 'On build-1'].map((name) => { expect(press(el, name)).toBe('true'); return [warm(), at()]; });
    expect(seen.map(([w]) => w)).toEqual([0, 1, 2]);
    expect(new Set(seen.map(([, x]) => x)).size).toBe(3);
});

it('says for each way what it is good for', async () => {
    const el = await put(import('./ways.js')), line = () => el.querySelector('.hwy__say p')!.textContent!;
    for (const name of ['A worktree each', 'A sandbox each', 'One folder']) { expect(press(el, name)).toBe('true'); expect(line()).toContain(`${name}.`); }
});
