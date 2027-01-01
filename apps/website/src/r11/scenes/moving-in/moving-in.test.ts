// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import page from '../../data/moving-in.js';
import { renderEditorialHtml } from '../../editorialRenderer';
import { NATIVE_HISTORY_AGENT_COUNT } from '../../generated/bundled-plugins';

const draw = () => { document.body.innerHTML = renderEditorialHtml('moving-in', page); };
afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });

const CHAPTERS = ['chats', 'carry-on', 'tools', 'sign-ins', 'look', 'every-device', 'leave', 'what-comes-along', 'faq'];
it('has every chapter, every id once, and every jump lands', () => {
    draw();
    const jumps = [...document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')].map((a) => a.getAttribute('href')!.slice(1));
    for (const id of [...CHAPTERS, ...jumps]) expect(document.getElementById(id), id).not.toBeNull();
    const ids = [...document.querySelectorAll('[id]')].map((n) => n.id);
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
});

it('reads completely before a script runs, and names every control', () => {
    draw();
    expect(document.querySelectorAll('h1')).toHaveLength(1);
    const text = document.body.textContent!;
    for (const words of [`${NATIVE_HISTORY_AGENT_COUNT} coding agents`, 'Import and take over', 'Original left untouched', 'Found on your machines', 'Markdown or JSON']) expect(text).toContain(words);
    expect(text).not.toMatch(/coming soon|experimental|\bbeta\b|in development|happier\.dev\/install/i);
    for (const b of document.querySelectorAll('.ed button')) expect(b.textContent!.trim() || b.getAttribute('aria-label'), b.outerHTML).toBeTruthy();
});

const SCENES = { chats: () => import('./found.js'), 'carry-on': () => import('./chess.js'), tools: () => import('./thaw.js'), look: () => import('./dip.js'), 'every-device': () => import('./strings.js'), leave: () => import('./boxes.js') };
/** A scene as somebody who asked for less motion sees it: settled, and it answers at once. */
async function settled(id: keyof typeof SCENES) {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, addListener: () => {} }));
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    vi.resetModules();
    const { mount } = await SCENES[id]();
    draw();
    const section = document.getElementById(id)!;
    mount(section);
    return section;
}
const press = (root: ParentNode, name: string) => [...root.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || b.textContent!).includes(name))!.click();
const says = (root: ParentNode) => root.querySelector('.mi-say > span')!.textContent!;

it('offers to take over only where the agent’s own chats allow it', async () => {
    const section = await settled('chats'), choices = () => [...section.querySelectorAll('.fd__o b')].map((b) => b.textContent);
    expect(choices()).toEqual(['Take over', 'Import and take over', 'Import only']);
    press(section, 'Cursor');
    expect(choices()).toEqual(['Import only', 'Import into Codex']);
    expect(section.querySelector('.fd__a')!.textContent).toContain('Cursor');
});

it('leaves the old board as it is when the game is copied', async () => {
    const section = await settled('carry-on'), pieces = (table: string) => section.querySelectorAll(`.cs__${table} .cs-p:not([data-off])`).length;
    press(section, 'Copy it to my table');
    expect(pieces('yours')).toBe(pieces('old'));
    press(section, 'Look on');
    expect(pieces('yours')).toBe(0);
    expect(pieces('old')).toBeGreaterThan(6);
});

it('finds what lies in one garden, and leaves it there', async () => {
    const section = await settled('tools'), found = () => section.querySelectorAll('.th__g[data-on]').length;
    expect(found()).toBe(3);
    press(section, 'studio-mac');
    expect(section.querySelectorAll('.th__g .th-x')).toHaveLength(12);
    expect(says(section)).toContain('studio-mac');
});

it('dips the app into a theme, moves every puppet at once, and packs one more box', async () => {
    const look = await settled('look');
    press(look, 'Monokai');
    expect(look.querySelector('.dp')!.getAttribute('data-theme-id')).toBe('monokai');
    const strings = await settled('every-device');
    press(strings, 'A skill');
    expect([...strings.querySelectorAll('.pu__p')].map((p) => p.getAttribute('data-has'))).toEqual(['skill', 'skill', 'skill']);
    const door = await settled('leave'), boxes = () => door.querySelectorAll('.bx__b:not([data-off])').length, before = boxes();
    press(door, 'That’s enough');
    expect(boxes()).toBeLessThan(before);
});
