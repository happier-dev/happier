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
    for (const id of [...jumps, 'places', 'picker', 'topology', 'isolation', 'isolation-policy', 'project-files', 'pools', 'machine-pools', 'lazy-start', 'handoff', 'one-job', 'guard', 'share', 'temporary', 'security', 'remote-attach', 'vitals', 'fleet-tabs', 'under-hood']) expect(document.getElementById(id), id).not.toBeNull();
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
