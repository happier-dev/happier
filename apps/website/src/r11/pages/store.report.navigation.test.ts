// @vitest-environment jsdom

import { afterEach, expect, it, vi } from 'vitest';
import { communityIndexCatalogUrlV1, communityIndexListingUrlV1 } from '@happier-dev/protocol/registries';
import { HTML } from './html/store';

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
});

it('preserves the visitor report while discovery loads and enforces copyright consent', async () => {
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
    const canvas = {
        clearRect() {}, fillRect() {},
        createRadialGradient: () => ({ addColorStop() {} }),
    } as unknown as CanvasRenderingContext2D;
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(canvas);
    document.body.innerHTML = `<canvas data-field></canvas><canvas data-sky-canvas></canvas><main class="store">${HTML}</main>`;
    history.replaceState(null, '', '/store#page-community-starlight');
    const catalogUrl = communityIndexCatalogUrlV1('https://api.happier.dev');
    const summary = { sourceId: 'builtin:happier-community', kind: 'prompt', itemId: 'starlight', title: 'Starlight', version: '2' };
    const listingUrl = communityIndexListingUrlV1(catalogUrl, summary.itemId);
    let finishCatalog!: (response: Response) => void;
    const pending = new Promise<Response>(resolve => { finishCatalog = resolve; });
    let listingReads = 0;
    const reportRequests: Array<{ endpoint: string; credentials?: RequestCredentials; body: unknown }> = [];
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
        if (url === '/r11/data/store/index.json') return Response.json({
            kinds: {}, sources: {}, items: [], total: 0, featured: [], jobs: [], discoveryCopy: {},
        });
        if (url === catalogUrl) return pending;
        if (url === `${listingUrl}?creatorProfile=1&workflowPreview=1`) return (listingReads += 1) === 1 ? new Response('', { status: 503 }) : Response.json({
            status: 'live', summary, markdownDescription: '', galleryKeys: [], cover: null, creatorAccountId: null,
            versions: [{ version: summary.version, changelog: null, createdAt: 1 }],
        });
        if (url === `${listingUrl}/report` || url === `${listingUrl}/dmca`) {
            expect(init?.method).toBe('POST');
            expect(new Headers(init?.headers).get('authorization')).toBeNull();
            reportRequests.push({ endpoint: url, credentials: init?.credentials, body: JSON.parse(String(init?.body)) });
            return Response.json({ id: 'guest-report-receipt' }, { status: 201 });
        }
        throw new Error(`Unexpected Store request ${url}`);
    });
    try {
        await import('./store.js');
        // A Store that is down for a moment keeps the visitor on their link, with a way to try again.
        await vi.waitFor(() => expect(document.querySelector('[data-page] [data-retry-listing]')).not.toBeNull());
        expect(location.hash).toBe('#page-community-starlight');
        document.querySelector<HTMLButtonElement>('[data-page] [data-retry-listing]')!.click();
        await vi.waitFor(() => expect(document.querySelector('[data-page] h1')?.textContent).toBe(summary.title));
        const getForm = () => document.querySelector<HTMLFormElement>('[data-page] [data-store-report]');
        const form = getForm();
        expect(form).not.toBeNull();
        if (!form) throw new Error('Public reporting is unavailable');
        const panel = form.closest('details')!;
        panel.open = true;
        const description = form.querySelector<HTMLTextAreaElement>('textarea[name="details"]')!;
        description.value = 'This listing impersonates our project.';
        description.focus();

        finishCatalog(Response.json({ v: 1, kind: 'happier-catalog',
            items: [{ summary }, { summary: { ...summary, itemId: 'twilight', title: 'Twilight' } }] }));
        await vi.waitFor(() => expect(document.querySelector('[data-page] .lp__step--next')?.getAttribute('href'))
            .toBe('#page-community-twilight'));
        expect(getForm()).toBe(form);
        expect(document.activeElement).toBe(description);
        expect(panel.open).toBe(true);
        const submit = (value: HTMLFormElement) => value.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        submit(form);
        await vi.waitFor(() => expect(form.querySelector('[role="status"]')?.getAttribute('data-sent')).toBe('true'));
        const abusePost = { endpoint: `${listingUrl}/report`, credentials: 'omit',
            body: { kind: 'abuse', details: 'This listing impersonates our project.' } };
        expect(reportRequests).toEqual([abusePost]);

        const from = location.href;
        history.replaceState(null, '', '/store#item-community-starlight');
        window.dispatchEvent(new HashChangeEvent('hashchange', { oldURL: from, newURL: location.href }));
        await vi.waitFor(() => expect(document.querySelector('[data-sheet] [data-store-report]')).not.toBeNull());
        const copyright = document.querySelector<HTMLFormElement>('[data-sheet] [data-store-report]')!;
        copyright.closest('details')!.open = true;
        const reason = copyright.querySelector<HTMLSelectElement>('select[name="kind"]')!;
        reason.value = 'copyright_dmca';
        reason.dispatchEvent(new Event('change', { bubbles: true }));
        const consent = copyright.querySelector<HTMLInputElement>('input[name="consent"]')!;
        const text = copyright.querySelector<HTMLTextAreaElement>('textarea[name="details"]')!;
        text.value = 'This release reproduces my original content.';
        submit(copyright);
        expect(reportRequests).toEqual([abusePost]);
        expect(consent.closest('label')?.hidden).toBe(false);
        consent.checked = true;
        submit(copyright);
        await vi.waitFor(() => expect(copyright.querySelector('[role="status"]')?.getAttribute('data-sent')).toBe('true'));
        expect(reportRequests).toEqual([abusePost, { endpoint: `${listingUrl}/dmca`, credentials: 'omit',
            body: { details: 'This release reproduces my original content.' } }]);
    } finally {
        finishCatalog(Response.json({ v: 1, kind: 'happier-catalog', items: [] }));
    }
});
