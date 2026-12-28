// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import secrets from '../../data/secrets.js';
import { renderEditorialHtml } from '../../editorialRenderer';

// Reduced motion: every press shows its result at once. The scenes read it when they load.
vi.hoisted(() => { Object.assign(globalThis, { matchMedia: () => ({ matches: true, addEventListener() {} }) }); });

beforeEach(() => {
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    document.body.innerHTML = renderEditorialHtml('secrets', secrets);
});
afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });

const open = (id: string) => {
    const section = document.getElementById(id)!;
    secrets.sections.find((s: { id: string }) => s.id === id).mount(section);
    return section;
};
const press = (section: Element, name: string) => [...section.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent!).includes(name))!.click();

it('keeps every chapter other pages and saved links point to', () => {
    for (const id of ['ecosystem', 'gets', 'connected', 'spotlights', 'saved-secrets', 'masked-approvals', 'onepassword', 'env-secrets', 'boundaries', 'secrets-tabs', 'e2ee-seat', 'everything-else', 'under-hood', 'faq']) expect(document.getElementById(id), id).not.toBeNull();
    for (const link of document.querySelectorAll('a[href^="#"]')) expect(document.getElementById(link.getAttribute('href')!.slice(1))).not.toBeNull();
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

it('gives a deploy key to the one server it was made for, and not to its twin', () => {
    const section = open('env-secrets');
    const fits = () => [...section.querySelectorAll('li[data-ok] b')].map((e) => e.textContent);
    press(section, 'web-prod-2');
    expect(fits()).toEqual([]);
    press(section, 'web-prod');
    expect(fits()).toEqual(['web-prod']);
});

it('says who keeps the key when sharing stops: only the one who got the value', () => {
    const section = open('boundaries');
    press(section, 'Stop sharing');
    const off = [...section.querySelectorAll('.di li')].map((li) => [li.querySelector('b')!.textContent, li.hasAttribute('data-off')]);
    expect(off).toEqual([['Maya', false], ['Jules', true], ['Ben', false], ['Priya', true]]);
});

it('asks before it shows a value, writes the look down and hides the value again', () => {
    const section = open('reveal');
    const oyster = section.querySelector<HTMLButtonElement>('.oy__s button')!, state = () => (oyster.parentElement as HTMLElement).dataset.s;
    oyster.click();
    expect(state()).toBe('ask');
    expect(section.querySelector('.oy__l li')!.textContent).not.toContain('You');
    oyster.click();
    expect(state()).toBe('open');
    expect(section.querySelector('.oy__l li')!.textContent).toContain('You showed it');
    oyster.dispatchEvent(new Event('blur'));
    expect(state()).toBe('shut');
});
