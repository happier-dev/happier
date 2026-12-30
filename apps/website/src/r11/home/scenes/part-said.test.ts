// @vitest-environment jsdom
import { existsSync } from 'node:fs';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); document.body.innerHTML = ''; });
type Scene = { html: (words: { id: string; more: string }) => string; mount: (section: Element) => void };
type Words = { by: string; href: string; text: string; lang?: string; en?: string };

async function party() {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {} }));
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    // No layout here: a room the size of a small laptop.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, left: 0, top: 0, right: 1256, bottom: 560, width: 1256, height: 560, toJSON: () => ({}) });
    vi.resetModules();
    const { html, mount } = (await (import('./said.js') as Promise<unknown>)) as Scene;
    document.body.innerHTML = `<section>${html({ id: 'what-people-say', more: '' })}</section>`;
    const section = document.querySelector('section')!;
    mount(section);
    const press = (name: string) => [...section.querySelectorAll('button')].find((b) => b.textContent === name)!.click();
    return { section, press, heard: () => [...section.querySelectorAll<HTMLElement>('.ln [data-said], .pt__b:not([hidden]) [data-said]')].map((s) => s.dataset.said!) };
}

it('lets you hear everybody in the room, one after the other', async () => {
    const { EVERYBODY } = (await (import('../../shared/said.js') as Promise<unknown>)) as { EVERYBODY: string[] };
    const { press, heard } = await party(), all = new Set(heard());
    for (let i = 0; i < EVERYBODY.length + 3; i++) { press('Who else?'); heard().forEach((who) => all.add(who)); }
    expect([...all].sort()).toEqual([...EVERYBODY].sort());
});

it('keeps English on for whoever speaks next', async () => {
    const { section, press } = await party();
    press('All in English');
    for (let i = 0; i < 20; i++) {
        press('Who else?');
        expect([...section.querySelectorAll<HTMLInputElement>('.pt__b input')].every((box) => box.checked)).toBe(true);
    }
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
