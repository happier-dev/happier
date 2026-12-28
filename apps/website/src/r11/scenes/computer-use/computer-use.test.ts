// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import computerUse from '../../data/computer-use.js';
import { renderEditorialHtml } from '../../editorialRenderer';

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });
const page = () => { document.body.innerHTML = renderEditorialHtml('computer-use', computerUse); };

it('has every chapter a jump link or a saved link points to', () => {
    page();
    const jumps = [...document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')].map((a) => a.getAttribute('href')!.slice(1));
    // Voice control, the docs and older links use these.
    for (const id of [...jumps, 'phone-control', 'recording', 'screen-capture', 'take-over', 'target-ring', 'control-sim', 'floating-pip', 'capture-global', 'annotator', 'everywhere-tabs', 'faq']) expect(document.getElementById(id), id).not.toBeNull();
    const ids = [...document.querySelectorAll('[id]')].map((n) => n.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

/** A scene in its settled state, as somebody who asked for less motion sees it. */
async function settled(name: 'claw' | 'crossword' | 'heads', id: string) {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, addListener: () => {} }));
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    Object.defineProperty(document, 'fonts', { configurable: true, value: { ready: new Promise(() => {}) } });
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    vi.resetModules();
    const { mount } = await { claw: () => import('./claw.js'), crossword: () => import('./crossword.js'), heads: () => import('./heads.js') }[name]();
    page();
    const section = document.getElementById(id)!;
    mount(section);
    return section;
}
const button = (root: ParentNode, name: string) => [...root.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || b.textContent!).includes(name))!;

it('gives each of the five moves its answer under every setting', async () => {
    const section = await settled('claw', 'control-sim'), answers = () => [...section.querySelectorAll('.cuc__toys p span')].map((s) => s.textContent);
    expect(answers()).toEqual(['Allowed', 'Asks you first', 'Asks you first', 'Asks you first', 'Agent stops at once']);
    button(section, 'See only').click();
    expect(answers()).toEqual(['Allowed', 'Refused: look only', 'Refused: look only', 'Refused: look only', 'Agent stops at once']);
    button(section, 'Paste from the clipboard').click();
    expect(section.querySelector('.cuc__why span')!.textContent).toContain('Clipboard writes need See and use.');
    button(section, 'Let it work').click();
    expect(answers()).toEqual(['Allowed', 'Allowed', 'Allowed', 'Allowed', 'Agent stops at once']);
    expect(section.querySelector('.cuc__why span')!.textContent).toContain('Copies text to that computer’s clipboard.');
});

it('hands the pencil over and back', async () => {
    const section = await settled('crossword', 'take-over'), pill = () => section.querySelector('.cu-pill')!.textContent;
    section.querySelector<HTMLElement>('.cu-pill button')!.click();
    expect(pill()).toContain('You have control');
    section.querySelector<HTMLElement>('.cu-pill button')!.click();
    expect(pill()).toContain('Claude is using Safari');
    expect(button(section, 'Take control')).toBeTruthy();
});

it('names whose desktop is on the headless server before a script runs', () => {
    page();
    for (const text of ['Claude Code testing the installer', 'Codex filling a settings form', 'Finishing a sign-in by hand', 'Linux server · no monitor']) expect(document.getElementById('headless-linux')!.textContent).toContain(text);
});
