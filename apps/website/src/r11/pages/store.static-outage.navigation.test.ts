// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { communityIndexListingUrlV1, HAPPIER_COMMUNITY_SOURCE_ID } from '@happier-dev/protocol/registries';
import { HTML } from './html/store';

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
});

it('retries static search and keeps the Community refresh when returning to the results', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} });
    let started!: () => void;
    const fieldStartup = { promise: new Promise<void>((resolve) => { started = resolve; }), resolve: () => started() };
    vi.stubGlobal('requestIdleCallback', () => {
        fieldStartup.resolve();
        return 1;
    });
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
    const quick = listed('quick', 'Quick Review');
    const catalogUrl = import.meta.env.HAPPIER_COMMUNITY_CATALOG_URL;
    const listingUrl = new URL(communityIndexListingUrlV1(catalogUrl, quick.summary.itemId));
    listingUrl.searchParams.set('creatorProfile', '1');
    listingUrl.searchParams.set('workflowPreview', '1');
    const catalog = (...items: ReturnType<typeof listed>[]) => Response.json({ v: 1, kind: 'happier-catalog', items });
    let answer = () => catalog(quick, listed('long', 'Long Review'));
    const staticListing = {
        kind: 'role', sourceId: 'community-npm', itemId: 'quick-static', slug: 'item-role-quick-static',
        title: 'Quick Starter', publisher: { name: 'Ana' }, category: 'Community', description: 'Start a review',
    };
    let staticSearchAvailable = false;
    let communityListingAvailable = true;
    let searchRequests = 0;
    let communityRequests = 0;
    vi.stubGlobal('fetch', async (url: string) => {
        if (url === '/r11/data/store/search/role.json') {
            searchRequests++;
            return staticSearchAvailable
                ? Response.json({ items: [staticListing] })
                : new Response('', { status: 503 });
        }
        if (url === '/r11/data/store/index.json') {
            return Response.json({
                kinds: { role: { count: 1, pages: 1, sources: [{ id: 'community-npm', start: 0, count: 1 }] } },
                items: [staticListing], total: 1,
                sources: { 'community-npm': { title: 'Community npm', format: 'npm', kinds: { role: { count: 1 } } } },
                pageSize: 2, featured: [], jobs: [], discoveryCopy: {},
            });
        }
        if (url === '/r11/data/store/legacy.json') return new Response('', { status: 503 });
        if (url === listingUrl.href) {
            if (!communityListingAvailable) return new Response('', { status: 503 });
            return Response.json({
                status: 'live', summary: quick.summary, markdownDescription: 'Review changes',
                galleryKeys: [], cover: null, creatorAccountId: null,
                versions: [{ version: quick.summary.version, changelog: null, createdAt: 1 }],
            });
        }
        if (url === catalogUrl) {
            communityRequests++;
            return answer();
        }
        throw new Error(`Unexpected Store request ${url}`);
    });
    const titles = () => Array.from(document.querySelectorAll('.row b'), title => title.textContent);
    const retry = () => document.querySelector<HTMLButtonElement>('[data-retry-community]');

    await import('./store.js');
    await fieldStartup.promise;
    await vi.waitFor(() => expect(titles()).toContain('Quick Review'));
    const query = document.querySelector<HTMLInputElement>('#q')!;
    query.value = 'Quick';
    query.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.waitFor(() => {
        expect(searchRequests).toBe(1);
        expect(communityRequests).toBe(2);
        expect(titles()).toEqual(['Quick Review']);
        expect(retry()?.hasAttribute('data-retry-static')).toBe(true);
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

    document.querySelector<HTMLAnchorElement>('.row[href="#item-community-quick"]')!.click();
    await vi.waitFor(() => expect(document.querySelector('[data-sheet][data-open] h2')?.textContent).toBe('Quick Review'));
    const communityRequestsBeforeReturn = communityRequests;
    answer = () => communityRequests === communityRequestsBeforeReturn + 1
        ? catalog(listed('quick', 'Quick Release'))
        : new Response('', { status: 503 });
    history.back();
    await vi.waitFor(() => {
        expect(document.querySelector('[data-sheet][data-open]')).toBeNull();
        expect(query.value).toBe('Quick');
        expect(titles()).toEqual(['Quick Release', 'Quick Starter']);
        expect(communityRequests - communityRequestsBeforeReturn).toBe(1);
        expect(retry()).toBeNull();
        expect(searchRequests).toBe(2);
    });

    // A listing that can't load names the catalog it comes from, and none when the Store doesn't know it.
    communityListingAvailable = false;
    const failedSources = [];
    for (const slug of [staticListing.slug, 'item-role-unlisted', 'item-community-quick']) {
        document.querySelector('[data-sheet-body]')!.replaceChildren();
        const oldURL = location.href;
        history.pushState(null, '', `#${slug}`);
        window.dispatchEvent(new HashChangeEvent('hashchange', { oldURL, newURL: location.href }));
        await vi.waitFor(() => expect(document.querySelector('[data-sheet][data-open] [data-retry-listing]')).not.toBeNull());
        failedSources.push(document.querySelector('[data-crumb]')!.textContent);
    }
    expect(failedSources).toEqual(['Community npm', '', 'Happier Community']);
});
