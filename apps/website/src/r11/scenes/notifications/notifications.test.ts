// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import agents from '../../data/agent-communication.js';
import decisions from '../../data/decisions.js';
import data from '../../data/notifications.js';
import { renderEditorialHtml } from '../../editorialRenderer';

// With reduced motion each scene stands still at the end of a moment, so what a press leads to can be read at once.
vi.hoisted(() => { (globalThis as { matchMedia?: unknown }).matchMedia = () => ({ matches: true, addEventListener() {} }); });

type Settings = { ready: boolean; permission: boolean; question: boolean; quiet: boolean; readyText: boolean; requestText: boolean; mute: boolean; marked: number };
const { DAY, START, reaches } = await import('./choose.js') as unknown as { DAY: { kind: string }[]; START: Settings; reaches: (s: Settings, e: { kind: string }) => { where: string; loud: boolean } };

const show = (slug: string, page: unknown) => { document.body.innerHTML = renderEditorialHtml(slug, page as never); };
beforeEach(() => {
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    show('notifications', data);
});
afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });

type Section = { id: string; mount: (host: HTMLElement) => void };
const open = (id: string, page: { sections: unknown[] } = data) => {
    const section = document.getElementById(id)!;
    (page.sections as Section[]).find((s) => s.id === id)!.mount(section);
    return section;
};
const press = (section: HTMLElement, text: string) => [...section.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent)!.includes(text) || b.textContent!.includes(text))!.click();
const visible = (section: HTMLElement, sel: string) => { const node = section.querySelector<HTMLElement>(sel)!; return !node.closest('[hidden]'); };

it('has every chapter a link on the page points to', () => {
    const jumps = [...document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')].map((a) => a.getAttribute('href')!.slice(1));
    for (const id of [...jumps, 'answered', 'levels', 'beside', 'quiet', 'settings', 'ways', 'never', 'faq']) expect(document.getElementById(id), id).not.toBeNull();
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

it('asks, goes elsewhere, and lands on the message that answers', () => {
    const section = open('answered');
    const el = section.querySelector<HTMLElement>('.na')!;
    press(section, 'Delivery to Basel'); // look at the other session, with the answer there
    expect(el.dataset.at).toBe('3');
    expect(visible(section, '.na-one')).toBe(false);
    section.querySelector<HTMLButtonElement>('.na-note')!.click();
    expect(el.dataset.at).toBe('4');
    expect(visible(section, '.na-ans')).toBe(true);
    expect(section.querySelector('.na-ans')!.hasAttribute('data-lit')).toBe(true);
    expect(visible(section, '.na-ok')).toBe(true);
    expect(visible(section, '.na-w')).toBe(false);
});

it('sends a phone only what the settings let through', () => {
    const [ready, marked, permission, question, answer, night] = DAY;
    const loud = (part: object) => DAY.filter((e) => reaches({ ...START, ...part }, e).loud);
    expect(loud({})).toEqual([ready, permission, question, answer, night]);
    expect(loud({ quiet: true })).not.toContain(night);
    expect(reaches({ ...START, quiet: true }, night).where).toBe('Waits in your Inbox');
    expect(loud({ mute: true })).toEqual([permission, answer, night]); // at a computer the phone stays quiet
    expect(reaches({ ...START, mute: true }, question).where).toBe('On your computer');
    expect(loud({ ready: false, permission: false, question: false })).toEqual([answer]); // you asked for that one
    expect(reaches(START, marked)).toEqual({ where: 'Waits in your Inbox', loud: false });
    expect(reaches({ ...START, marked: 1 }, marked).where).toBe('Stays in the session');
});

it('says on a locked phone what is waiting only with previews on', () => {
    const section = open('settings');
    const words = () => section.querySelector('.nc__day ol')!.textContent!;
    expect(words()).not.toContain('Anne or Anna?');
    press(section, 'Request previews');
    expect(words()).toContain('Anne or Anna?');
    expect(words()).not.toContain('The page is ready to look at.');
    press(section, 'Back to the start values');
    expect(words()).not.toContain('Anne or Anna?');
});

it('keeps each level to what it says', () => {
    const section = open('levels');
    const heard = () => [...section.querySelectorAll('.nf-q[data-on]')].map((p) => p.textContent);
    press(section, 'Quiet');
    expect(heard()).toEqual([]);
    press(section, 'Important');
    expect(heard()).toContain('I’m stuck!');
});

it('rings only when you have gone', () => {
    const section = open('beside');
    const ring = section.querySelector('.bs-ring')!;
    press(section, 'Beside it');
    expect(ring.hasAttribute('data-on')).toBe(false);
    press(section, 'Out in the garden');
    expect(ring.hasAttribute('data-on')).toBe(true);
});

it('tells the same on Agents that ask and on Decisions, each with its own scene', () => {
    show('agent-communication', agents);
    const goat = open('answered', agents);
    press(goat, 'There it is');
    expect(goat.querySelector('.nf-q[data-on]')!.textContent).toContain('Kevin');
    show('decisions', decisions);
    const bag = open('to-read', decisions);
    expect(bag.querySelector('.bg-note')!.hasAttribute('data-on')).toBe(true);
    press(bag, 'Read it');
    expect(bag.querySelector('.bg-note')!.hasAttribute('data-on')).toBe(false);
    press(bag, 'Needs attention');
    expect(bag.querySelector('.bg-note')!.hasAttribute('data-on')).toBe(true);
});
