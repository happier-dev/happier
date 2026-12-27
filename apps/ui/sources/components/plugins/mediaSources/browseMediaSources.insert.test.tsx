// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { ASSET_PACK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { COMMUNITY_INDEX_CATALOG_HTTP_PATH_V1, HAPPIER_COMMUNITY_SOURCE_ID } from '@happier-dev/protocol/registries';
import {
    PLUGIN_UI_BROWSE_MEDIA_RESULT_SCHEMAS_V1,
    type PluginUiBrowseMediaRequestV1,
    type PluginUiBrowseMediaResultV1,
} from '@happier-dev/protocol/plugins/contributions/media-source';

import { createArtifactInventoryDemandHarness, initializeArtifactInventoryDemandHarness } from '@/dev/testkit/harness/artifactInventoryDemandHarness';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createPromptLibraryCatalogBoundary } from '@/dev/testkit/harness/promptLibraryCatalogBoundary';
import { createPricingWork } from '../../../../../../packages/plugins/design/src/testkit/pricingWork';
import type { DesignInsertSources } from '../../../../../../packages/plugins/design/src/ui/editor/DesignInsertPanel';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

await initializeArtifactInventoryDemandHarness();
const { DesignInsertPanel } = await import('../../../../../../packages/plugins/design/src/ui/editor/DesignInsertPanel');
const { createPluginSurfaceHostApi } = await import('@/components/plugins/surfaces/createPluginSurfaceHostApi');
const { createHostedExpressionHandlers } = await import('@/components/plugins/surfaces/hostedExpressionHandlers');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { getStorage } = await import('@/sync/domains/state/storageStore');

