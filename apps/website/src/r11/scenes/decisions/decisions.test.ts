// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import decisions from '../../data/decisions.js';
import { renderEditorialHtml } from '../../editorialRenderer';

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });
const page = () => { document.body.innerHTML = renderEditorialHtml('decisions', decisions); };

it('has every chapter a jump link or a saved link points to', () => {
    page();
    const jumps = [...document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')].map((a) => a.getAttribute('href')!.slice(1));
    for (const id of [...jumps, 'how-it-works', 'by-doing', 'answer', 'away', 'ask', 'delegate', 'history', 'one-sign-in', 'look-together', 'more', 'faq']) expect(document.getElementById(id), id).not.toBeNull();
    const ids = [...document.querySelectorAll('[id]')].map((n) => n.id);
    expect(new Set(ids).size).toBe(ids.length);
});

it('reads completely before a script runs', () => {
    page();
    for (const text of ['What happens to a saved cart when someone signs out on a shared device?', 'QA 3 went ahead at 08:20', 'May I refund it all?', 'Which way up?', 'For devbox', 'My soup is getting bigger.', 'You signed in once.', 'Round refunds half-up', 'Corrected by you', 'How much milk? Say when!', 'Like a conker.', 'Tea and scone']) expect(document.body.textContent).toContain(text);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

/** A scene in its settled state, as somebody who asked for less motion sees it. */
async function settled(name: 'cement' | 'dinner' | 'drip' | 'lanes' | 'painters' | 'sister' | 'statues' | 'tea' | 'wall') {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, addListener: () => {} }));
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    Object.defineProperty(document, 'fonts', { configurable: true, value: { ready: new Promise(() => {}) } });
    vi.resetModules();
    const { mount } = await { cement: () => import('./cement.js'), dinner: () => import('./dinner.js'), drip: () => import('./drip.js'), lanes: () => import('./lanes.js'), painters: () => import('./painters.js'), sister: () => import('./sister.js'), statues: () => import('./statues.js'), tea: () => import('./tea.js'), wall: () => import('./wall.js') }[name]();
    page();
    const section = document.getElementById({ cement: 'history', dinner: 'away', drip: 'look-together', lanes: 'answer', painters: 'went-ahead', sister: 'delegate', statues: 'one-sign-in', tea: 'by-doing', wall: 'ask' }[name])!;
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
    expect(says(0)).toBe('Open');
    expect(section.querySelector('[data-di-say]')!.textContent).toContain('stays open in your Inbox');
});

it('fills in all three answers from one sentence, and still waits for you to send them', async () => {
    const section = await settled('lanes'), send = section.querySelector<HTMLButtonElement>('[data-di-send]')!, says = (i: number) => section.querySelector(`[data-r="${i}"] [data-di-s]`)!.textContent;
    button(section, 'Say it in one go').click();
    expect([0, 1, 2].map(says)).toEqual(['Ready: Clear it', 'Ready: Stripe’s field', 'Ready: The cart’s']);
    section.querySelector<HTMLElement>('input[name="di-2"][value="1"]')!.click();
    expect(says(2)).toBe('Ready: The card’s own');
    expect(send.disabled).toBe(false);
});

it('lets who you ask tell you, or answer for you', async () => {
    const section = await settled('wall'), says = () => section.querySelector('.dc-t span')!.textContent;
    button(section, 'A session').click();
    expect(says()).toContain('Nothing goes out before you send it.');
    button(section, 'They may answer it').click();
    expect(says()).toContain('A session answers for you.');
    expect(button(section, 'A session').getAttribute('aria-pressed')).toBe('true');
});

it('keeps the answer for a computer that is away', async () => {
    const section = await settled('dinner'), says = () => section.querySelector('.dc-t span')!.textContent;
    button(section, 'devbox is away').click();
    expect(says()).toContain('waits for devbox');
    button(section, 'devbox is back').click();
    expect(says()).toContain('has your answer');
});

it('looks first, and sends the replies only when you press', async () => {
    const section = await settled('drip'), says = () => section.querySelector('.dc-t span')!.textContent;
    button(section, 'Look into it together').click();
    expect(says()).toContain('nothing has gone out');
    button(section, 'Send all 3').click();
    expect(says()).toContain('Sent.');
});

it('needs one sign-in for everybody who stopped', async () => {
    const section = await settled('statues'), says = () => section.querySelector('.dc-t span')!.textContent;
    button(section, 'Sign out').click();
    expect(says()).toContain('Four sessions wait');
    button(section, 'Sign in again').click();
    expect(says()).toContain('All four go on');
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
    button(section, 'Wording').click();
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
