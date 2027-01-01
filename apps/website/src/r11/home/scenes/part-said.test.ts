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
    // The section is 1230 wide and 1400 high, its words stand at 100 to 400.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) { return this.matches('.sc__h') ? new DOMRect(305, 100, 620, 300) : new DOMRect(0, 0, 1230, 1400); });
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
    section.querySelector('.mo .said:has(input)')!.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 60, clientY: 500 }));
    expect(section.querySelector<HTMLInputElement>('.wl__up input')!.checked).toBe(true);
});

it('leaves tiles alone that nobody can see: behind the words, at the edges and around the button', async () => {
    const section = await lines(), tile = section.querySelector('.mo .said')!, front = section.querySelector('.wl__up')!;
    for (const [clientX, clientY] of [[615, 250], [60, 40], [615, 1340]]) {
        tile.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX, clientY }));
        expect(front.childElementCount, `${clientX}, ${clientY}`).toBe(0);
    }
    tile.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 60, clientY: 250 }));
    expect(front.childElementCount).toBe(1);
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
