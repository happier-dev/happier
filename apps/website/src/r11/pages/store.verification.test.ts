// @vitest-environment jsdom

import { afterEach, expect, it, vi } from 'vitest';
import {
    communityIndexCatalogUrlV1,
    communityIndexListingUrlV1,
    communityIndexVersionUrlV1,
    freezeRegistryWorkflowV1,
    type RegistryItemSummaryV1,
} from '@happier-dev/protocol/registries';
import { HTML } from './html/store';

const catalogUrl = communityIndexCatalogUrlV1('https://api.happier.dev');

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
});

it('shows a verified Community listing in Discover and both exact listing views', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
    class BrowserObserver {
        observe() {}
        unobserve() {}
        disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', BrowserObserver);
    vi.stubGlobal('IntersectionObserver', BrowserObserver);
    vi.stubGlobal('requestIdleCallback', () => 1);
    vi.stubGlobal('cancelIdleCallback', () => {});
    vi.stubGlobal('scrollTo', () => {});
    // jsdom provides the DOM and history but no canvas drawing context.
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
        clearRect() {}, fillRect() {}, createRadialGradient: () => ({ addColorStop() {} }),
    } as unknown as CanvasRenderingContext2D);
    document.body.innerHTML = `<canvas data-field></canvas><canvas data-sky-canvas></canvas><main class="store">${HTML}</main>`;
    history.replaceState(null, '', '/store#store');

    const verified = {
        sourceId: 'builtin:happier-community', kind: 'workflow', itemId: 'starlight', title: 'Starlight', version: '2',
        publisher: { name: 'Release author', verification: 'happier-reviewed' },
    } satisfies RegistryItemSummaryV1;
    const ordinary: RegistryItemSummaryV1 = { ...verified, itemId: 'moonrise', title: 'Moonrise', publisher: { name: 'Another author' } };
    const listingUrl = new URL(communityIndexListingUrlV1(catalogUrl, verified.itemId));
    listingUrl.searchParams.set('creatorProfile', '1');
    listingUrl.searchParams.set('workflowPreview', '1');
    const avatarUrl = 'https://profiles.example.test/release-author.png';
    const expectAvatarFallback = (surface: string) => {
        const byline = document.querySelector(`${surface} .store-byline`);
        const avatar = byline?.querySelector('img');
        expect(avatar?.getAttribute('src')).toBe(avatarUrl);
        avatar?.dispatchEvent(new Event('error'));
        expect(byline?.querySelector('img')).toBeNull();
        expect(byline?.querySelector('[aria-hidden="true"]')?.textContent).toBe('RA');
    };
    const exactVersion = communityIndexVersionUrlV1(catalogUrl, verified.itemId, verified.version);
    const payload = freezeRegistryWorkflowV1({
        version: verified.version,
        definition: { version: 1, inputs: [], defaults: {}, blocks: [{
            id: 'release', kind: 'wait', name: 'Confirm release',
            document: { text: 'Ready to deploy?', references: [], attachments: [] },
        }] },
    });
    expect(payload).not.toBeNull();
    vi.stubGlobal('fetch', async (url: string) => {
        if (url === '/r11/data/store/index.json') {
            return Response.json({ kinds: {}, sources: {}, items: [], total: 0, pageSize: 1, featured: [], jobs: [], discoveryCopy: {} });
        }
        if (url === catalogUrl) {
            return Response.json({ v: 1, kind: 'happier-catalog', items: [{ summary: verified }, { summary: ordinary }] });
        }
        if (url === listingUrl.href) {
            return Response.json({ status: 'live', summary: verified, markdownDescription: '', galleryKeys: [], cover: null,
                creatorAccountId: 'publisher', creatorProfile: { profileUrl: 'https://profiles.example.test/@release_author', avatarUrl }, versions: [{ version: verified.version, changelog: null, createdAt: 1 }] });
        }
        if (url === exactVersion) return Response.json({ summary: verified, payload, fetchedAt: 1 });
        throw new Error(`Unexpected Store request ${url}`);
    });

    await import('./store.js');
    const open = (hash: string) => {
        const oldURL = location.href;
        history.pushState(null, '', hash);
        window.dispatchEvent(new HashChangeEvent('hashchange', { oldURL, newURL: location.href }));
    };
    const row = (slug: string) => document.querySelector(`.row[href="#item-community-${slug}"]`);
    await vi.waitFor(() => expect(row('starlight')?.textContent).toContain('Starlight'));
    expect(row('starlight')?.querySelector('.v')?.textContent).toBe('Verified');
    expect(row('moonrise')?.querySelector('.v')).toBeNull();
    const filter = Array.from(document.querySelectorAll('button')).find(button => button.textContent === 'Verified creators');
    expect(filter).toBeDefined();
    filter!.click();
    expect(filter?.getAttribute('aria-pressed')).toBe('true');
    expect(row('starlight')).not.toBeNull();
    expect(row('moonrise')).toBeNull();

    document.querySelector<HTMLButtonElement>('[data-kinds] [data-kind="workflow"]')!.click();
    await vi.waitFor(() => expect(document.querySelector('[data-more]')).not.toBeNull());
    document.querySelector<HTMLButtonElement>('[data-more]')!.click();
    await vi.waitFor(() => expect(document.querySelector('[data-more]')).toBeNull());
    expect(row('starlight')).not.toBeNull();
    expect(row('moonrise')).toBeNull();
    document.querySelector<HTMLButtonElement>('[data-kinds] [data-kind="all"]')!.click();

    const input = document.querySelector<HTMLInputElement>('#q')!;
    input.value = 'Moonrise';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    expect(document.querySelector('[data-view] .row')).toBeNull();
    filter!.click();
    expect(document.querySelector('[data-view] .row')?.textContent).toContain('Moonrise');
    input.value = '';
    input.dispatchEvent(new Event('input', { bubbles: true }));

    open('#item-community-starlight');
    await vi.waitFor(() => expect(document.querySelector('[data-sheet] .id__meta .v')?.textContent).toBe('Verified'));
    expectAvatarFallback('[data-sheet]');
    const pageLink = document.querySelector<HTMLAnchorElement>('[data-sheet] [data-open-page]');
    expect(pageLink?.hash).toBe('#page-community-starlight');
    open(pageLink!.hash);
    await vi.waitFor(() => expect(document.querySelector('[data-page] .lp__sub .v')?.textContent).toBe('Verified'));
    expectAvatarFallback('[data-page]');
});
