// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import desktop from '../../data/desktop.js';
import { renderEditorialHtml } from '../../editorialRenderer';

beforeEach(() => {
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {} }));
    document.body.innerHTML = renderEditorialHtml('desktop', desktop);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); document.body.innerHTML = ''; });

const mounted = (id: string) => {
    const section = document.getElementById(id)!;
    desktop.sections.find((s: { id: string }) => s.id === id).mount(section);
    return section;
};

it('has every chapter a jump link or a saved link points to, and reads completely before a script runs', () => {
    const jumps = [...document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')].map((a) => a.getAttribute('href')!.slice(1));
    // Other pages and the docs link to these.
    for (const id of [...jumps, 'windows', 'notch-settings', 'notch-yours', 'capture', 'themes', 'ask-for-a-look', 'native']) expect(document.getElementById(id), id).not.toBeNull();
    expect(document.querySelectorAll('h1')).toHaveLength(1);
    for (const text of ['MacBook notch', 'Side dock', 'Keep on top of full-screen apps', 'Also cover a 429 from Stripe', 'Restart', 'Ctrl+Shift+2', '2 frames pinned.', '18 built-in themes']) expect(document.body.textContent).toContain(text);
});

it('takes an answer on one computer as the answer on all of them', () => {
    vi.useFakeTimers();
    const section = mounted('docks'), [mac, windows] = section.querySelectorAll<HTMLElement>('.dsk__c');
    const open = (screen: HTMLElement) => screen.querySelector<HTMLButtonElement>('.dk-wing--word')!.click();
    open(windows!);
    expect(windows!.querySelector('[data-ask="deploy"]')).not.toBeNull();
    open(mac!);
    mac!.querySelector<HTMLButtonElement>('[data-label="Allow once"]')!.click();
    vi.advanceTimersByTime(1200);
    expect(section.querySelector('[data-ask="deploy"]')).toBeNull();
    // The second question is still open on both.
    expect(windows!.querySelector('[data-ask="scout"]')).not.toBeNull();
});

it('keeps each Bot’s own draft when its window switches or goes back to the tabs', () => {
    const section = mounted('windows'), own = section.querySelector<HTMLElement>('.tr__own')!;
    section.querySelector<HTMLButtonElement>('[data-win-bot="scout"]')!.click();
    expect(own.textContent).toContain('Ship it to staging');
    section.querySelector<HTMLButtonElement>('[data-win-dock]')!.click();
    expect(section.querySelector('[data-win-pane="docked"]')!.textContent).toContain('Ship it to staging');
    expect(own.inert).toBe(true);
});

it('asks the next question once the first is answered, and all of them again when you want', () => {
    vi.useFakeTimers();
    const opening = document.querySelector<HTMLElement>('.ed-hero__scene')!;
    desktop.hero.mount(opening);
    opening.querySelector<HTMLButtonElement>('.dk-wing--word')!.click();
    opening.querySelector<HTMLButtonElement>('[data-label="Allow once"]')!.click();
    vi.advanceTimersByTime(1200);
    expect(opening.querySelector<HTMLElement>('.dk-ask')!.dataset.ask).toBe('scout');
    opening.querySelector<HTMLButtonElement>('.scn__again')!.click();
    expect(opening.querySelector<HTMLElement>('.dk-ask')!.dataset.ask).toBe('deploy');
});

it('puts a look on the whole app, and Undo brings back the one you had', () => {
    vi.useFakeTimers();
    const section = mounted('ask-for-a-look'), scene = section.querySelector<HTMLElement>('.ak')!;
    const press = (name: string) => section.querySelector<HTMLButtonElement>(name)!.click();
    press('[data-thing="egg"]');
    expect(scene.dataset.look).toBe('egg');
    press('[data-keep]');
    press('[data-thing="wasp"]');
    expect(section.querySelector('.ak__you')!.textContent).toContain('a wasp');
    press('[data-undo]');
    expect(scene.dataset.look).toBe('egg');
    press('[data-undo]');
    expect(scene.dataset.look).toBe('plain');
    expect(section.querySelector<HTMLButtonElement>('[data-undo]')!.disabled).toBe(true);
});
