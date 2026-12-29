// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import page from '../../data/security.js';
import { renderEditorialHtml } from '../../editorialRenderer';

// Reduced motion: every press shows its result at once. The scenes read it when they load.
vi.hoisted(() => { Object.assign(globalThis, { matchMedia: () => ({ matches: true, addEventListener() {} }) }); });

beforeEach(() => {
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(1200);
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    document.body.innerHTML = renderEditorialHtml('security', page);
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); document.body.innerHTML = ''; });

const open = (id: string) => {
    const section = document.getElementById(id)!;
    page.sections.find((s: { id: string }) => s.id === id).mount(section);
    return section;
};
const press = (section: Element, name: string) => [...section.querySelectorAll('button')].find((b) => b.textContent!.includes(name))!.click();
const seen = (section: Element, css: string) => +section.querySelector<HTMLElement>(css)!.style.opacity > 0;

it('keeps every chapter other pages and saved links point to', () => {
    for (const id of ['relay-ledger', 'post-quantum', 'architecture', 'faq']) expect(document.getElementById(id), id).not.toBeNull();
    for (const name of ['keys', 'pairing', 'storage', 'notifications', 'selfhost', 'source']) expect(document.querySelector(`[data-section="security-${name}"]`), name).not.toBeNull();
    for (const link of document.querySelectorAll('a[href^="#"]')) expect(document.getElementById(link.getAttribute('href')!.slice(1))).not.toBeNull();
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

it('reads the message in the ball in plaintext mode only', () => {
    const tent = open('what-we-see'), ball = () => tent.querySelector('.se-see__x')!.textContent;
    press(tent, 'When did I write');
    expect(ball()).toBe('09:41');
    press(tent, 'What did I write');
    expect(ball()).not.toContain('hotfix');
    press(tent, 'plaintext mode');
    expect(ball()).toBe('push the hotfix branch');
});

it('opens the wrap only when both locks are broken', () => {
    const wrap = open('post-quantum');
    press(wrap, 'classical');
    expect(seen(wrap, '.se-coc__in')).toBe(false);
    press(wrap, 'post-quantum');
    expect(seen(wrap, '.se-coc__in')).toBe(true);
    press(wrap, 'classical');
    expect(seen(wrap, '.se-coc__in')).toBe(false);
});

it('finds the bone again with any one of the three, and never without them', () => {
    const lawn = open('your-key'), found = () => seen(lawn, '.se-bon__bo');
    expect(found()).toBe(false);
    for (const way of ['signed-in device', 'key you saved', 'password']) {
        press(lawn, way);
        expect(found(), way).toBe(true);
        press(lawn, way);
        expect(found(), way).toBe(false);
    }
});

it('encrypts what a visitor types and shows the size the relay would see', async () => {
    const wire = open('path'), field = wire.querySelector('textarea')!, row = () => wire.querySelector('.se-wir__c em')!.textContent!;
    const text = 'delete the staging database';
    field.value = text;
    field.dispatchEvent(new Event('input'));
    await vi.waitFor(() => expect(wire.querySelector('.se-wir__o')!.textContent).toBe(text));
    expect(wire.querySelector('.se-wir__z')!.textContent).toBe(`${atob(row()).length} bytes`);
    expect(atob(row())).not.toContain('staging');
});
