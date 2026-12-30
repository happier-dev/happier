// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import deployments from '../../data/deployments.js';
import { renderEditorialHtml } from '../../editorialRenderer';

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });

it('has every chapter a jump link or a saved link points to', () => {
    document.body.innerHTML = renderEditorialHtml('deployments', deployments);
    const jumps = [...document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')].map((a) => a.getAttribute('href')!.slice(1));
    expect(jumps.length).toBeGreaterThan(10);
    // Other pages and the docs link to these.
    for (const id of [...jumps, 'journey', 'app-catalog', 'what-runs', 'folder', 'railpack-grade']) expect(document.getElementById(id), id).not.toBeNull();
});

it('reads completely before a script runs', () => {
    document.body.innerHTML = renderEditorialHtml('deployments', deployments);
    for (const text of ['Put it live?', 'An empty note stops the order.', 'Back to Sun, 3:00.', 'A dark look for the evening', 'rye.example.com', 'Your own address, with HTTPS set up for you', 'Every release, its logs, and Investigate', 'Path routing', 'summer-party/', 'node_modules', '/var/lib/postgresql']) expect(document.body.textContent).toContain(text);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

it('shows the part of the job you press, and never shows an agent a secret', () => {
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {} }));
    document.body.innerHTML = renderEditorialHtml('deployments', deployments);
    const section = document.getElementById('ops-tabs')!;
    deployments.sections.find((s: { id: string }) => s.id === 'ops-tabs').mount(section);
    section.querySelector<HTMLButtonElement>('[aria-controls="job-secrets"]')!.click();
    expect([...section.querySelectorAll('.jb__p[data-on]')].map((e) => e.id)).toEqual(['job-secrets']);
    const secrets = document.getElementById('job-secrets')!, value = 'flour-water-salt';
    secrets.querySelector<HTMLButtonElement>('[aria-label="Reveal STRIPE_SECRET_KEY"]')!.click();
    expect(secrets.textContent).toContain(value);
    [...secrets.querySelectorAll('button')].find((b) => b.textContent === 'What agents see')!.click();
    expect(secrets.textContent).not.toContain(value);
});

it('never runs more copies than you allow, and says so', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, addListener: () => {} }));
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    vi.resetModules();
    const { mount } = await import('./field.js');
    document.body.innerHTML = renderEditorialHtml('deployments', deployments);
    const section = document.getElementById('copies')!;
    mount(section);
    const running = () => section.querySelectorAll('.fd__c li[data-on]').length;
    const press = (name: string) => section.querySelector<HTMLButtonElement>(name)!.click();
    expect(running()).toBe(8);
    for (let i = 0; i < 6; i += 1) press('[data-step="high-"]');
    expect(running()).toBe(4);
    expect(section.querySelector('.fd__l span')!.textContent).toContain('the most you allow');
    press('.go');
    expect(running()).toBe(2);
});

/** A scene in its settled state, as somebody who asked for less motion sees it. */
async function settled(load: () => Promise<{ mount: (section: Element) => unknown }>, id: string) {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, addListener: () => {} }));
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    vi.resetModules();
    const { mount } = await load();
    document.body.innerHTML = renderEditorialHtml('deployments', deployments);
    const section = document.getElementById(id)!;
    mount(section);
    return section;
}

it('puts a folder where you say, and private files stay behind each time', async () => {
    const section = await settled(() => import('./boot.js'), 'folder'), says = () => section.querySelector('.dbo__t span')!.textContent;
    section.querySelectorAll<HTMLElement>('.dbo__k [role] button')[1]!.click();
    expect(section.querySelector('.dbo__at b')!.textContent).toBe('rye-party.pages.dev');
    section.querySelector<HTMLElement>('.go')!.click();
    expect(says()).toContain('113 files');
    expect(says()).toContain('Three things stay in the car.');
});

it('lights only what belongs to the thing you press', async () => {
    const section = await settled(() => import('./cables.js'), 'what-runs'), lit = () => [...section.querySelectorAll('.dcb__n[data-lit] b')].map((b) => b.textContent);
    [...section.querySelectorAll<HTMLElement>('.dcb__n')].find((b) => b.textContent!.includes('/var/lib/postgresql'))!.click();
    expect(lit()).toEqual(['postgres', '/var/lib/postgresql']);
    [...section.querySelectorAll<HTMLElement>('.dcb__n')].find((b) => b.textContent!.includes('www.rye'))!.click();
    expect(lit().sort()).toEqual(['/uploads', 'rye.example.com', 'shop', 'www.rye.example.com']);
});
