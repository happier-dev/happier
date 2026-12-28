// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import sessions from '../../data/sessions.js';
import { renderEditorialHtml } from '../../editorialRenderer';
import { mount } from './places.js';

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });

it('has every chapter a jump link or a saved link points to', () => {
    document.body.innerHTML = renderEditorialHtml('sessions', sessions);
    const jumps = [...document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')].map((a) => a.getAttribute('href')!.slice(1));
    // Other pages and the docs link to these.
    for (const id of [...jumps, 'rich-transcript', 'controls', 'side-questions', 'agent-questions', 'side-chat', 'project-context', 'pick-up', 'same-setup', 'send-to-session', 'organize', 'bigger-jobs']) expect(document.getElementById(id), id).not.toBeNull();
});

it('reads completely before a script runs', () => {
    document.body.innerHTML = renderEditorialHtml('sessions', sessions);
    for (const text of ['Let people pick up their order on Sundays.', 'Run the checkout e2e suite when you are done.', 'Two fields. It fits on a small phone.', 'happier attach 8f2c', 'Here are 2 messages from Checkout retry.', '5 sessions in one studio.', 'Two didn’t arrive.', '6.2k of 8k', '90 sessions, sorted by project']) expect(document.body.textContent).toContain(text);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

it('takes one conversation from the desk to the phone, the terminal and the tablet', () => {
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {} }));
    document.body.innerHTML = renderEditorialHtml('sessions', sessions);
    mount(document.body);
    const scene = document.querySelector<HTMLElement>('.plc')!, places = [...scene.querySelectorAll<HTMLButtonElement>('.plc__k button')];
    const shown = () => [...scene.querySelectorAll<HTMLElement>('.plc__m > ol > li:not([hidden])')].map((n) => n.textContent);
    const seen = places.map((place) => { place.click(); expect(place.getAttribute('aria-pressed')).toBe('true'); return shown(); });
    // The next place always goes on from something you have just read.
    seen.slice(1).forEach((lines, i) => expect(lines.some((l) => seen[i]!.includes(l))).toBe(true));
    expect(seen[0]!.at(-1)).toContain('Sunday is in the calendar.');
    expect(seen[3]!.at(-1)).toContain('Holidays are out. 14 tests pass.');
});
