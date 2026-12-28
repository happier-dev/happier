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
