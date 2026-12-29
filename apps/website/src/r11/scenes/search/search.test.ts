// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import search from '../../data/search.js';
import { renderEditorialHtml } from '../../editorialRenderer';

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });
const page = () => { document.body.innerHTML = renderEditorialHtml('search', search); };

it('has every chapter a jump link or a saved link points to', () => {
    page();
    const jumps = [...document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')].map((a) => a.getAttribute('href')!.slice(1));
    // Other pages, the docs and older links use these.
    for (const id of [...jumps, 'ecosystem', 'capabilities', 'travelling-query', 'code-search', 'quick-open', 'replace-files', 'symbols-lsp', 'in-surface-find', 'surface-find', 'next-pending', 'native-history', 'keep-history', 'memory', 'memory-ask', 'memory-settings', 'privacy-sim', 'more-tabs', 'e2ee', 'everything-else', 'under-the-hood', 'faq']) expect(document.getElementById(id), id).not.toBeNull();
    const ids = [...document.querySelectorAll('[id]')].map((n) => n.id);
    expect(new Set(ids).size).toBe(ids.length);
});

it('reads completely before a script runs', () => {
    page();
    for (const text of ['the retry thing we dec', 'How often does a deploy try again?', 'Who fixed the double bills?', 'Use the staging key', '8 files changed', 'Five attempts. You said so on October 18.', 'Sees a sealed envelope', 'A signed-in search request to your server']) expect(document.body.textContent).toContain(text);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

/** A scene in its settled state, as somebody who asked for less motion sees it. */
async function settled(name: 'pig' | 'lost' | 'sofa' | 'snow' | 'fish' | 'attics' | 'tide') {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, addListener: () => {} }));
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    Object.defineProperty(document, 'fonts', { configurable: true, value: { ready: new Promise(() => {}) } });
    vi.resetModules();
    const { mount } = await { pig: () => import('./pig.js'), lost: () => import('./lost.js'), sofa: () => import('./sofa.js'), snow: () => import('./snow.js'), fish: () => import('./fish.js'), attics: () => import('./attics.js'), tide: () => import('./tide.js') }[name]();
    page();
    const root = document.querySelector<HTMLElement>({ pig: '.spg', lost: '.slo', sofa: '.sso', snow: '.ssn', fish: '.sfi', attics: '.sat', tide: '.std' }[name])!;
    mount(root.parentElement!);
    return root;
}
const button = (root: ParentNode, name: string) => [...root.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || b.textContent!).includes(name))!;

it('digs up what you press', async () => {
    const pig = await settled('pig');
    button(pig, 'A setting').click();
    expect(pig.querySelector('.spg__f')!.textContent).toContain('Text size');
});

it('answers each question with what it was about', async () => {
    const lost = await settled('lost');
    button(lost, 'double bills').click();
    expect(lost.querySelector('.slo__q p')!.textContent).toContain('goes out once');
});

it('steps through the matches of the place you are in', async () => {
    const sofa = await settled('sofa'), at = () => sofa.querySelector('[data-count]')!.textContent;
    button(sofa, 'In a review').click();
    expect(at()).toBe('1 of 3');
    button(sofa, 'Next match').click();
    expect(at()).toBe('2 of 3');
});

it('replaces only the files you left in, never the one an agent works on, and takes it back', async () => {
    const snow = await settled('snow'), many = () => snow.querySelector('[data-many]')!.textContent;
    button(snow, 'Undo all').click();
    expect(snow.dataset.at).toBe('back');
    button(snow, 'Replace in Menu.tsx').click();
    expect(many()).toBe('7 of 9 files');
    expect(button(snow, 'Replace in Checkout.tsx')).toBeUndefined();
    snow.querySelector<HTMLElement>('.ssn__bar button')!.click();
    expect(snow.querySelector('.ssn__s')!.textContent).toContain('7 files changed. Checkout.tsx was left alone');
});

it('lets the agents remember only while Memory search is on', async () => {
    const fish = await settled('fish'), codex = () => fish.querySelector('[data-by="codex"] p')!.textContent;
    expect(codex()).toContain('Five attempts');
    fish.querySelector<HTMLElement>('[role="switch"]')!.click();
    expect(codex()).toBe('How often do we retry?');
});

it('asks your own server only when you choose it', async () => {
    const attics = await settled('attics');
    expect(attics.querySelector('[data-post]')!.textContent).toBe('Happier’s server');
    button(attics, 'Your own server').click();
    expect(attics.querySelector('[data-post]')!.textContent).toBe('Your own server');
    expect(attics.querySelector('[data-got]')!.textContent).toBe('Your server answered');
});

it('takes away only what is older than you allow, and never what you keep', async () => {
    const beach = await settled('tide'), gone = () => [...beach.querySelectorAll('li[data-gone] b')].map((b) => b.textContent);
    expect(gone()).toHaveLength(4);
    button(beach, 'The pricing maths').click();
    expect(gone()).not.toContain('The pricing maths');
    button(beach, '1 year').click();
    expect(gone()).toEqual(['The very first version']);
    button(beach, 'Never').click();
    expect(gone()).toEqual([]);
});
