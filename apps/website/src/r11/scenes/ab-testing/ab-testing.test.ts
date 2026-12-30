// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import abTesting from '../../data/ab-testing.js';
import { renderEditorialHtml } from '../../editorialRenderer';

let frames: FrameRequestCallback[] = [], now = 0;
beforeEach(() => {
    frames = []; now = 0;
    vi.stubGlobal('IntersectionObserver', class { constructor(private seen: (es: { isIntersecting: boolean }[]) => void) {} observe() { this.seen([{ isIntersecting: true }]); } });
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {} }));
    vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => frames.push(f));
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    Object.defineProperty(document, 'fonts', { configurable: true, value: { ready: new Promise(() => {}) } });
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    document.body.innerHTML = renderEditorialHtml('ab-testing', abTesting);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.innerHTML = ''; });

const mounted = (id: string) => { const host = document.getElementById(id)!; abTesting.sections.find((s: { id: string }) => s.id === id).mount(host); return host; };
const press = (host: Element, selector: string) => host.querySelector<HTMLButtonElement>(selector)!.click();
/** Lets a scene play for so many seconds. */
const play = (seconds: number) => { for (let i = 0; i < seconds * 20; i += 1) { now += 50; const due = frames; frames = []; due.forEach((f) => f(now)); } };

it('has every chapter, one h1, and reads completely before a script runs', () => {
    for (const id of ['versions', 'built', 'who', 'dates', 'read', 'result', 'limits', 'end', 'rounds', 'more', 'details', 'faq']) expect(document.getElementById(id), id).not.toBeNull();
    expect(document.querySelectorAll('h1')).toHaveLength(1);
    for (const text of ['About 5 of 100 visitors ordered instead of 3, from 3,700 visitors each.', 'notice or their consent', '1,200', '4,200', '42,000', '21 January']) expect(document.body.textContent).toContain(text);
});

it('says the same 5 and 3 in 100 is a winner with many visitors and nothing with few', () => {
    const host = mounted('result'), title = () => host.querySelector('[data-title]')!.textContent, ranges = () => [...host.querySelectorAll('[data-range]')].map((n) => n.textContent!.match(/[\d.]+/g)!.map(Number));
    expect(title()).toBe('B is better');
    expect(ranges()[0]![1]).toBeLessThan(ranges()[1]![0]!);
    press(host, '.ab-k button:nth-child(2)');
    expect(title()).toContain('Too few');
    expect(ranges()[0]![1]).toBeGreaterThan(ranges()[1]![0]!);
    press(host, '.ab-k button:nth-child(4)');
    expect(host.querySelector('[data-text]')!.textContent).toContain('The original stays');
});

it('brings the original back by itself, at once when you stop, and never when you keep the version', () => {
    const host = mounted('end'), state = () => host.querySelector<HTMLElement>('.cc')!.dataset.state;
    play(1); expect(state()).toBe('ride');
    play(3); expect(state()).toBe('end');
    press(host, '[data-a="keep"]'); play(6); expect(state()).toBe('ride');
    press(host, '[data-a="stop"]'); play(0.5); expect(state()).toBe('end');
    expect(host.querySelector('.ab-t')!.textContent).toContain('visitors see the original');
});

it('keeps the size and the stain apart: only the version that breaks nothing is one to keep', () => {
    const host = mounted('limits'), marks = () => [...host.querySelectorAll<HTMLElement>('.jw__b li')].map((n) => n.dataset.ok);
    press(host, '[data-r="b"]'); play(1.5); expect(marks()).toEqual(['true', 'false']);
    press(host, '[data-r="c"]'); play(1.5); expect(marks()).toEqual(['true', 'true']);
});

it('goes through what differs from the design one by one, and only repairs what you ask for', () => {
    const host = mounted('built'), hotel = host.querySelector('.bh')!, says = () => host.querySelector('.ab-t')!.textContent;
    expect(says()).toContain('1 of 4');
    for (let i = 0; i < 3; i += 1) press(host, '[data-do="fix"]');
    press(host, '[data-do="fine"]');
    expect([...hotel.classList]).toEqual(expect.arrayContaining(['is-e', 'is-palm', 'is-pool']));
    expect(hotel.classList.contains('is-door')).toBe(false);
    expect(says()).toContain('The guests can come');
});
