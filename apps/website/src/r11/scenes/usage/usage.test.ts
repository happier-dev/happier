// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import page from '../../data/usage.js';
import { renderEditorialHtml } from '../../editorialRenderer';

// Reduced motion: every press shows its result at once. The scenes read it when they load.
vi.hoisted(() => { Object.assign(globalThis, { matchMedia: () => ({ matches: true, addEventListener() {} }) }); });

const open = () => { document.body.innerHTML = renderEditorialHtml('usage', page); return document.body.textContent!.replace(/\s+/g, ' '); };
afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });

it('keeps every place other pages and saved links point to', () => {
    open();
    for (const id of ['ecosystem', 'gets', 'pools', 'where-you-see-it', 'three-truths', 'prices', 'work-autopsy', 'outside-sources', 'compaction', 'more-views', 'expiring', 'flow', 'month-card', 'everything-else', 'under-hood', 'faq', 'whole-crew', 'soonest-first', 'pool-order', 'never-finished', 'what-it-bought']) expect(document.querySelectorAll(`#${id}`), id).toHaveLength(1);
});

it('reads completely before a script runs', () => {
    const said = open();
    for (const text of ['at 15% left', 'without ever buying credits automatically', 'never load balancing', '#2471', '$38', 'Nobody has looked into the bag', '180K tokens', 'Undo means undo', 'midnight UTC', 'never sent']) expect(said).toContain(text);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

it('names every control and starts each scene in one state', () => {
    open();
    const unnamed = [...document.querySelectorAll('button')].filter((b) => !(b.getAttribute('aria-label') || b.textContent)!.trim());
    expect(unnamed).toHaveLength(0);
    expect([...document.querySelectorAll('.us-h .us-keys button[aria-pressed="true"]')].map((b) => b.textContent)).toEqual(['Claude pool', 'Expiring first']);
});

it('adds the leaks up to what the Coach’s screenshot says', () => {
    open();
    const costs = [...document.querySelectorAll('.us-l__n span')].map((s) => Number(s.textContent!.match(/\d+/)![0]));
    expect(`$${costs.reduce((a, b) => a + b, 0)}`).toBe(document.querySelector('.us-l__t b')!.textContent);
});

const mount = (id: string) => {
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    // jsdom has no fonts: a canvas is never drawn here, and what a press says is.
    Object.defineProperty(document, 'fonts', { configurable: true, value: { ready: new Promise(() => {}) } });
    open();
    const section = document.getElementById(id)!;
    page.sections.find((s: { id: string }) => s.id === id).mount(section);
    return section;
};

it('sends every one of the hundred lights from an agent through a project to one end', () => {
    open();
    const count = (k: number) => [...document.querySelectorAll(`#flow [data-k="${k}"] span`)].reduce((n, s) => n + Number(s.textContent), 0);
    expect([count(0), count(1), count(2)]).toEqual([100, 100, 100]);
});

it('uses up the week when agents get to work, and loses it when nobody does', () => {
    const section = mount('expiring'), said = () => section.querySelector('.mp-say [aria-live]')!.textContent;
    const press = (name: string) => [...section.querySelectorAll('button')].find((b) => b.textContent === name)!.click();
    press('Put agents on it');
    expect(said()).toContain('done');
    press('Leave it');
    expect(said()).toContain('38% is gone');
});

it('shows the month in the seven styles the App has', () => {
    const section = mount('month-card');
    expect([...section.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Daybreak', 'Sigil', 'Editorial', 'Glass', 'Holo', 'Skyline', 'Terminal']);
    expect(section.querySelectorAll('article')).toHaveLength(7);
});

it('says what happens at the limit of one job, for each of the three choices', () => {
    open();
    const section = document.getElementById('job-limit')!, text = section.textContent!;
    expect([...section.querySelectorAll('.us-keys button')].map((b) => b.textContent)).toEqual(['Tell me', 'Ask me', 'Start nothing new']);
    for (const t of ['you get a message', 'waits for your answer', 'The bag that was already open is still eaten.', 'calls the amount a minimum']) expect(text).toContain(t);
});

it('says what each rule loses at the reset, also when the other account resets first', () => {
    const section = mount('soonest-first'), said = () => section.querySelector('.mp-say span')!.textContent;
    const press = (name: string) => [...section.querySelectorAll('button')].find((b) => b.textContent === name)!.click();
    press('Most left');
    expect(said()).toContain('60% was lost');
    press('Soonest first');
    expect(said()).toContain('only 15% was lost');
    press('Rain on Work first');
    expect(said()).toContain('only 25% was lost');
    expect(said()).toContain('Work starts again');
});

it('puts all twelve on the other account with one press, or lets them wait for the reset', () => {
    const section = mount('whole-crew'), said = () => section.querySelector('.mp-say span')!.textContent, [go, wait] = section.querySelectorAll('button');
    const label = () => go!.firstElementChild!.textContent;
    expect(said()).toContain('Personal is used up');
    expect(label()).toBe('Use Work for all twelve');
    go!.click();
    expect(said()).toContain('go on with Work');
    go!.click();
    expect(said()).toContain('Work is used up');
    wait!.click();
    expect(said()).toContain('Work is free again');
});

it('offers at most three unfinished sessions of that account, those that wait for you first, and starts none', () => {
    const section = mount('never-finished'), rows = () => [...section.querySelectorAll('.us-un__r button')];
    expect(rows()).toHaveLength(3);
    expect(rows()[0]!.textContent).toContain('Waiting for you');
    expect(section.textContent).toContain('At this pace, 38% will go unused when the plan resets in 2 days.');
    (rows()[1] as HTMLButtonElement).click();
    expect(section.querySelector('.us-un')!.getAttribute('data-open')).toBe('1');
    expect(section.querySelector('.mp-say span')!.textContent).toContain('It hasn’t started');
});

it('divides what a period cost by what came out of it', () => {
    const section = mount('what-it-bought'), read = () => [...section.querySelectorAll('.us-pi__n')].map((n) => [Number(n.querySelector('b')!.textContent), Number(n.querySelector('small')!.textContent!.match(/[\d.]+/)![0])] as const);
    for (const name of ['December', 'The busiest week', 'Only the shop']) {
        [...section.querySelectorAll('button')].find((b) => b.textContent === name)!.click();
        const total = Number(section.querySelector('.mp-say span')!.textContent!.match(/\$(\d+)/)![1]), [merged, , commits] = read();
        expect(merged![0] * merged![1]).toBeCloseTo(total, -1);
        expect(commits![0] * commits![1]).toBeCloseTo(total, -1);
    }
});
