import { afterEach, expect, it, vi } from 'vitest';

function element() {
    return { innerHTML: '', textContent: '', classList: { toggle() {} }, addEventListener() {} };
}

afterEach(() => vi.unstubAllGlobals());

async function renderWall(response: Response, search = '') {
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
    vi.stubGlobal('location', { pathname: '/supporters' });
    vi.stubGlobal('innerWidth', 1000);
    vi.stubGlobal('addEventListener', () => {});
    vi.stubGlobal('fetch', vi.fn(async () => response));
    await import('./supporters.js');
    await vi.waitFor(() => expect(select('[data-wall]')?.innerHTML).toBeTruthy());
    return { wall: select('[data-wall]'), rows: nodes.get('[data-rows]'), tools: select('[data-wall-tools]') };
}

it('lists names from the published wall even when the address contains an old sample option', async () => {
    const { rows } = await renderWall(
        Response.json({ schemaVersion: 1, total: 1, entries: [{ number: 1, name: 'Published Supporter' }] }),
        '?wall=many',
    );
    expect(rows?.innerHTML).toContain('Published Supporter');
});

it('leaves the list unavailable when the public wall cannot be fetched', async () => {
    const { wall, rows, tools } = await renderWall(new Response(null, { status: 503 }));
    expect(wall?.innerHTML).toContain('unavailable');
    expect(rows).toBeUndefined();
    expect(tools?.innerHTML).toBe('');
});
