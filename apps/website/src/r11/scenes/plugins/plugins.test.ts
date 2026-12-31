// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import plugins from '../../data/plugins.js';
import { renderEditorialHtml } from '../../editorialRenderer';

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });
const page = () => { document.body.innerHTML = renderEditorialHtml('plugins', plugins); };
/** A section with its scene running, as somebody who hasn't touched anything sees it. */
const section = (id: string) => {
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {} }));
    page();
    const el = document.getElementById(id)!;
    plugins.sections.find((s: { id: string }) => s.id === id).mount(el);
    return { el, button: (name: string) => [...el.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent)!.trim() === name)!, says: () => el.querySelector('.pl-s span')!.textContent };
};

it('has every chapter a jump link or a saved link points to', () => {
    page();
    const jumps = [...document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')].map((a) => a.getAttribute('href')!.slice(1));
    expect(jumps.length).toBeGreaterThan(5);
    // Other pages and the docs link to these.
    for (const id of [...jumps, 'configure-once', 'code-mode', 'plugin-ecosystem', 'store-overview', 'mcp-skills-depth', 'trust-boundary', 'sdk-spotlight', 'under-hood', 'faq']) expect(document.getElementById(id), id).not.toBeNull();
});

it('reads completely before a script runs', () => {
    page();
    for (const text of ['Set up MCP servers', 'A tool for every agent', 'Postgres is only for acme-web.', 'Every agent waits for your tap before it runs.', '6 model turns, 103 KB', 'return { suspect, ci, machines }', '0 tool definitions up front.', 'tables over 1M rows', 'Write release notes for {version}', 'in Codex, vps-fra', 'Everything else keeps standing.', "id: 'com.acme.release'", 'Plugins run as trusted code']) expect(document.body.textContent).toContain(text);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

it('shows one block for every built-in plugin, and pulls one out without the others', () => {
    const { el, button, says } = section('plugin-ecosystem');
    const blocks = [...el.querySelectorAll('.tw__t button')], out = () => blocks.filter((b) => b.getAttribute('aria-pressed') === 'false').map((b) => b.getAttribute('aria-label'));
    expect(el.querySelector('.ed-lede')!.textContent).toContain(`${blocks.length} built-in plugins`);
    expect(out()).toEqual(['Jira']);
    button('Slack').click();
    expect(out()).toEqual(['Slack', 'Jira']);
    expect(says()).toBe('Slack is out. Everything else keeps standing.');
    button('Slack').click();
    expect(out()).toEqual(['Jira']);
});

it('says what a tool may do when its light changes, and lets an asking one through once', () => {
    const { el, says } = section('tool-rules');
    const light = el.querySelector('[aria-label="GitHub merge_pull_request"]')!, on = () => light.querySelector('[aria-checked="true"]')!.textContent;
    expect(on()).toBe('Ask');
    light.querySelector('button')!.click();
    expect(on()).toBe('Off');
    expect(says()).toBe('merge_pull_request is Off. No agent sees it.');
    expect(el.querySelectorAll('[data-r="off"]')).toHaveLength(2);
});

it('keeps your line or takes theirs, one choice at a time', () => {
    const { el, says } = section('skills-updates');
    const [step] = el.querySelectorAll('[role="radiogroup"]');
    expect(says()).toBe('Your step, their new page. Both on one card.');
    step.querySelectorAll('button')[1].click();
    expect(says()).toBe('All theirs. Your own note goes.');
    expect(el.querySelector('.tn__v span:not([data-away])')!.textContent).toContain('500k rows');
});

it('adds up what you ask for, takes one of them back, and puts all of it back', () => {
    const { el, button, says } = section('ask'), app = el.querySelector('.pq')!, has = () => ['button', 'panel', 'step', 'look'].filter((k) => app.hasAttribute(`data-${k}`));
    button('Put it all back').click();
    expect(has()).toEqual([]);
    expect(says()).toContain('Back to how it was.');
    button('My orders beside the chat').click();
    expect(el.querySelector('.pq__you')!.textContent).toBe('Show me today’s orders beside every chat.');
    button('A button of my own').click();
    expect(has()).toEqual(['button', 'panel']);
    button('My orders beside the chat').click();
    expect(has()).toEqual(['button']);
});

it('grants every wish and says where it lands', () => {
    const { el } = section('wishes'), wishes = [...el.querySelectorAll<HTMLButtonElement>('.pw__l button')];
    expect(wishes).toHaveLength(12);
    for (const wish of wishes) {
        wish.click();
        expect(el.querySelector('.pw__got')!.textContent).toBe(wish.querySelector('b')!.textContent);
        expect(el.querySelector('.pw__ask')!.textContent).toBe(wish.querySelector('span')!.textContent);
    }
});

it('washes the paint off, and the face under it is the same', () => {
    const { el, button } = section('undo'), face = el.querySelector('.fp__face')!, before = face.innerHTML, painted = () => el.querySelector<SVGElement>('.fp__on')?.dataset.p;
    button('Pirate').click();
    expect(painted()).toBe('pirate');
    button('Wash it off').click();
    expect(painted()).toBeUndefined();
    expect(face.innerHTML).toBe(before);
});

it('lets as many people laugh as you tell', () => {
    const { el, button, says } = section('share'), laughing = () => el.querySelector<HTMLElement>('.ha')!.dataset.at;
    for (const [name, at, words] of [['Only me', 'me', 'on your computer'], ['My team', 'team', 'your own registry'], ['Everybody', 'all', 'npm']]) { button(name!).click(); expect(laughing()).toBe(at); expect(says()).toContain(words); }
});
