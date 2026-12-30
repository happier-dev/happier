// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });

type Scene = { html: (words: { id: string; more: string }) => string; mount: (section: Element) => void };
// Every scene exports `html` as a function on Home and as a string on the feature pages, so the shared declaration can't name it.
const load = async (scene: Promise<unknown>) => (await scene) as Scene;
const SCENES = { climb: () => load(import('./climb.js')), rollout: () => load(import('./rollout.js')), tasks: () => load(import('./tasks.js')), secrets: () => load(import('./secrets.js')), folder: () => load(import('./folder.js')) };

/** The scene on the page. `play(seconds)` lets it run; without `moving` it is what somebody who asked for less motion sees. */
async function scene(name: keyof typeof SCENES, moving = false) {
    let now = 0, next: FrameRequestCallback | null = null;
    vi.stubGlobal('matchMedia', () => ({ matches: !moving, addEventListener: () => {}, addListener: () => {} }));
    vi.stubGlobal('IntersectionObserver', class { constructor(private seen: (entries: unknown[]) => void) {} observe() { this.seen([{ isIntersecting: true }]); } });
    vi.stubGlobal('requestAnimationFrame', (step: FrameRequestCallback) => { next = step; return 1; });
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    vi.resetModules();
    const { html, mount } = await SCENES[name]();
    document.body.innerHTML = `<section>${html({ id: name, more: '' })}</section>`;
    const section = document.querySelector('section')!;
    mount(section);
    const play = (seconds: number) => { for (const end = now + seconds * 1000; now < end;) { now += 40; const step = next; next = null; step?.(now); } };
    const press = (text: string) => [...section.querySelectorAll('button')].find((b) => b.textContent!.includes(text))!.click();
    const chosen = () => section.querySelector('button[aria-pressed="true"]')?.textContent;
    return { section, play, press, chosen };
}

it('climbs only by tries that are faster and break nothing, until it is fast enough', async () => {
    const { section, press } = await scene('climb');
    expect(section.textContent).toContain('1.8 instead of 3.4 seconds. Nine tries, four helped');
    press('under 3 s');
    expect(section.textContent).toContain('2.9 instead of 3.4 seconds. One try, one helped');
    press('under 1 s');
    expect(section.textContent).toContain('1.8 is the best so far and stays');
});

it('takes a fast try back when it broke something', async () => {
    const { section, play } = await scene('climb', true), heard = new Set<string>();
    for (let i = 0; i < 90; i++) { play(0.1); heard.add(section.querySelector('.ncl__say p')!.textContent!); }
    expect([...heard]).toContain('Try 7: 1.9 s, but payments failed. Back.');
    expect([...heard]).toContain('Try 9: 1.8 s. Kept.');
});

it('goes back to you alone by itself when it goes wrong for ten, and then reaches everybody', async () => {
    const { section, play, press, chosen } = await scene('rollout', true), wearing = () => section.querySelectorAll('.nsq__p[data-new]').length;
    press('Ten in a hundred'); play(1);
    expect([chosen(), wearing()]).toEqual(['Ten in a hundred', 10]);
    play(1.5);
    expect([chosen(), wearing()]).toEqual(['Only you', 1]);
    play(2); press('Ten in a hundred'); play(3);
    expect([chosen(), wearing()]).toEqual(['Ten in a hundred', 10]);
    press('Everybody'); play(3);
    expect([chosen(), wearing()]).toEqual(['Everybody', 100]);
});

it('lets the other tasks go on once the one they wait for has its answer', async () => {
    const { section, play, press } = await scene('tasks', true);
    play(1);
    expect(section.textContent).toContain('62 done. 37 are waiting for one answer.');
    press('The Crumb'); play(7.5);
    expect(section.textContent).toContain('100 done.');
    expect(section.querySelector('.nlj__sign')!.textContent).toBe('The Crumb');
});

it('takes the secret out only while no cook can see it', async () => {
    const { section, play, press } = await scene('secrets', true), shown = (node: Element) => (node as SVGElement).style;
    press('Turn round!');
    let out = 0;
    for (let i = 0; i < 70; i++) {
        play(0.1);
        if (shown(section.querySelector('.ngm__tin')!).opacity !== '1') continue;
        out++;
        // One of them always peeks, and is sent round again.
        expect([...section.querySelectorAll('.ngm__front')].filter((g) => shown(g).display !== 'none').length).toBeLessThanOrEqual(1);
    }
    expect(out).toBeGreaterThan(15);
    expect(section.querySelector('.ngm__tin')!.textContent).toBe('');
});

it('puts a folder online and leaves the secret files at home', async () => {
    const { section, play } = await scene('folder', true), standing = () => [...section.querySelectorAll<SVGElement>('.nft__tent')].filter((g) => g.style.opacity === '1').length;
    expect(standing()).toBe(0);
    play(2);
    expect(standing()).toBe(1);
    expect(section.textContent).toContain('41 files are online. .env and .git stayed at home.');
    play(8);
    expect(standing()).toBe(3);
});
