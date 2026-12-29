// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { HAPPIER_COMMUNITY_SOURCE_ID } from '@happier-dev/protocol/registries';
import { HTML } from './html/store';

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
});

it('offers a retry when static Store search fails while the Community catalog is healthy', async () => {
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
    const answer = () => Response.json({ v: 1, kind: 'happier-catalog', items: [listed('quick', 'Quick Review'), listed('long', 'Long Review')] });
    let staticSearchAvailable = false;
    let searchRequests = 0;
    let communityRequests = 0;
    vi.stubGlobal('fetch', async (url: string) => {
        if (url === '/r11/data/store/search/role.json') {
            searchRequests++;
            return staticSearchAvailable
                ? Response.json({ items: [{
                    kind: 'role', sourceId: 'community-npm', itemId: 'quick-static', slug: 'item-role-quick-static',
                    title: 'Quick Starter', publisher: { name: 'Ana' }, category: 'Community', description: 'Start a review',
                }] })
                : new Response('', { status: 503 });
        }
        if (url === '/r11/data/store/index.json') {
            return Response.json({ kinds: {}, items: [], total: 0, sources: {
                'happier-catalog': { title: 'Happier catalog', format: 'happier-catalog', kinds: { role: { count: 0 } } },
                'community-npm': { title: 'Community npm', format: 'npm', kinds: { role: { count: 0 } } },
            }, pageSize: 2, featured: [], jobs: [], discoveryCopy: {} });
        }
        if (url === import.meta.env.HAPPIER_COMMUNITY_CATALOG_URL) {
            communityRequests++;
            return answer();
        }
        throw new Error(`Unexpected Store request ${url}`);
    });
    const titles = () => Array.from(document.querySelectorAll('.row b'), title => title.textContent);
    const retry = () => document.querySelector<HTMLButtonElement>('[data-retry-community]');

    await import('./store.js');
    await vi.waitFor(() => expect(titles()).toEqual(['Quick Review', 'Long Review']));
    document.querySelector<HTMLButtonElement>('[data-kinds] [data-kind="role"]')!.click();
    const query = document.querySelector<HTMLInputElement>('#q')!;
    query.value = 'Quick';
    query.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.waitFor(() => {
        expect(searchRequests).toBe(1);
        expect(titles()).toEqual(['Quick Review']);
        expect(retry()).not.toBeNull();
    });

    const communityRequestsBeforeRetry = communityRequests;
    staticSearchAvailable = true;
    retry()!.click();
    await vi.waitFor(() => {
        expect(searchRequests).toBe(2);
        expect(titles()).toEqual(['Quick Review', 'Quick Starter']);
        expect(communityRequests).toBe(communityRequestsBeforeRetry);
        expect(retry()).toBeNull();
    });
});
