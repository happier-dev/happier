// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import data from '../../data/agent-communication.js';
import { renderEditorialHtml } from '../../editorialRenderer';

beforeEach(() => {
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {} }));
    document.body.innerHTML = renderEditorialHtml('agent-communication', data);
});
afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });

const open = (id: string) => {
    const section = document.getElementById(id)!;
    data.sections.find((s: { id: string }) => s.id === id).mount(section);
    return section;
};
const press = (section: HTMLElement, text: string) => [...section.querySelectorAll('button')].find((b) => b.textContent!.includes(text))!.click();
const line = (section: HTMLElement) => section.querySelector('.ac-l > span')!.textContent;

it('has every chapter a link on the page points to', () => {
    const jumps = [...document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')].map((a) => a.getAttribute('href')!.slice(1));
    for (const id of [...jumps, 'ask', 'up', 'go-on', 'once', 'in-between', 'quiet', 'after-you', 'together', 'your-way', 'by-itself', 'who', 'whose', 'studies', 'faq']) expect(document.getElementById(id), id).not.toBeNull();
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

it('asks the others, and each one answers once or passes', () => {
    const section = open('ask');
    press(section, 'Siblings');
    press(section, 'Ask');
    const got = [...section.querySelectorAll<HTMLElement>('.at-r')].filter((r) => !r.hidden).map((r) => r.textContent);
    expect(got).toHaveLength(3);
    expect(got.join(' ')).toContain('answered');
    expect(got.join(' ')).toContain('passed');
});

it('asks nobody for a reply when it only sends', () => {
    const section = open('ask');
    press(section, 'My workers');
    press(section, 'Send');
    expect(section.querySelector('.at-answers')!.textContent).not.toContain('answered');
});

it('lets the lead settle the small questions, and brings the big one to you', () => {
    const section = open('up');
    press(section, 'called');
    expect(section.querySelector('.dg')!.getAttribute('data-by')).toBe('lead');
    press(section, 'keep him');
    expect(section.querySelector('.dg')!.getAttribute('data-by')).toBe('you');
});

it('goes on with what it assumed, and puts it right with your answer', () => {
    const section = open('go-on');
    const last = () => section.querySelector('.bn-last')!.textContent;
    press(section, 'Carry on');
    expect(last()).toBe('E');
    press(section, 'Anna');
    expect(last()).toBe('A');
});

it('helps all forty with one sentence', () => {
    const section = open('once');
    press(section, 'Say it once');
    expect(section.querySelectorAll('.jp-one')).toHaveLength(40);
    expect(section.querySelectorAll('.jp-one[data-out]')).toHaveLength(40);
    press(section, 'One by one');
    expect(section.querySelectorAll('.jp-one[data-out]').length).toBeLessThan(40);
});

it('hears the news in the middle, or too late', () => {
    const section = open('in-between');
    press(section, 'afterwards');
    expect(line(section)).toContain('too late');
    press(section, 'middle');
    expect(line(section)).toContain('goes round');
});

it('wakes once for all of them', () => {
    const section = open('quiet');
    press(section, 'One by one');
    expect(section.querySelector('.ct-n')!.textContent).toBe('Woken 6 times');
    press(section, 'All together');
    expect(section.querySelector('.ct-n')!.textContent).toBe('Woken once');
});

it('stops two polite agents when you say so', () => {
    const section = open('after-you');
    expect(section.textContent).toContain('Agents asked each other 5 times');
    press(section, 'Codex goes first');
    expect(line(section)).toContain('One word from you');
});

it('says what is missing', () => {
    const section = open('together');
    press(section, 'One answer');
    expect(section.querySelectorAll('.qt-p[data-gone]')).toHaveLength(2);
    press(section, 'The last two');
    expect(section.querySelectorAll('.qt-p[data-gone]')).toHaveLength(0);
});

it('begins with the start values, and says what a change does', () => {
    const section = open('your-way');
    const says = () => section.querySelector('.cw-says')!.textContent!;
    expect(says()).toContain('10 minutes');
    expect(says()).toContain('2 minutes');
    expect(says()).toContain('5 turns');
    press(section, 'Show me the plan first');
    expect(says()).toContain('waits for your go');
    section.querySelector<HTMLButtonElement>('[aria-label="Never pause"]')!.click();
    expect(says()).toContain('until you stop them');
});
