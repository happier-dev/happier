// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import tasks from '../../data/tasks.js';
import { renderEditorialHtml } from '../../editorialRenderer';

// Reduced motion: every press shows its result at once. The scenes read it when they load.
vi.hoisted(() => { Object.assign(globalThis, { matchMedia: () => ({ matches: true, addEventListener() {} }) }); });

beforeEach(() => {
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    document.body.innerHTML = renderEditorialHtml('tasks', tasks);
});
afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });

const open = (id: string) => {
    const section = document.getElementById(id)!;
    tasks.sections.find((s: { id: string }) => s.id === id).mount(section);
    return section;
};
const press = (section: Element, name: string) => [...section.querySelectorAll<HTMLElement>('button, [role="button"]')].find((b) => (b.getAttribute('aria-label') ?? b.textContent!).includes(name))!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
const line = (section: Element) => section.querySelector('.tk-say span')!.textContent!;

it('reads completely before a script runs', () => {
    for (const id of ['start', 'plan-card', 'picture', 'job-page', 'order', 'hand-over', 'on-your-phone', 'ask-a-person', 'their-answer', 'change', 'issues', 'again', 'more', 'details', 'faq']) expect(document.getElementById(id), id).not.toBeNull();
    for (const text of ['14 others wait for that one', 'Which payment company?', 'The kettle waits for 15 things.', 'SHOP-44', 'Third tree']) expect(document.body.textContent).toContain(text);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

it('says what has to leave the van first, and that the thing at the door can go', () => {
    const section = open('order');
    press(section, 'The bike');
    expect(line(section)).toBe('The bike can go right now. 15 things wait for it.');
    press(section, 'The chairs');
    expect(line(section)).toBe('The chairs wait for one thing. The bike goes first.');
    const first = [...section.querySelectorAll('[data-s="first"]')].map((e) => e.getAttribute('aria-label'));
    expect(first).toEqual(['The bike']);
});

it('starts an agent at once and only asks a person, and there is always exactly one who has it', () => {
    const section = open('hand-over'), holders = () => [...section.querySelectorAll('.by__p[aria-pressed="true"]')].length;
    press(section, 'Codex');
    expect(line(section)).toContain('An agent starts');
    press(section, 'Priya');
    expect(line(section)).toContain('nothing starts by itself');
    expect(holders()).toBe(1);
});

it('lets a person take a task alone or with others watching, or say not now, and the task comes back', () => {
    vi.useFakeTimers();
    const section = open('ask-a-person'), scene = section.querySelector<HTMLElement>('.gr')!, finish = section.querySelector<HTMLButtonElement>('.gr__go')!;
    press(section, 'Not now');
    vi.runAllTimers();
    expect(line(section)).toContain('can’t take it now');
    expect(finish.disabled).toBe(true);
    press(section, 'On my own');
    expect(scene.dataset.at).toBe('own');
    expect(line(section)).toContain('Nothing else');
    vi.runAllTimers();
    expect(line(section)).toContain('ready for review');
    press(section, 'Mark as done');
    expect(scene.dataset.at).toBe('done');
    press(section, 'Everybody can follow');
    expect(scene.dataset.at).toBe('open');
    expect(finish.disabled).toBe(true);
    vi.useRealTimers();
});

it('shows a changed plan before anything changes', () => {
    const section = open('change'), scene = section.querySelector<HTMLElement>('.pn')!;
    expect(scene.dataset.at).toBe('1');
    expect(line(section)).toContain('Nothing has changed yet.');
    press(section, 'Use the new plan');
    expect(scene.dataset.at).toBe('2');
});
