// @vitest-environment jsdom
import { ATMOSPHERE_PICTURES } from '@happier-dev/brand/atmosphere';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import littleThings from '../../data/little-things.js';
import { renderEditorialHtml } from '../../editorialRenderer';

beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {} }));
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    document.body.innerHTML = renderEditorialHtml('little-things', littleThings);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); document.body.innerHTML = ''; });

const mounted = (id: string) => {
    const section = document.getElementById(id)!;
    littleThings.sections.find((s: { id: string }) => s.id === id).mount(section);
    return section;
};
const button = (section: Element, name: string) => [...section.querySelectorAll('button')].find((b) => b.textContent!.trim() === name)!;

it('reads completely before a script runs, and every link inside the page has a place to go', () => {
    for (const a of document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')) expect(document.getElementById(a.getAttribute('href')!.slice(1)), a.href).not.toBeNull();
    expect(document.querySelectorAll('h1')).toHaveLength(1);
    expect(document.querySelectorAll('.ed-qa').length).toBeGreaterThanOrEqual(8);
    for (const text of ['percolating…', 'Good morning, Sam', 'Halden Foods', 'All tests pass.', 'Blink']) expect(document.body.textContent).toContain(text);
});

it('names the maker of every picture as the App does, and as many pictures as the App has', () => {
    const shown = [...document.querySelectorAll('.sk__s .ed-ghost')].map((s) => s.textContent!);
    expect(shown).toHaveLength(9);
    for (const words of shown) {
        const picture = ATMOSPHERE_PICTURES.find((p) => words.startsWith(`${p.title}.`))!;
        expect(words).toContain(`${picture.credit.author}, ${picture.credit.source}`);
    }
    expect(ATMOSPHERE_PICTURES).toHaveLength(19);
});

it('plays one tone when somebody is pressed, and only that one looks', () => {
    const section = mounted('sounds'), people = [...section.querySelectorAll('.bs__q li')];
    button(section, 'All the same').click();
    expect(people.every((p) => p.hasAttribute('data-ring'))).toBe(true);
    section.querySelector<HTMLButtonElement>('[data-sound="flutter"]')!.click();
    expect(people.filter((p) => p.hasAttribute('data-ring'))).toHaveLength(1);
    expect(section.textContent).toContain('Flutter. Only one of them looks.');
});

it('puts the word into the session’s row once it is guessed, and not before', () => {
    const section = mounted('words'), row = section.querySelector('.cha__row')!;
    expect(row.textContent).toContain('working…');
    button(section, 'Herding').click();
    expect(row.textContent).toContain('working…');
    button(section, 'Percolating').click();
    expect(row.textContent).toContain('percolating…');
});

it('hides the addresses and the private sessions, each with its own switch', () => {
    const section = mounted('screen'), el = section.querySelector<HTMLElement>('.mt')!;
    button(section, 'Hide account emails and IDs').click();
    expect(section.querySelector('.mt__u')!.textContent).not.toContain('maya@halden-foods.example');
    expect(section.querySelector('.mt__u')!.textContent).toContain('ma•••@h•••.example');
    expect(el.hasAttribute('data-tags')).toBe(false);
    button(section, 'Hide private sessions').click();
    expect(el.hasAttribute('data-tags')).toBe(true);
    expect(el.dataset.lean).toBe('0');
});
