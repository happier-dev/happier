// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import projects from '../../data/projects.js';
import { renderEditorialHtml } from '../../editorialRenderer';

beforeEach(() => {
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {} }));
    document.body.innerHTML = renderEditorialHtml('projects', projects);
});
afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });

const open = (id: string) => {
    const section = document.getElementById(id)!;
    projects.sections.find((s: { id: string }) => s.id === id).mount(section);
    return section;
};
const press = (section: HTMLElement, text: string) => [...section.querySelectorAll('button')].find((b) => b.textContent === text)!.click();

it('has every chapter a jump link points to', () => {
    const jumps = [...document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')].map((a) => a.getAttribute('href')!.slice(1));
    expect(jumps.length).toBeGreaterThan(6);
    for (const id of [...jumps, 'just-look', 'who', 'worktrees', 'ports', 'project-file', 'cleanup']) expect(document.getElementById(id), id).not.toBeNull();
});

it('reads completely before a script runs', () => {
    for (const text of ['How it starts', 'web runs on localhost:41873.', 'fix-cart-badge', '40215', '4. Servers', 'pnpm install', '3 changes aren’t committed yet.']) expect(document.body.textContent).toContain(text);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

it('shows the page of the project you press', () => {
    const section = open('one-place');
    press(section, 'Deployments');
    expect(section.querySelector('.tw__paper')!.textContent).toContain('Production has been live since Friday.');
});

it('gives everybody the same port, or everybody one of their own', () => {
    const section = open('ports'), ports = () => [...section.querySelectorAll('.ci__t b')].map((b) => b.textContent);
    press(section, 'Port 3000 for all');
    expect(ports()).toEqual(['3000', '3000', '3000']);
    press(section, 'Own ports');
    expect(new Set(ports()).size).toBe(3);
});

it('asks again when a step changed after the approval', () => {
    const section = open('review'), run = section.querySelector<HTMLButtonElement>('.rv__go')!;
    run.click();
    expect(run.disabled).toBe(true);
    press(section, 'Let Maya change step 2');
    expect(run.disabled).toBe(false);
    expect(section.querySelector('[role="status"]')!.textContent).toBe('Setup changed. Review it again');
});

it('says what each thing in the garage is, and where to read on', () => {
    const hero = document.querySelector<HTMLElement>('header')!;
    projects.hero.mount(hero);
    press(hero, 'Decisions');
    expect(hero.querySelector('.pj-f p span')!.textContent).toContain('What was decided, and why.');
    for (const a of hero.querySelectorAll<HTMLAnchorElement>('.pj-f a[href^="#"]')) expect(document.querySelector(a.getAttribute('href')!), a.href).not.toBeNull();
});

it('starts no agent while you look, and one when you ask', () => {
    const section = open('just-look'), line = () => section.querySelector('.pj-f p span')!.textContent;
    press(section, 'Find “postcode”');
    expect(section.querySelectorAll('.fs__p[data-on]')).toHaveLength(2);
    expect(section.querySelector('.fs__d1')!.hasAttribute('data-on')).toBe(false);
    press(section, 'Ask for help');
    expect(line()).toContain('That is a session');
});

it('shows only the conversations of the project you choose', () => {
    const section = open('sessions'), shown = () => [...section.querySelectorAll('.ct__n[data-on]')].map((n) => n.textContent);
    press(section, 'booking-app');
    expect(shown()).toEqual(['booking-app']);
    press(section, 'All in a heap');
    expect(shown()).toEqual([]);
});

it('answers a question in the Overview, once', () => {
    const section = open('monday'), [first, second] = section.querySelectorAll<HTMLButtonElement>('.ov__q button');
    first!.click(); second!.click();
    expect(section.querySelector('.ov__q em')!.textContent).toBe('After 3 years');
    expect(section.querySelector('.ov__q0')!.textContent).toBe('Nothing needs you');
});

it('gives a team the start of a project, and a guest one session', () => {
    const section = open('who'), theirs = () => [...section.querySelectorAll('.wo li[data-on]')].map((n) => n.textContent);
    expect(theirs()).not.toContain('All your sessions');
    expect(theirs()).not.toContain('The values of secrets');
    press(section, 'One guest');
    expect(theirs()).toEqual(['One session you pick']);
});

it('gives an agent the rules of the project it visits, and says where each comes from', () => {
    const section = open('own-rules'), rules = () => section.querySelector('.sh__a > [data-on]')!.textContent;
    press(section, 'playground');
    expect(rules()).toContain('Your own choice');
    press(section, 'payments');
    expect(rules()).toContain('Read-only');
    expect(rules()).toContain('Fixed by Team Checkout');
    expect(section.querySelector('.pj-f p span')!.textContent).toContain('ring first');
});
