// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import remote from '../../data/remote-workspaces.js';
import { renderEditorialHtml } from '../../editorialRenderer';

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });
const page = () => { document.body.innerHTML = renderEditorialHtml('remote-workspaces', remote); };

it('has every chapter a jump link or a saved link points to', () => {
    page();
    const jumps = [...document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')].map((a) => a.getAttribute('href')!.slice(1));
    // Other pages, the docs and older links use these.
    for (const id of [...jumps, 'ecosystem', 'gets', 'how-it-works', 'attach', 'panels', 'where-chip', 'project-first', 'copy-back', 'worker-pool', 'sync-modes', 'workspace-tabs', 'needs', 'everything-else', 'under-hood', 'faq']) expect(document.getElementById(id), id).not.toBeNull();
    const ids = [...document.querySelectorAll('[id]')].map((n) => n.id);
    expect(new Set(ids).size).toBe(ids.length);
});

it('reads completely before a script runs', () => {
    page();
    for (const text of ['api-dev · via studio-mac', 'ok   api/internal/auth   0.84s', '3 of 4 went to api-dev', 'yarn test:e2e: 38 passed', 'keeps what only it has: the scarf', 'api-dev is stopped', 'Set up as machine']) expect(document.body.textContent).toContain(text);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

/** A scene in its settled state, as somebody who asked for less motion sees it. */
async function settled(name: 'drawer' | 'boxes' | 'project' | 'tattoo' | 'twins' | 'bear') {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, addListener: () => {} }));
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    Object.defineProperty(document, 'fonts', { configurable: true, value: { ready: new Promise(() => {}) } });
    vi.resetModules();
    const { mount } = await { drawer: () => import('./drawer.js'), boxes: () => import('./boxes.js'), project: () => import('./project.js'), tattoo: () => import('./tattoo.js'), twins: () => import('./twins.js'), bear: () => import('./bear.js') }[name]();
    page();
    const root = document.querySelector<HTMLElement>({ drawer: '.rdr', boxes: '.rmb', project: '.rpf', tattoo: '.rta', twins: '.rtw', bear: '.rbe' }[name])!;
    mount(root.parentElement!);
    return root;
}
const button = (root: ParentNode, name: string) => [...root.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') || b.textContent!).includes(name))!;

it('opens the folder of the server you press', async () => {
    const drawer = await settled('drawer');
    button(drawer, 'gpu-box').click();
    expect(drawer.querySelector('.rdr__l')!.textContent).toContain('train.py');
});

it('runs a helper only while a lid is open', async () => {
    const boxes = await settled('boxes');
    button(boxes, 'api on api-dev').click();
    expect(boxes.querySelectorAll('[data-open]')).toHaveLength(0);
    expect(boxes.querySelector('.rw-say')!.textContent).toContain('Nothing of Happier runs');
});

it('applies only what is ticked, and lets you change your mind', async () => {
    const tattoo = await settled('tattoo'), real = () => tattoo.querySelectorAll('.is-real li[data-ink]').length;
    expect(real()).toBe(3);
    button(tattoo, 'client.go').click();
    expect(real()).toBe(0);
    button(tattoo, 'Apply 2 files').click();
    expect(real()).toBe(2);
    expect(tattoo.querySelector('.rw-say')!.textContent).toContain('2 of 4 went to api-dev');
});

it('asks you which jumper stays when both changed it', async () => {
    const twins = await settled('twins');
    button(twins, 'Editable copy').click();
    expect(twins.dataset.step).toBe('3');
    button(twins, 'green jumper').click();
    expect(twins.dataset.pick).toBe('0');
    expect(twins.dataset.step).toBe('4');
});

it('wakes the workspace, and forgets it without touching it', async () => {
    const bear = await settled('bear'), says = () => bear.querySelector('.rw-say span')!.textContent;
    button(bear, 'Start').click();
    expect(says()).toContain('it’s awake');
    button(bear, 'Forget').click();
    expect(says()).toContain('every file is where it was');
    expect(bear.querySelector('.rbe__h')).not.toBeNull();
});
