// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import page from '../../data/enterprise.js';
import { renderEditorialHtml } from '../../editorialRenderer';

// Reduced motion: every press shows its result at once. The scenes read it when they load.
vi.hoisted(() => { Object.assign(globalThis, { matchMedia: () => ({ matches: true, addEventListener() {} }) }); });

beforeEach(() => {
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    HTMLCanvasElement.prototype.getContext = (() => new Proxy({}, { get: () => () => {}, set: () => true })) as never;
    document.body.innerHTML = renderEditorialHtml('enterprise', page);
});
afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });

const open = (id: string) => {
    const section = document.getElementById(id)!;
    page.sections.find((s: { id: string }) => s.id === id).mount(section);
    return section;
};
const press = (root: Element, name: string) => [...root.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || b.textContent!).includes(name))!.click();
const line = (root: Element) => root.querySelector('.en-say > span')!.textContent;

it('keeps every chapter other pages and saved links point to', () => {
    for (const id of ['why', 'workspace', 'together', 'compute', 'sandboxes-on-demand', 'hosts-or-laptops', 'run-it-yourself', 'hosting', 'governance', 'governance-spots', 'sign-in', 'credentials', 'home-activity', 'activity', 'more', 'faq']) expect(document.getElementById(id), id).not.toBeNull();
    for (const link of document.querySelectorAll('a[href^="#"]')) expect(document.getElementById(link.getAttribute('href')!.slice(1))).not.toBeNull();
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

it('names who brought an agent, and says so when nobody did', () => {
    const party = document.querySelector('[data-hero-stage]')!;
    page.hero.mount(party);
    press(party, 'Ask Codex');
    expect(line(party)).toContain('Codex is here with Ben');
    press(party, 'buffet');
    expect(line(party)).toContain('Nobody knows this one');
});

it('puts one person on every fix that is taken', () => {
    const sill = open('together');
    press(sill, 'Take the names off');
    expect(line(sill)).toContain('Five people on the same fix');
    press(sill, 'Put names on the pots');
    expect(line(sill)).toContain('Every fix has somebody');
});

it('skips somebody who was taken off the list, and lets them back on', () => {
    const beach = open('credentials');
    press(beach, 'Take Ben off');
    expect(line(beach)).toContain('His next ride doesn’t start');
    expect(beach.querySelector('.en-go')!.textContent).toContain('Put Ben back');
});

it('brings every laptop back to the highest mode the policy allows', () => {
    const night = open('governance');
    const modes = () => new Set([...night.querySelectorAll('.en-no__l b')].map((b) => b.textContent));
    expect(modes()).toEqual(new Set(['Bypass permissions']));
    press(night, 'Put it in the policy');
    expect(modes()).toEqual(new Set(['Accept edits']));
});

it('lights the house of whoever runs the Home', () => {
    const street = open('hosting');
    press(street, 'Hosted by us');
    expect(street.querySelector<HTMLElement>('.en-way')!.dataset.to).toBe('0');
    expect(line(street)).toContain('We run the Home');
});
