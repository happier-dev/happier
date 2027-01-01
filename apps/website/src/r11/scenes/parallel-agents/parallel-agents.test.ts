// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import parallel from '../../data/parallel-agents.js';
import { renderEditorialHtml } from '../../editorialRenderer';

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });
const page = () => { document.body.innerHTML = renderEditorialHtml('parallel-agents', parallel); };

it('has every chapter a jump link points to, and every id once', () => {
    page();
    const jumps = [...document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')].map((a) => a.getAttribute('href')!.slice(1));
    for (const id of [...jumps, 'choose', 'heavy', 'same-code', 'both-changed', 'which-computer', 'what-the-agent-sees', 'set-it-once', 'one-each', 'in-line', 'two-hundred', 'one-cause', 'finish-or-stop', 'all-back', 'which-way', 'faq']) expect(document.getElementById(id), id).not.toBeNull();
    const ids = [...document.querySelectorAll('[id]')].map((n) => n.id);
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
    for (const b of document.querySelectorAll('.ed button')) expect(b.textContent!.trim() || b.getAttribute('aria-label'), b.outerHTML).toBeTruthy();
});

/** A scene in its settled state, as somebody who asked for less motion sees it. */
const SCENES = { choose: () => import('./cooks.js'), 'one-each': () => import('./belt.js'), 'in-line': () => import('./gym.js'), 'two-hundred': () => import('./board.js'), 'one-cause': () => import('./bulbs.js'), 'finish-or-stop': () => import('./stairs.js'), 'all-back': () => import('./keyboard.js'), heavy: () => import('./lift.js'), 'same-code': () => import('./pens.js'), 'both-changed': () => import('./snowman.js'), 'which-computer': () => import('./dogs.js'), 'what-the-agent-sees': () => import('./run.js'), 'set-it-once': () => import('./settings.js') };
async function settled(id: keyof typeof SCENES) {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, addListener: () => {} }));
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    vi.resetModules();
    const { mount } = await SCENES[id]();
    page();
    const section = document.getElementById(id)!;
    mount(section);
    return section;
}
const button = (root: ParentNode, name: string) => [...root.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || b.textContent!).includes(name))!;
const says = (root: ParentNode) => root.querySelector('.pa-say span')!.textContent!;

it('takes the laptop’s load away with every heavy thing that leaves', async () => {
    const section = await settled('heavy');
    button(section, 'Everything in one lift').click();
    expect(says(section)).toContain('Too heavy.');
    for (const name of ['test:e2e', 'pnpm test', 'tsc']) button(section, `Send ${name} away`).click();
    expect(says(section)).toContain('Too heavy.');
    button(section, 'Send pnpm build away').click();
    expect(says(section)).toContain('Nobody had to get out.');
});

it('writes a typed line into all four books, and never the note under the desk', async () => {
    const section = await settled('same-code'), field = section.querySelector('input')!;
    field.dispatchEvent(new FocusEvent('focus'));
    field.value = 'I like cheese.';
    field.dispatchEvent(new Event('input'));
    const last = [...section.querySelectorAll('.pn__b')].map((b) => b.querySelector('.pn__l > span:last-child')!.textContent);
    expect(last).toEqual(Array(4).fill('I like cheese.'));
    for (const book of section.querySelectorAll('.pn__b')) expect(book.textContent).not.toContain('.env');
});

it('passes the busy one, waits when all are busy, and starts a cloud computer only when the others are off', async () => {
    const section = await settled('which-computer'), hotel = () => section.querySelector('.dg-h[data-i="3"]')!.hasAttribute('data-in');
    button(section, 'One is busy').click();
    expect([says(section), hotel()]).toEqual(['studio is busy. build-1 can begin at once, so it gets the job.', false]);
    button(section, 'All of them are busy').click();
    expect([says(section), hotel()]).toEqual(['Everybody’s busy. It waits where the line is shortest.', false]);
    button(section, 'All of them are off').click();
    expect(hotel()).toBe(true);
});

it('says which setting decides: this run, then the script, then the folder', async () => {
    const section = await settled('set-it-once'), title = () => section.querySelector('.st__w')!.textContent, by = () => section.querySelector('.st__why li[data-by] span')!.textContent;
    expect([title(), by()]).toEqual(['Build pool', 'Your default here']);
    button(section, 'This machine').click();
    expect([title(), by()]).toEqual(['This machine', 'This script']);
    button(section, 'On a worker').click();
    expect([title(), by()]).toEqual(['Build pool', 'Only this run']);
    button(section, 'As set').click(); button(section, 'Default').click(); button(section, 'Run portable scripts on workers').click();
    expect([title(), by()]).toEqual(['This machine', 'Your default here']);
});

it.each(['choose', 'both-changed', 'what-the-agent-sees', 'one-each', 'in-line', 'finish-or-stop', 'all-back'] as const)('answers every press in %s', async (id) => {
    const section = await settled(id), seen = new Set<string>();
    for (const b of section.querySelectorAll<HTMLButtonElement>('.pa-k button')) { b.click(); expect(b.getAttribute('aria-pressed')).toBe('true'); seen.add(section.querySelector(id === 'what-the-agent-sees' ? '.rn__say' : '.pa-say span')!.textContent!); }
    expect(seen.size).toBe(section.querySelectorAll('.pa-k button').length);
});

it('speaks of hundreds, and never of a bed', () => {
    page();
    expect(document.querySelector('h1')!.textContent).toContain('Two hundred agents');
    expect(document.body.innerHTML).not.toMatch(/blanket|in a bed|pillow/i);
});

type Piece = { at: number; on: number; long: number };
it('starts no more than the number at once, fills no computer beyond what it carries, and stops nobody when the number goes down', async () => {
    const { startMore } = (await (import('./board.js') as Promise<unknown>)) as { startMore: (pieces: Piece[], limit: number) => { load: number[]; working: number } };
    const pieces = Array.from({ length: 240 }, (): Piece => ({ at: 0, on: -1, long: 1 }));
    expect(startMore(pieces, 12).working).toBe(12);
    const full = startMore(pieces, 1000);
    expect(full).toEqual({ working: 204, load: [4, 24, 64, 28, 28, 28, 28] });
    expect(startMore(pieces, 12).working).toBe(204);
});

it('sets the number at once by one, or to a choice', async () => {
    const section = await settled('two-hundred'), number = () => section.querySelector('.bo__i')!.textContent, more = button(section, 'More at once') as HTMLButtonElement;
    expect([number(), more.disabled]).toEqual(['204', true]);
    button(section, '60 at once').click(); button(section, 'Fewer at once').click();
    expect([number(), more.disabled, says(section)]).toEqual(['59', false, 'At most 59 at once. Fewer stops nobody who has begun.']);
});

it('lights the whole street again with one bulb', async () => {
    const section = await settled('one-cause'), street = section.querySelector('.bb')!, bulb = button(section, 'Put in a new bulb') as HTMLButtonElement;
    button(section, 'A computer is off').click();
    expect([street.hasAttribute('data-on'), bulb.disabled, says(section)]).toEqual([false, false, 'build-1 is off. 48 pieces wait until it’s back.']);
    bulb.click();
    expect([street.hasAttribute('data-on'), bulb.disabled]).toEqual([true, true]);
});

it('stops everybody with the red button, and lets them go on with it', async () => {
    const section = await settled('finish-or-stop');
    button(section, 'Stop all of them').click();
    expect(says(section)).toContain('All stopped.');
    button(section, 'Go on with all').click();
    expect(says(section)).toContain('All of them at work.');
});
