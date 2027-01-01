// @vitest-environment jsdom
import { renderToString } from 'preact-render-to-string';
import { beforeAll, expect, it, vi } from 'vitest';
import { StudiesPage } from '../../../pages/StudiesPage';

type Study = [string, string, string, string, string, string, number | null, ...unknown[]];
type Scene = { mount(host: Element): void };
const { LIBRARY } = await vi.importActual<{ LIBRARY: Study[] }>('./library.js');
const shelf = await vi.importActual<Scene>('./shelf.js'), mix = await vi.importActual<Scene>('./mix.js'), yes = await vi.importActual<Scene>('./yes.js');
const html = renderToString(StudiesPage());
const all = <T extends Element>(q: string, root: ParentNode = document) => [...root.querySelectorAll<T>(q)];
const button = (words: string, root: ParentNode = document) => all<HTMLButtonElement>('button', root).find((b) => b.textContent === words)!;

beforeAll(() => {
    vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
    document.body.innerHTML = html;
});

it('fills in every chapter and leads every experiment to its study', () => {
    expect(html).not.toMatch(/>\{[a-z-]+\}<|\{count\}|undefined|NaN/);
    const sections = all('.sy').map((chapter) => chapter.closest('section')!.id);
    expect(all<HTMLAnchorElement>('.sy-ix a').map((a) => a.hash.slice(1))).toEqual(sections);
    for (const a of all<HTMLAnchorElement>('a[href^="#s-"]')) expect(document.getElementById(a.hash.slice(1)), a.hash).toBeTruthy();
});

it('says beside every experiment how Happier does it and what can be changed', () => {
    for (const chapter of all('.sy')) expect(all('.sy-us dt', chapter).map((dt) => dt.textContent)).toEqual(['In Happier', 'Your choice']);
});

it('draws as many agents in the hall as the largest study had', () => {
    expect(all('.rm-c button').map((b) => b.querySelectorAll('i').length).reduce((a, b) => a + b)).toBe(LIBRARY.filter((s) => s[6]).length);
    expect(all<HTMLElement>('.rm-c button').at(-1)!.dataset.n).toBe('1024');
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
