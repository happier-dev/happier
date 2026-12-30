// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); document.body.innerHTML = ''; });
type Scene = { html: (words: { id: string; more: string }) => string; mount: (section: Element) => void };
type Words = { by: string; href: string; text: string; lang?: string; en?: string };

async function scene() {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {} }));
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null); // no canvas and no layout here: the crowd stays away, the words don't
    vi.resetModules();
    const { html, mount } = (await (import('./said.js') as Promise<unknown>)) as Scene;
    document.body.innerHTML = `<section>${html({ id: 'what-people-say', more: '' })}</section>`;
    const section = document.querySelector('section')!;
    mount(section);
    return section;
}

it('turns one person’s words into English, or everybody’s, and back', async () => {
    const section = await scene();
    const all = [...section.querySelectorAll('button')].find((b) => b.textContent === 'Everything in English')!;
    const { SAID } = (await (import('../../shared/said.js') as Promise<unknown>)) as { SAID: Record<string, Words> };
    expect([...section.querySelectorAll<HTMLElement>('[data-said]')].map((s) => s.dataset.said).sort()).toEqual(Object.keys(SAID).sort());
    const boxes = [...section.querySelectorAll<HTMLInputElement>('[data-said] input')];
    expect(boxes.length).toBeGreaterThan(8);
    boxes[0].click();
    expect(boxes.map((b) => b.checked).filter(Boolean)).toHaveLength(1);
    expect(all.getAttribute('aria-pressed')).toBe('false');
    all.click();
    expect(boxes.every((b) => b.checked)).toBe(true);
    all.click();
    expect(boxes.some((b) => b.checked)).toBe(false);
});

it('quotes nobody from Discord, links every quote to its source, and translates every language but English', async () => {
    const { SAID } = (await (import('../../shared/said.js') as Promise<unknown>)) as { SAID: Record<string, Words> };
    for (const [id, { href, lang, en }] of Object.entries(SAID)) {
        expect(new URL(href).hostname, id).not.toContain('discord');
        expect(Boolean(lang), id).toBe(Boolean(en));
    }
    expect(SAID.theo.text).toContain('(other than t3 of course!)');
});
