// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import goals from '../../data/goals.js';
import { renderEditorialHtml } from '../../editorialRenderer';

const open = () => { document.body.innerHTML = renderEditorialHtml('goals', goals); return document.body.textContent!.replace(/\s+/g, ' '); };
const section = (id: string) => document.getElementById(id)!;
/** One section as a visitor has it: rendered, with its script on. */
const play = (id: string) => {
    open();
    vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
    goals.sections.find((s: { id: string }) => s.id === id).mount(section(id));
    return section(id);
};
const press = (el: HTMLElement, name: string) => [...el.querySelectorAll('button')].find((b) => b.textContent!.includes(name))!.click();
afterEach(() => { document.body.innerHTML = ''; vi.unstubAllGlobals(); });

it('tells the whole story before a script runs', () => {
    const said = open();
    for (const id of ['which', 'already', 'until-true', 'one-sentence', 'on-your-phone', 'done', 'number', 'ask', 'climb', 'cases', 'how-bold', 'guards', 'how-far', 'experiments', 'path', 'two-wishes', 'measured-again', 'satisfied', 'all-in-one-place', 'more', 'details', 'faq']) expect(document.querySelectorAll(`#${id}`), id).toHaveLength(1);
    for (const text of ['Ask for twice as fast.', 'hill climb', '19 seconds', 'Six tries, measured by somebody else', '2 litres', 'Eleven tries, seven of them helped', 'everything that matters is in', 'This one is kept', 'Paying with a card works', 'It stays at 14 seconds', 'What is hill climbing?', 'Keep going until all checkout tests pass.', '42 of 48', 'Not known yet', '23 of 24', 'Money stops it first, after 10 tries', 'Nine hops instead of two', 'Nine tries, four of them helped', 'Broke something', 'Heels down, book flat']) expect(said).toContain(text);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

it('names every control', () => {
    open();
    const unnamed = [...document.querySelectorAll('button, input')].filter((b) => !(b.getAttribute('aria-label') || b.textContent || b.closest('label')?.textContent)!.trim());
    expect(unnamed).toHaveLength(0);
});

it('names the limit that comes first when one of them is moved', () => {
    open();
    vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
    const el = section('how-far'), [tries, money] = el.querySelectorAll('input');
    goals.sections.find((s: { id: string }) => s.id === 'how-far').mount(el);
    const verdict = () => el.querySelector('.gx-say span')!.textContent;
    tries!.value = '5'; tries!.dispatchEvent(new Event('input'));
    expect(verdict()).toContain('Tries stop it first, after 5 tries');
    expect(el.querySelectorAll('.gx-row [data-on]')).toHaveLength(5);
    money!.value = '2'; money!.dispatchEvent(new Event('input'));
    expect(verdict()).toContain('Money stops it first, after 3 tries');
});

it('says why a try on the path did not count', () => {
    open();
    vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
    const el = section('path');
    goals.sections.find((s: { id: string }) => s.id === 'path').mount(el);
    const stock = [...el.querySelectorAll('button')].find((b) => b.textContent!.includes('No stock check'))!;
    stock.click();
    expect(stock.getAttribute('aria-pressed')).toBe('true');
    expect(el.querySelectorAll('[aria-pressed="true"]')).toHaveLength(1);
    expect(el.querySelector('.gx-say span')!.textContent).toContain('it doesn’t count');
});

it('proposes what to count, and lets you say what has to stay', () => {
    const el = play('ask');
    press(el, 'Tests that take forever');
    expect(el.querySelector('.gx-now')!.textContent).toContain('Under 5 minutes');
    expect(el.querySelector('.gx-now')!.textContent).toContain('The test report');
    const stay = [...el.querySelectorAll<HTMLElement>('.gx-now__m button')];
    stay[1]!.click();
    expect(stay.map((b) => b.getAttribute('aria-pressed'))).toEqual(['true', 'false']);
    press(el, 'Yes, try to improve it');
    expect(el.querySelector('.gx-now__s')!.textContent).toContain('Nothing on your site changes while it tries');
});

it('says for every case what the number is, where it is read and what must stay', () => {
    const el = play('cases'), buttons = [...el.querySelectorAll<HTMLElement>('.gx-pick button')], seen = new Set<string>();
    expect(buttons).toHaveLength(10);
    for (const b of buttons) {
        b.click();
        const said = [...el.querySelectorAll('.gx-cases__f dd')].map((d) => d.textContent!);
        expect(said).toHaveLength(2);
        expect(said.every((t) => t.length > 8)).toBe(true);
        seen.add(el.querySelector('.gx-cases__n > span')!.textContent + said.join());
    }
    expect(seen.size).toBe(10);
});

it('finds the experiment from March, and says that it brought nothing', () => {
    const el = play('all-in-one-place');
    press(el, 'Three ways to search');
    expect(el.querySelector('.gx-say span')!.textContent).toContain('without any goal');
    press(el, 'Smaller pictures for the shop');
    expect(el.querySelector('.gx-say span')!.textContent).toContain('none of them helped');
});
