// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import why from '../../data/why.js';
import { renderEditorialHtml } from '../../editorialRenderer';

const open = () => { document.body.innerHTML = renderEditorialHtml('why', why); return document.body.textContent!.replace(/\s+/g, ' '); };
const section = (id: string) => document.getElementById(id)!;
const mount = (id: string) => { const el = section(id); why.sections.find((s: { id: string }) => s.id === id).mount(el); return el; };
const button = (el: Element, text: string, nth = 0) => [...el.querySelectorAll('button')].filter((b) => b.textContent!.trim() === text)[nth]!;
const line = (el: Element) => el.querySelector('.wy-say')!.textContent!;
/** A browser that never says something came into view, unless the test does. */
const watch = () => { const calls: Array<(e: unknown[]) => void> = []; vi.stubGlobal('IntersectionObserver', class { constructor(fn: (e: unknown[]) => void) { calls.push(fn); } observe() {} disconnect() {} }); return calls; };
/** A browser whose frames come when the test asks: `play(seconds)` runs what is on screen for that long. */
const film = () => {
    const calls = watch(); let next: ((t: number) => void) | null = null, now = 0;
    vi.stubGlobal('requestAnimationFrame', (fn: (t: number) => void) => { next = fn; return 1; }); vi.spyOn(performance, 'now').mockImplementation(() => now);
    return (seconds: number) => { calls.forEach((fn) => fn([{ isIntersecting: true }])); for (let i = 0; i < seconds * 25; i++) { now += 40; const fn = next; next = null; fn?.(now); } };
};
afterEach(() => { document.body.innerHTML = ''; vi.restoreAllMocks(); vi.unstubAllGlobals(); });

/** The reasons in the order of the page: whatever stands between the short version and "may not be for you". */
const REASONS: string[] = why.sections.map((s: { id: string }) => s.id).filter((id: string) => !['reasons', 'minus', 'total'].includes(id));
/** Addresses that were on this page before and have to go on working. */
const KEPT = ['terminal', 'switch', 'accounts', 'once', 'secrets-plugins', 'pocket', 'screen', 'hands-free', 'workflows', 'reviews', 'loop', 'actions', 'sandboxes', 'sync-pools', 'ship', 'people', 'sharing', 'boards-widgets', 'taste', 'yours'];

it('gives every reason its number, its thing in the short version and its line in the sum', () => {
    const text = open();
    expect(document.querySelectorAll('h1')).toHaveLength(1);
    expect(REASONS).toEqual(expect.arrayContaining(KEPT));
    REASONS.forEach((id, i) => {
        expect(section(id).querySelector('h2 .wy-n text')!.textContent, id).toBe(String(i + 1));
        const short = section('reasons').querySelectorAll(`a[href="#${id}"]`);
        expect(short, id).toHaveLength(1);
        expect(short[0]!.querySelector('svg')!.childElementCount, id).toBeGreaterThan(0);
        expect(short[0]!.querySelector('span')!.textContent!.length, id).toBeGreaterThan(20);
        expect(section('total').querySelectorAll(`a[href="#${id}"]`), id).toHaveLength(1);
    });
    expect(section('reasons').querySelectorAll('li a')).toHaveLength(REASONS.length);
    for (const id of ['minus', 'total']) expect(section(id)).not.toBeNull();
    expect(text).not.toContain('undefined');
});

it('names every control', () => {
    open();
    const unnamed = [...document.querySelectorAll('button, input')].filter((b) => !(b.getAttribute('aria-label') || b.textContent)!.trim());
    expect(unnamed).toHaveLength(0);
});

it('lets a thing on the blankets say its sentence when somebody reaches it with the keyboard', () => {
    watch(); open();
    const el = mount('reasons'), [first, second] = el.querySelectorAll('li a');
    first!.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    second!.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    expect(first!.hasAttribute('data-on')).toBe(false);
    expect(second!.hasAttribute('data-on')).toBe(true);
});

it('asks you one thing after the hall is empty, and does what you say', () => {
    const play = film(); open();
    const el = mount('swarm');
    expect(button(el, 'Wake him').disabled).toBe(true);
    play(4);
    expect(line(el)).toContain('that one is yours');
    button(el, 'Let him sleep').click(); play(0.2);
    expect(line(el)).toContain('He sleeps on');
});

it('takes back the book that broke the egg, and keeps the best one', () => {
    const play = film(); open();
    const el = mount('goals'), go = button(el, 'One more book');
    go.click(); go.click(); go.click(); play(3);
    expect(line(el)).toContain('taken back');
    go.click(); play(3);
    expect(line(el)).toContain('3.1 metres');
    expect(line(el)).toContain('the best one');
});

it('remembers the new name after you answered once', () => {
    const play = film(); open();
    const el = mount('bots');
    play(4);
    expect(line(el)).toContain('It asks you, once');
    button(el, 'Leave it with Ana').click(); play(0.2);
    expect(line(el)).toContain('From now on it knows');
    play(11);
    expect(el.querySelector('.wy-round__b')!.textContent).toBe('Quillfeather: leave it with Ana.');
});

it('answers for the project what the pressed page knows', () => {
    watch(); open();
    const el = mount('project');
    button(el, 'Deployments').click();
    expect(el.querySelector('.wy-pj__q')!.textContent).toContain('What is live?');
    const shown = [...el.querySelectorAll<HTMLElement>('.wy-pj__b > div')].filter((d) => !d.hidden);
    expect(shown).toHaveLength(1);
    expect(shown[0]!.textContent).toContain('Production');
});

it('writes in words what somebody showed with the hands', () => {
    watch(); open();
    const el = mount('questions'), input = el.querySelector('input')!;
    input.value = '240'; input.dispatchEvent(new Event('input'));
    expect(line(el)).toBe('Your answer: 240 cm. As long as the boat.');
});

it('fixes in round two what somebody chose, and leaves the rest', () => {
    watch(); open();
    const el = mount('reviews'), root = el.querySelector('.wy-date')!;
    button(el, 'Leave it', 0).click();
    button(el, 'Fix what I chose').click();
    expect(root.hasAttribute('data-teeth')).toBe(false);
    expect(root.hasAttribute('data-tag')).toBe(true);
    expect(root.hasAttribute('data-socks')).toBe(false);
    expect(line(el)).toContain('three are gone');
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
