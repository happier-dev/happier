// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import dataViews from '../../data/data-views.js';
import { renderEditorialHtml } from '../../editorialRenderer';

beforeEach(() => {
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {} }));
    document.body.innerHTML = renderEditorialHtml('data-views', dataViews);
});
afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });

it('keeps the places other pages link to and reads completely before a script runs', () => {
    for (const id of ['start', 'use-it', 'board', 'ask', 'hear-about-it', 'alert', 'report', 'who', 'faq']) expect(document.getElementById(id), id).not.toBeNull();
    for (const text of ['Everyone reads the version Nora checked.', 'A query on billing_dev, verified by Nora Vance', '1,284 signups so far.', 'Once in the last 30 days, on Tuesday']) expect(document.body.textContent).toContain(text);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

it('changes nobody else’s number when you change yours', () => {
    const stage = document.querySelector<HTMLElement>('[data-hero-stage]')!;
    HTMLElement.prototype.animate = vi.fn();
    dataViews.hero.mount(stage);
    const act = stage.querySelector<HTMLButtonElement>('.go')!;
    act.click(); // count
    act.click(); // checked
    act.click(); // your own draft
    expect(stage.querySelector('.jr')!.getAttribute('data-s')).toBe('draft');
    expect(stage.querySelector('[data-you] b')!.textContent).toBe('$51,640');
    expect(stage.querySelector('.jr__n b')!.textContent).toBe('$48,210');
});

it('shows for every number the source it comes from', () => {
    const section = document.getElementById('use-it')!;
    dataViews.sections.find((s: { id: string }) => s.id === 'use-it').mount(section);
    const source = (what: string) => { [...section.querySelectorAll('button')].find((b) => b.textContent!.includes(what))!.click(); return section.querySelector('li[data-on] b')!.textContent; };
    expect(['Signups', 'MRR', 'Checkout conversion', 'Largest team', 'Failed payments'].map(source)).toEqual(['The signups of acme-web', 'MRR by month', 'The checkout funnel', 'Active paid teams', 'Failed payments, last 7 days']);
});
