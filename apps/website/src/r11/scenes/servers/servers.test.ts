// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import servers from '../../data/servers.js';
import { renderEditorialHtml } from '../../editorialRenderer';

afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ''; });

it('has every chapter a jump link or a saved link points to', () => {
    document.body.innerHTML = renderEditorialHtml('servers', servers);
    const jumps = [...document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')].map((a) => a.getAttribute('href')!.slice(1));
    expect(jumps.length).toBeGreaterThan(10);
    // Saved links from before the live scenes land on the same subject.
    for (const id of [...jumps, 'fleet', 'server-story', 'recipe', 'approval-sim', 'ship', 'provision', 'harden', 'look-after', 'services-logs', 'fleet-ops', 'databases', 'ops', 'watching']) expect(document.getElementById(id), id).not.toBeNull();
});

it('reads completely before a script runs', () => {
    document.body.innerHTML = renderEditorialHtml('servers', servers);
    for (const text of ['home-server', 'shop-prod is ready.', 'Root can’t sign in over SSH. Keys only', 'The key is gone.', 'Happier sets it up', 'You bring it', 'What the agent reads', 'Its own service', 'Closed to everything but SSH and the web', 'Production waits for your approval', 'Nothing went dark', 'never over the internet', 'GB free of 80']) expect(document.body.textContent).toContain(text);
    expect(document.querySelectorAll('h1')).toHaveLength(1);
});
