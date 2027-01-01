// @vitest-environment jsdom
import { renderToString } from 'preact-render-to-string';
import { beforeAll, expect, it, vi } from 'vitest';
import { StudiesPage } from '../../../pages/StudiesPage';

type Study = [string, string, string, string, string, string, number | null, ...unknown[]];
type Scene = { mount(host: Element): void };
const { LIBRARY } = await vi.importActual<{ LIBRARY: Study[] }>('./library.js');
const shelf = await vi.importActual<Scene>('./shelf.js'), mix = await vi.importActual<Scene>('./mix.js'), yes = await vi.importActual<Scene>('./yes.js');
const room = await vi.importActual<Scene>('./room.js'), { WAYS } = await vi.importActual<{ WAYS: Record<string, Scene> }>('./ways/index.js');
const html = renderToString(StudiesPage());
const all = <T extends Element>(q: string, root: ParentNode = document) => [...root.querySelectorAll<T>(q)];
const button = (words: string, root: ParentNode = document) => all<HTMLButtonElement>('button', root).find((b) => b.textContent === words)!;

beforeAll(() => {
    vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    Element.prototype.scrollIntoView = () => {}; // jsdom draws nothing: no scrolling, no typefaces
    Object.defineProperty(document, 'fonts', { value: { ready: new Promise(() => {}) } });
    document.body.innerHTML = html;
});

it('fills in every chapter and leads every experiment to its study', () => {
    expect(html).not.toMatch(/>\{[a-z-]+\}<|\{count\}|undefined|NaN/);
    const sections = all('.sy').map((chapter) => chapter.closest('section')!.id);
    expect(all<HTMLAnchorElement>('.sy-ix a').map((a) => a.hash.slice(1))).toEqual(sections);
    for (const a of all<HTMLAnchorElement>('a[href^="#s-"]')) expect(document.getElementById(a.hash.slice(1)), a.hash).toBeTruthy();
});

it('tells every experiment from the question to what you can take from it, and gives every study a lesson', () => {
    const experiments = all('.sy-x');
    expect(experiments.length).toBeGreaterThan(80);
    for (const x of experiments) expect([all('h4', x).length, all('.sy-j > svg', x).length, all('.sy-p p', x).length, all('.sy-take', x).length, all('.rp-a, .pz-g, .ys-c', x).length > 0], x.textContent!.slice(0, 60)).toEqual([1, 1, 2, 1, true]);
    for (const study of all('.sh-i')) expect(study.querySelector('.sh-t')!.textContent!.length, study.id).toBeGreaterThan(30);
    for (const list of all('.sy-tip, .sy-ch')) for (const li of all('li', list)) expect(all('svg.mi', li), li.textContent!).toHaveLength(1);
});

it('uses only parts that are in the box of small pictures', () => {
    for (const use of all('.mi use')) expect(document.getElementById(use.getAttribute('href')!.slice(1)), use.getAttribute('href')!).toBeTruthy();
});

it('says beside every experiment how Happier does it and what can be changed', () => {
    for (const chapter of all('.sy')) expect(all('.sy-us dt', chapter).map((dt) => dt.textContent)).toEqual(['In Happier', 'Your choice']);
});

it('asks every question with a picture that plays each way and says how it went', () => {
    for (const chapter of all('.sy')) {
        const id = chapter.closest('section')!.id, host = document.getElementById(id)!; WAYS[id].mount(host);
        const el = host.querySelector<HTMLElement>('.wy')!, keys = all<HTMLButtonElement>('.ac-k button', el);
        expect(keys.length, id).toBeGreaterThan(1);
        expect(all('.wy-h p', el), id).toHaveLength(keys.length);
        expect(all('.wy-v', el).filter((v) => v.textContent!.trim()), id).toHaveLength(keys.length);
        keys.forEach((key, i) => { key.click(); expect([el.dataset.at, key.getAttribute('aria-pressed')], id).toEqual([String(i), 'true']); });
    }
});

it('has a dot in the hall for every study that counted its agents, and shows what the pressed one found', () => {
    const dots = all<HTMLButtonElement>('.rm-c [data-s]'), host = document.querySelector('.rm')!.parentElement!;
    expect(dots.map((d) => d.dataset.s).sort()).toEqual(LIBRARY.filter((s) => s[6]).map((s) => s[0]).sort());
    room.mount(host);
    const dot = dots[0]; dot.click();
    const card = document.getElementById(`rm-${dot.dataset.s}`)!;
    expect([dot.getAttribute('aria-pressed'), card.hasAttribute('data-on'), card.hidden]).toEqual(['true', true, false]);
    for (const a of all<HTMLAnchorElement>('.rm-w a')) expect(document.getElementById(a.hash.slice(1)), a.hash).toBeTruthy();
});

it('finds studies by topic and by how many took part, and opens the one a link leads to', () => {
    shelf.mount(document.querySelector('#all')!);
    const seen = () => all<HTMLDetailsElement>('.sh-i').filter((d) => !d.hidden);
    button('100 and more').click();
    expect(seen().length).toBe(LIBRARY.filter((s) => (s[6] ?? 0) >= 100).length);
    document.querySelector<HTMLAnchorElement>('a[href="#s-metr-rct"]')!.click();
    expect(document.querySelector<HTMLDetailsElement>('#s-metr-rct')).toMatchObject({ open: true, hidden: false });
    expect(seen()).toHaveLength(LIBRARY.length);
});

it('lets you put any team together, also one that did badly', () => {
    const host = document.querySelector('#you-decide')!; mix.mount(host);
    button('Nine', host).click(); button('Nobody', host).click(); button('Yes', host).click();
    expect(host.querySelector('.mx-l')!.textContent).toContain('All equal');
    expect(all('.mx-d .rp-h', host)).toHaveLength(9);
    button('One', host).click();
    expect(button('Yes', host).disabled).toBe(true);
});

it('stops at the dangerous question, whatever you answer', () => {
    const host = document.querySelector('#yes')!; yes.mount(host);
    for (let i = 0; i < 8; i++) button('Don’t allow', host).click();
    expect(host.querySelector('.ys-l')!.textContent).toContain('You saw it');
    expect(button('Allow', host).disabled).toBe(true);
    button('Start again', host).click();
    expect(host.querySelector('.ys-t b')!.textContent).toBe('1');
});
