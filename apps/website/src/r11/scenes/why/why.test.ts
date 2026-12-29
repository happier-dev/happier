// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import why from '../../data/why.js';
import { renderEditorialHtml } from '../../editorialRenderer';

const open = () => { document.body.innerHTML = renderEditorialHtml('why', why); return document.body.textContent!.replace(/\s+/g, ' '); };
const section = (id: string) => document.getElementById(id)!;
const mount = (id: string) => { const el = section(id); why.sections.find((s: { id: string }) => s.id === id).mount(el); return el; };
const button = (el: Element, text: string, nth = 0) => [...el.querySelectorAll('button')].filter((b) => b.textContent!.trim() === text)[nth]!;
/** A browser that never says something came into view, unless the test does. */
const watch = () => { const calls: Array<(e: unknown[]) => void> = []; vi.stubGlobal('IntersectionObserver', class { constructor(fn: (e: unknown[]) => void) { calls.push(fn); } observe() {} disconnect() {} }); return calls; };
afterEach(() => { document.body.innerHTML = ''; vi.unstubAllGlobals(); });

/** The addresses the page has always had, in the order of today. */
const REASONS = ['terminal', 'switch', 'accounts', 'once', 'secrets-plugins', 'pocket', 'screen', 'hands-free', 'workflows', 'reviews', 'loop', 'actions', 'sandboxes', 'sync-pools', 'ship', 'people', 'sharing', 'boards-widgets', 'taste', 'yours'];

it('gives every reason its number, its line in the short version and its line in the sum', () => {
    open();
    expect(document.querySelectorAll('h1')).toHaveLength(1);
    REASONS.forEach((id, i) => {
        expect(section(id).querySelector('h2 .wy-n text')!.textContent, id).toBe(String(i + 1));
        expect(section('reasons').querySelectorAll(`a[href="#${id}"]`), id).toHaveLength(1);
        expect(section('total').querySelectorAll(`a[href="#${id}"]`), id).toHaveLength(1);
    });
    for (const id of ['minus', 'total']) expect(section(id)).not.toBeNull();
});

it('names every control', () => {
    open();
    const unnamed = [...document.querySelectorAll('button, input')].filter((b) => !(b.getAttribute('aria-label') || b.textContent)!.trim());
    expect(unnamed).toHaveLength(0);
});

it('fixes in round two what somebody chose, and leaves the rest', () => {
    watch(); open();
    const el = mount('reviews'), root = el.querySelector('.wy-date')!;
    button(el, 'Leave it', 0).click();
    button(el, 'Fix what I chose').click();
    expect(root.hasAttribute('data-teeth')).toBe(false);
    expect(root.hasAttribute('data-tag')).toBe(true);
    expect(root.hasAttribute('data-socks')).toBe(false);
    expect(el.querySelector('.wy-say')!.textContent).toContain('three are gone');
});

it('measures the strip of phones only while it is near', () => {
    const calls = watch(); open();
    vi.stubGlobal('requestAnimationFrame', (fn: () => void) => { fn(); return 0; });
    const wall = mount('pocket').querySelector('.wy-wall')!, measured = vi.spyOn(wall, 'getBoundingClientRect');
    window.dispatchEvent(new Event('scroll'));
    expect(measured).not.toHaveBeenCalled();
    calls.forEach((fn) => fn([{ isIntersecting: true }]));
    window.dispatchEvent(new Event('scroll'));
    expect(measured).toHaveBeenCalled();
});
