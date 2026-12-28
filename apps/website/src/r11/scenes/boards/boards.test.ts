// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import boards from '../../data/boards.js';
import { renderEditorialHtml } from '../../editorialRenderer';

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });

/** One section with its script running; it never comes into view, so only what is pressed changes. jsdom has no animations, fonts or canvas. */
function open(id: string) {
    Object.assign(Element.prototype, { animate: () => ({}) });
    Object.defineProperty(document, 'fonts', { configurable: true, value: { ready: new Promise(() => {}) } });
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {} }));
    document.body.innerHTML = renderEditorialHtml('boards', boards);
    const section = document.getElementById(id)!;
    boards.sections.find((s: { id: string }) => s.id === id).mount(section);
    return section;
}

it('keeps every chapter other pages and the docs link to', () => {
    document.body.innerHTML = renderEditorialHtml('boards', boards);
    for (const id of ['surfaces', 'board-studio', 'widgets', 'agent-app', 'beside-session', 'artifacts', 'highlights', 'keep-agent-widgets', 'custom-pages', 'details', 'faq']) expect(document.getElementById(id), id).not.toBeNull();
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

it('reads completely before a script runs', () => {
    document.body.innerHTML = renderEditorialHtml('boards', boards);
    for (const text of ['Retry payment intents on 409 conflicts', 'What a Project still needs before agents can work in it.', 'src/receipts', 'Round half-even, once, on the server.', 'Keeps its own period', 'Connect GitHub to see your own.', 'Marlow Studio']) expect(document.body.textContent).toContain(text);
});

it('moves an answered item out of Needs you', () => {
    const pond = open('board-studio'), counts = () => [...pond.querySelectorAll('.fg__p p span')].map((n) => n.textContent);
    expect(counts()).toEqual(['2', '3', '2', '1', '1']);
    pond.querySelector<HTMLButtonElement>('[data-f="hook"]')!.click();
    expect(pond.querySelector('.fc [data-a]')).toBeNull(); // Work that asks nothing offers no answer.
    pond.querySelector<HTMLButtonElement>('[data-f="pay"]')!.click();
    vi.useFakeTimers();
    pond.querySelector<HTMLButtonElement>('.fc [data-a="0"]')!.click();
    vi.runAllTimers();
    vi.useRealTimers();
    expect(pond.querySelector<HTMLElement>('[data-f="pay"]')!.dataset.s).toBe('working');
    expect(counts()[0]).toBe('1');
});

it('lets you merge only after all six files are read', () => {
    const book = open('agent-app'), merge = book.querySelector<HTMLButtonElement>('.go')!, houses = [...book.querySelectorAll<HTMLButtonElement>('[data-set="0"] button')];
    houses.slice(0, 5).forEach((h) => h.click());
    expect(merge.disabled).toBe(true);
    houses[5].click();
    expect(merge.disabled).toBe(false);
});

it('leaves a widget with its own period alone when the board filter changes', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const field = open('filters'), says = () => [...field.querySelectorAll('.sn__h b')].map((n) => n.textContent);
    expect(says()).toEqual(['331', '86k', '3', '436', '$31']);
    field.querySelectorAll<HTMLButtonElement>('.sn__k button')[2].click();
    expect(says()).toEqual(['1,402', '371k', '3', '461', '$118']);
});

it('keeps a pinned card in your Companion only', () => {
    const pair = open('beside-session'), own = (n: number) => [...pair.querySelectorAll('.pr__s')[n].querySelectorAll('.pr__o article header b')].map((b) => b.textContent);
    pair.querySelector<HTMLButtonElement>('[data-keep="rule"]')!.click();
    expect(own(0)).toContain('Rounding rule');
    expect(own(1)).toEqual(['Checkout p95']);
});
