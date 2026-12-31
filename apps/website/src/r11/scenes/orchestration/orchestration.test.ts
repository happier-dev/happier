// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import data from '../../data/orchestration.js';
import { renderEditorialHtml } from '../../editorialRenderer';

type Choices = { auto: boolean; count: number; where: number; folder: number; first: number; limit: number; look: number };
type Repair = { begin: number; end: number };
type Runs = { N: number; START: Choices; atOnce(s: Choices): number; rowAt(o: Repair | null, t: number): number; schedule(s: Choices): (Repair | null)[] };
const { BULBS } = await vi.importActual<{ BULBS: number }>('./bulbs.js');
const { SOURCES } = await vi.importActual<{ SOURCES: string[][] }>('./evidence.js');
const { N, START, atOnce, rowAt, schedule } = await vi.importActual<Runs>('./runs.js');

beforeEach(() => {
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {} }));
    document.body.innerHTML = renderEditorialHtml('orchestration', data);
});
afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });

const open = (id: string) => {
    const section = document.getElementById(id)!;
    data.sections.find((s: { id: string }) => s.id === id).mount(section);
    return section;
};
const press = (section: ParentNode, text: string) => [...section.querySelectorAll('button')].find((b) => b.textContent!.includes(text))!.click();
const ran = (plan: (Repair | null)[]) => plan.filter((o) => o !== null);
const most = (plan: (Repair | null)[]) => Math.max(...ran(plan).map((o) => ran(plan).filter((x) => x.begin <= o.begin && x.end > o.begin).length));

it('has every place a link on the page points to', () => {
    for (const a of document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')) expect(document.getElementById(a.getAttribute('href')!.slice(1)), a.getAttribute('href')!).not.toBeNull();
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

it('sends one agent to the light bulb and everybody to the sign', () => {
    const hero = document.querySelector('.ed-hero')!;
    data.hero.mount(hero);
    expect(hero.querySelectorAll('.bb-b')).toHaveLength(BULBS);
    press(hero, 'A sign');
    expect(hero.querySelector('.bb')!.getAttribute('data-at')).toBe('sign');
    expect(hero.querySelector('.ac-l')!.textContent).toContain('As many as');
    press(hero, 'One light bulb');
    expect(hero.querySelector('.ac-l')!.textContent).toContain('One agent');
});

it('answers each request with the way that fits it', () => {
    const section = open('which-way');
    const team = () => section.querySelectorAll('.wh-team li').length;
    press(section, 'Something small');
    expect(team()).toBe(1);
    press(section, 'Three different');
    expect(team()).toBe(3);
    press(section, '214 times');
    expect(section.querySelector('.wh-team')!.textContent).toContain('Workflow');
});

it('never lets more repairs run than there is room for', () => {
    expect(most(schedule(START))).toBeLessThanOrEqual(atOnce(START));
    expect(most(schedule({ ...START, where: 1 }))).toBeLessThanOrEqual(2);
    expect(most(schedule({ ...START, auto: false, count: 5 }))).toBeLessThanOrEqual(5);
    expect(schedule(START).every(Boolean)).toBe(true);
});

it('lets three go first, and begins nothing past the limit', () => {
    const first = ran(schedule({ ...START, first: 1 }));
    expect(Math.min(...first.slice(3).map((o) => o.begin))).toBeGreaterThanOrEqual(Math.max(...first.slice(0, 3).map((o) => o.end)));
    const held = schedule({ ...START, limit: 1 });
    expect(held.filter((o) => !o).length).toBeGreaterThan(0);
    expect(rowAt(held[N - 1], 999)).toBe(0);
});

it('changes the card, says what that means, and goes back to the suggestion', () => {
    const section = open('how-it-runs');
    press(section, 'three computers');
    expect(section.querySelector('output')!.textContent).toBe('2');
    expect(section.querySelector('.rn-means')!.textContent).toContain('laptop');
    press(section, 'Back to the suggestion');
    expect(section.querySelector('output')!.textContent).toBe('12');
});

it('opens a source when a link leads to it', () => {
    open('sources');
    const source = document.querySelector<HTMLDetailsElement>('#src-letta')!;
    expect(source.open).toBe(false);
    document.querySelector<HTMLAnchorElement>('#evidence a[href="#src-letta"]')!.click();
    expect(source.open).toBe(true);
});

it('says for every source what doesn’t fit, and that none of them used Happier', () => {
    for (const s of SOURCES) { expect(s).toHaveLength(9); expect(s[7].length).toBeGreaterThan(20); expect(s[8].length).toBeGreaterThan(20); }
    expect(document.getElementById('untested')!.textContent).toContain('None of them used it');
});
