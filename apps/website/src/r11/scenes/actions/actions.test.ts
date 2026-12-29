// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import page from '../../data/actions.js';
import { renderEditorialHtml } from '../../editorialRenderer';

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });
const show = () => { document.body.innerHTML = renderEditorialHtml('actions', page); };

it('keeps every chapter a saved link points to, once', () => {
    show();
    for (const id of ['every-action', 'catalog', 'approvals', 'approval-reviewer', 'answer', 'answer-shots', 'answer-card', 'answer-allowed', 'your-actions', 'make-one', 'shortcuts', 'hold', 'everywhere']) expect(document.getElementById(id), id).not.toBeNull();
    const ids = [...document.querySelectorAll('[id]')].map((n) => n.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

/** A scene in its settled state, as somebody who asked for less motion sees it. */
async function settled(name: 'hoop' | 'dogs' | 'festival' | 'cucumber', host: string) {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, addListener: () => {} }));
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    Object.defineProperty(document, 'fonts', { configurable: true, value: { ready: new Promise(() => {}) } });
    vi.resetModules();
    const { mount } = await { hoop: () => import('./hoop.js'), dogs: () => import('./dogs.js'), festival: () => import('./festival.js'), cucumber: () => import('./cucumber.js') }[name]();
    show();
    const section = document.querySelector<HTMLElement>(host)!;
    mount(section);
    return section;
}
const button = (root: ParentNode, name: string) => [...root.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || b.textContent!).includes(name))!;

it('runs the same Action whoever throws it', async () => {
    const hero = await settled('hoop', '[data-hero-stage]'), board = () => hero.querySelector('.hp__b')!.textContent;
    button(hero, 'Your voice throws').click();
    expect(board()).toBe('Start reviewsaid out loud');
    button(hero, 'The command line throws').click();
    expect(board()).toBe('Start reviewrun from your terminal');
});

it('goes round Allowed, Ask first and Off, and offers OK only where it asks', async () => {
    const section = await settled('dogs', '#approvals'), dog = section.querySelectorAll<HTMLElement>('.dg__d')[0]!, rule = dog.querySelector<HTMLElement>('.dg__m')!, ok = dog.querySelector<HTMLButtonElement>('.dg__ok')!;
    expect([rule.textContent, ok.disabled]).toEqual(['Send a message to a SessionAllowed', true]);
    rule.click();
    expect([dog.dataset.is, ok.disabled]).toEqual(['ask', false]);
    rule.click();
    expect([dog.dataset.is, ok.disabled]).toEqual(['off', true]);
});

it('gives a band only for a yes that lasts, and takes them all back', async () => {
    const section = await settled('festival', '#answer'), bands = () => section.querySelectorAll('.fe__a[data-band]').length;
    expect(bands()).toBe(1);
    button(section, 'Approve').click();
    expect(bands()).toBe(2);
    button(section, 'Ask again').click();
    button(section, 'Approve').click();
    expect(bands()).toBe(2);
    button(section, 'Cut the bands').click();
    expect(bands()).toBe(0);
});

it('sends every request to you once the reviewer is off', async () => {
    const section = await settled('cucumber', '#approval-reviewer'), sw = section.querySelector<HTMLButtonElement>('[role="switch"]')!, line = () => section.querySelector('.cu__w')!.textContent;
    expect([sw.getAttribute('aria-checked'), line()]).toEqual(['true', 'Small ones get a yes, one at a time. The ones that matter come to you.']);
    sw.click();
    expect([sw.getAttribute('aria-checked'), line()]).toEqual(['false', 'Without the reviewer, every single one comes to you.']);
});
