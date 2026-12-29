// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import design from '../../data/design.js';
import { renderEditorialHtml } from '../../editorialRenderer';

beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {} }));
    document.body.innerHTML = renderEditorialHtml('design', design);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); document.body.innerHTML = ''; });

const mounted = (id: string) => {
    const section = document.getElementById(id)!;
    design.sections.find((s: { id: string }) => s.id === id).mount(section);
    return section;
};
const press = (root: Element, selector: string) => root.querySelector<HTMLButtonElement>(selector)!.click();

it('has every chapter a saved link points to, and reads completely before a script runs', () => {
    for (const id of ['canvas', 'one-canvas', 'side-chat-canvas', 'design-system', 'breakpoints', 'variants', 'export', 'insert-assets', 'media-and-assets', 'reviews', 'in-the-repo', 'community-sharing', 'figma', 'figma-import', 'faq']) expect(document.getElementById(id), id).not.toBeNull();
    expect(document.querySelectorAll('h1')).toHaveLength(1);
    for (const text of ['A poster for a night swim', 'separate Judge', 'DESIGN.md', '834 × 1194', '1080 × 1350', 'CC BY 4.0', 'Remove background', 'SwimPoster.tsx', 'Duplicate to my Works', '184']) expect(document.body.textContent).toContain(text);
});

it('mixes a page from three ribbons, says who drew each part, and hands it over', () => {
    const section = mounted('variants'), says = () => section.querySelector('.mx__say')!.textContent;
    const before = says();
    press(section, '[data-row="0"] button');
    expect(says()).not.toBe(before);
    press(section, '.mx__go');
    expect(section.querySelector('.mx__k p')!.textContent).toContain('Claude Code has it');
});

it('changes the layer that was chosen, and takes back only the last change', () => {
    const section = mounted('one-canvas'), poster = section.querySelector('.dw--swim')!;
    for (const id of ['moon', 'water']) { press(section, `[data-layer="${id}"]`); press(section, '[data-ask]'); vi.advanceTimersByTime(1000); }
    expect([...poster.classList]).toEqual(expect.arrayContaining(['is-moon', 'is-water']));
    press(section, '[data-undo]');
    expect(poster.classList.contains('is-water')).toBe(false);
    expect(poster.classList.contains('is-moon')).toBe(true);
});

it('writes one headline into every frame of the campaign', () => {
    const section = mounted('media-and-assets'), input = section.querySelector('input')!;
    input.value = 'Hello summer'; input.dispatchEvent(new Event('input'));
    const heads = [...section.querySelectorAll('[data-head]')].map((h) => h.textContent);
    expect(heads.length).toBeGreaterThan(8);
    expect(new Set(heads)).toEqual(new Set(['Hello summer']));
});

it('changes nothing in a shared design until somebody accepts, and leaves it alone after a no', () => {
    const section = mounted('reviews'), piece = (i: number) => section.querySelectorAll<HTMLElement>('.tl__p')[i]!;
    expect(piece(0).dataset.state).toBe('open');
    press(section, '[data-yes]');
    expect(piece(0).dataset.state).toBe('yes');
    piece(1).querySelector('button')!.click();
    press(section, '[data-no]');
    expect(piece(1).dataset.state).toBe('no');
});

it('gives code to copy for a code format, and a file for a picture', () => {
    const section = mounted('export'), copy = () => section.querySelector<HTMLButtonElement>('[data-copy]')!.hidden;
    press(section, '[data-id="vue"]'); vi.advanceTimersByTime(1000);
    expect(section.querySelector('pre')!.textContent).toContain('<template>');
    expect(copy()).toBe(false);
    press(section, '[data-id="pdf"]'); vi.advanceTimersByTime(1000);
    expect(section.querySelector('.vm__pic')!.textContent).toContain('managed Chromium');
    expect(copy()).toBe(true);
});

it('turns a listing into your own copy that can be renamed', () => {
    const section = mounted('community-sharing');
    press(section, '[data-dzp-use]');
    expect(section.textContent).toContain('In your Works · editable copy');
    expect(section.querySelector<HTMLElement>('[data-dzp-hl]')!.contentEditable).toBe('true');
});

it('shows the design and the code of one pull request, and who changed which', () => {
    const section = mounted('in-the-repo');
    expect(section.textContent).toContain('.happier/designs/burger/');
    press(section, '.dbu__k button:nth-child(3)');
    expect(section.querySelector('.dbu__b span')!.textContent).toBe('No onions on mine.');
    expect(section.querySelector('.dbu__pr span')!.textContent).toBe('Open');
});
