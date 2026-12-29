// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { AGENT_ROSTER, NAMED_AGENTS, REVIEW_ENGINES } from '../../agentRoster';
import agents from '../../data/agents.js';
import { renderEditorialHtml } from '../../editorialRenderer';

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });
const render = () => { document.body.innerHTML = renderEditorialHtml('agents', agents); };

it('has every chapter a jump link or a saved link points to', () => {
    render();
    const jumps = [...document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')].map((a) => a.getAttribute('href')!.slice(1));
    expect(jumps.length).toBeGreaterThan(10);
    // Other pages and the docs link to these.
    for (const id of [...jumps, 'orchestrate', 'how-agents-work', 'make-coordinator', 'launch-profiles', 'capture', 'subagents-vs-sessions', 'maker-clouds', 'which-agent', 'everything-else']) expect(document.getElementById(id), id).not.toBeNull();
});

it('reads completely before a script runs', () => {
    render();
    for (const text of ['Let people order a cake for Saturday.', 'It starts with a recap of what came before.', 'Reviews the redirect', 'No blocking issues.', 'One page. The lead has marked it ready for your review.', 'The code is back at turn 3.', 'Push to main?', 'Your Codex session is on maya@mayapark.dev.', 'happier attach', 'A report, then your review', 'No blocking findings', '3 sessions under release-train.', 'Review on build-01', 'The box is narrower than the number.', 'This session runs through ChatGPT / Codex', 'We’re closed on Sundays!', 'isn’t end-to-end encrypted']) expect(document.body.textContent).toContain(text);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

it('gives every control of the live scenes a name of its own', () => {
    render();
    const nameless = [...document.querySelectorAll<HTMLElement>(['knt', 'kng', 'lke', 'shp', 'fld', 'hng', 'nws', 'rpw', 'snp', 'scn', 'wlt'].map((s) => `.${s} button`).join())].filter((b) => !(b.getAttribute('aria-label') || b.textContent!.trim()));
    expect(document.querySelectorAll('.kng button').length).toBe(NAMED_AGENTS.length - 1);
    expect(nameless).toEqual([]);
});

it('shows every agent on the roster in the opening and on the wall', () => {
    render();
    expect([...document.querySelectorAll<HTMLElement>('.cn [data-a]')].map((b) => b.dataset.a).sort()).toEqual(AGENT_ROSTER.map((a) => a.id).sort());
    const wall = [...document.querySelectorAll<HTMLElement>('#agents-wall canvas[data-mark]')].map((c) => c.dataset.mark);
    expect(wall.sort()).toEqual([...NAMED_AGENTS, ...REVIEW_ENGINES].map((a) => a.mark).concat('custom-acp').sort());
});

it('calls in the boat you press, and only its maker hears it', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, addListener: () => {} }));
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    vi.resetModules();
    const { mount } = await import('./lake.js');
    render();
    const section = document.querySelector<HTMLElement>('#maker-clouds')!, now = () => [...section.querySelectorAll('.lke__l [data-w="now"] small, .lke__h [data-hears] b')].map((n) => n.textContent);
    mount(section);
    expect(now()).toEqual(['Cursor Cloud', 'Cursor Cloud']);
    section.querySelector<HTMLButtonElement>('[aria-label="Call Devin"]')!.click();
    expect(now()).toEqual(['Devin Cloud', 'Devin Cloud']);
    expect(section.querySelector('.lke__a')!.textContent).toContain('Eleven are in.');
});
