// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import teams from '../../data/teams.js';
import { renderEditorialHtml } from '../../editorialRenderer';

// Reduced motion: every press shows its result at once. The scenes read it when they load.
vi.hoisted(() => { Object.assign(globalThis, { matchMedia: () => ({ matches: true, addEventListener() {} }) }); });

beforeEach(() => {
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    document.body.innerHTML = renderEditorialHtml('teams', teams);
});
afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });

const open = (id: string) => {
    const section = document.getElementById(id)!;
    teams.sections.find((s: { id: string }) => s.id === id).mount(section);
    return section;
};
const press = (section: Element, name: string) => [...section.querySelectorAll('button')].find((b) => b.textContent!.includes(name))!.click();

it('keeps every chapter other pages and saved links point to', () => {
    for (const id of ['invite', 'share', 'grants', 'public-links', 'session-policy', 'defaults', 'follow', 'together', 'team-context', 'team-setup', 'settings-levels', 'encryption', 'team-clouds', 'forgotten', 'shared-compute', 'keys', 'credentials', 'external-api', 'usage-activity', 'limits', 'company-directory', 'directory-sync', 'governance']) expect(document.getElementById(id), id).not.toBeNull();
    for (const link of document.querySelectorAll('a[href^="#"]')) expect(document.getElementById(link.getAttribute('href')!.slice(1))).not.toBeNull();
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

it('uncovers only what was shared with the person who looks', () => {
    const grants = open('grants');
    const seen = () => [...grants.querySelectorAll('.dust__r li:not([data-off]) > b')].map((e) => e.textContent);
    press(grants, 'Sam');
    expect(seen()).toEqual(['build-box-01', 'Anthropic Team account']);
    press(grants, 'Maya');
    expect(seen()).not.toContain('Ship rc.2');
});

it('interrupts nobody who does not follow, and lets a follower turn it down', () => {
    const follow = open('follow');
    const states = () => [...follow.querySelectorAll('li[data-r]')].map((e) => (e as HTMLElement).dataset.r);
    expect(states()).toEqual(['interrupt', 'interrupt', 'quiet', 'off', 'interrupt']);
    const level = follow.querySelector<HTMLSelectElement>('select[aria-label="How much Ana hears"]')!;
    level.value = 'quiet';
    level.dispatchEvent(new Event('change'));
    expect(states()[1]).toBe('quiet');
});

it('stops one person at their limit and nobody else', () => {
    const keys = open('keys');
    const scoops = (name: string) => keys.querySelector(`[aria-label="Give ${name} one more scoop"]`)!.querySelectorAll('.vn__sc > g').length;
    keys.querySelector<HTMLButtonElement>('[aria-label="Give Sam one more scoop"]')!.click();
    expect(scoops('Sam')).toBe(3);
    expect(keys.querySelector('.vn__f')!.textContent).toContain('next request is blocked');
});

it('lets the closest choice count, shows the next when it is taken back, and keeps every choice under a fixed one', () => {
    const levels = open('settings-levels');
    const setting = () => levels.querySelector('.ht__set [aria-live] .aui-row')!.textContent;
    expect(setting()).toContain('Rye & Co.');
    press(levels, 'One step');
    expect(setting()).toContain('Final check');
    press(levels, 'Fix it for the Team');
    expect(setting()).toContain('Fixed by Northstar Studio');
    press(levels, 'Fix it for the Team');
    levels.querySelector<HTMLButtonElement>('[data-undo]')!.click();
    expect(setting()).toContain('Rye & Co.');
});

it('starts new cloud computers at the next provider when one is paused, and stops only the one you stop', () => {
    const clouds = open('team-clouds');
    clouds.querySelector<HTMLButtonElement>('[data-pause="0"]')!.click();
    expect(clouds.querySelector('[data-next]')!.textContent).toContain('start at Fly.io');
    clouds.querySelector<HTMLButtonElement>('[data-stop]')!.click();
    expect(clouds.querySelectorAll('li[data-runs]')).toHaveLength(2);
});

it('deletes the computer nobody booked, and only that one', () => {
    const house = open('forgotten');
    const gone = () => [...house.querySelectorAll('li[data-gone] b')].map((e) => e.textContent), booked = () => house.querySelectorAll('li[data-ok]').length, before = booked();
    expect(gone()).toEqual([]);
    press(house, 'Delete this one');
    expect(gone()).toEqual(['Whose?']);
    expect(booked()).toBe(before);
});
