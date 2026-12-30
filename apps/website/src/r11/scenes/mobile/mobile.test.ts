// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import mobile from '../../data/mobile.js';
import { renderEditorialHtml } from '../../editorialRenderer';
import { mount as mountDesk } from './desk.js';
import { mount as mountGlance } from './glance.js';
import { mount as mountLock } from './lock.js';
import { mount as mountThumb } from './thumb.js';

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); document.body.innerHTML = ''; });
const page = () => { document.body.innerHTML = renderEditorialHtml('mobile', mobile); };
const press = (root: ParentNode, selector: string) => root.querySelector<HTMLElement>(selector)!.click();

it('has every chapter a jump link or a saved link points to', () => {
    page();
    const jumps = [...document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')].map((a) => a.getAttribute('href')!.slice(1));
    expect(jumps.length).toBeGreaterThan(10);
    for (const id of [...jumps, 'mobile-live', 'mobile-glance', 'mobile-widgets', 'mobile-everywhere', 'mobile-away', 'mobile-review', 'mobile-voice', 'mobile-quiet', 'mobile-thumb', 'mobile-desk', 'ecosystem', 'faq']) expect(document.getElementById(id), id).not.toBeNull();
});

it('reads completely before a script runs', () => {
    page();
    for (const text of ['Allow running pnpm prisma migrate deploy?', 'Claude Code asks permission to use Bash', 'Manage who can use what, wherever you are.', 'Shall I fix it?', 'Not sent. It waits in your Inbox.', 'No password, no key, nothing to type.', 'Let people pick up their order on Sundays.', 'Get a coffee']) expect(document.body.textContent).toContain(text);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
    expect(document.querySelectorAll('#mobile-everywhere [role=tabpanel] h3')).toHaveLength(8);
});

it('asks for Face ID before an answer leaves an iPhone, and not on Android', () => {
    vi.useFakeTimers();
    vi.stubGlobal('innerWidth', 1440);
    page();
    const lock = document.getElementById('mobile-live')!;
    mountLock(lock);
    press(lock, '[data-stack]');
    press(lock, '[data-push="mig"]');
    press(lock, '[data-answer="mig:deny"]');
    expect(lock.querySelector('.os-auth')!.textContent).toBe('Face ID');
    expect(lock.querySelectorAll('.lk__log li')).toHaveLength(0);
    vi.runAllTimers();
    expect(lock.querySelector('.lk__log')!.textContent).toContain('Denied.');
    press(lock, '[data-os="android"]');
    press(lock, '[data-toggle="choice"]');
    press(lock, '[data-answer="choice:1"]');
    expect(lock.querySelector('.os-auth')).toBeNull();
    expect(lock.querySelectorAll('.lk__log li')).toHaveLength(2);
});

it('says no more on the lock screen than the mode allows', () => {
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {} }));
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    page();
    const glance = document.getElementById('mobile-glance')!, says = () => glance.querySelector('.gn__f')!.textContent!;
    Object.defineProperty(document, 'fonts', { configurable: true, value: { ready: new Promise(() => {}) } });
    mountGlance(glance);
    press(glance, '[data-mode="title"]');
    expect(says()).toContain('Ship billing retries');
    expect(says()).not.toContain('pnpm prisma');
    press(glance, '[data-mode="status"]');
    expect(says()).not.toContain('Ship billing retries');
    expect(says()).toContain('A Session needs your permission');
});

it('switches sessions with one finger, by the rules of the app', () => {
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {} }));
    HTMLElement.prototype.animate = () => ({}) as Animation; // jsdom has no animations
    let ms = 1000; vi.spyOn(performance, 'now').mockImplementation(() => ms);
    page(); mountThumb(document.body);
    const bar = document.querySelector<HTMLElement>('.tm-bar')!, head = document.querySelector<HTMLElement>('.tm-h')!, title = () => head.querySelector('b')!.textContent;
    const go = (node: HTMLElement, moves: [number, number][], step: number) => {
        const fire = (type: string, [x, y]: [number, number]) => { ms += step; node.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true, clientX: 200 + x, clientY: 600 + y }), { pointerId: 1, pointerType: 'mouse' })); };
        fire('pointerdown', [0, 0]); moves.forEach((m) => fire('pointermove', m)); fire('pointerup', moves.at(-1)!);
    };
    expect(title()).toBe('Sunday pick-up');
    go(bar, [[30, 0]], 200); expect(title()).toBe('Sunday pick-up'); // too short
    go(bar, [[40, 0], [100, 0]], 100); expect(title()).toBe('Cake photos'); // the next one in the list
    go(bar, [[-40, 0], [-100, 0]], 100); expect(title()).toBe('Sunday pick-up'); // and back
    go(bar, [[0, -60], [0, -125], [0, -169]], 100); expect(title()).toBe('Faster search'); // up, and two further
    go(bar, [[0, -60], [0, -125], [0, -60]], 100); expect(title()).toBe('Faster search'); // up and down again: stays
    go(bar, [[0, -30], [0, -70]], 12); expect(title()).toBe('Sunday pick-up'); // a flick: the one before
    go(head, [[0, 40], [0, 90]], 100); expect(document.querySelector('.tm')!.hasAttribute('data-all')).toBe(true);
    press(document, '.tm-all [data-id="labels"]'); expect(title()).toBe('Allergy labels');
});

it('keeps the phone quiet at the desk and lets it speak when you get up', () => {
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {} }));
    page(); mountDesk(document.body);
    const says = () => document.querySelector('.dq__s [role]')!.textContent;
    press(document, '.dq__k button:nth-child(2)'); expect(says()).toContain('comes to your phone');
    press(document, '.dq__k button:nth-child(1)'); expect(says()).toContain('only there');
});
