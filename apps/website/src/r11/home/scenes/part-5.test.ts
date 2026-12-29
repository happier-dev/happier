// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';

import { HTML } from '../../pages/html/home';
import { USE_CASES } from '../../useCases';

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });

/** A scene in its settled state, as somebody who asked for less motion sees it. */
async function settled(name: 'people' | 'old-computers') {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, addListener: () => {} }));
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    vi.resetModules();
    const { mount } = await (name === 'people' ? import('./people.js') : import('./old-computers.js'));
    document.body.innerHTML = HTML;
    const section = document.getElementById(name)!;
    mount(section);
    return section;
}
const button = (root: ParentNode, name: string) => [...root.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || b.textContent!).includes(name))!;

it('shows whose shopping it is, one person at a time', async () => {
    const section = await settled('people'), open = () => [...section.querySelectorAll('button[aria-expanded="true"]')].map((b) => b.getAttribute('aria-label'));
    expect(open()).toEqual(['Nappies, coffee and Tuesday’s bug']);
    button(section, 'skateboard').click();
    expect(open()).toEqual(['A skateboard, frozen peas, a bandage and all my typing']);
    button(section, 'skateboard').click();
    expect(open()).toEqual([]);
});

it('takes the next customer and puts the work on the receipt', async () => {
    const section = await settled('people'), receipt = () => [...section.querySelectorAll('[aria-label="Receipt"] li')].map((li) => li.textContent);
    expect(receipt()).toEqual(['Tuesday’s bugfixed']);
    button(section, 'Next, please').click();
    expect(receipt()).toEqual(['The winter salepage is ready', 'Tuesday’s bugfixed']);
});

it('leads from every person to a use case that exists', async () => {
    const section = await settled('people'), links = [...section.querySelectorAll('.bl a')].map((a) => a.getAttribute('href')!.replace('/use-cases/', ''));
    expect(links).toHaveLength(8);
    expect(links.filter((slug) => !USE_CASES.some((u) => u.slug === slug))).toEqual([]);
});

it('picks everybody, and the old ones when they are pointed at', async () => {
    const section = await settled('old-computers'), waiting = () => [...section.querySelectorAll('button.yd__c:not([data-in]) b')].map((b) => b.textContent);
    expect(waiting()).toEqual([]);
    button(section, 'Choose again').click();
    expect(waiting()).toHaveLength(5);
    button(section, 'Old laptop').click();
    expect(waiting()).not.toContain('Old laptop');
    button(section, 'All of you!').click();
    expect(waiting()).toEqual([]);
});
