// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import page from '../../data/tell-me-when.js';
import { renderEditorialHtml } from '../../editorialRenderer';

beforeEach(() => {
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {} }));
    document.body.innerHTML = renderEditorialHtml('tell-me-when', page);
});
afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });

const open = (id: string) => {
    const section = document.getElementById(id)!;
    page.sections.find((s: { id: string }) => s.id === id).mount(section);
    return section;
};
const press = (root: ParentNode, name: string) => [...root.querySelectorAll('button')].find((b) => b.textContent!.includes(name))!.click();

it('has every chapter and reads completely before a script runs', () => {
    for (const id of ['sentence', 'anywhere', 'ideas', 'who-goes', 'breakfast', 'look-back', 'in-a-row', 'lists', 'no-news', 'then', 'the-line', 'sources', 'more', 'inside', 'faq']) expect(document.getElementById(id), id).not.toBeNull();
    for (const text of ['It would have told you once in the last twelve weeks.', '41 times in eight weeks.', 'You hear about it once: on the second Wednesday.', 'Nothing new since Sunday, 23:00', 'This leg is 4 mm short.']) expect(document.body.textContent).toContain(text);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

it('says how often the sentence would have told you when a word or the limit changes', () => {
    const section = open('sentence'), says = () => section.querySelector('.st__s')!.textContent, tiles = () => [...section.querySelectorAll('.st__r span')].map((s) => s.textContent);
    expect(tiles()).toEqual(['twice', 'once', 'never']);
    press(section, 'At once');
    expect(says()).toContain('twice');
    for (let i = 0; i < 7; i++) section.querySelector<HTMLButtonElement>('[data-raise]')!.click();
    expect(says()).toContain('4 times');
    press(section, 'People want a refund');
    expect(section.querySelector('.st__t')!.textContent!.replace(/\s+/g, ' ')).toContain('more than −5+ people want a refund in a week');
    expect(section.querySelector('[role="slider"]')!.getAttribute('aria-valuenow')).toBe('5');
});

it('leaves a day without a number out of the count, and tells once until a normal day', () => {
    const section = open('in-a-row'), says = () => section.querySelector('.tw-s span')!.textContent, words = () => [...section.querySelectorAll('.hr__t span')].map((s) => s.textContent);
    expect(words().slice(7, 11)).toEqual(['Not yet', 'No number', 'Told you', 'You know']);
    press(section, 'At once');
    expect(says()).toBe('You hear about it twice: on the first Wednesday and the second Monday.');
    press(section, 'Three days in a row');
    expect(says()).toBe('You hear about it once: on the second Thursday.');
});

it('answers the press that belongs to each scene', () => {
    const street = open('look-back');
    press(street, 'At a real bump');
    expect(street.querySelector('.tw-s span')!.textContent).toContain('Three times in eight weeks.');
    const table = open('then');
    press(table, 'Try to improve it');
    expect(table.querySelector('.tw-s span')!.textContent).toContain('Several versions beside yours');
    const line = open('the-line');
    line.querySelector<HTMLButtonElement>('[aria-label="Stayed"]')!.click();
    expect(line.querySelector('.ln__on h3')!.textContent).toBe('The smaller notice stays');
    const stage = document.querySelector('[data-hero-stage]')!;
    page.hero.mount(stage);
    press(stage, 'The thunder');
    expect(stage.querySelector('.tw-s span')!.textContent).toContain('it thunders');
});

it('has the sentence for whatever you hang a bell on, and no bell for a picture', () => {
    const section = open('anywhere'), says = () => section.querySelector('.to__s > p')!.textContent, thing = (name: string) => [...section.querySelectorAll('button')].find((b) => b.textContent!.endsWith(name))!;
    thing('Query').click();
    expect(says()).toContain('Tell me when this gets slow again.');
    expect(thing('Query').hasAttribute('data-bell')).toBe(true);
    thing('Picture').click();
    expect(says()).toContain('No bell.');
    expect(thing('Picture').hasAttribute('data-bell')).toBe(false);
});

it('says at the door what stands on it: the number, how often in a row, and what was done about it', async () => {
    const { IDEAS, heard } = (await import('./ideas.js') as unknown) as { IDEAS: { n: number; then: number }[]; heard: (wish: object) => string };
    const section = open('ideas'), wish = () => section.querySelector('.kn__u')!.textContent!.replace(/\s+/g, ' ');
    press(section, 'Stock');
    section.querySelector<HTMLButtonElement>('[data-n="-1"]')!.click();
    section.querySelector<HTMLButtonElement>('[data-row="1"]')!.click();
    expect(wish()).toBe('Unless fewer than −4+ rye loaves are left, −2 days in a row+.');
    expect(section.querySelector('.kn__from')!.textContent).toBe('A saved query on your stock');
    expect(heard({ ...IDEAS[5], n: 4 })).toBe('3 left. Your order form is filled in.');
    expect(heard({ ...IDEAS[5], n: 4, then: 0 })).toBe('3 left.');
});

it('shows what will arrive for each of the four, with the agent you pick', () => {
    const section = open('who-goes'), arrives = () => section.querySelector('.wh__e')!.textContent;
    section.querySelector<HTMLButtonElement>('.wh-who')!.click();
    press(section.querySelector('.wh__pop')!, 'Codex');
    expect(section.querySelector('.wh__on .wh-who')!.textContent).toContain('Codex');
    expect(arrives()).toContain('The voucher ended on Sunday.');
    press(section, 'Tell me');
    expect(arrives()).toContain('15 yesterday. You wanted to know below 20.');
    expect(arrives()).not.toContain('voucher');
});

it('has the reason at breakfast, and does nothing before you pick a way out', () => {
    const section = open('breakfast');
    expect(section.querySelector('.bf__ok')!.textContent).toBe('Pick one. Nothing goes out without you.');
    press(section, 'Breakfast');
    press(section, 'See what it found');
    expect(section.querySelector('.bf')!.hasAttribute('data-read')).toBe(true);
    press(section, 'Correct the newsletter');
    expect(section.querySelector('.bf__ok')!.textContent).toBe('The new letter is written. You send it.');
});
