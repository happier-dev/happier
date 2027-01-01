// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import swarms from '../../data/agent-swarms.js';
import { renderEditorialHtml } from '../../editorialRenderer';

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });
const page = () => { document.body.innerHTML = renderEditorialHtml('agent-swarms', swarms); };

it('keeps every place that other pages and older links point to', () => {
    page();
    for (const id of ['start', 'swarm-command', 'crew-shape', 'choose-your-workers', 'mix', 'teammate', 'up-and-down', 'questions', 'who-answers', 'follow-and-stop', 'prove-and-widen', 'peers', 'ask-a-peer', 'faq', 'ask', 'room', 'all-at-once', 'gone-quiet', 'what-happened', 'holds-up', 'spending', 'new-lead']) expect(document.getElementById(id), id).not.toBeNull();
});

it('reads completely before a script runs', () => {
    page();
    for (const text of ['205 agents.', 'Nothing runs until you press Start.', 'The rest of what you agreed on starts by itself.', '10 agents, three of them leads.', 'Codex, on your Mac Studio.', 'The bridge is down.', 'When to stop and ask', 'Keep the old API for 30 days?', 'Everybody is at work.', 'No, only the labels.', '10 of 12 cherries, two rolled away.', '5 agents, full', 'All six have changed.', 'Its lead hears it once', '99 of 100 are back.']) expect(document.body.textContent).toContain(text);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

/** A scene in its settled state, as somebody who asked for less motion sees it. */
async function settled(scene: 'dolls' | 'fair' | 'rain' | 'skates' | 'timeline') {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, addListener: () => {} }));
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    vi.resetModules();
    const { html, mount } = await { dolls: () => import('./dolls.js'), fair: () => import('./fair.js'), rain: () => import('./rain.js'), skates: () => import('./skates.js'), timeline: () => import('./timeline.js') }[scene]();
    document.body.innerHTML = html;
    // jsdom has no canvas: the picture stays out of these tests, the buttons and the words don't.
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ setTransform: () => {}, clearRect: () => {} } as unknown as null);
    Object.defineProperty(document, 'fonts', { configurable: true, value: { ready: new Promise(() => {}) } });
    mount(document.body);
    return (name: string) => [...document.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || b.textContent!).includes(name))!;
}

it('puts only the crew of the lead you press back inside', async () => {
    const button = await settled('dolls'), away = () => [...document.querySelectorAll('.sw-dl__d')].filter((d) => (d as HTMLElement).inert).map((d) => d.querySelector('b')!.textContent);
    button('Web lead').click();
    expect(away()).toEqual(['UI builder', 'Writer', 'Reviewer']);
    expect(document.querySelector('.sw-say span')!.textContent).toContain('Web lead and its crew, together again.');
    button('Put them all away').click();
    expect(away()).toHaveLength(9);
    button('Open the crew').click();
    expect(away()).toHaveLength(0);
});

it('stops one crew and leaves the others at work', async () => {
    const button = await settled('fair');
    button('Stop API crew').click();
    expect(document.querySelector('[role="status"]')!.textContent).toBe('API crew has stopped. The others don’t notice.');
    expect(document.querySelectorAll('[data-off]')).toHaveLength(1);
    button('Continue API crew').click();
    expect(document.querySelectorAll('[data-off]')).toHaveLength(0);
});

it('brings you the questions of a lead that is gone', async () => {
    const button = await settled('rain'), says = () => document.querySelector('.sw-say')!.textContent;
    expect(says()).toContain('One needs you.');
    button('API lead').click();
    expect(says()).toContain('its questions come to you.');
});

it('says before you press who can’t change, and gives the others their skates', async () => {
    const button = await settled('skates'), says = () => document.querySelector('[role="status"]')!.textContent, on = () => [...document.querySelectorAll('.sw-sk__s')].filter((s) => (s as SVGElement).style.opacity === '1').length;
    expect(on()).toBe(document.querySelectorAll('.sw-sk__s').length);
    button('Take them off').click();
    expect(says()).toContain('6 of 8.');
    expect(on()).toBe(0);
    button('New skates for all eight').click();
    expect(says()).toContain('All six have changed.');
    expect(document.querySelectorAll('[data-no] .sw-sk__s')).toHaveLength(0);
});

