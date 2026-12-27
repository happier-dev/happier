import { afterEach, expect, it, vi } from 'vitest';

function element() {
    return { innerHTML: '', textContent: '', classList: { toggle() {} }, addEventListener() {} };
}

afterEach(() => vi.unstubAllGlobals());

async function renderWall(response: Response | Promise<Response>, search = '', pathname = '/supporters', settled = true) {
    vi.resetModules();
    const nodes = new Map<string, ReturnType<typeof element>>();
    const select = (selector: string) => {
        if (selector === '[data-stage]' || selector === '[data-show-all]') return null;
        const existing = nodes.get(selector);
        if (existing) return existing;
        const node = {
            ...element(),
            parentElement: { clientWidth: 0 },
            querySelector: select,
        };
        nodes.set(selector, node);
        return node;
    };
    vi.stubGlobal('document', { querySelector: select, querySelectorAll: () => [], documentElement: { dataset: { theme: 'dark' }, classList: { contains: () => false } } });
    vi.stubGlobal('window', { location: { search } });
    vi.stubGlobal('location', { pathname });
    vi.stubGlobal('innerWidth', 1000);
    vi.stubGlobal('addEventListener', () => {});
    vi.stubGlobal('fetch', vi.fn(async () => response));
    await import('./supporters.js');
    if (settled) await vi.waitFor(() => expect(select('[data-wall]')?.innerHTML).toBeTruthy());
    return { wall: select('[data-wall]'), rows: nodes.get('[data-rows]'), tools: select('[data-wall-tools]'), hero: select('[data-hero-copy]'), caption: select('[data-wp-cap]') };
}

it('lists names from the published wall even when the address contains an old sample option', async () => {
    const { rows } = await renderWall(
        Response.json({ schemaVersion: 1, total: 1, entries: [{ number: 1, name: 'Published Supporter' }] }),
        '?wall=many',
    );
    expect(rows?.innerHTML).toContain('Published Supporter');
});

it('says no one has added a name yet when supporters exist but none chose to show one', async () => {
    const { rows, wall } = await renderWall(Response.json({ schemaVersion: 1, total: 2, entries: [] }));
    expect(rows?.innerHTML).toBe('');
    const more = (wall as unknown as { querySelector: (s: string) => { innerHTML: string } }).querySelector('[data-more]');
    expect(more.innerHTML).toContain('No supporter has added a name yet.');
    expect(more.innerHTML).not.toContain('matches');
});

it.each([
    ['/supporters', () => new Response(null, { status: 503 })],
    ['/s/42', () => Response.json({ schemaVersion: 1, total: 'unknown', entries: [] })],
] as const)('leaves the wall and planet unavailable on %s', async (path, response) => {
    const { wall, rows, tools, caption } = await renderWall(response(), '', path);
    expect(wall?.innerHTML).toContain('unavailable');
    expect(rows).toBeUndefined();
    expect(tools?.innerHTML).toBe('');
    expect(caption?.innerHTML).toContain('unavailable');
    expect(caption?.innerHTML).not.toContain('the first waits');
});

it('invites the first supporter when the published count really is zero', async () => {
    const { wall, caption } = await renderWall(Response.json({ schemaVersion: 1, total: 0, entries: [] }));
    expect(wall?.innerHTML).toContain('number one');
    expect(caption?.innerHTML).toContain('the first waits');
});

it('shows individual supporter names without external links in the wall and on a scanned pass', async () => {
    const { rows, hero } = await renderWall(Response.json({
        schemaVersion: 1,
        total: 3,
        entries: [
            { number: 42, name: 'Linked Supporter', link: 'https://example.com/supporter?a=1&b=2' },
            { number: 43, name: 'Plain Supporter', link: 'http://example.com/insecure' },
            { number: 44, link: 'https://example.com/anonymous' },
        ],
    }), '', '/s/42');

    expect(hero?.innerHTML).toContain('Linked Supporter');
    expect(hero?.innerHTML).not.toContain('example.com/supporter');
    expect(rows?.innerHTML).toContain('Linked Supporter');
    expect(rows?.innerHTML).not.toContain('example.com/supporter');
    expect(rows?.innerHTML).toContain('Plain Supporter');
    expect(rows?.innerHTML).not.toContain('example.com/insecure');
    expect(rows?.innerHTML).not.toContain('example.com/anonymous');
});

it.each([
    ['the wall loads', () => Response.json({ schemaVersion: 1, total: 0, entries: [] })],
    ['the wall fails', () => new Response(null, { status: 503 })],
] as const)('says how linking ended before and after %s', async (_name, response) => {
    let settle = (_response: Response) => {};
    const held = new Promise<Response>((resolve) => { settle = resolve; });
    const { hero, wall } = await renderWall(held, '?linked=error', '/supporters', false);
    const shown = hero?.innerHTML;
    expect(shown).toContain('role="status"');
    expect(wall?.innerHTML).toBe('');
    if (hero) hero.innerHTML = 'already announced';
    settle(response());
    await vi.waitFor(() => expect(wall?.innerHTML).toBeTruthy());
    expect(hero?.innerHTML).toBe('already announced');
});
