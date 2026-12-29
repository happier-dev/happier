// @vitest-environment jsdom

import { afterEach, expect, it, vi } from 'vitest';
import {
    CommunityIndexListingReadV1Schema,
    communityIndexCatalogUrlV1,
    RegistryAssetPackPayloadV1Schema,
    RegistryItemV1Schema,
    projectRegistryAssetPackListingV1,
    communityIndexListingUrlV1,
    communityIndexVersionUrlV1,
    freezeRegistryWorkflowV1,
} from '@happier-dev/protocol/registries';

import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { ENGLISH_WORK_MAP_LABELS_V1, projectWorkMapV1 } from '@happier-dev/protocol/workflows/workMapProjectionV1';
import { DESIGN_SYSTEM_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { freezePublishedDesignSystemV1 } from '../../../../../packages/plugins/design/src/artifacts/publishedDesignContentV1';

import { HTML } from './html/store';

vi.mock('../engines/alpha-shim.js', async (importOriginal) => ({
    ...await importOriginal<typeof import('../engines/alpha-shim.js')>(),
    ALPHA_MODE: false,
}));

const catalogUrl = communityIndexCatalogUrlV1('https://api.happier.dev');

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
});

it('opens an exact listing while browse is pending and restores Discover with the refreshed filters', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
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
    history.replaceState(null, '', '/store#page-community-starlight');
    const transitions = vi.fn((commit: () => void) => ({
        // The browser installs the new page in a later turn when motion is enabled.
        updateCallbackDone: Promise.resolve().then(commit),
    }));
    Object.defineProperty(document, 'startViewTransition', { configurable: true, value: transitions });
    const navigateTo = (hash: string) => {
        const oldURL = location.href;
        history.pushState(null, '', hash);
        window.dispatchEvent(new HashChangeEvent('hashchange', { oldURL, newURL: location.href }));
    };

    const summary = {
        sourceId: 'builtin:happier-community', kind: 'workflow', itemId: 'starlight',
        title: 'Starlight', version: '2',
    };
    const listingUrl = new URL(communityIndexListingUrlV1(catalogUrl, summary.itemId));
    listingUrl.searchParams.set('creatorProfile', '1');
    listingUrl.searchParams.set('workflowPreview', '1');
    const firstGalleryKey = '1'.repeat(64);
    const coverGalleryKey = '2'.repeat(64);
    const expectedGallery = [firstGalleryKey, coverGalleryKey].map(key =>
        new URL(`${listingUrl.pathname}/assets/${key}`, listingUrl).href);
    const galleryUrls = (surface: Element) => Array.from(
        surface.querySelectorAll<HTMLImageElement>('img[data-listing-media]'), image => image.src);
    const versionUrl = communityIndexVersionUrlV1(catalogUrl, summary.itemId, summary.version);
    const payload = freezeRegistryWorkflowV1({
        version: summary.version,
        definition: {
            version: 1,
            inputs: [],
            defaults: {},
            blocks: [{
                kind: 'group', id: 'g', name: 'Release', body: [{
                    kind: 'group', id: 'g', name: 'Review', body: [{
                        kind: 'wait', id: 'release', name: 'Confirm release',
                        document: { text: 'Ready to deploy?', references: [], attachments: [] },
                    }],
                }],
            }],
        },
    });
    if (!payload) throw new Error('Expected a publishable Workflow with repeated group IDs');
    const workflowPreview = projectWorkMapV1(payload.definition, ENGLISH_WORK_MAP_LABELS_V1)
        .map(({ nodeId, parentNodeId, label }) => ({ nodeId, parentNodeId, label }));
    const catalog = (items: { summary: typeof summary }[]) =>
        Response.json({ v: 1, kind: 'happier-catalog', items });
    const designSummary = { sourceId: summary.sourceId, kind: 'designSystem', itemId: 'color-guide', title: 'Color Guide', version: '1' };
    const designPayload = {
        kind: 'designSystem', state: 'published', version: designSummary.version,
        contentBase64: encodeBase64(freezePublishedDesignSystemV1({
            v: 1, kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1,
            designMarkdown: '## Air\nGive labels room to breathe.',
            tokenModes: [], provenance: [], specimens: [], assets: [],
        }, undefined)),
    };
    const assetPayload = RegistryAssetPackPayloadV1Schema.parse({
        kind: 'asset', version: '1', itemType: 'icon',
        items: [{ id: 'sun', label: 'Morning sun', mediaType: 'image/svg+xml', contentBase64: encodeBase64(
            new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="72" height="72"/>'),
        ) }],
    });
    const assetSummary = { sourceId: summary.sourceId, kind: 'asset', itemId: 'weather-symbols', title: 'Weather Symbols',
        version: assetPayload.version, assetPackMetadata: projectRegistryAssetPackListingV1(assetPayload) };
    let finishRefresh!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => { finishRefresh = resolve; });
    let finishInitialCatalog!: (response: Response) => void;
    const initialCatalog = new Promise<Response>((resolve) => { finishInitialCatalog = resolve; });
    let catalogReads = 0;
    let versionReads = 0;
    let listingState: 'restricted' | 'live' = 'live';
    let failNextListingRead = false;
    let avatarVisible = true;
    const creatorUrl = 'https://profiles.example.test/@creator_profile';
    const avatarUrl = 'https://profiles.example.test/creator.png';
    const creator = (surface: Element) => surface.querySelector(`a[href="${creatorUrl}"]`);
    vi.stubGlobal('fetch', async (url: string) => {
        if (url === '/r11/data/store/index.json') {
            return Response.json({ kinds: {}, sources: {}, items: [], total: 0, featured: [], jobs: [], discoveryCopy: {} });
        }
        if (url === listingUrl.href) {
            if (failNextListingRead) {
                failNextListingRead = false;
                return new Response('', { status: 503 });
            }
            if (listingState === 'restricted') return Response.json({ status: 'restricted', reason: 'Under review' }, { status: 403 });
            return Response.json({
                status: 'live',
                summary: { ...summary, publisher: { name: 'Creator profile' } },
                workflowPreview,
                markdownDescription: 'Release checklist',
                galleryKeys: [firstGalleryKey, 'older-metadata-only-key', coverGalleryKey],
                cover: coverGalleryKey, creatorAccountId: 'creator-account',
                creatorProfile: { profileUrl: creatorUrl, ...(avatarVisible ? { avatarUrl } : {}) },
                versions: [{ version: '2', changelog: null, createdAt: 1 }],
            });
        }
        if (url === versionUrl) return (versionReads += 1) === 1 ? new Response('', { status: 503 })
            : Response.json({ summary, payload, fetchedAt: 1 });
        for (const [summary, payload] of [[designSummary, designPayload], [assetSummary, assetPayload]] as const) {
            const exactListing = new URL(communityIndexListingUrlV1(catalogUrl, summary.itemId));
            exactListing.searchParams.set('creatorProfile', '1');
            exactListing.searchParams.set('workflowPreview', '1');
            if (url === exactListing.href) return Response.json(CommunityIndexListingReadV1Schema.parse({
                status: 'live', summary,
                markdownDescription: '', galleryKeys: [], cover: null, creatorAccountId: null,
                versions: [{ version: summary.version, changelog: null, createdAt: 1 }],
            }));
            if (url === communityIndexVersionUrlV1(catalogUrl, summary.itemId, summary.version)) {
                return Response.json(RegistryItemV1Schema.parse({ summary, payload, fetchedAt: 1 }));
            }
        }
        if (url === catalogUrl) {
            catalogReads += 1;
            return catalogReads === 1 ? initialCatalog : pending;
        }
        throw new Error(`Unexpected Store request ${url}`);
    });

    try {
        await import('./store.js');
        await vi.waitFor(() => expect(document.querySelector('[data-page] h1')?.textContent).toBe('Starlight'));
        expect(document.querySelector('[data-page] [data-store-report]')).not.toBeNull();
        const addButton = document.querySelector<HTMLButtonElement>('[data-page] [data-add-slug]');
        expect(addButton).not.toBeNull();
        failNextListingRead = true;
        addButton!.click();
        expect(failNextListingRead).toBe(false);
        await vi.waitFor(() => expect(addButton!.parentElement?.querySelector('[role="status"]')?.textContent).toContain('Try again'));
        expect(document.querySelector('[data-page] [data-add-slug]')).toBe(addButton);
        addButton!.click();
        const handoff = await vi.waitFor(() => {
            const link = document.querySelector<HTMLAnchorElement>('[data-add][data-open] .add__primary');
            expect(link).not.toBeNull();
            return new URL(link!.href);
        });
        expect(JSON.parse(handoff.searchParams.get('selection')!)).toMatchObject({ itemId: summary.itemId });
        document.querySelector<HTMLButtonElement>('[data-add-close]')!.click();
        const pageStage = document.querySelector('[data-page] [data-stage]');
        await vi.waitFor(() => expect(pageStage?.querySelector('[data-preview-failure] button')).not.toBeNull(), { timeout: 25_000 });
        expect(pageStage?.querySelector('[data-workflow-poster]')?.textContent).toContain('Confirm release');
        pageStage!.querySelector<HTMLButtonElement>('[data-preview-failure] button')!.click();
        expect(pageStage!.querySelector('[data-preview-failure]')).toBeNull();
        // The cold path resolves and transforms the shared viewer on first use in Vitest.
        await vi.waitFor(() => expect(pageStage?.querySelector('[data-workflow-poster]')).toBeNull(), { timeout: 25_000 });
        expect(pageStage?.textContent).toContain('Confirm release');
        expect(pageStage?.closest('[aria-hidden="true"]')).toBeNull();
        expect(transitions).toHaveBeenCalled();
        const pageIndexFacts = () => ({
            source: document.querySelector('[data-page] .lp__meta a[href="' + catalogUrl + '"]')?.textContent,
            previous: document.querySelector('[data-page] a.lp__step--prev')?.getAttribute('href'),
            next: document.querySelector('[data-page] a.lp__step--next')?.getAttribute('href'),
            related: Array.from(document.querySelectorAll('[data-page] .lp__related h3'), title => title.textContent).sort(),
        });
        expect(pageIndexFacts().source).toBeUndefined();
        const neighbor = (itemId: string, title: string) => ({ summary: { ...summary, itemId, title } });
        finishInitialCatalog(catalog([neighbor('aurora', 'Aurora'), { summary }, neighbor('twilight', 'Twilight')]));
        const indexedFacts = { source: 'Happier Community', previous: '#page-community-aurora',
            next: '#page-community-twilight', related: ['Aurora', 'Twilight'] };
        await vi.waitFor(() => expect(pageIndexFacts()).toEqual(indexedFacts));
        expect(document.querySelector('[data-page] [data-stage]')).toBe(pageStage);
        expect(pageStage?.textContent).toContain('Confirm release');

        navigateTo('#store');
        await vi.waitFor(() => expect(document.querySelector('a[href="#item-community-starlight"]')).not.toBeNull());
        const allFilter = document.querySelector('[data-kinds] [data-kind="all"]');
        expect(allFilter?.querySelector('.n')?.textContent).toBe('3');
        navigateTo('#page-community-starlight');
        await vi.waitFor(() => {
            expect(pageIndexFacts()).toEqual(indexedFacts);
            expect(document.querySelector('[data-page] [data-stage]')).not.toBe(pageStage);
        });
        navigateTo('#store');

        listingState = 'restricted';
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
        const sheetStage = sheet.querySelector('[data-sheet-stage]');
        await vi.waitFor(() => expect(sheetStage?.textContent).toContain('Confirm release'));
        expect(sheetStage?.closest('[aria-hidden="true"]')).toBeNull();
        expect(galleryUrls(sheet)).toEqual(expectedGallery);
        expect(creator(sheet)?.querySelector('img')?.getAttribute('src')).toBe(avatarUrl);

        const fullPageLink = sheet.querySelector<HTMLAnchorElement>('[data-open-page]');
        expect(`${fullPageLink?.pathname}${fullPageLink?.hash}`).toBe('/store#page-community-starlight');
        navigateTo(fullPageLink!.hash);
        await vi.waitFor(() => expect(document.querySelector('[data-page] h1')?.textContent).toBe('Starlight'));
        const listingPage = document.querySelector('[data-page]')!;
        expect(galleryUrls(listingPage)).toEqual(expectedGallery);
        expect(creator(listingPage)?.querySelector('img')?.getAttribute('src')).toBe(avatarUrl);

        avatarVisible = false;
        navigateTo('#store');
        navigateTo(fullPageLink!.hash);
        await vi.waitFor(() => {
            const byline = creator(listingPage);
            expect(byline?.querySelector('img')).toBeNull();
            expect(byline?.querySelector('[aria-hidden="true"]')?.textContent).toBe('CP');
        });

        for (const [id, text] of [['color-guide', 'Tokens'], ['weather-symbols', 'Morning sun']] as const) {
            navigateTo(`#item-community-${id}`);
            await vi.waitFor(() => expect(sheet.querySelector('[data-sheet-stage]')?.textContent).toContain(text), { timeout: 10_000 });
            const fullLink = sheet.querySelector<HTMLAnchorElement>('[data-open-page]')!;
            expect(fullLink.hash).toBe(`#page-community-${id}`);
            navigateTo(fullLink.hash);
            await vi.waitFor(() => expect(document.querySelector('[data-page] [data-stage]')?.textContent).toContain(text));
        }
    } finally {
        Reflect.deleteProperty(document, 'startViewTransition');
        finishInitialCatalog(catalog([]));
        finishRefresh(catalog([]));
    }
}, 60_000);
