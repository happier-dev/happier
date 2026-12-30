// @vitest-environment jsdom
// The garage on Home: each press shows one thing that belongs to the project, and says what it is.
import { beforeAll, expect, it, vi } from 'vitest';

type Scene = { html: (scene: { id: string; more: string }) => string; mount: (section: Element) => unknown };

beforeAll(() => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduce'), addEventListener() {}, removeEventListener() {} }));
    vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} });
});

it('shows one thing of the project at a time', async () => {
    const scene = await import.meta.glob<Scene>('./*.js')['./project.js']!();
    document.body.innerHTML = `<section class="sc sc--project">${scene.html({ id: 'project', more: '' })}</section>`;
    const el = document.querySelector<HTMLElement>('.sc')!;
    scene.mount(el);
    const lit = () => [...el.querySelectorAll<HTMLElement>('.hpj__t[data-on]')].map((n) => n.dataset.t);
    expect(lit()).toEqual(['sessions']);
    [...el.querySelectorAll('button')].find((b) => b.textContent === 'Live')!.click();
    expect(lit()).toEqual(['live']);
    expect(el.querySelector('.hpj__say p')!.textContent).toContain('out there');
});
