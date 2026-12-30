// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import page from '../../data/enterprise.js';
import { renderEditorialHtml } from '../../editorialRenderer';

// Reduced motion: every press shows its result at once. The scenes read it when they load.
vi.hoisted(() => { Object.assign(globalThis, { matchMedia: () => ({ matches: true, addEventListener() {} }) }); });

beforeEach(() => {
    Element.prototype.scrollTo = () => {};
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
    for (const id of ['journey', 'who-brought-them', 'by-trade', 'live-sessions', 'in-one-room', 'compute-map', 'storage', 'who-decides', 'controls', 'leaving', 'any-mix', 'first-week', 'why', 'workspace', 'together', 'compute', 'sandboxes-on-demand', 'hosts-or-laptops', 'run-it-yourself', 'hosting', 'governance', 'governance-spots', 'sign-in', 'credentials', 'home-activity', 'activity', 'more', 'faq']) expect(document.getElementById(id), id).not.toBeNull();
    for (const link of document.querySelectorAll('a[href^="#"]')) expect(document.getElementById(link.getAttribute('href')!.slice(1))).not.toBeNull();
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

it('sends a customer’s wish back to where the work begins', () => {
    const tower = document.querySelector('[data-hero-stage]')!;
    page.hero.mount(tower);
    press(tower, 'Add stars');
    expect(line(tower)).toContain('One with stars?');
    expect(tower.querySelector('.en-to__lamps [data-w="2"][data-on]')).not.toBeNull();
});

it('takes one wish through thirteen stops, and starts again after the last', () => {
    const course = open('journey');
    const on = () => [...course.querySelectorAll('.en-go__p > [data-on]')].map((p) => p.getAttribute('data-i'));
    expect(course.querySelectorAll('.en-go__nav button')).toHaveLength(13);
    expect(on()).toEqual(['0']);
    press(course.querySelector('.en-go__p > [data-on]')!, 'On to the plan');
    expect(on()).toEqual(['1']);
    press(course.querySelector('.en-go__nav')!, 'Again');
    expect(course.querySelector('.en-go__lost > span')!.textContent).toContain('Not here');
    press(course.querySelector('.en-go__p > [data-on]')!, 'Play another round');
    expect(on()).toEqual(['0']);
});

it('counts the ways to work, and always leaves one of each', () => {
    const hill = open('any-mix');
    const boxes = [...hill.querySelectorAll<HTMLInputElement>('input')];
    expect(line(hill)).toContain('9 ways');
    for (const box of boxes.slice(0, 3)) box.click();
    expect(boxes.slice(0, 3).filter((b) => b.checked)).toHaveLength(1);
    expect(line(hill)).toContain('3 ways');
});

it('finds the tab that plays music, and brings the tools into one window', () => {
    const strip = open('tabs');
    press(strip, 'How to fold a shirt');
    expect(line(strip)).toContain('Found it');
    press(strip, 'Bring them in');
    expect(line(strip)).toContain('One window');
    expect(strip.querySelectorAll('ol > li[data-gone][data-id]')).toHaveLength(0);
});

it('names who brought an agent, and says so when nobody did', () => {
    const party = open('who-brought-them');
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
