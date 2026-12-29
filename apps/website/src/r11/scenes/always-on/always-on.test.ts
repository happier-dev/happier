// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import alwaysOn from '../../data/always-on.js';
import { renderEditorialHtml } from '../../editorialRenderer';

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });
const page = () => { document.body.innerHTML = renderEditorialHtml('always-on', alwaysOn); };

it('has every chapter a jump link or a saved link points to', () => {
    page();
    const jumps = [...document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')].map((a) => a.getAttribute('href')!.slice(1));
    for (const id of [...jumps, 'receive', 'wake', 'fresh-sandbox', 'everything-off', 'restart', 'monitors', 'secrets', 'where', 'faq']) expect(document.getElementById(id), id).not.toBeNull();
    const ids = [...document.querySelectorAll('[id]')].map((n) => n.id);
    expect(new Set(ids).size).toBe(ids.length);
});

it('reads completely before a script runs', () => {
    page();
    for (const text of ['Pull request #482 opened on fathom/web', 'Checkout returns 500s since the last deploy', 'rotated the Stripe webhook secret', 'no machine from the preset was free', 'api.fathom.dev/health', 'nightly-backup', 'vps-ams']) expect(document.body.textContent).toContain(text);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

/** A scene in its settled state, as somebody who asked for less motion sees it. */
async function settled(name: 'castle' | 'castles' | 'lobby' | 'neighbour' | 'reflex') {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, addListener: () => {} }));
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    Object.defineProperty(document, 'fonts', { configurable: true, value: { ready: new Promise(() => {}) } });
    vi.resetModules();
    const { mount } = await { castle: () => import('./castle.js'), castles: () => import('./castles.js'), lobby: () => import('./lobby.js'), neighbour: () => import('./neighbour.js'), reflex: () => import('./reflex.js') }[name]();
    page();
    const section = name === 'lobby' ? document.querySelector('.ed-hero')! : document.getElementById({ castle: 'everything-off', castles: 'wake', neighbour: 'secrets', reflex: 'monitors' }[name])!;
    mount(section);
    return section;
}
const button = (root: ParentNode, name: string) => [...root.querySelectorAll('button')].find((b) => b.textContent!.includes(name))!;

it('says how each guest of the night was answered', async () => {
    const section = await settled('lobby');
    button(section, 'Schedule').click();
    expect(section.querySelector('.hl__q')!.textContent).toContain('Morning brief for the ops team');
    expect(section.querySelector('.hl__a')!.textContent).toContain('#ops on Slack');
});

it('shows the Run instead of the chat when the machine is made from a preset', async () => {
    const section = await settled('castles'), chat = section.querySelector<HTMLElement>('.ca__chat')!, run = section.querySelector<HTMLElement>('.ca__run')!;
    expect([chat.hidden, run.hidden]).toEqual([false, true]);
    button(section, 'A new one from a preset').click();
    expect([chat.hidden, run.hidden]).toEqual([true, false]);
});

it('keeps the garage shut while only your devices can read the key', async () => {
    const section = await settled('neighbour'), scene = section.querySelector('.nb')!;
    expect(scene.hasAttribute('data-open')).toBe(true);
    button(section, 'End-to-end encrypted').click();
    expect(scene.hasAttribute('data-open')).toBe(false);
    expect(section.querySelector('.ao-t span')!.textContent).toContain('from the next job');
});

it('alerts after the third failed check, and is quiet when the server is back', async () => {
    const section = await settled('reflex'), scene = section.querySelector('.rx')!;
    button(section, 'Take api.fathom.dev down').click();
    expect(scene.hasAttribute('data-rang')).toBe(true);
    expect(section.querySelector('[data-n="0"] [data-say]')!.textContent).toBe('No answer · 3 failed');
    button(section, 'Bring it back up').click();
    expect(scene.hasAttribute('data-rang')).toBe(false);
});

it('posts the letter you signed, and leaves the other one on your bed', async () => {
    const section = await settled('castle'), said = () => section.querySelector('.ao-t span')!.textContent;
    expect(said()).toContain('The other one waits until you have read it');
    button(section, '02:16').click();
    expect(said()).toContain('one has lost its title');
    expect(section.querySelectorAll('.eo-w[data-bad]')).toHaveLength(1);
});
