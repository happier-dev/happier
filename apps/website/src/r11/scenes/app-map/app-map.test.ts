// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import data from '../../data/app-map.js';
import { renderEditorialHtml } from '../../editorialRenderer';

// Reduced motion, before the scenes ask for it: each of them then shows its settled moment, and its controls still answer.
vi.hoisted(() => { Object.assign(window, { matchMedia: () => ({ matches: true, addEventListener() {} }) }); });
beforeEach(() => {
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    document.body.innerHTML = renderEditorialHtml('app-map', data);
});
afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });

const open = (id: string) => {
    const section = document.getElementById(id)!;
    data.sections.find((s: { id: string }) => s.id === id).mount(section);
    return section;
};
const press = (section: Element, text: string) => [...section.querySelectorAll('button')].find((b) => b.textContent!.includes(text))!.click();
const says = (section: Element) => section.querySelector('.am-l > span')!.textContent;

it('has every chapter a link on the page points to, and names every control', () => {
    const jumps = [...document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')].map((a) => a.getAttribute('href')!.slice(1));
    for (const id of [...jumps, 'first-map', 'your-app', 'gap', 'change', 'stays-true', 'agents', 'says', 'limits', 'inside', 'faq']) expect(document.getElementById(id), id).not.toBeNull();
    expect(document.querySelectorAll('h1')).toHaveLength(1);
    expect([...document.querySelectorAll('button')].filter((b) => !(b.getAttribute('aria-label') || b.textContent)!.trim())).toHaveLength(0);
});

it('keeps apart what isn’t the same, and promises no percentage', () => {
    const said = document.body.textContent!;
    for (const text of ['No test linked yet', 'Its test was moved or renamed', 'Its test can’t be read', 'Not reached']) expect(said).toContain(text);
    expect(said).not.toMatch(/\d ?%/);
});

it('rows into the fog and to the place without a flag', () => {
    const hero = document.querySelector<HTMLElement>('.ed-hero')!;
    data.hero.mount(hero);
    press(hero, 'Roll the map out again');
    expect(hero.querySelector<HTMLElement>('.ti')!.dataset.at).toBe('fog');
    press(hero, 'Row into the fog');
    expect(hero.querySelector<HTMLElement>('.ti')!.dataset.at).toBe('dragon');
    press(hero, 'Go to Gift cards');
    expect(says(hero)).toContain('Here nobody had put a flag yet');
});

it('puts the signs right one by one', () => {
    const section = open('first-map'), right = () => [...section.querySelectorAll('.zo-sign[data-right]')].length;
    expect(right()).toBe(5);
    press(section, 'Join two');
    expect(says(section)).toContain('Two signs, one snake');
});

it('makes a test for a feature without one, and says so everywhere', () => {
    const section = open('your-app'), text = () => section.querySelector('.yv__b')!.textContent!;
    expect(text()).toContain('Three features have no test linked yet, and one had a test that failed yesterday.');
    section.querySelector<HTMLButtonElement>('[data-only="none"]')!.click();
    expect([...section.querySelectorAll('.yv-t b')].map((b) => b.textContent)).toEqual(['Invite somebody', 'Set a budget']);
    press(section, 'Set a budget');
    expect(text()).toContain('You know it works when');
    press(section, 'Make a test');
    press(section, 'Save test');
    expect(text()).toContain('Not run yet, not committed');
    press(section.querySelector('.yv-h')!, 'Your app');
    expect(text()).toContain('Two features have no test linked yet');
    press(section, 'Tests');
    expect(text()).toContain('A budget says how much is left');
});

it('stops at a page the agent may not open, without a promise', () => {
    const section = open('your-app');
    press(section, 'Change your plan');
    expect(section.querySelector('.yv__b')!.textContent).toContain('Not reached.');
    expect(section.querySelector('.yv__b')!.textContent).not.toContain('You know it works when');
    expect([...section.querySelectorAll('button')].some((b) => b.textContent === 'Make a test')).toBe(false);
});

it('says how far it got with each feature, and corrects only after your yes', () => {
    const change = open('change');
    press(change, 'See what it reached');
    expect(says(change)).toContain('One not reached');
    const way = open('stays-true');
    press(way, 'In April');
    expect(way.querySelector<HTMLElement>('.sm')!.dataset.at).toBe('1');
    press(way, 'Correct it');
    expect(way.querySelector<HTMLElement>('.sm')!.dataset.at).toBe('2');
});
