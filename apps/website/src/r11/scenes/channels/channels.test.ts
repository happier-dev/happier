// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import channels from '../../data/channels.js';
import { renderEditorialHtml } from '../../editorialRenderer';

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });
const page = () => { document.body.innerHTML = renderEditorialHtml('channels', channels); };

it('has every chapter a jump link or a saved link points to', () => {
    page();
    const jumps = [...document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')].map((a) => a.getAttribute('href')!.slice(1));
    // Other pages, the docs and older links use these.
    for (const id of [...jumps, 'ecosystem', 'thread-sync', 'capabilities', 'how-a-message-travels', 'spotlights', 'thread-router', 'verified-email', 'delivery-honesty', 'wake', 'spotlights-session', 'session-side', 'link-flow', 'everywhere', 'briefs', 'everything-else', 'under-the-hood', 'faq']) expect(document.getElementById(id), id).not.toBeNull();
    const ids = [...document.querySelectorAll('[id]')].map((n) => n.id);
    expect(new Set(ids).size).toBe(ids.length);
});

it('reads completely before a script runs', () => {
    page();
    for (const text of ['is rc.3 ready to tag?', 'Reply /allow a3f9 or /deny a3f9', 'All 42 release checks passed', 'Mara is an allowed sender', 'jules-dev is a repo member', 'Let Sam up', 'acme-dev.co', 'Pricing for 40 seats', 'Morning brief · Tue 07:00', 'H7K2-9P4M', 'Could I have the October numbers?']) expect(document.body.textContent).toContain(text);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

/** A scene in its settled state, as somebody who asked for less motion sees it. */
async function settled(name: 'apps' | 'yoyo' | 'treehouse' | 'crabs' | 'station') {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, addListener: () => {} }));
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    Object.defineProperty(document, 'fonts', { configurable: true, value: { ready: new Promise(() => {}) } });
    vi.resetModules();
    const { mount } = await { apps: () => import('./apps.js'), yoyo: () => import('./yoyo.js'), treehouse: () => import('./treehouse.js'), crabs: () => import('./crabs.js'), station: () => import('./station.js') }[name]();
    page();
    const section = document.getElementById({ apps: 'thread-sync', yoyo: 'how-a-message-travels', treehouse: 'who-may-write', crabs: 'thread-router', station: 'wake' }[name])!;
    mount(section);
    return section;
}
const button = (root: ParentNode, name: string) => [...root.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || b.textContent!).includes(name))!;

it('takes the yes in the thread or in Happier, and says which', async () => {
    const section = await settled('apps'), verdict = (id: string) => section.querySelector(`[data-of="${id}"] .cta__nb`)!.textContent;
    expect(verdict('slack')).toBe('Needs you');
    section.querySelector<HTMLElement>('.cta__a--slack [data-yes]')!.click();
    expect(verdict('slack')).toBe('Approved from Slack by Maya');
    button(section, 'GitHub').click();
    expect(verdict('github')).toBe('Needs you');
    section.querySelector<HTMLElement>('[data-of="github"] [data-yes]')!.click();
    expect(verdict('github')).toBe('Approved by you');
});

it('offers no yes in a mail or on GitHub, where Happier asks you', () => {
    page();
    for (const id of ['email', 'github']) expect(document.querySelectorAll(`.cta__a--${id} button`), id).toHaveLength(0);
    for (const id of ['slack', 'discord', 'telegram']) expect(document.querySelectorAll(`.cta__a--${id} button`), id).toHaveLength(1);
});

it('holds the GitHub reply until you approve it', async () => {
    const section = await settled('yoyo'), item = section.querySelectorAll('.cyo li')[1]!;
    button(section, 'GitHub').click();
    expect(item.hasAttribute('data-waits')).toBe(true);
    button(item, 'Approve').click();
    expect(item.hasAttribute('data-back')).toBe(true);
});

it('lets nobody up before your yes', async () => {
    const section = await settled('treehouse'), ask = section.querySelector('.cth__b')!;
    expect(ask.hasAttribute('data-in')).toBe(true);
    button(section, 'Let Sam up').click();
    expect(ask.hasAttribute('data-in')).toBe(false);
});

it('gives a thread the first route that fits, or none', async () => {
    const section = await settled('crabs'), says = () => section.querySelector('.ccr__t span')!.textContent;
    button(section, 'A question').click();
    expect(says()).toContain('Route 3 fits first: Antigravity, read-only');
    button(section, 'Something else').click();
    expect(says()).toContain('no agent starts');
});

it('gets up for somebody you allowed, and for nobody who only says so', async () => {
    const section = await settled('station'), up = () => section.querySelector<HTMLElement>('.cfi__he')!.style.opacity === '1', says = () => section.querySelector('.cfi__t span')!.textContent;
    expect(up()).toBe(true);
    for (const name of ['Not quite Nora', 'A newsletter']) {
        button(section, name).click();
        expect(up(), name).toBe(false);
        expect(section.querySelector('.cfi__c li[data-no]'), name).not.toBeNull();
    }
    button(section, 'Omar’s group').click();
    expect(up()).toBe(true);
    expect(says()).toContain('A group works, too');
});
