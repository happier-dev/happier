// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import artifacts from '../../data/artifacts.js';
import { renderEditorialHtml } from '../../editorialRenderer';

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });
const page = () => { document.body.innerHTML = renderEditorialHtml('artifacts', artifacts); };

it('has every chapter a jump link or a saved link points to', () => {
    page();
    const jumps = [...document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')].map((a) => a.getAttribute('href')!.slice(1));
    expect(jumps.length).toBeGreaterThan(3);
    // Other pages, the docs and older links use these.
    for (const id of [...jumps, 'kinds', 'library', 'living-doc', 'sources', 'agents', 'public-link', 'sharing', 'versions', 'small-app', 'faq']) expect(document.getElementById(id), id).not.toBeNull();
});

it('reads completely before a script runs', () => {
    page();
    for (const text of ['How an order travels', '24 guests, three slices each', 'From when? My aunt will be there at six.', 'That was the one.', 'Opened 3 of 10 times.', 'Yes, if he likes bread.', 'Save as Artifact…', 'Nightly dependency check']) expect(document.body.textContent).toContain(text);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

/** A scene in its settled state, as somebody who asked for less motion sees it. */
async function settled(scene: 'page' | 'pizza' | 'crate' | 'flyer' | 'link' | 'belt') {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, addListener: () => {} }));
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    vi.resetModules();
    const { html, mount } = await { page: () => import('./page.js'), pizza: () => import('./pizza.js'), crate: () => import('./crate.js'), flyer: () => import('./flyer.js'), link: () => import('./link.js'), belt: () => import('./belt.js') }[scene]() as { html: string; mount: (el: HTMLElement) => void };
    document.body.innerHTML = html;
    mount(document.body);
    return (name: string) => [...document.querySelectorAll('button')].find((b) => b.textContent!.includes(name))!;
}
const text = (selector: string) => document.querySelector(selector)!.textContent;

it('changes the document only when you accept, and Undo and Restore add a version', async () => {
    const button = await settled('page'), doc = () => text('[data-text]');
    expect(doc()).toContain('on Saturday on Saturday, from 10 to 4');
    button('Accept').click();
    expect(doc()).toContain('our new shop on Saturday, from 10 to 4.');
    expect(text('.vw__h small')).toContain('Version 4');
    button('Undo').click();
    expect(doc()).toContain('our new shop on Saturday. Come');
    expect(text('.vw__h small')).toContain('Version 5');
    button('History').click();
    document.querySelector<HTMLButtonElement>('[data-restore="4"]')!.click();
    expect(doc()).toContain('from 10 to 4.');
    expect(text('.vw__h small')).toContain('Version 6');
});

it('leaves the document alone when you decline', async () => {
    const button = await settled('page');
    button('Decline').click();
    expect(text('[data-text]')).toContain('our new shop on Saturday. Come');
    expect(text('.vw__h small')).toContain('Version 3');
});

it('orders enough pizza for everybody', async () => {
    await settled('pizza');
    const range = document.querySelector('input')!;
    for (const [guests, pizzas] of [[8, 3], [16, 6], [17, 7]]) {
        range.value = String(guests); range.dispatchEvent(new Event('input'));
        expect(text('.pz__n b')).toBe(String(pizzas));
        expect(document.querySelectorAll('.pz li[data-in]')).toHaveLength(guests);
    }
});

it('finds by title, and within who saved it', async () => {
    const button = await settled('crate'), search = document.querySelector('input')!;
    const type = (q: string) => { search.value = q; search.dispatchEvent(new Event('input')); return text('.bn__t span'); };
    expect(type('NIGHT')).toContain('Nightly dependency check.');
    button('Saved by you').click();
    expect(text('.bn__t span')).toContain('No artifacts match');
    expect(type('opening w')).toContain('Opening week.');
});

it('closes the link after ten opens, or when you turn it off', async () => {
    const button = await settled('flyer'), line = () => text('.fy__t span');
    for (let i = 0; i < 7; i++) button('Take a strip').click();
    expect(line()).toBe('Opened 10 of 10 times. The link has closed by itself.');
    expect(button('Take a strip').disabled).toBe(true);
    button('Put a new one up').click();
    expect(line()).toBe('Opened 0 of 10 times.');
    button('Turn the link off').click();
    expect(line()).toContain('leads nowhere');
});

it('says in one sentence what the link’s settings add up to', async () => {
    const button = await settled('link');
    button('Signed-in viewers').click(); button('Never').click(); button('Unlimited').click();
    expect(text('[data-sum]')).toBe('People signed in to your Home can read it after they agree, until you turn it off, with network access off.');
});
