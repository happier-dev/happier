// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { HAPPIER_COMMUNITY_SOURCE_ID, communityIndexListingUrlV1, communityIndexVersionUrlV1 } from '@happier-dev/protocol/registries';
import { HTML } from './html/store';

vi.mock('../engines/alpha-shim.js', async (importOriginal) => ({
    ...await importOriginal<typeof import('../engines/alpha-shim.js')>(),
    ALPHA_MODE: false,
}));

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
});

it('shows adoption counts on Community cards and exact details, and ranks the whole kind by Uses', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} });
    vi.stubGlobal('requestIdleCallback', () => 1);
    vi.stubGlobal('cancelIdleCallback', () => {});
    vi.stubGlobal('scrollTo', () => {});
    const canvas = {
        clearRect() {}, fillRect() {}, createRadialGradient: () => ({ addColorStop() {} }),
    } as unknown as CanvasRenderingContext2D;
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(canvas);
    document.body.innerHTML = `<canvas data-field></canvas><canvas data-sky-canvas></canvas><main class="store">${HTML}</main>`;
    vi.stubGlobal('scrollY', 0);
    history.replaceState(null, '', '/store');
    const catalogUrl = import.meta.env.HAPPIER_COMMUNITY_CATALOG_URL;
    const listed = (itemId: string, title: string, name: string, uses: number, likes: number) => ({
        summary: { sourceId: HAPPIER_COMMUNITY_SOURCE_ID, kind: 'role', itemId, title, version: '2',
            publisher: { name, accountId: 'publisher' }, adoption: { uses, likes, followers: 0 } },
    });
    const first = listed('quick-review', 'Quick Review', 'Ana', 1, 0);
    const second = listed('long-review', 'Long Review', 'Yuki', 5, 2);
    const detailUrl = new URL(communityIndexListingUrlV1(catalogUrl, second.summary.itemId));
    detailUrl.searchParams.set('creatorProfile', '1');
    detailUrl.searchParams.set('workflowPreview', '1');
    const exactRoleText = 'Check long-running jobs before merging.';
    const versionUrl = communityIndexVersionUrlV1(catalogUrl, second.summary.itemId, second.summary.version);
    vi.stubGlobal('fetch', async (url: string) => {
        if (url === '/r11/data/store/index.json') {
            return Response.json({ kinds: {}, sources: {}, items: [], total: 0, pageSize: 1, featured: [], jobs: [], discoveryCopy: {} });
        }
        if (url === catalogUrl) return Response.json({ v: 1, kind: 'happier-catalog', items: [first, second] });
        if (url === detailUrl.href) {
            return Response.json({
                status: 'live', summary: { ...second.summary, adoption: { uses: 6, likes: 3, followers: 0 } },
                markdownDescription: '', galleryKeys: [], cover: null, creatorAccountId: null,
                versions: [{ version: '2', changelog: null, createdAt: 1 }],
            });
        }
        if (url === versionUrl) return Response.json({ fetchedAt: 1, summary: second.summary,
            payload: { kind: 'role', version: '2', artifactKind: 'role.v1',
                header: { kind: 'role.v1', title: 'Long Review' }, body: JSON.stringify({ instructions: exactRoleText }) } });
        throw new Error(`Unexpected Store request ${url}`);
    });

    await import('./store.js');
    const browse = () => document.querySelectorAll<HTMLAnchorElement>('.row');
    await vi.waitFor(() => {
        expect(browse()[0]?.textContent).toContain('Ana');
        expect(browse()[0]?.textContent).toContain('1 use');
        expect(browse()[0]?.textContent).toContain('0 likes');
    });
    document.querySelector<HTMLButtonElement>('[data-kinds] [data-kind="role"]')!.click();
    await vi.waitFor(() => expect(browse()[0]?.textContent).toContain('Quick Review'));
    const mostUsed = Array.from(document.querySelectorAll('button')).find(button => button.textContent?.includes('Most used'));
    expect(mostUsed).toBeDefined();
    mostUsed!.click();
    await vi.waitFor(() => {
        expect(browse()[0]?.textContent).toContain('Long Review');
        expect(browse()[0]?.textContent).toContain('5 uses');
    });
    document.querySelector<HTMLButtonElement>('[data-more]')!.click();
    await vi.waitFor(() => expect(browse()[1]?.textContent).toContain('Quick Review'));
    const oldURL = location.href;
    history.pushState(null, '', browse()[0].hash);
    window.dispatchEvent(new HashChangeEvent('hashchange', { oldURL, newURL: location.href }));
    await vi.waitFor(() => {
        const detail = document.querySelector('[data-sheet]');
        expect(detail?.textContent).toContain('Yuki');
        const facts = Object.fromEntries(Array.from(detail?.querySelectorAll('.lp__meta .fact') ?? [], fact => [
            fact.querySelector('dt')?.textContent,
            fact.querySelector('dd')?.textContent,
        ]));
        expect(facts).toMatchObject({ Uses: '6', Likes: '3', Followers: '0' });
        expect(detail?.querySelector('.store-public-content > summary')?.textContent).toBe('What is public');
    });
    const disclosure = Array.from(document.querySelectorAll('details')).find(element =>
        element.querySelector('summary')?.textContent === 'What is public');
    disclosure!.querySelector('summary')!.click();
    expect(disclosure?.open).toBe(true);
    expect(disclosure?.querySelector('pre')?.textContent).toContain(exactRoleText);

    const assertHandoff = async (surface: string, label: string, heading: string) => {
        const button = Array.from(document.querySelectorAll<HTMLButtonElement>(surface + ' button'))
            .find(candidate => candidate.textContent?.trim() === label);
        expect(button).toBeDefined();
        button!.click();
        await vi.waitFor(() => expect(document.querySelector('[data-add-card] h2')?.textContent).toBe(heading));
        const link = document.querySelector<HTMLAnchorElement>('[data-add-card] .add__primary');
        expect(JSON.parse(new URL(link!.href).searchParams.get('selection')!)).toMatchObject({
            kind: 'role',
            itemId: 'long-review',
            sourceId: HAPPIER_COMMUNITY_SOURCE_ID,
        });
        document.querySelector<HTMLButtonElement>('[data-add-card] [data-add-close]')!.click();
    };
    await assertHandoff('[data-sheet]', 'Like', 'Like Long Review in Happier');
    const pageLink = document.querySelector<HTMLAnchorElement>('[data-sheet] [data-open-page]')!;
    const previousUrl = location.href;
    history.pushState(null, '', pageLink.hash);
    window.dispatchEvent(new HashChangeEvent('hashchange', { oldURL: previousUrl, newURL: location.href }));
    await vi.waitFor(() => expect(document.querySelector('[data-page] .lp__sub')?.textContent).toContain('Yuki'));
    await assertHandoff('[data-page]', 'Follow creator', 'Follow the creator in Happier');
});
