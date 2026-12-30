// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });

type Scene = { html: (words: { id: string; more: string }) => string; mount: (section: Element) => void };

it('sends the one you chose, or only brings the message', async () => {
    let step: (now: number) => void = () => {}, now = 0;
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {} }));
    vi.stubGlobal('IntersectionObserver', class { constructor(private seen: (e: unknown[]) => void) {} observe() { this.seen([{ isIntersecting: true }]); } });
    vi.stubGlobal('requestAnimationFrame', (f: (now: number) => void) => { step = f; return 1; });
    vi.stubGlobal('performance', { now: () => now });
    vi.resetModules();
    const { html, mount } = (await import('./bell.js') as unknown) as Scene;
    document.body.innerHTML = `<section>${html({ id: 'bell', more: '' })}</section>`;
    const section = document.querySelector('section')!;
    mount(section);
    const play = (seconds: number) => { for (let i = 0; i < seconds * 50; i++) { now += 20; step(now); } };
    const press = (name: string) => [...section.querySelectorAll('button')].find((b) => b.textContent === name || b.getAttribute('aria-label')?.endsWith(name))!.click();
    const said = () => section.querySelector('.cou__say[data-on]')?.textContent;
    const up = () => [...section.querySelectorAll<HTMLElement>('.cou__s[data-out]')].map((s) => s.dataset.s);

    press('Codex');
    press('Cloud bill');
    play(0.8);
    expect(section.querySelectorAll('.cou__s[data-nose]')).toHaveLength(4);
    play(1.6);
    expect(up()).toEqual(['0']);
    play(1.8);
    expect(said()).toBe('Somebody left a test server on.');

    press('Just tell me');
    play(1);
    expect(up()).toEqual([]);
    expect(section.querySelectorAll('.cou__s[data-nose]')).toHaveLength(0);
    expect(said()).toBe('€81. You said 80.');
});
