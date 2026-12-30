// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import databases from '../../data/databases.js';
import deployments from '../../data/deployments.js';
import providers from '../../data/providers.js';
import secrets from '../../data/secrets.js';
import shared from '../../data/shared-access.js';
import { renderEditorialHtml } from '../../editorialRenderer';

const PAGES = { 'shared-access': shared, providers, secrets, deployments, databases };
type Page = keyof typeof PAGES;
const page = (slug: Page = 'shared-access') => { document.body.innerHTML = renderEditorialHtml(slug, PAGES[slug]); };
afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });

it('has every chapter a jump link points to, and every id once', () => {
    page();
    const jumps = [...document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')].map((a) => a.getAttribute('href')!.slice(1));
    for (const id of [...jumps, 'models', 'deployments', 'databases', 'computers', 'limits', 'leaving', 'give', 'what-they-see', 'faq']) expect(document.getElementById(id), id).not.toBeNull();
    const ids = [...document.querySelectorAll('[id]')].map((n) => n.id);
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
});

it('sends people to chapters that are there, and gets them back', () => {
    page();
    const out = [...document.querySelectorAll<HTMLAnchorElement>('a[href*="/features/"]')].map((a) => a.getAttribute('href')!);
    for (const slug of ['providers', 'secrets', 'deployments', 'databases'] as const) {
        const wanted = out.filter((href) => href.startsWith(`/features/${slug}#`)).map((href) => href.split('#')[1]);
        page(slug);
        for (const id of wanted) expect(document.getElementById(id), `${slug}#${id}`).not.toBeNull();
        expect(document.querySelector('a[href^="/features/shared-access"]'), slug).not.toBeNull();
        page();
    }
});

it('reads completely before a script runs, and names every control', () => {
    page();
    expect(document.querySelectorAll('h1')).toHaveLength(1);
    expect(document.querySelectorAll('.sa-t tbody tr')).toHaveLength(8);
    for (const text of ['Let them use it', 'Give them the value', 'By sharing, you confirm the provider’s terms allow it.', 'aren’t end-to-end encrypted']) expect(document.body.textContent).toContain(text);
    for (const b of document.querySelectorAll('.ed button')) expect(b.textContent!.trim() || b.getAttribute('aria-label'), b.outerHTML).toBeTruthy();
});

/** A scene in its settled state, as somebody who asked for less motion sees it. */
const SCENES = {
    models: () => import('./grill.js'), 'share-sheet': () => import('./sheet.js'), databases: () => import('./cuckoo.js'), limits: () => import('./hose.js'), leaving: () => import('./party.js'), computers: () => import('./cars.js'),
    'one-for-all': () => import('../providers/jukebox.js'), 'who-may-deploy': () => import('../deployments/bus.js'), 'read-only-login': () => import('../databases/wheel.js'), 'use-it-here': () => import('../secrets/pen.js'),
};
async function settled(id: keyof typeof SCENES, slug: Page = 'shared-access') {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, addListener: () => {} }));
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    vi.resetModules();
    const { mount } = await SCENES[id]();
    page(slug);
    const section = document.getElementById(id)!;
    mount(section);
    return section;
}
const press = (root: ParentNode, name: string) => [...root.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || b.textContent!).includes(name))!.click();
const says = (root: ParentNode) => root.querySelector('.sa-say > span')!.textContent!;

it('gives Sam ten a day, and nobody the tongs', async () => {
    const section = await settled('models'), had = () => section.querySelectorAll('.gr-n [data-g="3"] path').length;
    press(section, 'One more for Sam');
    expect(had()).toBe(10);
    press(section, 'One more for Sam');
    expect(had()).toBe(10);
    expect(says(section)).toContain('Sam’s tenth');
    press(section, 'One for Ana');
    expect(section.querySelectorAll('.gr-n [data-g="1"] path')).toHaveLength(3);
    press(section, 'Can I have the tongs?');
    expect(says(section)).toContain('Nobody gets the tongs.');
});

it('says in the app what is checked, and what is no longer', async () => {
    const section = await settled('share-sheet');
    expect(section.querySelector('.as-r')!.textContent).toContain('30 requests a day');
    press(section, 'Give them the value');
    expect(section.querySelector('.as-r')!.textContent).toContain('Not checked by Happier');
});

it('answers every question except the one for the password', async () => {
    const section = await settled('databases'), spoken = () => [...section.querySelectorAll('.ck-a[data-on]')].map((n) => n.textContent);
    press(section, 'Orders on Saturday?');
    expect(spoken()).toContain('184!');
    press(section, 'What’s the password?');
    expect(new Set(spoken())).toEqual(new Set(['Cuckoo!']));
});

it('keeps you dry up to the limit, and not without one', async () => {
    const section = await settled('limits'), garden = section.querySelector('.hs')!;
    expect(garden.hasAttribute('data-wet')).toBe(false);
    press(section, 'No limit');
    expect(garden.hasAttribute('data-wet')).toBe(true);
});

it('changes who may press for Production', async () => {
    const section = await settled('who-may-deploy', 'deployments'), height = () => Number(section.querySelector('.bs-slide')!.getAttribute('transform')!.split(' ')[1].replace(')', ''));
    const managers = height();
    press(section, 'Everyone in the project');
    expect(height()).toBeGreaterThan(managers);
    expect(says(section)).toContain('Everyone in the project.');
});

it('plays the same on the pages that have one chapter of it', async () => {
    const box = await settled('one-for-all', 'providers');
    press(box, 'Claude');
    expect(says(box)).toContain('picked Claude.');
    const car = await settled('read-only-login', 'databases');
    press(car, 'Codex deletes everything');
    expect(says(car)).toContain('says no to that login');
    const bank = await settled('use-it-here', 'secrets');
    press(bank, 'Sign here');
    expect(says(bank)).toContain('nobody holds the');
});

it('lets the last computer of the day be stopped, and Sam run out of hours', async () => {
    const section = await settled('computers');
    press(section, 'Stop the empty one');
    expect(section.querySelector('.bc-c[data-i="3"]')!.hasAttribute('data-off')).toBe(true);
    press(section, 'Sam’s hours are over');
    expect(says(section)).toContain('Sam’s hours are used up.');
    const party = await settled('leaving');
    press(party, 'Change eleven passwords');
    expect(says(party)).toContain('Eleven passwords');
});
