// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import featureFlags from '../../data/feature-flags.js';
import { renderEditorialHtml } from '../../editorialRenderer';
import { mount as mountAsk } from './ask.js';
import { mount as mountChalk } from './chalk.js';
import { mount as mountDolls } from './dolls.js';
import { mount as mountSwitches } from './switches.js';

beforeEach(() => {
    vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
    document.body.innerHTML = renderEditorialHtml('feature-flags', featureFlags);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); document.body.innerHTML = ''; });

const button = (root: Element, name: string) => [...root.querySelectorAll('button')].find((b) => b.textContent!.includes(name))!;

it('has every chapter a jump link points to, and reads completely before a script runs', () => {
    const jumps = [...document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')].map((a) => a.getAttribute('href')!.slice(1));
    expect(jumps.length).toBeGreaterThan(8);
    for (const id of [...jumps, 'change', 'steps', 'back', 'values', 'count', 'needs', 'tidy']) expect(document.getElementById(id), id).not.toBeNull();
    for (const text of ['One wrong word', 'only you can see them', '10 in 100', 'All ten together: 35°', 'Free delivery from', 'You have one cat', 'Happier’s script', '5 can go, 2 stay on purpose']) expect(document.body.textContent).toContain(text);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

it('takes one change off and leaves the others on, also when the page is live', () => {
    const change = document.getElementById('change')!, worn = () => [...change.querySelectorAll('.dl__big .dl__w[data-on]')].map((g) => (g as SVGElement).dataset.w).sort();
    mountDolls(change); for (const name of ['Another headline', 'An evening look']) if (button(change, name).getAttribute('aria-pressed') !== 'true') button(change, name).click();
    expect(change.querySelector('.dl__f')!.textContent).toContain('only you can see'); button(change, 'Publish').click();
    expect(change.querySelector('.dl__f')!.textContent).toContain('Live.');
    const before = worn(); expect(before).toContain('coat'); button(change, 'An evening look').click();
    expect(worn()).toEqual(before.filter((id) => id !== 'coat'));
    expect(change.querySelectorAll('.dl__small .dl__w[data-on]')).toHaveLength(worn().length);
    if (button(change, 'Let it snow').getAttribute('aria-pressed') !== 'true') button(change, 'Let it snow').click(); expect(change.querySelector('.dl__f span')!.textContent).toContain('only you can see it');
    button(change, 'Publish').click(); button(change, 'Take it all off').click(); expect(worn()).toEqual([]);
});

it('goes one step further at a time, and back to nobody in one press', () => {
    const ask = document.getElementById('ask')!, who = () => ask.querySelector('[data-who]')!.textContent;
    mountAsk(ask); button(ask, 'Give it to 10 in 100').click(); expect(who()).toBe('10 in 100 visitors');
    button(ask, 'Give it to 50 in 100').click(); button(ask, 'Turn off').click(); expect(who()).toContain('Nobody');
});

it('sends out for free what reaches the new amount', () => {
    vi.useFakeTimers();
    const values = document.getElementById('values')!; mountChalk(values); button(values, '€60').click(); vi.advanceTimersByTime(600);
    expect(values.querySelector('.ck__s')!.textContent).toBe('€60');
    expect([...values.querySelectorAll('li[data-on]')].map((li) => (li as HTMLElement).dataset.b)).toEqual(['67']);
});

it('takes out only the switches that can go, after showing which', () => {
    const tidy = document.getElementById('tidy')!; mountSwitches(tidy); const wall = tidy.querySelector<HTMLElement>('.ws')!;
    button(tidy, 'Ask Claude').click(); expect(wall.dataset.p).toBe('1'); expect(tidy.querySelectorAll('li button:disabled')).toHaveLength(0);
    button(tidy, 'Take out these five').click(); expect(tidy.querySelectorAll('li button:disabled')).toHaveLength(5);
    expect(tidy.querySelectorAll('li[data-note="keep"] button:disabled')).toHaveLength(0);
});
