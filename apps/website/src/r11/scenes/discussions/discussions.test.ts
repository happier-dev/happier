// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import discussions from '../../data/discussions.js';
import { renderEditorialHtml } from '../../editorialRenderer';

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });
const page = () => { document.body.innerHTML = renderEditorialHtml('discussions', discussions); };

it('has every chapter a jump link or a saved link points to', () => {
    page();
    const jumps = [...document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')].map((a) => a.getAttribute('href')!.slice(1));
    expect(jumps.length).toBeGreaterThan(10);
    // Other pages, the docs and older links use these.
    for (const id of [...jumps, 'ecosystem', 'capabilities', 'ask-by-name', 'bring-a-crew', 'spotlights', 'policies', 'drafts', 'second-opinion', 'item-comments', 'reactions', 'to-work', 'workflows', 'rounds', 'sync', 'room-tools', 'follow-levels', 'under-the-hood', 'faq']) expect(document.getElementById(id), id).not.toBeNull();
});

it('reads completely before a script runs', () => {
    page();
    for (const text of ['They’re breakfast', 'Computers can’t write 0.1 exactly', 'Draft · Only you see this', '1 agrees, 3 would change it.', 'OpenCode changes its mind', 'after half past five', 'Saturday is the busiest day in the shop.', 'Mara is an allowed sender']) expect(document.body.textContent).toContain(text);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

/** A scene in its settled state, as somebody who asked for less motion sees it, and its buttons by what stands on them. */
async function settled(scene: 'quiz' | 'exam' | 'manuscript' | 'jars' | 'paella' | 'thumb') {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, addListener: () => {} }));
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    vi.resetModules();
    const { html, mount } = await { quiz: () => import('./quiz.js'), exam: () => import('./exam.js'), manuscript: () => import('./manuscript.js'), jars: () => import('./jars.js'), paella: () => import('./paella.js'), thumb: () => import('./thumb.js') }[scene]();
    document.body.innerHTML = html;
    mount(document.body);
    return (name: string) => [...document.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || b.textContent!).includes(name))!;
}

it('answers by policy: when asked, never, privately, or without being asked', async () => {
    const button = await settled('quiz'), screen = () => document.querySelector('.dqz__o span')!.textContent;
    button('Ask Codex').click();
    expect(screen()).toContain('Twelve.');
    button('Ask OpenCode').click();
    expect(screen()).toBe('OpenCode reads along here. It never answers.');
    button('Ask Release Bot').click();
    expect(screen()).toContain('Only you can see it');
    // Antigravity watches and speaks up. Turn its knob once, to Answers when addressed, and a message to people wakes nobody.
    button('Ask nobody').click();
    expect(screen()).toContain('Take an umbrella');
    button('How Antigravity answers').click();
    button('Ask nobody').click();
    expect(screen()).toContain('no turn is used');
});

it('wakes an invited crew only for a message that asks it', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, addListener: () => {} }));
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    vi.resetModules();
    vi.useFakeTimers();
    const { html, mount } = await import('./crew.js');
    document.body.innerHTML = html;
    mount(document.body);
    const crew = document.querySelector<HTMLButtonElement>('.dcw__crew')!, send = document.querySelector<HTMLButtonElement>('.dcw__send')!, scene = document.querySelector<HTMLElement>('.dcw')!, to = () => document.querySelector('.dcw__to')!.textContent;
    send.click();
    vi.runAllTimers();
    expect(scene.dataset.at).toBe('people');
    expect(crew.getAttribute('aria-pressed')).toBe('false');
    crew.click();
    expect(crew.getAttribute('aria-pressed')).toBe('true');
    expect(to()).toContain('Campaign lead');
    send.click();
    expect(scene.dataset.at).toBe('working');
    vi.runAllTimers();
    expect(scene.dataset.at).toBe('answered');
    expect(crew.getAttribute('aria-pressed')).toBe('false');
    expect(to()).toContain('Everyone');
    vi.useRealTimers();
});

it('calls one reviewer a second opinion and several fresh opinions', async () => {
    const button = await settled('exam'), go = () => document.querySelector<HTMLButtonElement>('.go')!;
    expect(go().textContent).toBe('Ask 4 · Fresh opinions');
    for (const name of ['Codex', 'Antigravity', 'A fresh Claude']) button(name).click();
    expect(go().textContent).toBe('Ask 1 · Second opinion');
    expect(document.querySelector('.dex__o')!.textContent).toBe('OpenCode agrees.');
    button('OpenCode').click();
    expect(go().disabled).toBe(true);
});

it('changes the text only when you accept', async () => {
    const button = await settled('manuscript'), rule = () => document.querySelector<HTMLElement>('li[data-on]')!.dataset.s;
    expect(rule()).toBe('edit');
    button('Decline').click();
    expect(rule()).toBe('kept');
    button('have their bread').click();
    button('Accept').click();
    expect(rule()).toBe('done');
});

it('says when a decision has ended', async () => {
    const button = await settled('jars');
    button('Free delivery').click();
    expect(document.querySelector('dl')!.textContent).toContain('Expired after 31 December');
});

it('cooks only what you picked, and shows it to you before anybody else', async () => {
    const button = await settled('paella'), scene = document.querySelector<HTMLElement>('.dpa')!, result = () => scene.querySelector('.dpa__d .ed-reserve > span')!.textContent;
    button('The app shows old prices').click();
    expect(scene.dataset.s).toBe('draft');
    expect(result()).not.toContain('prices');
    button('Who took my mug?').click();
    expect(result()).toContain('Ben has the mug');
    button('Decline').click();
    expect(scene.dataset.s).toBe('no');
    button('The app shows old prices').click();
    button('Post').click();
    expect(scene.dataset.s).toBe('served');
});

it('answers the reaction you hold out', async () => {
    const button = await settled('thumb');
    button('Thumbs down').click();
    expect(document.querySelector('.dhi__b span')!.textContent).toContain('they stay');
});
