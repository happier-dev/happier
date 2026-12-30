// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import reviews from '../../data/reviews.js';
import { renderEditorialHtml } from '../../editorialRenderer';

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });
const page = () => { document.body.innerHTML = renderEditorialHtml('reviews', reviews); };

it('has every chapter a jump link or a saved link points to', () => {
    page();
    const jumps = [...document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')].map((a) => a.getAttribute('href')!.slice(1));
    expect(jumps.length).toBeGreaterThan(10);
    // Other pages, the docs and older links use these.
    for (const id of [...jumps, 'loop', 'decide-fix', 'walkthrough-tour', 'rounds', 'fixes', 'second-opinion', 'line-comments', 'habits', 'panels', 'inbox', 'codebase-scans', 'incoming-pr', 'trust', 'faq']) expect(document.getElementById(id), id).not.toBeNull();
});

it('reads completely before a script runs', () => {
    page();
    for (const text of ['The card number ends up in the log', 'Three problems worth fixing.', 'What people notice', 'One is still there, and one is new.', 'Pressing Refund twice pays twice.', 'All 290 files read.', 'Not safe yet.', '3 notes, and nothing sent yet.', 'Every turn has been read.', 'No news is good news.', 'You choose. Your agent fixes.', 'Two agents and one person.', 'The Pay button works twice', 'Tests that prove it']) expect(document.body.textContent).toContain(text);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

it('says who noticed what when a reviewer sits out', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, addListener: () => {} }));
    vi.resetModules();
    const read = await import('./read.js');
    document.body.innerHTML = read.html;
    read.mount(document.body);
    const press = (name: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === name)!.click();
    press('DeepSec');
    expect(document.querySelector('p span')!.textContent).toBe('Two found. One goes live, and nobody noticed.');
    expect(document.querySelectorAll('li')[1].textContent).toContain('Nobody noticed');
    press('DeepSec');
    expect(document.querySelector('p span')!.textContent).toBe('Three problems worth fixing. You choose what happens next.');
});

/** A scene in its settled state, as somebody who asked for less motion sees it. */
async function settled(scene: 'opinion' | 'notes' | 'cards' | 'table' | 'museum' | 'cake') {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, addListener: () => {} }));
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    vi.resetModules();
    const { html, mount, commandHTML } = await { opinion: () => import('./opinion.js'), notes: () => import('./notes.js'), cards: () => import('./cards.js'), table: () => import('./table.js'), museum: () => import('./museum.js'), cake: () => import('./cake.js') }[scene]() as { html: string; mount: (el: HTMLElement) => void; commandHTML?: string };
    document.body.innerHTML = html + (commandHTML || '');
    mount(document.body);
    return (name: string) => [...document.querySelectorAll('button')].find((b) => b.textContent!.includes(name))!;
}

it('answers the question you ask, and names what nobody checked', async () => {
    const button = await settled('opinion');
    button('About a plan').click();
    expect(document.querySelector('.gl__a span')!.textContent).toContain('Yes, they will.');
    expect(document.querySelector('.gl__o span')!.textContent).toBe('Not checked: whether partners copied the old addresses');
});

it('gives the agent only the fixes you picked', async () => {
    const button = await settled('cards'), side = (name: string) => [...document.querySelectorAll(`[data-side="${name}"] li b`)].map((b) => b.textContent);
    button('Ask why').click();
    expect(document.querySelector('.cg__c[data-turned]')!.textContent).toContain('Nothing stops a second press');
    button('Fix it').click();
    for (let i = 0; i < 4; i++) button('Leave it').click();
    expect(side('fix')).toEqual(['The Pay button works twice']);
    expect(side('stay')).toHaveLength(4);
    expect(document.querySelector('.cg__t span')!.textContent).toContain('Claude got one of five.');
    button('Deal again').click();
    expect(side('fix')).toEqual([]);
});

it('asks exactly the readers at the table, in the command too', async () => {
    const button = await settled('table'), command = () => document.querySelector('[data-command]')!.textContent;
    expect(command()).toBe('happier session review start fix-settings-modal --engines claude,codex --json');
    button('DeepSec').click();
    button('Claude Code').click();
    expect(command()).toBe('happier session review start fix-settings-modal --engines codex,deepsec --json');
    expect(document.querySelector<HTMLElement>('[data-copy]')!.dataset.copy).toBe(command());
    for (const name of ['Codex', 'DeepSec', 'Maya']) button(name).click();
    expect(document.querySelector('.tb__a span')!.textContent).toContain('Ask at least one reader.');
});

it('walks from stop to stop and says what the code does', async () => {
    const button = await settled('museum');
    expect(button('Previous').disabled).toBe(true);
    for (let i = 0; i < 3; i++) button('Next').click();
    expect(document.querySelector('.mu__a span')!.textContent).toContain('exactly one charge lands');
    expect(button('Next').disabled).toBe(true);
});

it('sends the notes that are on the diff, all at once', async () => {
    const button = await settled('notes');
    button('SessionActions').click();
    expect(button('Send').textContent).toBe('Send 4 notes');
    button('Send').click();
    expect(document.querySelector('.nt__t span')!.textContent).toBe('Claude has all 4 notes, and starts on them.');
});

it('sorts the files by name or in reading order, and says what each one does', async () => {
    const button = await settled('cake'), says = () => document.querySelector('.ck__w span')!.textContent;
    const row = () => [...document.querySelectorAll<HTMLElement>('.ck__t ol li')].sort((a, b) => +a.style.getPropertyValue('--x') - +b.style.getPropertyValue('--x')).map((li) => li.querySelector('b')!.textContent);
    expect(row().slice(0, 3)).toEqual(['Measure the flour', 'Break the eggs', 'Whisk']);
    button('Whisk').click();
    expect(says()).toBe('retryPolicy.ts After a clash, try again. Exactly once.');
    button('A to Z').click();
    expect(row()).toEqual([...row()].sort());
    expect(says()).toContain('Sorted by name');
    button('Add the candles').click();
    expect(says()).toContain('ci.yml These tests run on the version production uses.');
});

it('hangs every remark at its sentence, and shows in version 2 what stood there before', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, addListener: () => {} }));
    vi.resetModules();
    const letter = await import('./letter.js');
    document.body.innerHTML = letter.html;
    letter.mount(document.body);
    const press = (name: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === name)!.click(), says = () => document.querySelector('[role="status"]')!.textContent;
    expect([...document.querySelectorAll('.lv__l aside')].map((a) => a.parentElement!.querySelector('del')!.textContent)).toEqual(['Anna', 'March', 'roses']);
    press('Fix these 3');
    expect(says()).toContain('Version 2.');
    expect(document.querySelector('.lv__h')!.textContent).toBe('Version 2Checked by Codex');
    press('What did it say before?');
    expect(document.querySelector<HTMLElement>('.lv')!.dataset.s).toBe('before');
    press('Post it');
    press('Write another one');
    press('Post it as it is');
    expect(says()).toContain('“Dear Anna” is in the post.');
});
