// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import git from '../../data/git.js';
import { renderEditorialHtml } from '../../editorialRenderer';

beforeEach(() => {
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {} }));
    document.body.innerHTML = renderEditorialHtml('git', git);
});
afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });

const open = (id: string) => {
    const section = document.getElementById(id)!;
    git.sections.find((s: { id: string }) => s.id === id).mount(section);
    return section;
};
const press = (section: HTMLElement, text: string) => [...section.querySelectorAll('button')].find((b) => b.textContent!.includes(text))!.click();
const line = (section: HTMLElement) => section.querySelector('.gi-l > span')!.textContent;

it('has every chapter a link on the page points to', () => {
    const jumps = [...document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')].map((a) => a.getAttribute('href')!.slice(1));
    for (const id of [...jumps, 'timeline', 'choose', 'pull', 'conflicts', 'undo', 'who', 'force-push', 'hosts', 'asks-first', 'faq']) expect(document.getElementById(id), id).not.toBeNull();
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

it('puts a commit on the line, and moves origin up when you push it', () => {
    expect(document.querySelector('.gt')!.getAttribute('data-at')).toBe('pushed');
    const section = open('timeline'), row = () => section.querySelector('.gt')!;
    press(section, 'Start again');
    expect(section.querySelector<HTMLButtonElement>('.gt__commit')!.disabled).toBe(false);
    section.querySelector<HTMLButtonElement>('.gt__commit')!.click();
    expect(row().getAttribute('data-at')).toBe('committed');
    expect(section.querySelector('.gt__sync')!.textContent).toContain('Push 3');
    section.querySelector<HTMLButtonElement>('.gt__sync')!.click();
    expect(section.textContent).toContain('Everything is committed and pushed');
});

it('leaves out what you leave out', () => {
    const section = open('choose');
    press(section, 'Everything');
    expect(line(section)).toContain('Debug lines and all');
    press(section, 'Leave the peas');
    expect(line(section)).toContain('stays in your folder');
});

it('keeps half-done work aside, or doesn’t pull at all when it is in the way', () => {
    const section = open('pull');
    press(section, 'Pull if nothing overlaps');
    expect(line(section)).toContain('nothing was touched');
    press(section, 'Keep aside and pull');
    expect(line(section)).toContain('exactly as they were');
});

it('commits nothing from a conflict before you continue', () => {
    const section = open('conflicts'), go = [...section.querySelectorAll('button')].find((b) => b.textContent === 'Continue merge')!;
    press(section, 'Put everything back');
    expect(go.disabled).toBe(true);
    press(section, 'Ask the agent');
    expect(go.disabled).toBe(false);
    go.click();
    expect(line(section)).toContain('now it’s a commit');
});

it('takes a commit back and keeps the work', () => {
    const section = open('undo');
    press(section, 'Undo last commit');
    expect(line(section)).toContain('still staged');
});

it('says who wrote each line, an agent’s answer included', () => {
    const section = open('who'), card = () => section.querySelector('.gb__card')!.textContent;
    section.querySelectorAll<HTMLButtonElement>('.gb__line')[0].click();
    expect(card()).toContain('Maya');
    section.querySelectorAll<HTMLButtonElement>('.gb__line')[2].click();
    expect(card()).toContain('Not committed yet');
    expect(card()).toContain('turn 14');
});

it('stops a force push when somebody has been there', () => {
    const section = open('force-push');
    press(section, 'Somebody pushed');
    expect(line(section)).toContain('It stops');
    press(section, 'Nobody did');
    expect(line(section)).toContain('goes through');
});
