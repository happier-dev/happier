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
    for (const id of [...jumps, 'worktrees', 'ports', 'project-file', 'cleanup']) expect(document.getElementById(id), id).not.toBeNull();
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
