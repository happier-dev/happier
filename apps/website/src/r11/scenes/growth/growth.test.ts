// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import growth from '../../data/growth.js';
import { renderEditorialHtml } from '../../editorialRenderer';

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });
const page = () => { document.body.innerHTML = renderEditorialHtml('growth', growth); };

it('has every chapter a jump link or a saved link points to', () => {
    page();
    const jumps = [...document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')].map((a) => a.getAttribute('href')!.slice(1));
    for (const id of [...jumps, 'deploy-crawls', 'fix-with-agent', 'search-console', 'speed-cwv', 'social-approval', 'social-queue', 'faq']) expect(document.getElementById(id), id).not.toBeNull();
    const ids = [...document.querySelectorAll('[id]')].map((n) => n.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

/** A scene in its settled state, as somebody who asked for less motion sees it. */
const SCENES = { differences: 'deploy-crawls', fix: 'fix-with-agent', square: 'ai-answers', bench: 'speed-cwv', hedge: 'search-console', boards: 'social-approval', boxes: 'social-queue' };
async function settled(name: keyof typeof SCENES) {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, addListener: () => {} }));
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    Object.defineProperty(document, 'fonts', { configurable: true, value: { ready: new Promise(() => {}) } });
    vi.resetModules();
    const { mount } = await { differences: () => import('./differences.js'), fix: () => import('./fix.js'), square: () => import('./square.js'), bench: () => import('./bench.js'), hedge: () => import('./hedge.js'), boards: () => import('./boards.js'), boxes: () => import('./boxes.js') }[name]();
    page();
    const section = document.getElementById(SCENES[name])!;
    mount(section);
    return section;
}
const button = (root: ParentNode, name: string) => [...root.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || b.textContent!).includes(name))!;
const said = (root: ParentNode) => root.querySelector('.g-told span')!.textContent;

it('lets you look for the differences yourself', async () => {
    const section = await settled('differences'), found = () => section.querySelector('[data-n]')!.textContent;
    expect(found()).toBe('5');
    button(section, 'Let me look myself').click();
    expect(found()).toBe('0');
    button(section, 'spot 2').click();
    expect(found()).toBe('1');
    button(section, 'Show me').click();
    expect(found()).toBe('5');
});

it('says what each release did to the four pages it touched', async () => {
    const section = await settled('hedge'), rows = () => [...section.querySelectorAll('.ghd__w li')].map((li) => li.textContent);
    expect(rows()[0]).toBe('/subscriptions8,140 → 3,090−62%');
    button(section, 'v1.4.1').click();
    expect(rows()[0]).toBe('/shop/house-espresso2,650 → 3,660+38%');
    expect(said(section)).toContain('+9%');
});

it('keeps an edited post within its network’s limit before you can approve it', async () => {
    const section = await settled('boards'), yes = button(section, 'Approve 8 posts'), text = () => section.querySelector<HTMLElement>('.gbo__v[data-on] [data-text]')!;
    button(section, 'Edit').click();
    expect(text().getAttribute('contenteditable')).toBe('plaintext-only');
    text().textContent = 'a'.repeat(281);
    text().dispatchEvent(new Event('input', { bubbles: true }));
    expect(yes.disabled).toBe(true);
    text().textContent = 'Subscriptions got simpler.';
    text().dispatchEvent(new Event('input', { bubbles: true }));
    expect(yes.disabled).toBe(false);
    button(section, 'LinkedIn').click();
    expect(said(section)).toContain('3,000');
    yes.click();
    expect(section.querySelector<HTMLElement>('.gbo')!.dataset.state).toBe('done');
});

it('never sends a post you cancelled, or one whose machine slept', async () => {
    const section = await settled('boxes');
    expect(said(section)).toContain('5 out, 0 scheduled, 1 missed');
    button(section, 'Cancel post').click();
    expect(said(section)).toContain('4 out, 0 scheduled, 1 missed');
});

it('measures the same page with three stopwatches', async () => {
    const section = await settled('bench'), clock = () => section.querySelector('.gbn__n[data-side="1"] b')!.textContent;
    expect(clock()).toBe('3.6 s');
    button(section, 'Lab').click();
    expect(clock()).toBe('4.3 s');
});
