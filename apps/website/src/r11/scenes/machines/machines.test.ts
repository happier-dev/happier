// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import machines from '../../data/machines.js';
import { renderEditorialHtml } from '../../editorialRenderer';

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });

it('has every chapter a jump link or a saved link points to', () => {
    document.body.innerHTML = renderEditorialHtml('machines', machines);
    const jumps = [...document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')].map((a) => a.getAttribute('href')!.slice(1));
    expect(jumps.length).toBeGreaterThan(3);
    // Links from other pages and from before the live scenes land on the same subject.
    for (const id of [...jumps, 'places', 'picker', 'topology', 'isolation', 'isolation-policy', 'project-files', 'pools', 'machine-pools', 'lazy-start', 'handoff', 'one-job', 'guard', 'share', 'temporary', 'security', 'remote-attach', 'vitals', 'presets', 'fleet-tabs', 'under-hood']) expect(document.getElementById(id), id).not.toBeNull();
});

it('reads completely before a script runs', () => {
    document.body.innerHTML = renderEditorialHtml('machines', machines);
    for (const text of ['Fix the login redirect loop', 'Runs on Sam’s PC until the session stops', '2 changes you have read, in place', 'Standard preset', 'Not started', 'The whole Team, and people who join later', 'Allowed. Claude works as their user.', 'Room again. Nothing you use was stopped.', 'the grade could be anywhere from C to D', '5 sessions in vercel-1', 'Same session ID, all 142 messages']) expect(document.body.textContent, text).toContain(text);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

it('closes a gap only after you confirm, and grades what it knows', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, addListener: () => {} }));
    vi.resetModules();
    vi.useFakeTimers();
    const fence = await import('./fence.js');
    document.body.innerHTML = fence.html;
    fence.mount(document.body);
    const board = (i: number) => document.querySelectorAll('.fe li')[i], press = (i: number, name: string) => [...board(i).querySelectorAll('button')].find((b) => b.textContent === name)!.click();
    const sign = () => document.querySelector('.fe__g')!.textContent;
    expect(sign()).toContain('C–D');
    press(1, 'Review…');
    expect(board(1).textContent).toContain('Open it to this machine only?');
    expect(sign()).toContain('C–D');
    press(1, 'Cancel');
    expect(board(1).textContent).toContain('A private service is open to anyone');
    press(1, 'Review…');
    press(1, 'Confirm');
    vi.runAllTimers();
    expect(board(1).textContent).toBe('No private service is open to anyonePassed');
    expect(sign()).toContain('B–C');
    press(3, 'Check again');
    vi.runAllTimers();
    expect(sign()).toContain('1 thing to fix.');
    press(5, 'Review…');
    press(5, 'Confirm');
    vi.runAllTimers();
    expect(sign()).toBe('ANothing to fix. Every check passed.');
    vi.useRealTimers();
});

it('gives a computer that has something already no second one', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, addListener: () => {} }));
    vi.stubGlobal('IntersectionObserver', class { constructor(private seen: (entries: { isIntersecting: boolean }[]) => void) {} observe() { this.seen([{ isIntersecting: true }]); } });
    let frame: ((now: number) => void) | undefined;
    vi.stubGlobal('requestAnimationFrame', (run: (now: number) => void) => { frame = run; return 1; });
    vi.resetModules();
    const bar = await import('./noodles.js');
    document.body.innerHTML = bar.html;
    bar.mount(document.body);
    let clock = performance.now();
    const play = (seconds: number) => { for (let i = 0; i < seconds * 25; i += 1) { clock += 40; const run = frame!; run(clock); } };
    const egg = (k: number) => document.querySelectorAll<SVGElement>('.nb__b')[k]!.querySelector<SVGElement>('[data-w="1"]')!.style.transform, waits = (k: number) => Number.parseFloat(egg(k).slice('translateY('.length)) === -290;
    play(1);
    // The first one has been served, the last one brought its own, and the three between them wait for the same.
    expect([0, 1, 2, 3, 4].map(waits)).toEqual([false, true, true, true, false]);
    document.querySelector('button')!.click();
    play(3);
    expect([0, 1, 2, 3, 4].map(waits)).toEqual([false, false, false, false, false]);
    expect(document.querySelector('.nb__a')!.firstElementChild!.textContent).toContain('one order');
});
