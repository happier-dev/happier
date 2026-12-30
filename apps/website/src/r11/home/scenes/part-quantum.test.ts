// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); document.body.innerHTML = ''; });

type Scene = { html: (words: { id: string; more: string }) => string; mount: (section: Element) => void };

it('opens every other tin, stops at the second lid of the shared one, and opens both with the key of whoever you invited', async () => {
    let now = 0, next: FrameRequestCallback | null = null;
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, addListener: () => {} }));
    vi.stubGlobal('IntersectionObserver', class { constructor(private seen: (entries: unknown[]) => void) {} observe() { this.seen([{ isIntersecting: true }]); } });
    vi.stubGlobal('requestAnimationFrame', (step: FrameRequestCallback) => { next = step; return 1; });
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    vi.resetModules();
    const { html, mount } = (await import('./quantum.js')) as unknown as Scene;
    document.body.innerHTML = `<section>${html({ id: 'quantum', more: '' })}</section>`;
    const section = document.querySelector('section')!;
    mount(section);
    const play = (seconds: number) => { for (const end = now + seconds * 1000; now < end;) { now += 40; const step = next; next = null; step?.(now); } };
    const fish = () => [...section.querySelectorAll<SVGElement>('.nqt__in')].map((g) => +g.style.opacity), second = () => +section.querySelector<SVGElement>('.nqt__l2')!.style.opacity;
    play(5.5);
    expect(fish()).toEqual([1, 1, 1, 0]);
    expect(second()).toBe(1);
    [...section.querySelectorAll('button')].find((b) => b.textContent!.includes('their key'))!.click();
    play(2);
    expect(fish()[3]).toBe(1);
    expect(second()).toBe(0);
});
