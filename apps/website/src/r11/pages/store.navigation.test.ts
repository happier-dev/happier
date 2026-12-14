// @vitest-environment jsdom

import { afterEach, expect, it, vi } from 'vitest';
import { HAPPIER_COMMUNITY_CATALOG_URL, communityIndexListingUrlV1 } from '@happier-dev/protocol/registries';

import { HTML } from './html/store';

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
});

it('returns from a listing to Discover while the catalog refresh is pending and updates the existing filters', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {} }));
    class TestObserver {
        observe() {}
        unobserve() {}
        disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', TestObserver);
    vi.stubGlobal('IntersectionObserver', TestObserver);
    vi.stubGlobal('requestIdleCallback', () => 1);
    vi.stubGlobal('cancelIdleCallback', () => {});
    vi.stubGlobal('scrollTo', () => {});
    // jsdom provides the live DOM and history, but no canvas drawing context.
    const canvas = {
        clearRect() {},
        fillRect() {},
        createRadialGradient: () => ({ addColorStop() {} }),
    } as unknown as CanvasRenderingContext2D;
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(canvas);
    document.body.innerHTML = `<canvas data-field></canvas><canvas data-sky-canvas></canvas><main class="store">${HTML}</main>`;
    history.replaceState(null, '', '/store#store');
    const navigateTo = (hash: string) => {
        const oldURL = location.href;
        history.pushState(null, '', hash);
        window.dispatchEvent(new HashChangeEvent('hashchange', { oldURL, newURL: location.href }));
    };

    const summary = {
        sourceId: 'builtin:happier-community', kind: 'theme', itemId: 'starlight',
        title: 'Starlight', version: '2',
    };
    const listingUrl = new URL(communityIndexListingUrlV1(HAPPIER_COMMUNITY_CATALOG_URL, summary.itemId));
    listingUrl.searchParams.set('creatorProfile', '1');
    const catalog = (items: { summary: typeof summary }[]) =>
        Response.json({ v: 1, kind: 'happier-catalog', items });
    let finishRefresh!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => { finishRefresh = resolve; });
    let initialCatalog = true;
    let listingState: 'restricted' | 'live' = 'restricted';
    vi.stubGlobal('fetch', async (url: string) => {
        if (url === '/r11/data/store/index.json') {
            return Response.json({ kinds: {}, sources: {}, items: [], total: 0, featured: [], jobs: [], discoveryCopy: {} });
        }
        if (url === listingUrl.href) {
            if (listingState === 'restricted') return Response.json({ status: 'restricted', reason: 'Under review' }, { status: 403 });
            return Response.json({
                status: 'live',
                summary: { ...summary, publisher: { name: 'Creator profile' } },
                markdownDescription: 'A dark theme', galleryKeys: [], cover: null, creatorAccountId: 'creator-account',
                creatorProfile: { profileUrl: 'https://profiles.example.test/@creator_profile' },
                versions: [{ version: '2', changelog: null, createdAt: 1 }],
            });
        }
        if (url === HAPPIER_COMMUNITY_CATALOG_URL) {
            if (!initialCatalog) return pending;
            initialCatalog = false;
            return catalog([{ summary }]);
        }
        throw new Error(`Unexpected Store request ${url}`);
    });

    try {
        await import('./store.js');
        await vi.waitFor(() => expect(document.querySelector('a[href="#item-community-starlight"]')).not.toBeNull());
        const allFilter = document.querySelector('[data-kinds] [data-kind="all"]');
        expect(allFilter?.querySelector('.n')?.textContent).toBe('1');

        navigateTo('#item-community-starlight');
        const sheet = document.querySelector('[data-sheet]')!;
        await vi.waitFor(() => expect(sheet.querySelector('h2')?.textContent).toBe('This listing is restricted'));
        expect(sheet.hasAttribute('data-open')).toBe(true);

        navigateTo('#store');
        const closedWhilePending = !sheet.hasAttribute('data-open');
        finishRefresh(catalog([]));
        await vi.waitFor(() => expect(document.querySelector('a[href="#item-community-starlight"]')).toBeNull());
        expect(closedWhilePending).toBe(true);
        expect(document.querySelectorAll('[data-kinds] [data-kind="all"]')).toHaveLength(1);
        expect(allFilter?.querySelector('.n')?.textContent).toBe('0');

        listingState = 'live';
        navigateTo('#item-community-starlight');
        await vi.waitFor(() => expect(sheet.querySelector('a[href="https://profiles.example.test/@creator_profile"]')?.textContent)
            .toBe('Creator profile'));

        const fullPageLink = sheet.querySelector<HTMLAnchorElement>('[data-open-page]');
        expect(`${fullPageLink?.pathname}${fullPageLink?.hash}`).toBe('/store#page-community-starlight');
        navigateTo(fullPageLink!.hash);
        await vi.waitFor(() => expect(document.querySelector('[data-page] h1')?.textContent).toBe('Starlight'));
    } finally {
        finishRefresh(catalog([]));
        vi.clearAllTimers();
    }
});
