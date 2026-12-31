// @vitest-environment jsdom
import { existsSync } from 'node:fs';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); document.body.innerHTML = ''; });
type Scene = { html: (words: { id: string; more: string }) => string; mount: (section: Element) => void };
type Words = { by: string; href: string; text: string; lang?: string; en?: string };

async function lines() {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {} }));
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    vi.stubGlobal('ResizeObserver', class { observe() {} });
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1230); // a desktop: a phone shows fewer columns
    vi.resetModules();
    const { html, mount } = (await (import('./said.js') as Promise<unknown>)) as Scene;
    document.body.innerHTML = `<section>${html({ id: 'what-people-say', more: '' })}</section>`;
    const section = document.querySelector('section')!;
    mount(section);
    return section;
}

it('hangs everybody up, each in front or behind, and nobody in both', async () => {
    const { EVERYBODY } = (await (import('../../shared/said.js') as Promise<unknown>)) as { EVERYBODY: string[] };
    const section = await lines(), who = (selector: string) => [...section.querySelectorAll<HTMLElement>(`${selector} [data-said]`)].map((s) => s.dataset.said!);
    const front = who('.ln'), behind = [...new Set(who('.mo'))];
    expect([...front, ...behind].sort()).toEqual([...EVERYBODY].sort());
});

it('reads everybody in English, also whoever comes to the front later', async () => {
    const section = await lines();
    section.querySelector<HTMLButtonElement>('.wl__en')!.click();
    expect([...section.querySelectorAll<HTMLInputElement>('.wl input, .mo input')].every((box) => box.checked)).toBe(true);
    section.querySelector('.mo .said:has(input)')!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(section.querySelector<HTMLInputElement>('.wl__up input')!.checked).toBe(true);
});

it('links every quote to its source, uses none from Discord, translates every language but English, and has every picture it names', async () => {
    const { SAID, said } = (await (import('../../shared/said.js') as Promise<unknown>)) as { SAID: Record<string, Words>; said: (who: string) => string };
    for (const [id, { href, lang, en }] of Object.entries(SAID)) {
        expect(new URL(href).hostname, id).not.toContain('discord');
        expect(Boolean(lang), id).toBe(Boolean(en));
        document.body.innerHTML = said(id);
        const picture = document.querySelector('img')?.getAttribute('src');
        if (picture) expect(existsSync(path.join(import.meta.dirname, '../../../../public', picture)), picture).toBe(true);
    }
    expect(SAID.theo.text).toContain('(other than t3 of course!)');
});
