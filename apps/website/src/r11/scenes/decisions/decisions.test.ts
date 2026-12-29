// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import decisions from '../../data/decisions.js';
import { renderEditorialHtml } from '../../editorialRenderer';

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });
const page = () => { document.body.innerHTML = renderEditorialHtml('decisions', decisions); };

it('has every chapter a jump link or a saved link points to', () => {
    page();
    const jumps = [...document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')].map((a) => a.getAttribute('href')!.slice(1));
    for (const id of [...jumps, 'how-it-works', 'by-doing', 'answer', 'spotlights', 'retry', 'delegate', 'history', 'more', 'faq']) expect(document.getElementById(id), id).not.toBeNull();
    const ids = [...document.querySelectorAll('[id]')].map((n) => n.id);
    expect(new Set(ids).size).toBe(ids.length);
});

it('reads completely before a script runs', () => {
    page();
    for (const text of ['What happens to a saved cart when someone signs out on a shared device?', 'QA 3 went ahead at 08:20', 'May I delete the old carts?', 'Round refunds half-up', 'Corrected by you', 'How much milk? Say when!', 'Like a conker.', 'Tea and scone']) expect(document.body.textContent).toContain(text);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

/** A scene in its settled state, as somebody who asked for less motion sees it. */
async function settled(name: 'cement' | 'lanes' | 'painters' | 'sister' | 'tea') {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, addListener: () => {} }));
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    Object.defineProperty(document, 'fonts', { configurable: true, value: { ready: new Promise(() => {}) } });
    vi.resetModules();
    const { mount } = await { cement: () => import('./cement.js'), lanes: () => import('./lanes.js'), painters: () => import('./painters.js'), sister: () => import('./sister.js'), tea: () => import('./tea.js') }[name]();
    page();
    const section = document.getElementById({ cement: 'history', lanes: 'answer', painters: 'went-ahead', sister: 'delegate', tea: 'by-doing' }[name])!;
    mount(section);
    return section;
}
const button = (root: ParentNode, name: string) => [...root.querySelectorAll('button')].find((b) => b.textContent!.includes(name))!;

it('sends only the answers that are ready, each to the session that asked', async () => {
    const section = await settled('lanes'), send = section.querySelector<HTMLButtonElement>('[data-di-send]')!, says = (i: number) => section.querySelector(`[data-r="${i}"] [data-di-s]`)!.textContent;
    expect(send.disabled).toBe(true);
    section.querySelector<HTMLElement>('input[name="di-1"][value="1"]')!.click();
    expect(says(1)).toBe('Ready: Our own');
    send.click();
    expect(says(1)).toBe('Working again');
    expect(says(0)).toBe('Not ready');
    expect(section.querySelector('[data-di-say]')!.textContent).toBe('1 sent. The rest still wait in your Inbox.');
});

it('runs the affected checks again only when you change the answer', async () => {
    const section = await settled('painters'), says = () => section.querySelector('.dc-t span')!.textContent;
    button(section, 'Change it').click();
    expect(says()).toContain('six affected checks run again');
    button(section, 'Keep it').click();
    expect(says()).toBe('Kept. Nothing runs again.');
});

it('brings what is outside the rules to you, and only that', async () => {
    const section = await settled('sister'), you = section.querySelector('.si__u')!;
    expect(you.hasAttribute('data-on')).toBe(true);
    button(section, 'A name').click();
    expect(you.hasAttribute('data-on')).toBe(false);
});

it('can be taken back, and decided again', async () => {
    const section = await settled('cement');
    button(section, 'Take it back').click();
    expect(section.querySelector('.dc-t span')!.textContent).toContain('asks you again');
    button(section, 'Decide it again').click();
    expect(button(section, 'Take it back')).toBeDefined();
});

it('puts what your hand did into words, and sends it only when you press Send', async () => {
    const section = await settled('tea'), says = () => section.querySelector('.sw__a b > span')!.textContent, send = section.querySelector<HTMLButtonElement>('.sw__a button')!, milk = section.querySelector<HTMLInputElement>('input[type="range"]')!;
    milk.value = '10';
    milk.dispatchEvent(new Event('input'));
    expect(says()).toBe('Just milk, then.');
    expect(send.disabled).toBe(false);
    send.click();
    expect(send.disabled).toBe(true);
    // Changing your mind makes it a draft again.
    milk.value = '0';
    milk.dispatchEvent(new Event('input'));
    expect(says()).toBe('None. Black.');
    expect(send.disabled).toBe(false);

    button(section, 'What first').click();
    expect(says()).toBe('Milk first, then the tea bag, then the hot water.');
    section.querySelector('[data-o="0"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', cancelable: true }));
    expect(says()).toBe('Tea bag first, then the milk, then the hot water.');

    button(section, 'Which one').click();
    section.querySelector<HTMLButtonElement>('[data-l="1"]')!.click();
    expect(says()).toBe('The right one, where the second cup is free.');
});
