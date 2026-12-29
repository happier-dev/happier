// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import goals from '../../data/goals.js';
import { renderEditorialHtml } from '../../editorialRenderer';

const open = () => { document.body.innerHTML = renderEditorialHtml('goals', goals); return document.body.textContent!.replace(/\s+/g, ' '); };
const section = (id: string) => document.getElementById(id)!;
afterEach(() => { document.body.innerHTML = ''; vi.unstubAllGlobals(); });

it('tells the whole story before a script runs', () => {
    const said = open();
    for (const id of ['one-sentence', 'on-your-phone', 'done', 'how-bold', 'how-far', 'experiments', 'path', 'two-wishes', 'measured-again', 'more', 'details', 'faq']) expect(document.querySelectorAll(`#${id}`), id).toHaveLength(1);
    for (const text of ['Keep going until all checkout tests pass.', '42 of 48', 'Not known yet', '23 of 24', 'Money stops it first, after 10 tries', 'Nine hops instead of two', 'Nine tries, four of them helped', 'Broke something', 'Heels down, book flat']) expect(said).toContain(text);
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