it('finds the helper that never came back, and the one that changed agents', async () => {
    const button = await settled('timeline'), says = () => document.querySelector('[role="status"]')!.textContent;
    expect(says()).toContain('100 helpers, one line back.');
    button('Who didn’t come back?').click();
    expect(says()).toContain('no result');
    button('Who changed agents?').click();
    expect(says()).toContain('Claude Code began it, Codex finished it.');
});

it('checks the whole after its parts, and says which two don’t fit', async () => {
    const page = (await import('../../data/agent-swarms.js')).default, { renderEditorialHtml } = await import('../../editorialRenderer');
    document.body.innerHTML = renderEditorialHtml('agent-swarms', page);
    const whole = document.getElementById('whole')!;
    for (const t of ['between the fourth and the fifth', '3 cm too wide', 'Have it repaired', 'the warehouse reads cents']) expect(whole.textContent).toContain(t);
    expect(document.getElementById('one-breath')).not.toBeNull();
});

/** The three chapters about one big job: each scene settled, its section pressed like a visitor does. */
async function big(id: 'holds-up' | 'spending' | 'new-lead') {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, addListener: () => {} }));
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ setTransform: () => {}, clearRect: () => {} } as unknown as null);
    Object.defineProperty(document, 'fonts', { configurable: true, value: { ready: new Promise(() => {}) } });
    vi.resetModules();
    const data = (await import('../../data/agent-swarms.js')).default, { renderEditorialHtml: render } = await import('../../editorialRenderer');
    document.body.innerHTML = render('agent-swarms', data);
    const section = document.getElementById(id)!;
    data.sections.find((s: { id: string }) => s.id === id).mount(section);
    return { section, press: (name: string) => [...section.querySelectorAll('button')].find((b) => b.textContent!.trim().startsWith(name))!.click(), says: () => section.querySelector('.sw-say > span')!.textContent! };
}

it('names the one piece that holds up the most, and the next one when it is done', async () => {
    const { section, press } = await big('holds-up'), head = () => section.querySelector('.sw-ho__h')!.textContent!;
    expect(head()).toContain('One format for prices holds up the most');
    expect(head()).toContain('3 start right away and 168 after that');
    press('No word');
    expect(head()).toContain('No word for 15 min');
    press('It’s done');
    expect(head()).toContain('Prices with tax holds up the most');
    expect(head()).toContain('46 start right away and 66 after that');
    press('Prices with tax');
    expect(head()).toContain('Waits for nobody. 112 wait for it.');
    press('Show all');
    expect(head()).toContain('holds up the most');
});

it('adds up the pieces of the job it draws', async () => {
    const { section } = await big('holds-up');
    const totals = [...section.querySelectorAll('[data-total]')].map((x) => Number((x as HTMLElement).dataset.total));
    expect(section.textContent).toContain(`${totals.reduce((a, b) => a + b, 0)} pieces`);
});

it('says for each choice what happens at the limit, and asks again after another round', async () => {
    const { section, press, says } = await big('spending');
    expect([...section.querySelectorAll('.sw-k button')].map((b) => b.textContent)).toEqual(['Tell me', 'Ask me', 'Pause new work']);
    press('Tell me'); expect(says()).toContain('the work goes on');
    press('Pause new work'); expect(says()).toContain('Nothing new begins until you allow it');
    press('Ask me'); expect(says()).toContain('Go on?');
    press('Another round'); expect(says()).toContain('asks again');
    expect(section.textContent).toContain('can end a little above the limit');
});

it('changes the lead to an agent, a chat or a person, and a person is asked first', async () => {
    const { press, says } = await big('new-lead');
    press('Another agent'); expect(says()).toContain('Codex leads now');
    press('Another chat'); expect(says()).toContain('knows the way');
    press('A person'); expect(says()).toContain('Maya has said yes');
});
