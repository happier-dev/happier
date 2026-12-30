// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import voice from '../../data/voice.js';
import { renderEditorialHtml } from '../../editorialRenderer';

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });
const page = () => { document.body.innerHTML = renderEditorialHtml('voice', voice); };

it('has every chapter a jump link or a saved link points to', () => {
    page();
    const jumps = [...document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')].map((a) => a.getAttribute('href')!.slice(1));
    // Other pages, the docs and older links use these.
    for (const id of [...jumps, 'knows-the-page', 'finds-it', 'draws-on-your-screen', 'does-it', 'talk-show-do', 'voice-agent', 'two-ways', 'ecosystem', 'pipeline', 'across-sessions', 'spotlights', 'steering', 'brief-me', 'go-through', 'transcripts', 'setup-recovery', 'voice-tools', 'everything-else', 'under-the-hood', 'faq']) expect(document.getElementById(id), id).not.toBeNull();
    const ids = [...document.querySelectorAll('[id]')].map((n) => n.id);
    expect(new Set(ids).size).toBe(ids.length);
});

it('reads completely before a script runs', () => {
    page();
    for (const text of ['How’s the relay retry going?', 'Codex wants to know how long a wait may get.', 'Should I allow it?', 'Tell Release 0.3 to run the migration check.', 'Good morning, Maya. One thing needs you:', 'Price list asks: with cents, or without?', 'Two tests still fail.', 'Sherpa ONNX', 'The text is in your draft.']) expect(document.body.textContent).toContain(text);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

/** A scene in its settled state, as somebody who asked for less motion sees it. */
async function settled(name: 'stove' | 'faces' | 'valley' | 'mouse' | 'this' | 'bags') {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, addListener: () => {} }));
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    Object.defineProperty(document, 'fonts', { configurable: true, value: { ready: new Promise(() => {}) } });
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    vi.resetModules();
    const { mount } = await { stove: () => import('./stove.js'), faces: () => import('./faces.js'), valley: () => import('./valley.js'), mouse: () => import('./mouse.js'), this: () => import('./this.js'), bags: () => import('./bags.js') }[name]();
    page();
    const section = document.getElementById({ stove: 'voice-agent', faces: 'pipeline', valley: 'two-ways', mouse: 'does-it', this: 'knows-the-page', bags: 'go-through' }[name])!;
    mount(section);
    return section;
}
const button = (root: ParentNode, name: string) => [...root.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || b.textContent!).includes(name))!;

it('puts the piece you press into the face, and one provider into all three parts', async () => {
    const section = await settled('faces'), face = (panel: string) => [...section.querySelectorAll(`#vpipe-p-${panel} li[data-on]`)].map((li) => li.textContent);
    expect(face('pipeline').join()).toContain('Sherpa ONNX');
    const ears = section.querySelectorAll('#vpipe-p-pipeline ul')[1]!;
    ears.querySelector<HTMLElement>('li[data-on] + li button')!.click();
    expect(face('pipeline').join()).toMatch(/Claude Code.*Local Server.*Kokoro TTS/);
    section.querySelector<HTMLElement>('#vpipe-t-realtime')!.click();
    expect(section.querySelector<HTMLElement>('#vpipe-p-pipeline')!.inert).toBe(true);
    section.querySelector<HTMLElement>('#vpipe-p-realtime li[data-on] + li button')!.click();
    expect(new Set([...section.querySelectorAll('#vpipe-p-realtime .vfa__k ul')].map((ul) => [...ul.children].findIndex((li) => li.hasAttribute('data-on')))).size).toBe(1);
});

it('gives the kettle your answer', async () => {
    const section = await settled('stove'), says = () => section.querySelector('.vst__t span')!.textContent;
    button(section, 'Not now').click();
    expect(says()).toContain('Then it waits for you.');
    button(section, 'Yes, allow it').click();
    expect(says()).toContain('Allowed');
});

it('mutes and ends a call, and dictation never sends', async () => {
    const section = await settled('valley'), note = () => section.querySelector('.vva__n span')!.textContent;
    expect(note()).toContain('Nothing was sent.');
    button(section, 'Voice conversation').click();
    button(section, 'Mute').click();
    expect(note()).toContain('Muted.');
    button(section, 'End').click();
    expect(note()).toContain('Call ended.');
    expect(section.querySelector<HTMLElement>('.vva__i')!.inert).toBe(true);
});

it('answers the same question from the page you are on', async () => {
    const section = await settled('this'), says = () => section.querySelector('.vx-bar__a span')!.textContent, pages = section.querySelectorAll<HTMLElement>('.vth__k button');
    pages[1]!.click();
    expect(says()).toContain('Rye flour');
    pages[3]!.click();
    expect(says()).toContain('Previews');
});

it('sends the message to the team only after your yes', async () => {
    const section = await settled('mouse'), desk = section.querySelector<HTMLElement>('.vmo')!;
    expect(desk.dataset.s).toBe('ask');
    section.querySelector<HTMLElement>('[data-no]')!.click();
    expect(desk.dataset.s).toBe('kept');
    section.querySelector<HTMLElement>('[data-yes]')!.click();
    expect(desk.dataset.s).toBe('sent');
});

it('sends what you answered, keeps what you skipped, and says both at the end', async () => {
    const section = await settled('bags'), says = () => section.querySelector('.vbg__q span')!.textContent, answers = () => section.querySelectorAll<HTMLElement>('.vbg__k button');
    // The still stands at the fourth question, with one answer skipped.
    expect(says()).toContain('Photo page asks');
    answers()[0]!.click();
    expect(says()).toContain('Opening hours asks');
    answers()[3]!.click();
    expect(says()).toBe('That’s all. Three sent, one still open, one at six.');
});
