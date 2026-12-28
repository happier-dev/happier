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
    for (const id of [...jumps, 'data-views', 'saved-queries', 'deploy-selfhosted', 'private-networking', 'restic-backups', 'restore-drills', 'topology']) expect(document.getElementById(id), id).not.toBeNull();
});

it('reads completely before a script runs', () => {
    document.body.innerHTML = renderEditorialHtml('databases', databases);
    for (const text of ['5 orders. The first is Café Linden, at 06:30.', 'Priya ordered twice:', 'Refused.', 'Every row has its double.', 'Integrity checked', 'orders_customer_id_idx']) expect(document.body.textContent).toContain(text);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});
