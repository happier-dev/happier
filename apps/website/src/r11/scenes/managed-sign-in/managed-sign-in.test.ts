// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import page from '../../data/managed-sign-in.js';
import { renderEditorialHtml } from '../../editorialRenderer';

// Reduced motion: every press shows its result at once. The scenes read it when they load.
vi.hoisted(() => { Object.assign(globalThis, { matchMedia: () => ({ matches: true, addEventListener() {} }) }); });

beforeEach(() => {
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    document.body.innerHTML = renderEditorialHtml('managed-sign-in', page);
});
afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });

const open = (id: string) => {
    const section = document.getElementById(id)!;
    page.sections.find((s: { id: string }) => s.id === id).mount(section);
    return section;
};
const press = (section: Element, name: string) => [...section.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || b.textContent!).includes(name))!.click();

it('keeps every chapter other pages and saved links point to', () => {
    for (const id of ['ways', 'certificates', 'set-up', 'impact', 'who-is-affected', 'devices', 'recover', 'expired', 'lost-device', 'new-device', 'faq']) expect(document.getElementById(id), id).not.toBeNull();
    for (const link of document.querySelectorAll('a[href^="#"]')) expect(document.getElementById(link.getAttribute('href')!.slice(1))).not.toBeNull();
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

it('turns nothing on for everyone when a sign-in is only plugged in', () => {
    const ways = open('ways');
    const everyone = () => ways.querySelector('.mi-plug__k')!.getAttribute('aria-pressed');
    press(ways, 'Plug in GitHub');
    expect(everyone()).toBe('false');
    press(ways, 'For everyone');
    expect(everyone()).toBe('true');
    press(ways, 'Plug in Entra ID');
    expect(everyone()).toBe('false');
});

it('shuts all four gates on the last day, and only the phone’s own two when a phone is lost', () => {
    const days = open('days');
    const gates = () => [...days.querySelectorAll('.mi-gate')].map((g) => (g as HTMLElement).dataset.tone);
    press(days, 'Leaving');
    expect(gates()).toEqual(['shut', 'shut', 'shut', 'shut']);
    press(days, 'Lost phone');
    expect(gates()).toEqual(['shut', 'shut', 'open', 'open']);
});

it('changes a suggested setting and leaves a locked one alone', () => {
    const devices = open('devices');
    const value = (i: number) => devices.querySelectorAll('[data-v]')[i]!.textContent;
    press(devices, 'Turn Highest permission mode');
    expect(value(1)).toBe('Accept edits');
    press(devices, 'Turn Agent for new sessions');
    expect(value(3)).toBe('Codex');
    press(devices, 'Lock Agent for new sessions');
    expect(value(3)).toBe('Claude Code');
});
