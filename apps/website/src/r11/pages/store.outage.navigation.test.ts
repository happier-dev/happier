// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { HAPPIER_COMMUNITY_SOURCE_ID } from '@happier-dev/protocol/registries';
import { HTML } from './html/store';

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
});

it('keeps the loaded Community listings through an outage, says so and asks again', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
    vi.stubGlobal('requestIdleCallback', () => 1);
    vi.stubGlobal('cancelIdleCallback', () => {});
    vi.stubGlobal('scrollTo', () => {});
    vi.stubGlobal('scrollY', 0);
    const canvas = {
        clearRect() {}, fillRect() {}, createRadialGradient: () => ({ addColorStop() {} }),
    } as unknown as CanvasRenderingContext2D;
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(canvas);
    document.body.innerHTML = `<canvas data-field></canvas><canvas data-sky-canvas></canvas><main class="store">${HTML}</main>`;
    history.replaceState(null, '', '/store');
    const listed = (itemId: string, title: string) => ({
        summary: { sourceId: HAPPIER_COMMUNITY_SOURCE_ID, kind: 'role', itemId, title, version: '2', publisher: { name: 'Ana' } },
    });
    let answer = () => Response.json({ v: 1, kind: 'happier-catalog', items: [listed('quick', 'Quick Review'), listed('long', 'Long Review')] });
    let searchRequests = 0;
    vi.stubGlobal('fetch', async (url: string) => {
        if (url === '/r11/data/store/search/role.json') {
            searchRequests++;
            return Response.json({ items: [] });
        }
        if (url === '/r11/data/store/index.json') {
            return Response.json({ kinds: {}, items: [], total: 0, sources: {
                'happier-catalog': { title: 'Happier catalog', format: 'happier-catalog', kinds: { role: { count: 0 } } },
                'community-npm': { title: 'Community npm', format: 'npm', kinds: { role: { count: 0 } } },
            }, pageSize: 1, featured: [], jobs: [], discoveryCopy: {} });
        }
        if (url === import.meta.env.HAPPIER_COMMUNITY_CATALOG_URL) return answer();
        throw new Error(`Unexpected Store request ${url}`);
    });
    const titles = () => Array.from(document.querySelectorAll('.row b'), title => title.textContent);
    const retry = () => document.querySelector<HTMLButtonElement>('[data-retry-community]');

    await import('./store.js');
    await vi.waitFor(() => expect(titles()).toEqual(['Quick Review', 'Long Review']));
    document.querySelector<HTMLButtonElement>('[data-kinds] [data-kind="role"]')!.click();
    const more = await vi.waitFor(() => {
        const button = document.querySelector<HTMLButtonElement>('[data-more]');
        expect(button).not.toBeNull();
        return button!;
    });
    more.click();
    await vi.waitFor(() => expect(titles()).toEqual(['Quick Review', 'Long Review']));
    expect(retry()).toBeNull();
    const listsNothing = () => Array.from(document.querySelectorAll('.src'), line => line.textContent).find(line => line?.includes('yet'));
    expect(listsNothing()).toContain('Happier catalog and Community npm list');

    answer = () => new Response('', { status: 503 });
    const oldURL = location.href;
    history.pushState(null, '', '#store');
    window.dispatchEvent(new HashChangeEvent('hashchange', { oldURL, newURL: location.href }));
    await vi.waitFor(() => expect(retry()).not.toBeNull());
    expect(titles()).toEqual(['Quick Review', 'Long Review']);
    // Nobody asked the catalog that can't be reached, so the page can't say it is empty.
    expect(listsNothing()).toMatch(/^Community npm lists? /);

    answer = () => Response.json({ v: 1, kind: 'happier-catalog', items: [listed('fresh', 'Fresh Review')] });
    retry()!.click();
    await vi.waitFor(() => expect(titles()).toEqual(['Fresh Review']));
    expect(retry()).toBeNull();

    answer = () => new Response('', { status: 503 });
    const query = document.querySelector<HTMLInputElement>('#q')!;
    query.value = 'Fresh';
    query.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.waitFor(() => expect(searchRequests).toBe(1));
    await vi.waitFor(() => {
        expect(titles()).toEqual(['Fresh Review']);
        expect(retry()).not.toBeNull();
    });

    answer = () => Response.json({ v: 1, kind: 'happier-catalog', items: [listed('freshest', 'Fresh Release')] });
    retry()!.click();
    await vi.waitFor(() => {
        expect(searchRequests).toBe(1);
        expect(titles()).toEqual(['Fresh Release']);
        expect(retry()).toBeNull();
    });
});
