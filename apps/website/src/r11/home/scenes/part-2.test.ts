// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { html as assistantHtml, mount as mountAssistant } from './assistant.js';
import { html as databaseHtml, mount as mountDatabase } from './database.js';
import { html as documentsHtml, mount as mountDocuments } from './documents.js';
import { html as pointHtml, mount as mountPoint } from './point.js';

/** A home scene's html is a function; modules.d.ts names the feature pages' `html`, which is text. */
const scene = (html: unknown, mount: (el: HTMLElement) => void) => {
    document.body.innerHTML = `<section>${(html as (o: { id: string }) => string)({ id: 'x' })}</section>`;
    const el = document.querySelector('section')!;
    mount(el);
    return el;
};
const press = (el: HTMLElement, name: string) => [...el.querySelectorAll('button')].find((b) => b.textContent!.includes(name))!.click();

beforeEach(() => {
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {} }));
});
afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });

it('shows exactly the customers a question is about, and says how many', () => {
    const el = scene(databaseHtml, mountDatabase);
    const up = () => [...el.querySelectorAll('li:not(.is-off) b')].map((b) => b.textContent);
    const sql = () => el.querySelector('code')!.textContent;
    const count = () => el.querySelector('[aria-live]')!.textContent;
    press(el, 'pay');
    const unpaid = up();
    expect(sql()).toBe('SELECT name FROM customers WHERE NOT paid;');
    expect(count()).toBe(`${unpaid.length} of 40`);
    // The next question is asked of those who are still up.
    press(el, 'rye');
    expect(sql()).toBe("SELECT name FROM customers WHERE NOT paid AND bread = 'rye';");
    expect(up().length).toBeGreaterThan(0);
    expect(up().length).toBeLessThan(unpaid.length);
    expect(up().filter((name) => !unpaid.includes(name))).toEqual([]);
    press(el, 'rye');
    press(el, 'pay');
    expect([count(), up().length]).toEqual(['40 customers', 40]);
});

it('gives the assistant you press its turn', () => {
    const el = scene(assistantHtml, mountAssistant);
    press(el, 'Cursor');
    expect([...el.querySelectorAll('[aria-pressed="true"]')].map((b) => b.textContent)).toEqual(['Cursor']);
    expect([...el.querySelectorAll<SVGElement>('.orch__a')].filter((g) => g.style.display !== 'none')).toHaveLength(1);
});

it('puts the file you press on the table, with its own wrong price', () => {
    const el = scene(documentsHtml, mountDocuments);
    press(el, 'Word');
    const [file, ...rest] = [...el.querySelectorAll<SVGElement>('.oper__f')].filter((g) => g.style.display !== 'none');
    expect(rest).toEqual([]);
    expect(file!.textContent).toContain('Offer.docx');
    expect(el.querySelector('.oper__now')!.textContent).toBe('€1,900');
});

it('stops guessing as soon as you point', () => {
    const el = scene(pointHtml, mountPoint);
    expect(el.querySelector('.itch__say')!.textContent).toBe('Higher.');
    el.querySelector<HTMLButtonElement>('.itch__b')!.click();
    expect(el.querySelector('.itch__say')!.textContent).toBe('There!');
    expect(el.querySelector<HTMLElement>('.itch__at')!.style.opacity).toBe('1');
});
