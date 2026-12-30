// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import page from '../../data/self-hosting.js';
import { renderEditorialHtml } from '../../editorialRenderer';

// Reduced motion: every press shows its result at once. The scenes read it when they load.
vi.hoisted(() => { Object.assign(globalThis, { matchMedia: () => ({ matches: true, addEventListener() {} }) }); });

beforeEach(() => {
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    document.body.innerHTML = renderEditorialHtml('self-hosting', page);
});
afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });

const open = (id: string) => {
    const section = document.getElementById(id)!;
    page.sections.find((s: { id: string }) => s.id === id).mount(section);
    return section;
};
const press = (section: Element, name: string) => [...section.querySelectorAll('button')].find((b) => b.textContent!.includes(name))!.click();

it('keeps every chapter other pages and saved links point to', () => {
    for (const id of ['personal-home', 'personal-home-lifecycle', 'go-back', 'home-console', 'linked-homes', 'find-homes', 'unlink-sign-in', 'topology-sim', 'privacy-seat', 'ops-tabs', 'under-hood', 'faq']) expect(document.getElementById(id), id).not.toBeNull();
    for (const link of document.querySelectorAll('a[href^="#"]')) expect(document.getElementById(link.getAttribute('href')!.slice(1))).not.toBeNull();
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

it('shows the command for the setup somebody chose, and only that one', () => {
    const sizes = open('topology-sim');
    const command = () => [...sizes.querySelectorAll('.sh-jum__i[data-on] pre')].map((e) => e.textContent!.slice(2, 14));
    expect(command()).toEqual(['happier home']);
    press(sizes, 'For the team');
    expect(command()).toEqual(['docker run -']);
    press(sizes, 'For everyone');
    expect(command()).toEqual(['kubectl appl']);
});

it('opens a cabin only when the storage policy lets it', () => {
    const beach = open('privacy-seat');
    const doors = () => beach.querySelectorAll('li[data-open]').length, all = beach.querySelectorAll('.sh-cab__l li').length;
    expect(doors()).toBe(0);
    press(beach, 'Each one chooses');
    expect(doors()).toBeGreaterThan(0);
    expect(doors()).toBeLessThan(all);
    press(beach, 'No doors');
    expect(doors()).toBe(all);
});

it('leaves an unlinked Home out of the list on a new device', () => {
    const homes = open('linked-homes');
    const listed = () => [...homes.querySelectorAll('.sh-whi__f li[data-in] b')].map((e) => e.textContent);
    expect(listed()).toContain('Acme');
    press(homes, 'Unlink Acme');
    expect(listed()).toEqual(['Personal Home', 'Work Home', 'Lab Home']);
    press(homes, 'Link Acme again');
    expect(listed()).toContain('Acme');
});

it('goes back to the version before when the new one does not answer', () => {
    const river = open('go-back');
    const said = () => river.querySelector('.st__a')!.firstElementChild!.textContent, x = () => Number.parseFloat(river.querySelector<SVGElement>('.st__h')!.style.transform.slice('translate('.length)), before = x();
    press(river, 'Update again');
    expect(said()).toContain('doesn’t answer');
    expect(x()).toBeGreaterThan(before);
    press(river, 'Go back');
    expect(said()).toContain('Back in the version from before');
    expect(x()).toBe(before);
});
