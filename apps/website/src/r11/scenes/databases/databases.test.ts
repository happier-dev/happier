// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import databases from '../../data/databases.js';
import { renderEditorialHtml } from '../../editorialRenderer';

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });

it('has every chapter a jump link or a saved link points to', () => {
    document.body.innerHTML = renderEditorialHtml('databases', databases);
    const jumps = [...document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')].map((a) => a.getAttribute('href')!.slice(1));
    expect(jumps.length).toBeGreaterThan(10);
    // Other pages and the docs link to these.
    for (const id of [...jumps, 'data-views', 'saved-queries', 'deploy-selfhosted', 'private-networking', 'restic-backups', 'restore-drills', 'backup-vault', 'topology']) expect(document.getElementById(id), id).not.toBeNull();
});

it('reads completely before a script runs', () => {
    document.body.innerHTML = renderEditorialHtml('databases', databases);
    for (const text of ['5 orders. The first is Café Linden, at 06:30.', 'Priya ordered twice:', 'Refused.', 'Every row has its double.', 'Integrity checked', 'orders_customer_id_idx']) expect(document.body.textContent).toContain(text);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});

it('opens the glass only for whoever that database lets through', () => {
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {} }));
    document.body.innerHTML = renderEditorialHtml('databases', databases);
    const section = document.getElementById('agent-access-sim')!;
    databases.sections.find((s: { id: string }) => s.id === 'agent-access-sim').mount(section);
    const said = () => Object.fromEntries([...section.querySelectorAll('.gl > ul > li')].map((li) => [li.querySelector('.gl__who b')!.textContent, li.querySelector('.gl__v b')!.textContent]));
    const pick = (name: string) => [...section.querySelectorAll<HTMLButtonElement>('.gl__k button')].find((b) => b.textContent === name)!.click();
    pick('Production');
    expect(said()).toEqual({ Priya: 'Can edit', 'Claude Code': 'Read only', Jonas: 'Read only', 'Release captain': 'Read only' });
    pick('Staging');
    expect(said()).toEqual({ Priya: 'Can edit', 'Claude Code': 'Asks first', Jonas: 'Can edit', 'Release captain': 'Asks first' });
    // No approval on the laptop, yet a Bot still can't do more than the person it works for.
    pick('Your laptop');
    expect(said()).toEqual({ Priya: 'Can edit', 'Claude Code': 'Can edit', Jonas: 'Read only', 'Release captain': 'Read only' });
});

it('opens the backup with your phrase, and nobody can without it', async () => {
    vi.stubGlobal('IntersectionObserver', class { observe() {} });
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, addListener() {} }));
    vi.resetModules();
    const { mount } = await import('./present.js');
    document.body.innerHTML = renderEditorialHtml('databases', databases);
    const section = document.getElementById('backup-vault')!, back = () => section.querySelectorAll('.bv__new li[data-in]').length;
    mount(section);
    expect(back()).toBe(4);
    [...section.querySelectorAll('button')].find((b) => b.textContent === 'I’ve lost the phrase')!.click();
    expect(back()).toBe(0);
    expect(section.querySelector('.bv__t span')!.textContent).toContain('Nobody can open it then.');
});