it('pages installed stickers on demand and keeps the search when switching to Store to insert a sticker', async () => {
    const catalog = createPromptLibraryCatalogBoundary();
    const summary = { sourceId: HAPPIER_COMMUNITY_SOURCE_ID, itemId: 'moods', kind: 'asset', title: 'Moods', version: '1',
        assetPackMetadata: { itemType: 'sticker', itemCount: 2 } };
    const fixture = await createArtifactInventoryDemandHarness({ handleRequest: async (url, init) => {
        if (url.pathname === COMMUNITY_INDEX_CATALOG_HTTP_PATH_V1) {
            return Response.json({ v: 1, kind: 'happier-catalog', items: [{ summary }] });
        }
        if (url.pathname.endsWith('/listings/moods/versions/1')) {
            return Response.json({ summary, fetchedAt: 1, payload: { kind: 'asset', version: '1', itemType: 'sticker',
                rights: { label: 'CC BY' }, credit: { text: 'Ada' },
                items: ['Happy face', 'Heart'].map((label, index) => ({ id: String(index), label, mediaType: 'image/png', contentBase64: 'Z2lm' })) } });
        }
        return catalog.handle(url.pathname, init);
    } });
    const pack = (id: string, title: string, itemType: 'sticker' | 'emoji', prefix: string, count: number, updatedAt: number) =>
        createPlainArtifactHttpFixture({
            id, isDecrypted: true, title, rawHeader: { kind: ASSET_PACK_ARTIFACT_KIND_V1, title },
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt,
            body: JSON.stringify({ kind: 'asset', version: '2', itemType, items: Array.from({ length: count }, (_, index) => ({
                id: `${prefix}-${index}`, label: `${prefix} ${index}`, mediaType: 'image/png', contentBase64: 'Z2lm',
            })) }),
        }, fixture.accountId);
    // The real HTTP inventory is newest first. Only the first pack is needed for its 48-item page.
    const ships = pack('11111111-1111-4111-8111-000000030001', 'Ships', 'sticker', 'ship', 60, 3);
    const faces = pack('11111111-1111-4111-8111-000000030002', 'Faces', 'sticker', 'face', 1, 2);
    const emoji = pack('11111111-1111-4111-8111-000000030003', 'Unrelated emoji', 'emoji', 'emoji', 1, 1);
    fixture.inventory.push(ships, faces, emoji);
    const packIds = [ships.id, faces.id, emoji.id];
    const demandedPacks = () => fixture.bodyReads.flat().filter(id => packIds.includes(id));
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    try {
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        if (!accountLifetime) throw new Error('Expected the Studio Account lifetime');
        const surface = { pluginId: 'happier.design', contributionId: 'design-studio', surfaceId: 'studio',
            placement: 'appSurface' as const, platform: 'web' as const, channel: 'internal' as const, resourceScope: [], diagnostics: [] };
        const { handlers } = createHostedExpressionHandlers({ accountLifetime, isCurrent: () => true,
            readMediaContext: () => ({ accountLifetime, readProjection: () => null }) });
        const api = createPluginSurfaceHostApi({ surfaceContext: surface, handlers, accountLifetime });
        let bodylessAtSourceListing: unknown;
        let firstPageDemands: string[] | undefined;
        let firstPageCollections: unknown;
        // The real mounted page's transport adapter; the host, catalog, parser and hydration remain real.
        const browse: NonNullable<DesignInsertSources['browse']> = async <TRequest extends PluginUiBrowseMediaRequestV1>(
            payload: TRequest, options?: { signal?: AbortSignal },
        ) => {
            const result = PLUGIN_UI_BROWSE_MEDIA_RESULT_SCHEMAS_V1[payload.op].parse(await api.handleRequest(
                { version: 1, method: 'browseMedia', requestId: JSON.stringify(payload), surface, payload },
                { activeHostedWebUi: true, signal: options?.signal }));
            if (payload.op === 'sources') {
                bodylessAtSourceListing = packIds.map(id => {
                    const row = getStorage().getState().artifacts[id];
                    return { id, isDecrypted: row?.isDecrypted, body: row?.body };
                });
            }
            if (payload.op === 'search' && result.kind === 'results' && firstPageDemands === undefined) {
                firstPageDemands = demandedPacks();
                firstPageCollections = result.collections;
                console.info('RL3_FIRST_PAGE_BODY_IDS', JSON.stringify(firstPageDemands));
            }
            // The boundary schema is selected by this request's operation.
            return result as PluginUiBrowseMediaResultV1<TRequest['op']>;
        };
        const placed: unknown[] = [];
        await act(async () => root.render(<DesignInsertPanel placement="dock" category="stickers" onCategory={() => {}}
            sources={{ browse }} commands={{ shape() {}, media: async item => { placed.push(item); return true; } }} work={createPricingWork()} onClose={() => {}} />));
        const labels = () => [...host.querySelectorAll<HTMLButtonElement>('.dci-tile')].map(button => button.getAttribute('aria-label'));
        const button = (label: string) => {
            const found = [...host.querySelectorAll<HTMLButtonElement>('button')].find(row => row.textContent === label);
            if (!found) throw new Error(`Expected mounted Insert button: ${label}`);
            return found;
        };
        await vi.waitFor(async () => {
            await act(async () => {});
            expect(labels()).toEqual(Array.from({ length: 48 }, (_, index) => `ship ${index}`));
        }, { timeout: 30_000 });
        expect(bodylessAtSourceListing).toEqual(packIds.map(id => ({ id, isDecrypted: true, body: undefined })));
        expect(firstPageDemands).toEqual([ships.id]);
        expect(firstPageCollections).toEqual([
            { id: ships.id, title: 'Ships', itemCount: 60, own: true },
            { id: faces.id, title: 'Faces', own: true },
            { id: emoji.id, title: 'Unrelated emoji', own: true },
        ]);
        // Header-only choices remain reachable without acquiring their members. Once selected and read,
        // a pack of another kind keeps its selected heading and the normal empty state.
        await act(async () => button('Unrelated emoji').click());
        await vi.waitFor(async () => {
            await act(async () => {});
            expect(labels()).toEqual([]);
            expect(button('Unrelated emoji').getAttribute('aria-checked')).toBe('true');
            expect(host.textContent).toContain('No stickers here yet');
        }, { timeout: 30_000 });
        expect(demandedPacks()).toEqual([ships.id, emoji.id]);
        await act(async () => button('All').click());
        await vi.waitFor(async () => {
            await act(async () => {});
            expect(labels()).toHaveLength(48);
            expect([...host.querySelectorAll('button')].some(row => row.textContent === 'Unrelated emoji')).toBe(false);
        }, { timeout: 30_000 });

        await act(async () => button('Show more').click());
        await vi.waitFor(async () => {
            await act(async () => {});
            expect(labels()).toEqual([...Array.from({ length: 60 }, (_, index) => `ship ${index}`), 'face 0']);
        }, { timeout: 30_000 });
        expect(host.textContent).not.toContain('Show more');
        expect(demandedPacks()).toEqual([ships.id, emoji.id, faces.id]);
        await act(async () => button('Faces').click());
        await vi.waitFor(async () => {
            await act(async () => {});
            expect(labels()).toEqual(['face 0']);
        }, { timeout: 30_000 });
        await act(async () => button('All').click());
        await vi.waitFor(async () => {
            await act(async () => {});
            expect(labels()).toHaveLength(48);
        }, { timeout: 30_000 });
        const search = host.querySelector<HTMLInputElement>('input[type="search"]');
        if (!search) throw new Error('Expected the mounted Insert search field');
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'face');
            search.dispatchEvent(new Event('input', { bubbles: true }));
        });
        await vi.waitFor(async () => {
            await act(async () => {});
            expect(labels()).toEqual(['face 0']);
        }, { timeout: 30_000 });
        expect(demandedPacks()).toEqual([ships.id, emoji.id, faces.id]);
        await act(async () => button('Store').click());
        await vi.waitFor(async () => {
            await act(async () => {});
            expect(labels()).toEqual([expect.stringMatching(/Happy face.*Ada/)]);
        }, { timeout: 30_000 });
        await act(async () => host.querySelector<HTMLButtonElement>('.dci-tile')!.click());
        await vi.waitFor(() => expect(placed).toMatchObject([{ label: 'Happy face', credit: { text: 'Ada' }, rights: { label: 'CC BY' } }]));
    } finally {
        await act(async () => root.unmount());
        host.remove();
        vi.unstubAllGlobals();
        await fixture.dispose();
    }
}, 120_000);
