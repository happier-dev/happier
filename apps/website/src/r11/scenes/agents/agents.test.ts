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
    for (const id of [...jumps, 'orchestrate', 'launch-profiles', 'subagents-vs-sessions', 'everything-else']) expect(document.getElementById(id), id).not.toBeNull();
});

it('reads completely before a script runs', () => {
    render();
    for (const text of ['Let people order a cake for Saturday.', 'Reviews the redirect', 'Everybody builds in a worktree of their own.', 'The code is back at turn 3.', 'Push to main?', 'Your Codex session is on maya@mayapark.dev.', 'happier attach']) expect(document.body.textContent).toContain(text);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

it('shows every agent on the roster in the opening and on the wall', () => {
    render();
    expect([...document.querySelectorAll<HTMLElement>('.cn [data-a]')].map((b) => b.dataset.a).sort()).toEqual(AGENT_ROSTER.map((a) => a.id).sort());
    const wall = [...document.querySelectorAll<HTMLElement>('#agents-wall canvas[data-mark]')].map((c) => c.dataset.mark);
    expect(wall.sort()).toEqual([...NAMED_AGENTS, ...REVIEW_ENGINES].map((a) => a.mark).concat('custom-acp').sort());
});
