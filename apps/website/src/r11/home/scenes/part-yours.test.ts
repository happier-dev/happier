// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); document.body.innerHTML = ''; });
type Scene = { html: (words: { id: string; more: string }) => string; mount: (section: Element) => void };

it('grows an arm for what you ask, and takes back the one you press again', async () => {
    let now = 0, next: FrameRequestCallback | null = null;
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {} }));
    vi.stubGlobal('IntersectionObserver', class { constructor(private seen: (entries: unknown[]) => void) {} observe() { this.seen([{ isIntersecting: true }]); } });
    vi.stubGlobal('requestAnimationFrame', (step: FrameRequestCallback) => { next = step; return 1; });
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    vi.resetModules();
    const { html, mount } = (await import('./yours.js')) as unknown as Scene;
    document.body.innerHTML = `<section>${html({ id: 'yours', more: '' })}</section>`;
    const section = document.querySelector('section')!, arms = () => [...section.querySelectorAll<SVGElement>('.yr__x > g')].map((a) => +a.style.opacity);
    expect(section.querySelectorAll('.yr__x')).toHaveLength(4);
    mount(section);
    const play = (seconds: number) => { for (const end = now + seconds * 1000; now < end;) { now += 40; const step = next; next = null; step?.(now); } };
    const press = (name: string) => [...section.querySelectorAll('button')].find((b) => b.textContent === name)!.click();
    play(0.2); press('The dog'); play(1);
    // The umbrella was asked for before anybody pressed something, and stays.
    expect(arms()).toEqual([1, 1, 0, 0]);
    expect(section.querySelector('.yr__say')!.textContent).toBe('Take the dog, too.');
    press('A wave'); press('The dog'); play(1);
    expect(arms()).toEqual([1, 0, 0, 1]);
});
