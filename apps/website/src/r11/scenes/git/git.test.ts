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
    for (const id of [...jumps, 'timeline', 'propose', 'choose', 'on-main', 'pull', 'conflicts', 'pull-request', 'checks', 'undo', 'who', 'force-push', 'hosts', 'asks-first', 'faq']) expect(document.getElementById(id), id).not.toBeNull();
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

it('leads from a change to the merge, and each step has one next one', () => {
    expect(document.querySelector('.gt')!.getAttribute('data-at')).toBe('merged');
    const section = open('timeline'), panel = section.querySelector('.gt')!, next = section.querySelector<HTMLButtonElement>('.gt__sync')!;
    press(section, 'Changed');
    expect(section.querySelector('.gt__open')!.getAttribute('aria-hidden')).toBe('false');
    section.querySelector<HTMLButtonElement>('.gt__commit')!.click();
    expect(panel.getAttribute('data-at')).toBe('committed');
    expect(next.textContent).toContain('Push 3');
    next.click();
    expect(next.textContent).toContain('Create PR');
    next.click();
    expect(panel.getAttribute('data-at')).toBe('writing');
    press(section, 'Create pull request');
    expect(next.textContent).toContain('#412');
    expect(section.querySelector('.gt__pr')!.textContent).toContain('Checks running');
    press(section, 'Merged');
    expect(section.querySelector('.gt__pr')!.textContent).toContain('Checks passed');
    expect(section.querySelector('.gt__pr')!.textContent).toContain('Merged · into main');
});

it('lets you move something before the commits are made, and not after', () => {
    expect(document.querySelector('.gf')!.textContent).toContain('Nothing was pushed');
    const section = open('propose'), move = [...section.querySelectorAll('button')].find((b) => b.textContent === 'Move the daisy')!;
    press(section, 'Start again');
    expect(section.querySelector('.gf')!.getAttribute('data-daisy')).toBe('0');
    move.click();
    expect(section.querySelector('.gf')!.getAttribute('data-daisy')).toBe('1');
    press(section, 'Create 3 commits');
    expect(move.disabled).toBe(true);
    expect(line(section)).toContain('One at a time');
});

it('leaves the daisy on the table when that is where you put it', () => {
    const section = open('propose');
    press(section, 'Start again');
    for (let i = 0; i < 3; i += 1) press(section, 'Move the daisy');
    expect(line(section)).toContain('stays on the table');
});

it('keeps the wall clean when the commits go to a branch', () => {
    const section = open('on-main');
    press(section, 'Straight onto main');
    expect(line(section)).toContain('everybody');
    press(section, 'On a branch');
    expect(line(section)).toContain('The wall stays clean');
});

it('says in the description what was tried, and what wasn’t', () => {
    const section = open('pull-request'), card = () => section.querySelector('.ga__card')!;
    press(section, 'Just “Fix”');
    expect(card().getAttribute('data-card')).toBe('empty');
    press(section, 'Write description');
    expect(card().getAttribute('data-card')).toBe('written');
    expect(card().textContent).toContain('Dogs: not tried');
});

it('goes as far as you let it when a check fails, and asks after three rounds', () => {
    const section = open('checks');
    press(section, 'Notify');
    expect(line(section)).toContain('sleeps on');
    press(section, 'Analyse');
    expect(line(section)).toContain('changes nothing');
    press(section, 'Address');
    expect(line(section)).toContain('waits for your yes');
    press(section, 'Auto-fix');
    expect(line(section)).toContain('pushes');
    press(section, 'After three');
    expect(line(section)).toContain('asks you');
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
