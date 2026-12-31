// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import page from '../../data/enterprise.js';
import { renderEditorialHtml } from '../../editorialRenderer';

// Reduced motion: every press shows its result at once. The scenes read it when they load.
vi.hoisted(() => { Object.assign(globalThis, { matchMedia: () => ({ matches: true, addEventListener() {} }) }); });

beforeEach(() => {
    Element.prototype.scrollTo = () => {};
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    HTMLCanvasElement.prototype.getContext = (() => new Proxy({}, { get: () => () => {}, set: () => true })) as never;
    document.body.innerHTML = renderEditorialHtml('enterprise', page);
});
afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });

const open = (id: string) => {
    const section = document.getElementById(id)!;
    page.sections.find((s: { id: string }) => s.id === id).mount(section);
    return section;
};
const press = (root: Element, name: string) => [...root.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || b.textContent!).includes(name))!.click();
const line = (root: Element) => root.querySelector('.en-say > span')!.textContent;

it('keeps every chapter other pages and saved links point to', () => {
    for (const id of ['journey', 'who-brought-them', 'by-trade', 'live-sessions', 'in-one-room', 'compute-map', 'storage', 'who-decides', 'controls', 'leaving', 'any-mix', 'first-week', 'why', 'workspace', 'together', 'compute', 'sandboxes-on-demand', 'hosts-or-laptops', 'run-it-yourself', 'hosting', 'governance', 'governance-spots', 'sign-in', 'credentials', 'home-activity', 'activity', 'more', 'faq', 'rollout', 'company-plugins', 'your-numbers', 'papers', 'first-morning', 'spending', 'continuity', 'own-plugins', 'everything-ready']) expect(document.getElementById(id), id).not.toBeNull();
    for (const link of document.querySelectorAll('a[href^="#"]')) expect(document.getElementById(link.getAttribute('href')!.slice(1))).not.toBeNull();
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

it('sends a customer’s wish back to where the work begins', () => {
    const tower = document.querySelector('[data-hero-stage]')!;
    page.hero.mount(tower);
    press(tower, 'Add stars');
    expect(line(tower)).toContain('One with stars?');
    expect(tower.querySelector('.en-to__lamps [data-w="2"][data-on]')).not.toBeNull();
});

it('takes one wish through thirteen stops, and starts again after the last', () => {
    const course = open('journey');
    const on = () => [...course.querySelectorAll('.en-go__p > [data-on]')].map((p) => p.getAttribute('data-i'));
    expect(course.querySelectorAll('.en-go__nav button')).toHaveLength(13);
    expect(on()).toEqual(['0']);
    press(course.querySelector('.en-go__p > [data-on]')!, 'On to the plan');
    expect(on()).toEqual(['1']);
    press(course.querySelector('.en-go__nav')!, 'Again');
    expect(course.querySelector('.en-go__lost > span')!.textContent).toContain('Not here');
    press(course.querySelector('.en-go__p > [data-on]')!, 'Play another round');
    expect(on()).toEqual(['0']);
});

it('counts the ways to work, and always leaves one of each', () => {
    const hill = open('any-mix');
    const boxes = [...hill.querySelectorAll<HTMLInputElement>('input')];
    expect(line(hill)).toContain('9 ways');
    for (const box of boxes.slice(0, 3)) box.click();
    expect(boxes.slice(0, 3).filter((b) => b.checked)).toHaveLength(1);
    expect(line(hill)).toContain('3 ways');
});

it('finds the tab that plays music, and brings the tools into one window', () => {
    const strip = open('tabs');
    press(strip, 'How to fold a shirt');
    expect(line(strip)).toContain('Found it');
    press(strip, 'Bring them in');
    expect(line(strip)).toContain('One window');
    expect(strip.querySelectorAll('ol > li[data-gone][data-id]')).toHaveLength(0);
});

it('names who brought an agent, and says so when nobody did', () => {
    const party = open('who-brought-them');
    press(party, 'Ask Codex');
    expect(line(party)).toContain('Codex is here with Ben');
    press(party, 'buffet');
    expect(line(party)).toContain('Nobody knows this one');
});

it('puts one person on every fix that is taken', () => {
    const sill = open('together');
    press(sill, 'Take the names off');
    expect(line(sill)).toContain('Five people on the same fix');
    press(sill, 'Put names on the pots');
    expect(line(sill)).toContain('Every fix has somebody');
});

it('skips somebody who was taken off the list, and lets them back on', () => {
    const beach = open('credentials');
    press(beach, 'Take Ben off');
    expect(line(beach)).toContain('His next ride doesn’t start');
    expect(beach.querySelector('.en-go')!.textContent).toContain('Put Ben back');
});

it('brings every laptop back to the highest mode the policy allows', () => {
    const night = open('governance');
    const modes = () => new Set([...night.querySelectorAll('.en-no__l b')].map((b) => b.textContent));
    expect(modes()).toEqual(new Set(['Bypass permissions']));
    press(night, 'Put it in the policy');
    expect(modes()).toEqual(new Set(['Accept edits']));
});

it('lights the house of whoever runs the Home', () => {
    const street = open('hosting');
    press(street, 'Hosted by us');
    expect(street.querySelector<HTMLElement>('.en-way')!.dataset.to).toBe('0');
    expect(line(street)).toContain('We run the Home');
});

it('tells in the order a company decides: control, everybody in, the daily work, cost, the bad day, the start', () => {
    const at = (id: string) => page.sections.findIndex((s: { id: string }) => s.id === id);
    const order = ['rollout', 'who-decides', 'governance-spots', 'company-plugins', 'own-plugins', 'everything-ready', 'credentials', 'they-will-ask', 'storage', 'leaving', 'papers', 'first-morning', 'compute', 'journey', 'together', 'spending', 'continuity', 'faq', 'get-started'].map(at);
    expect(order).not.toContain(-1);
    expect(order).toEqual([...order].sort((a, b) => a - b));
});

it('changes the settings of every computer with one line of the file, and gives them back', () => {
    const floor = open('rollout'), voice = [...floor.querySelectorAll('[role="switch"]')].find((b) => b.getAttribute('aria-label') === 'Turn voice off') as HTMLButtonElement;
    const row = floor.querySelector('[data-rule="3"]')!;
    expect([voice.getAttribute('aria-checked'), row.hasAttribute('data-off')]).toEqual(['true', false]);
    voice.click();
    expect([voice.getAttribute('aria-checked'), row.hasAttribute('data-off')]).toEqual(['false', true]);
    expect(line(floor)).toContain('Three rules on 312 computers');
    voice.click();
    expect(line(floor)).toContain('Four rules on 312 computers');
});

it('shows a new colleague her sign-in, her setup and her first task', () => {
    const cafe = open('first-morning'), shown = () => cafe.querySelector('.en-us__board > [data-on]')!.textContent;
    press(cafe, 'She signs in');
    expect(shown()).toContain('Continue with Okta');
    press(cafe, 'It’s all there');
    expect(shown()).toContain('shop-web');
    press(cafe, 'She begins');
    expect(shown()).toContain('Suggested by Maya');
});

it('says required, optional and blocked about a company’s plugins', () => {
    const lot = open('company-plugins'), row = () => lot.querySelector('.en-cc__s [data-on]')!.textContent;
    for (const [button, word] of [['Take the kit out', 'Required'], ['Hang up some dice', 'Install'], ['Fit the musical horn', 'Blocked']]) { press(lot, button!); expect(row()).toContain(word); }
});

it('shows a Team no more of a person’s own use than that person opens, and never what they wrote', () => {
    const office = open('your-numbers'), seen = () => [...office.querySelectorAll('.en-bl__v [data-n]:not([data-shut])')].map((r) => r.textContent).join(' ');
    press(office, 'Nothing');
    expect(seen()).toBe('');
    press(office, 'Projects');
    expect(seen()).toContain('Checkout');
    expect(seen()).not.toContain('Tax rounding');
    press(office, 'Projects and titles');
    expect(seen()).toContain('Tax rounding');
    expect(office.textContent).toContain('Never shown, whatever you choose');
});

it('starts no computer when the month’s limit is zero', () => {
    const shop = open('spending');
    expect(shop.querySelectorAll('ol > li[data-on]')).not.toHaveLength(0);
    press(shop, 'Nothing starts');
    expect(shop.querySelectorAll('ol > li[data-on]')).toHaveLength(0);
    expect(line(shop)).toContain('Zero means zero');
});

it('goes on without the battery, and without us', () => {
    const road = open('continuity');
    press(road, 'Your Home is down');
    expect(line(road)).toContain('still a bicycle');
    press(road, 'Happier is gone');
    expect(line(road)).toContain('The code is public');
});

it('speaks of one policy, not of one file, wherever a visitor reads a headline', () => {
    const loud = [...document.querySelectorAll('h1, h2, h3, #why b, #start-here b, #rollout .en-ro__f p, #governance .sc-facts b')].map((n) => n.textContent!);
    expect(document.querySelector('#rollout h2')!.textContent).toBe('One policy.Every computer.');
    expect(loud.filter((t) => /one file/i.test(t))).toEqual([]);
});

it('lets the nearest choice count, until the company requires its own', () => {
    const house = open('who-decides'), room = (id: string) => house.querySelector(`[data-room="${id}"] .en-mu__v`)!.textContent!;
    expect([room('team'), room('ben'), room('payments'), room('lift')]).toEqual(['Accept editsfrom Checkout', 'Autohis own choice', 'Read-onlyfrom Payments', 'Defaultfrom Northstar']);
    press(house, 'Payments');
    expect(room('payments')).toBe('Accept editsfrom Checkout');
    press(house, 'Ben');
    expect(room('ben')).toBe('Accept editsfrom Checkout');
    press(house, 'Checkout');
    expect(room('ben')).toBe('Defaultfrom Northstar');
    press(house, 'Checkout');
    press(house, 'Require it');
    expect(new Set(['team', 'ben', 'payments', 'lift'].map(room))).toEqual(new Set(['DefaultManaged by Northstar']));
    expect(line(house)).toContain('Now it’s required');
});

it('says who can read a session: your people, not the Home, and the computer only what it works on', () => {
    const wall = open('storage'), foils = () => [...wall.querySelectorAll('[data-foil][data-on]')].map((f) => f.getAttribute('data-foil'));
    press(wall, 'The Home');
    expect(foils()).toEqual([]);
    expect(line(wall)).toContain('can’t read it');
    press(wall, 'You and your team');
    expect(foils()).toEqual(['team']);
    press(wall, 'The computer that works on it');
    expect(foils()).toEqual(['machine']);
    expect(document.getElementById('storage')!.textContent).toContain('post-quantum-ready');
});

it('builds a plugin, breaks it in the test, and gives it to everybody', () => {
    const table = open('own-plugins'), card = () => table.querySelector('.en-ck__a > [data-on]')!.textContent;
    press(table, 'Ask for it');
    expect(card()).toContain('Book a meeting room');
    press(table, 'Try it');
    expect(line(table)).toContain('The neck broke');
    press(table, 'Give it to everybody');
    expect(card()).toContain('Managed by Northstar');
    expect(table.querySelectorAll('.en-ck__p [data-has]').length).toBeGreaterThan(8);
});

it('opens a connected tool for everybody who works here, and for nobody else', () => {
    const street = open('everything-ready'), doors = () => street.querySelectorAll('.en-do__d[data-in]').length;
    const before = doors();
    press(street, 'Connect one more');
    expect(doors()).toBe(before + 1);
    press(street, 'Somebody from outside');
    expect(line(street)).toContain('stays shut');
});

it('paints the sentence you press, and keeps every paper in full below', () => {
    const wall = open('papers');
    press(wall, 'What we don’t have');
    expect(wall.querySelector('.en-wa__t')!.textContent).toContain('No certificate');
    for (const text of ['GDPR Article 28', '30 days before', 'within 48 hours', '5 business days', 'within 90 days', 'no audit from outside']) expect(wall.textContent).toContain(text);
});
