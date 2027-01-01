// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import simulators from '../../data/simulators.js';
import { renderEditorialHtml } from '../../editorialRenderer';

beforeEach(() => {
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {} }));
    document.body.innerHTML = renderEditorialHtml('simulators', simulators);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); document.body.innerHTML = ''; });

const open = (id: string) => {
    const section = document.getElementById(id)!;
    simulators.sections.find((s: { id: string }) => s.id === id).mount(section);
    return section;
};
const press = (section: HTMLElement, text: string) => [...section.querySelectorAll('button')].find((b) => b.textContent!.includes(text))!.click();
const line = (section: HTMLElement) => section.querySelector('.si-l > span')!.textContent;

it('has every chapter a link on the page points to', () => {
    const jumps = [...document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')].map((a) => a.getAttribute('href')!.slice(1));
    for (const id of [...jumps, 'pick', 'from-anywhere', 'asks-first', 'one-steers', 'say-no', 'names', 'on-film', 'sizes', 'needs', 'which', 'faq']) expect(document.getElementById(id), id).not.toBeNull();
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

it('says what each kind of device needs', () => {
    const needs = document.getElementById('needs')!.textContent!;
    for (const word of ['Mac', 'Apple silicon', 'Xcode', 'Android SDK', 'Windows', 'Linux']) expect(needs, word).toContain(word);
});

it('starts a device, and lets you use the app on it once you have control', () => {
    vi.useFakeTimers();
    const section = open('pick');
    press(section, 'Choose a device');
    press(section, 'Start');
    vi.advanceTimersByTime(2000);
    const basket = () => section.querySelector('.sv__count')!.textContent;
    section.querySelector<HTMLButtonElement>('.sv__add')!.click();
    expect(basket()).toBe('0');
    press(section, 'Take control');
    section.querySelector<HTMLButtonElement>('.sv__add')!.click();
    expect(basket()).toBe('1');
    press(section, 'Release control');
    expect(section.querySelector('.sv')!.hasAttribute('data-mine')).toBe(false);
});

it('gives an Android device its Back button', () => {
    const section = open('pick');
    press(section, 'Choose a device');
    [...section.querySelectorAll<HTMLButtonElement>('.sv__start')].at(-1)!.click();
    expect(section.querySelector('.sv')!.getAttribute('data-os')).toBe('android');
});

it('lets you press the button yourself', () => {
    const section = open('from-anywhere');
    press(section, 'Explain it');
    expect(line(section)).toContain('which one');
    press(section, 'Tap it yourself');
    expect(line(section)).toContain('Your finger');
});

it('looks without asking, and touches after a yes', () => {
    const section = open('asks-first');
    press(section, 'Say no');
    expect(line(section)).toContain('hands to itself');
    press(section, 'Say yes');
    expect(line(section)).toContain('This once');
});

it('has one at the controls, and frees them when that one is gone', () => {
    const section = open('one-steers');
    press(section, 'Grab them');
    expect(line(section)).toContain('Nobody can');
    press(section, 'Fall asleep');
    expect(line(section)).toContain('by themselves');
});

it('takes a permission away and sees what the app does', () => {
    const section = open('say-no');
    press(section, 'Allow');
    expect(line(section)).toContain('everybody tests');
    press(section, 'Deny');
    expect(line(section)).toContain('nobody tests');
    press(section, 'Have it fixed');
    expect(line(section)).toContain('another way');
});

it('finds the button without a name', () => {
    const section = open('names');
    press(section, 'Basket');
    expect(line(section)).toContain('Basket');
    press(section, 'No name');
    expect(line(section)).toContain('Button');
    press(section, 'Give it one');
    expect(line(section)).toContain('Pay');
});

it('has it on film', () => {
    const section = open('on-film');
    press(section, 'Look at him');
    expect(line(section)).toContain('Nothing');
    press(section, 'Play the recording');
    expect(line(section)).toContain('There it is');
});

it('tries one size on every device', () => {
    const section = open('sizes');
    press(section, 'One size');
    expect(line(section)).toContain('fits one');
    press(section, 'Fitted');
    expect(line(section)).toContain('Four');
});
