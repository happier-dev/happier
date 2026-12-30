// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });
type Scene = { html: (words: { id: string; more: string }) => string; mount: (section: Element) => void };

it('lets you play the missing note, and the hall answers', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {} }));
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    vi.resetModules();
    const { html, mount } = (await (import('./community.js') as Promise<unknown>)) as Scene;
    document.body.innerHTML = `<section>${html({ id: 'community', more: '' })}</section>`;
    const section = document.querySelector('section')!;
    mount(section);
    [...section.querySelectorAll('button')].find((b) => b.textContent === 'Play your note')!.click();
    expect(section.querySelector('.orc__do span')!.textContent).toBe('Ding. That was the one.');
    expect(section.querySelector('.orc')!.hasAttribute('data-hush')).toBe(false);
});
