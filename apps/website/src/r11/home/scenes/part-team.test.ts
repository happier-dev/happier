// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });

type Scene = { html: (words: { id: string; more: string }) => string; mount: (section: Element) => void };
// Every scene exports `html` as a function on Home and as a string on the feature pages, so the shared declaration can't name it.
const load = async (scene: Promise<unknown>) => (await scene) as Scene;
const SCENES = { access: () => load(import('./access.js')), handover: () => load(import('./handover.js')), shared: () => load(import('./shared.js')), overview: () => load(import('./overview.js')), guest: () => load(import('./guest.js')), talk: () => load(import('./talk.js')), 'first-day': () => load(import('./first-day.js')) };

/** A scene in its settled state, as somebody who asked for less motion sees it. */
async function settled(name: keyof typeof SCENES) {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {} }));
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    vi.resetModules();
    const { html, mount } = await SCENES[name]();
    document.body.innerHTML = `<section>${html({ id: name, more: '' })}</section>`;
    const section = document.querySelector('section')!;
    mount(section);
    const button = (text: string) => [...section.querySelectorAll('button')].find((b) => b.textContent?.includes(text))!;
    return { section, button };
}

it('opens the wall for each person as far as you allowed, and for each thing on its own', async () => {
    const { section, button } = await settled('access');
    expect(button('Jules').textContent).toBe('JulesCan steer and approve');
    button('Jules').click();
    expect(button('Jules').getAttribute('aria-label')).toBe('Jules: Admin. Change it');
    expect(section.querySelectorAll('.acc__p')[3].querySelector('[data-on]')?.getAttribute('data-o')).toBe('4');
    button('Computer').click();
    expect(button('Priya').textContent).toBe('PriyaNot shared');
    expect(section.querySelectorAll('.acc__p')[2].querySelector('[data-on]')).toBeNull();
    button('Session').click();
    expect(button('Jules').textContent).toBe('JulesAdmin');
});

it('has the next colleague step in when somebody goes home', async () => {
    const { button } = await settled('handover');
    const first = button('Go home').textContent;
    button('Go home').click();
    expect(button('Go home').textContent).not.toBe(first);
});

it('puts everybody on, whatever it is that is shared', async () => {
    const { section, button } = await settled('shared');
    expect(section.querySelector('.wif')!.hasAttribute('data-ok')).toBe(true);
    button('Deploy account').click();
    expect(button('Deploy account').getAttribute('aria-pressed')).toBe('true');
    expect(section.querySelector('.wif__say')!.textContent).toBe('My page is live.');
});

it('gives everybody the same job when nobody looks, and a job of their own when they do', async () => {
    const { section, button } = await settled('overview');
    const jobs = () => new Set([...section.querySelectorAll('.ovw__n span')].map((n) => n.textContent)).size;
    expect(jobs()).toBe(5);
    button('Don’t look').click();
    expect(jobs()).toBe(1);
    button('Look first').click();
    expect(jobs()).toBe(5);
});

it('changes the picture only when you take what a guest says', async () => {
    const { section, button } = await settled('guest');
    const wide = () => section.querySelector('.gst__p')!.getAttribute('width');
    const before = wide();
    button('Leave it').click();
    expect(wide()).toBe(before);
});

it('shows you what came back first, and then everybody', async () => {
    const { section, button } = await settled('talk');
    expect(section.querySelector('.tlk__a em')!.textContent).toBe('Only you see this');
    button('Post it').click();
    expect(section.querySelector('.tlk__a em')!.textContent).toBe('Codex, in the same conversation');
});

it('has everything ready for the role that starts', async () => {
    const { section, button } = await settled('first-day');
    button('Designer').click();
    expect(section.querySelector('.day')!.getAttribute('data-role')).toBe('1');
    expect(section.querySelectorAll('.day__q li[data-on]')).toHaveLength(5);
});
