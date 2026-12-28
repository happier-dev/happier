// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import profiles from '../../data/profiles.js';
import { renderEditorialHtml } from '../../editorialRenderer';

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });
const page = () => { document.body.innerHTML = renderEditorialHtml('profiles', profiles); };

it('has every chapter a jump link or a saved link points to', () => {
    page();
    const jumps = [...document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')].map((a) => a.getAttribute('href')!.slice(1));
    for (const id of [...jumps, 'gets', 'try', 'charts', 'cards', 'published-designs', 'how', 'what-is-public', 'privacy', 'moderation', 'details', 'faq']) expect(document.getElementById(id), id).not.toBeNull();
    const ids = [...document.querySelectorAll('[id]')].map((n) => n.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

/** A scene in its settled state, as somebody who asked for less motion sees it. */
const SCENES = { layouts: 'try', slides: 'charts', badges: 'cards', figure: 'privacy' };
async function settled(name: keyof typeof SCENES) {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, addListener: () => {} }));
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    Object.defineProperty(document, 'fonts', { configurable: true, value: { ready: new Promise(() => {}) } });
    vi.resetModules();
    const { mount } = await { layouts: () => import('./layouts.js'), slides: () => import('./slides.js'), badges: () => import('./badges.js'), figure: () => import('./figure.js') }[name]();
    page();
    const section = document.getElementById(SCENES[name])!;
    mount(section);
    return section;
}
const button = (root: ParentNode, name: string) => [...root.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || b.textContent!).includes(name))!;

it('takes a chart off the page while an item it needs is private', async () => {
    const section = await settled('layouts'), shown = () => [...section.querySelectorAll<HTMLElement>('.pp-page--wide .pp-blk')].filter((b) => !b.hidden).map((b) => b.dataset.blk);
    expect(shown()).toEqual(['days', 'crew', 'shipped', 'orbit']);
    button(section, 'Agent mix').click();
    expect(shown()).toEqual(['days', 'shipped']);
});

it('says which charts start private', async () => {
    const section = await settled('slides'), says = () => section.querySelector('.p-told span')!.textContent;
    expect(says()).toContain('On by default');
    button(section, 'Week tide').click();
    expect(says()).toBe('Week tide draws from Hours of the week. Hours of the week starts private until you share it.');
});

it('copies the badges that are in the README, and nothing else', async () => {
    const section = await settled('badges'), copied = () => section.querySelector<HTMLElement>('[data-copy]')!.dataset.copy!;
    expect(copied()).toBe('[![tokens · @mira · happier\\.dev](<https://happier.dev/@mira/badge/tokens.svg?theme=auto>)](<https://happier.dev/@mira>)\n[![merged PRs · @mira · happier\\.dev](<https://happier.dev/@mira/badge/merged-prs.svg?theme=auto>)](<https://happier.dev/@mira>)\n[![streak · @mira · happier\\.dev](<https://happier.dev/@mira/badge/streak.svg?theme=auto>)](<https://happier.dev/@mira>)\n[![@mira · happier\\.dev](<https://happier.dev/@mira/card.svg?theme=auto>)](<https://happier.dev/@mira>)');
    section.querySelector<HTMLElement>('[data-badge="tokens"]')!.click();
    button(section, 'URL').click();
    expect(copied().split('\n')).toEqual(['https://happier.dev/@mira/badge/merged-prs.svg?theme=auto', 'https://happier.dev/@mira/badge/streak.svg?theme=auto', 'https://happier.dev/@mira/card.svg?theme=auto']);
});

it('leaves people the pictures they took when you unpublish', async () => {
    const section = await settled('figure');
    button(section, 'Unpublish').click();
    expect(section.querySelector('[data-is]')!.textContent).toBe('Not published');
    expect([...section.querySelectorAll<HTMLElement>('.shot')].every((s) => s.style.opacity === '1')).toBe(true);
});
