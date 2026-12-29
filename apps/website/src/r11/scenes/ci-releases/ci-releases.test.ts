// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import ciReleases from '../../data/ci-releases.js';
import { renderEditorialHtml } from '../../editorialRenderer';

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });
const page = () => { document.body.innerHTML = renderEditorialHtml('ci-releases', ciReleases); };

it('has every chapter a jump link points to', () => {
    page();
    const jumps = [...document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')].map((a) => a.getAttribute('href')!.slice(1));
    expect(jumps.length).toBeGreaterThan(10);
    for (const id of [...jumps, 'runs', 'log', 'fix', 'local', 'approve', 'release']) expect(document.getElementById(id), id).not.toBeNull();
});

it('reads completely before a script runs', () => {
    page();
    for (const text of ['Re-run failed jobs', 'Run unit tests is open, at the line that failed.', 'You read it, and you press Send.', 'Same job, same step', 'A deployment is waiting for you', 'Order bread up to a week ahead', 'It changes nothing on GitHub.', 'A Happier workflow is a list of steps your agents work through.']) expect(document.body.textContent).toContain(text);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

/** A scene in its settled state, as somebody who asked for less motion sees it. A canvas draws nothing here; the words and buttons are what is tested. */
async function settled(scene: 'ribbon' | 'postcard') {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, addListener: () => {} }));
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({} as never);
    Object.defineProperty(document, 'fonts', { configurable: true, value: { ready: new Promise(() => {}) } });
    vi.resetModules();
    const { html, mount } = await { ribbon: () => import('./ribbon.js'), postcard: () => import('./postcard.js') }[scene]();
    document.body.innerHTML = html;
    mount(document.body);
    return (name: string) => [...document.querySelectorAll('button')].find((b) => b.textContent!.includes(name))!;
}
const says = () => document.querySelector('.ci-say span')!.textContent;

it('lets nobody in before the yes, and keeps the reason of a no', async () => {
    const button = await settled('ribbon');
    expect(says()).toContain('before you say so');
    button('Reject').click();
    expect(document.querySelector('.ci-ask__t')!.textContent).toContain('The sign is upside down.');
    expect(button('Approve and deploy').disabled).toBe(true);
});

it('keeps a draft apart from what is published', async () => {
    const button = await settled('postcard');
    button('Save draft').click();
    expect(says()).toContain('Saved as a draft');
    expect(says()).not.toContain('Published');
    button('Publish').click();
    expect(says()).toContain('no way back');
});
