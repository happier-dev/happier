// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import workflows from '../../data/workflows.js';
import { renderEditorialHtml } from '../../editorialRenderer';

// Reduced motion: every press shows its result at once. The scenes read it when they load.
vi.hoisted(() => { Object.assign(globalThis, { matchMedia: () => ({ matches: true, addEventListener() {} }) }); });

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });

it('has every chapter a jump link or a saved link points to', () => {
    document.body.innerHTML = renderEditorialHtml('workflows', workflows);
    const jumps = [...document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')].map((a) => a.getAttribute('href')!.slice(1));
    expect(jumps.length).toBeGreaterThan(10);
    // Other pages link to these.
    for (const id of [...jumps, 'one-run', 'automations-everywhere', 'action-checks', 'run-used', 'in-session', 'sentence', 'approvals', 'recipes', 'runs', 'code-step', 'why-it-ran']) expect(document.getElementById(id), id).not.toBeNull();
});

it('tells one story: an automation is a workflow that starts by itself', () => {
    document.body.innerHTML = renderEditorialHtml('workflows', workflows);
    const said = document.body.textContent!.replace(/\s+/g, ' ');
    for (const text of ['An automation in Happier is a workflow that starts by itself', 'One step is enough', 'There is only one thing: a Workflow']) expect(said).toContain(text);
    for (const label of document.querySelectorAll('.ed-eyebrow')) expect(['When it starts', 'What it does', 'What it did']).toContain(label.textContent!.trim());
});

it('reads completely before a script runs', () => {
    document.body.innerHTML = renderEditorialHtml('workflows', workflows);
    for (const text of ['and wait for my yes', 'A deploy fails', 'When this turn finishes', 'JSON.parse(steps.list.stdout)', 'Two updates are live, one waits in a Task.', 'a judge says done', '0 agent turns', 'All five passed. One pull request to read.', 'You started none of them.', 'The release notes are written. Publish them?', 'Two agents take opposing positions', 'Should the export keep emoji?', 'Find what broke', 'pnpm test --changed', 'It holds the notes for your review', 'An empty cart on retry is not covered', 'Try 2']) expect(document.body.textContent).toContain(text);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
    expect(document.querySelectorAll('.tn h3')).toHaveLength(10);
});

it('says every trigger, agent and place for results it can use', () => {
    document.body.innerHTML = renderEditorialHtml('workflows', workflows);
    const row = document.getElementById('workflows-wall')!.textContent!;
    for (const name of ['Schedules', 'GitHub', 'Sentry', 'PostHog', 'After a turn', 'Before & after Actions', 'Health checks & deploys', 'Databases', 'CI & CLI', 'Claude Code', 'Codex', 'Antigravity', 'OpenCode', 'Any agent', 'Discord', 'Telegram', 'Slack', 'Email']) expect(row).toContain(name);
});

it('says for everything that came by whether it ran, and why', () => {
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    document.body.innerHTML = renderEditorialHtml('workflows', workflows);
    const section = document.getElementById('why-it-ran')!;
    workflows.sections.find((s: { id: string }) => s.id === 'why-it-ran').mount(section);
    const garden = section.querySelector('.gdn__g')!, rows = [...section.querySelectorAll('button')];
    expect(rows.map((b) => b.querySelector('em')!.textContent)).toEqual(['Ran', 'Didn’t run', 'Didn’t run', 'Waits', 'Didn’t run']);
    rows[1].click();
    expect(garden.hasAttribute('data-lit')).toBe(false);
    rows[0].click();
    expect(garden.hasAttribute('data-lit')).toBe(true);
});

/** One section of the page, mounted and settled as reduced motion shows it; the canvas has no context here, words and controls do. */
function section(id: string) {
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    document.body.innerHTML = renderEditorialHtml('workflows', workflows);
    const el = document.getElementById(id)!;
    try { workflows.sections.find((s: { id: string }) => s.id === id).mount(el); } catch { /* no canvas in this environment */ }
    return el;
}

it('says for how many the added step still comes in time', () => {
    const el = section('change-steps'), text = el.textContent!.replace(/\s+/g, ' ');
    for (const t of ['Change your mind', '240 runners, and you see where each one is.', 'Cake for the', 'who are still to come', 'What’s done stays done', 'Change steps in this Run']) expect(text).toContain(t);
    expect([...el.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Put up a cake stand', 'Leave out the bananas']);
    expect(document.getElementById('many-pieces')!.textContent).toContain('181 of 240');
});

it('keeps how it worked, in four steps', () => {
    const el = section('keep-how');
    expect([...el.querySelectorAll('ol li span')].map((s) => s.textContent)).toEqual(['Corners into corners', 'Fold in the wavy side', 'In three', 'And once more']);
    expect(el.textContent).toContain('Next month, everybody can.');
});
