import { expect, it, vi } from 'vitest';
import { ASSET_PACK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { UNSPLASH_MEDIA_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import {
    KLIPY_MEDIA_SOURCE_PATHS_V1,
    PLUGIN_UI_BROWSE_MEDIA_RESULT_SCHEMAS_V1,
    UNSPLASH_MEDIA_SOURCE_ID_V1,
    UNSPLASH_MEDIA_SOURCE_PATHS_V1,
    UnsplashPhotoAcquireResponseV1Schema,
    type PluginUiBrowseMediaRequestV1,
} from '@happier-dev/protocol/plugins/contributions/media-source';
import { createGifMediaSourceFixture } from '@/dev/testkit/fixtures/gifMediaSourceFixture';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createArtifactInventoryDemandHarness, initializeArtifactInventoryDemandHarness } from '@/dev/testkit/harness/artifactInventoryDemandHarness';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createPromptLibraryCatalogBoundary } from '@/dev/testkit/harness/promptLibraryCatalogBoundary';
import { COMMUNITY_INDEX_CATALOG_HTTP_PATH_V1, HAPPIER_COMMUNITY_SOURCE_ID } from '@happier-dev/protocol/registries';
import { packAssetKey } from '@/components/store/catalog/resolveAssetPackPickerData';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { PluginMediaSourceHostContext } from './resolvePluginMediaSources';
import { resolveLinkedGif } from './resolvePluginMediaSources';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

await initializeArtifactInventoryDemandHarness();
const { createPluginSurfaceHostApi } = await import('@/components/plugins/surfaces/createPluginSurfaceHostApi');
const { createHostedExpressionHandlers } = await import('@/components/plugins/surfaces/hostedExpressionHandlers');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { deleteServerFeaturesSnapshot, getServerFeaturesSnapshot, primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');

const surface = { pluginId: 'happier.design', contributionId: 'design-studio', surfaceId: 'studio',
    placement: 'appSurface' as const, platform: 'web' as const, channel: 'internal' as const, resourceScope: [], diagnostics: [] };

/** The mounted page's only entry: one host request, parsed the way its client parses it. */
function mountPage(accountLifetime: ServerAccountScopeLifetime, media: PluginMediaSourceHostContext) {
    const { handlers } = createHostedExpressionHandlers({ accountLifetime, isCurrent: () => true, readMediaContext: () => media });
    const api = createPluginSurfaceHostApi({ surfaceContext: surface, handlers, accountLifetime });
    return async (payload: PluginUiBrowseMediaRequestV1) => PLUGIN_UI_BROWSE_MEDIA_RESULT_SCHEMAS_V1[payload.op].parse(await api.handleRequest(
        { version: 1, method: 'browseMedia', requestId: JSON.stringify(payload), surface, payload }, { activeHostedWebUi: true }));
}

it('lists, searches and acquires installed packs and Home photos for the mounted page', async () => {
    const photo = UnsplashPhotoAcquireResponseV1Schema.parse({ photoId: 'blue-print', imageUrl: 'https://images.unsplash.com/photo-blue?ixid=exact',
        credit: { text: 'Robin Example', url: 'https://unsplash.com/@robin?utm_source=happier&utm_medium=referral',
            providerUrl: 'https://unsplash.com/?utm_source=happier&utm_medium=referral' },
        mimeType: 'image/gif', bytesBase64: 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7' });
    const previewUrl = 'https://images.unsplash.com/photo-blue?ixid=preview';
    const queries: (string | null)[] = [];
    const fixture = await createArtifactInventoryDemandHarness({ handleRequest: async url => {
        if (url.pathname === UNSPLASH_MEDIA_SOURCE_PATHS_V1.search) {
            queries.push(url.searchParams.get('query'));
            return Response.json({ items: [{ photoId: photo.photoId, label: 'A blue print', previewUrl, credit: photo.credit }] });
        }
        return url.pathname === UNSPLASH_MEDIA_SOURCE_PATHS_V1.acquire ? Response.json(photo) : null;
    } });
    const pack = (id: string, title: string, body: object, header: object = {}) => createPlainArtifactHttpFixture({
        id, isDecrypted: true, title, rawHeader: { kind: ASSET_PACK_ARTIFACT_KIND_V1, title, ...header },
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
        body: JSON.stringify({ kind: 'asset', version: '2', ...body }),
    }, fixture.accountId);
    const members = (prefix: string, count: number) => Array.from({ length: count }, (_, index) => ({
        id: `${prefix}-${index}`, label: `${prefix} ${index}`, mediaType: 'image/png', contentBase64: 'Z2lm' }));
    const ships = pack('11111111-1111-4111-8111-000000010001', 'Ships', { itemType: 'sticker', items: members('ship', 60),
        rights: { label: 'CC BY 4.0', termsUrl: 'https://creativecommons.org/licenses/by/4.0/' }, credit: { text: 'Ada Example' } }, { storeCopy: { lineage: {
        source: { sourceId: 'community', itemId: 'ships', version: '2' }, baseContentHash: 'a'.repeat(64) } } });
    const faces = pack('11111111-1111-4111-8111-000000010002', 'Faces', { itemType: 'sticker', items: members('face', 1) });
    const sharedPack = { ...pack('11111111-1111-4111-8111-000000010003', 'Shared faces', {
        itemType: 'sticker', items: members('shared face', 1),
    }), ownerAccountId: 'another-account', access: 'view' as const };
    fixture.inventory.push(ships, faces, sharedPack);
    let serverId: string | undefined;
    try {
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        if (!accountLifetime) throw new Error('Expected the Studio Account lifetime');
        ({ serverId } = accountLifetime.scope);
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features: FeaturesResponseSchema.parse({ features: {
            happierCloud: { builtInContentServices: { enabled: true } } } }) } });
        const browse = mountPage(accountLifetime, { accountLifetime, readProjection: () => null });
        const packBodies = () => fixture.bodyReads.flat().filter(id => id === ships.id || id === faces.id);
        const unsplash = { sourceId: UNSPLASH_MEDIA_SOURCE_ID_V1, kind: 'photo' as const };
        expect(await browse({ op: 'search', ...unsplash, query: 'print' })).toEqual({ kind: 'results', items: [{ itemRef: photo.photoId,
            label: 'A blue print', previewUrl, credit: { text: photo.credit.text, url: photo.credit.url } }] });
        expect(packBodies()).toEqual([]);

        const listed = await browse({ op: 'sources', kinds: ['photo', 'sticker'] });
        expect(listed).toMatchObject({ sources: expect.arrayContaining([
            expect.objectContaining({ sourceId: UNSPLASH_MEDIA_SOURCE_ID_V1, kind: 'photo', name: 'Unsplash', delivery: 'linked' }),
            expect.objectContaining({ kind: 'sticker', delivery: 'copied', offline: true }),
            expect.objectContaining({ sourceId: 'happier.store', kind: 'sticker' }),
        ]) });
        expect(packBodies()).toEqual([]);
        if (listed.kind !== 'sources') throw new Error('Expected the source list');
        const packs = { sourceId: listed.sources.find(source => source.kind === 'sticker')!.sourceId, kind: 'sticker' as const };

        const first = await browse({ op: 'search', ...packs, query: 'ship', collection: ships.id });
        if (first.kind !== 'results') throw new Error('Expected installed stickers');
        expect(packBodies()).toEqual([ships.id]);
        expect(first.items[0]).toMatchObject({ label: 'ship 0', collection: ships.id, previewUrl: 'data:image/png;base64,Z2lm', credit: { text: 'Ada Example' } });
        expect(first.collections?.find(entry => entry.id === sharedPack.id)).toEqual({ id: sharedPack.id, title: 'Shared faces' });
        const rest = await browse({ op: 'search', ...packs, query: 'ship', collection: ships.id, cursor: first.nextCursor });
        if (rest.kind !== 'results') throw new Error('Expected the next sticker page');
        expect(new Set([...first.items, ...rest.items].map(item => item.label)).size).toBe(60);
        expect(rest.nextCursor).toBeUndefined();
        expect(packBodies()).toEqual([ships.id]);
        const faceKey = packAssetKey({ packId: faces.id, assetId: 'face-0', version: '2' });
        expect(await browse({ op: 'acquire', ...packs, itemRef: faceKey })).toMatchObject({ kind: 'bytes', mediaType: 'image/png' });
        expect(packBodies()).toEqual([ships.id, faces.id]);
        expect(await browse({ op: 'search', ...packs, query: '', collection: faces.id })).toMatchObject({ items: [{ label: 'face 0' }] });
        expect(packBodies()).toEqual([ships.id, faces.id]);
        const all = await browse({ op: 'search', ...packs, query: '' });
        if (all.kind !== 'results') throw new Error('Expected the pack collection list');
        expect([...all.collections ?? []].sort((a, b) => a.id.localeCompare(b.id))).toMatchObject([
            { id: ships.id, title: 'Ships', itemCount: 60, rights: { label: 'CC BY 4.0' } },
            { id: faces.id, title: 'Faces', own: true }, { id: sharedPack.id, title: 'Shared faces', itemCount: 1 } ]);
        expect(all.collections?.find(entry => entry.id === sharedPack.id)).not.toHaveProperty('own');
        expect(all.collections?.find(entry => entry.id === ships.id)).not.toHaveProperty('own');
        expect(await browse({ op: 'acquire', ...packs, itemRef: first.items[0]!.itemRef })).toEqual({ kind: 'bytes', mediaType: 'image/png',
            contentBase64: 'Z2lm', rights: { label: 'CC BY 4.0', termsUrl: 'https://creativecommons.org/licenses/by/4.0/' }, credit: { text: 'Ada Example' } });

        expect(await browse({ op: 'acquire', ...unsplash, itemRef: photo.photoId })).toEqual({ kind: 'linked_image', image: photo });
        expect(queries).toEqual(['print']);
        expect(packBodies()).toEqual([ships.id, faces.id]);
    } finally {
        if (serverId) deleteServerFeaturesSnapshot({ serverId });
        await fixture.dispose();
    }
}, 120_000);

it('browses Store art before installing anything and places one credited member from its exact pack version', async () => {
    const catalog = createPromptLibraryCatalogBoundary();
    const pack = (itemId: string, itemType: 'illustration' | 'sticker', label: string) => ({
        fetchedAt: 1,
        summary: { sourceId: HAPPIER_COMMUNITY_SOURCE_ID, itemId, kind: 'asset', title: itemId, version: '2',
            assetPackMetadata: { itemType, itemCount: 1 } },
        payload: { kind: 'asset', version: '2', itemType, rights: { label: 'CC BY' }, credit: { text: 'Ada' },
            items: [{ id: 'one', label, mediaType: 'image/png', contentBase64: 'Z2lm' }] },
    });
    const packs = [pack('flora', 'illustration', 'Red tulip'), pack('faces', 'sticker', 'Happy')];
    const reads: string[] = [];
    let unavailable = true;
    const fixture = await createArtifactInventoryDemandHarness({ handleRequest: async (url, init) => {
        if (url.pathname === COMMUNITY_INDEX_CATALOG_HTTP_PATH_V1) {
            if (unavailable) return new Response(null, { status: 502 });
            return Response.json({ v: 1, kind: 'happier-catalog', items: packs.map(({ summary }) => ({ summary })) });
        }
        if (url.pathname.includes('/listings/')) {
            reads.push(url.pathname);
            return Response.json(packs.find(row => url.pathname.endsWith('/' + row.summary.itemId + '/versions/2')));
        }
        return catalog.handle(url.pathname, init);
    } });
    try {
        const accountLifetime = captureActiveServerAccountScopeLifetime()!;
        const browse = mountPage(accountLifetime, { accountLifetime, readProjection: () => null });
        const listed = await browse({ op: 'sources', kinds: ['illustration', 'sticker'] });
        expect(listed).toMatchObject({ sources: expect.arrayContaining(['illustration', 'sticker'].map(kind =>
            expect.objectContaining({ sourceId: 'happier.store', kind, delivery: 'copied' }))) });
        expect(reads).toEqual([]);
        const art = { sourceId: 'happier.store', kind: 'illustration' as const };
        const { t } = await import('@/text');
        expect(await browse({ op: 'search', ...art, query: 'tulip' })).toMatchObject({
            kind: 'refused', code: 'unreachable', message: expect.stringContaining(t('settingsPlugins.surfaces.storeTitle')),
        });
        expect(await browse({ op: 'search', ...art, query: 'Humaaans' })).toMatchObject({
            kind: 'results', collections: expect.arrayContaining([expect.objectContaining({ title: 'Humaaans' })]),
        });
        unavailable = false;
        const page = await browse({ op: 'search', ...art, query: 'tulip' });
        expect(page).toMatchObject({ kind: 'results', items: [{ label: 'Red tulip', previewUrl: 'data:image/png;base64,Z2lm' }],
            collections: expect.arrayContaining([expect.objectContaining({ title: 'flora', rights: { label: 'CC BY' } })]) });
        if (page.kind !== 'results') throw new Error('Expected Store art');
        expect(reads).toEqual(['/v1/community-index/listings/flora/versions/2']);
        const itemRef = page.items[0]!.itemRef;
        expect(await browse({ op: 'acquire', ...art, itemRef })).toMatchObject({ kind: 'bytes', credit: { text: 'Ada' },
            rights: { label: 'CC BY' }, contentBase64: 'Z2lm' });
        expect(await browse({ op: 'acquire', ...art, kind: 'sticker', itemRef })).toMatchObject({ kind: 'refused' });
        expect(await browse({ op: 'search', ...art, kind: 'sticker', query: '' })).toMatchObject({
            kind: 'results', items: [{ label: 'Happy' }] });
        expect(fixture.inventory.some(row => row.kindHint === ASSET_PACK_ARTIFACT_KIND_V1)).toBe(false);
    } finally { await fixture.dispose(); }
}, 120_000);

it('honors the Account Action policy before the mounted page searches Home photos', async () => {
    const actionsSettingsV1 = ActionsSettingsV1Schema.parse({ v: 1, actions: {
        [UNSPLASH_MEDIA_ACTION_IDS_V1.search]: { enabled: false },
    } });
    let providerReads = 0;
    const fixture = await createArtifactInventoryDemandHarness({ handleRequest: async url => {
        if (url.pathname === '/v2/account/settings') {
            return Response.json({ content: { t: 'plain', v: { actionsSettingsV1 } }, version: 1 });
        }
        if (url.pathname === UNSPLASH_MEDIA_SOURCE_PATHS_V1.search) {
            providerReads += 1;
            return Response.json({ items: [] });
        }
        return null;
    } });
    let serverId: string | undefined;
    try {
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        if (!accountLifetime) throw new Error('Expected the Studio Account lifetime');
        ({ serverId } = accountLifetime.scope);
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features: FeaturesResponseSchema.parse({ features: {
            happierCloud: { builtInContentServices: { enabled: true } },
        } }) } });
        const browse = mountPage(accountLifetime, { accountLifetime, readProjection: () => null });
        expect(await browse({ op: 'search', sourceId: UNSPLASH_MEDIA_SOURCE_ID_V1, kind: 'photo', query: 'forest' }))
            .toMatchObject({ kind: 'refused', code: 'action_disabled' });
        expect(providerReads).toBe(0);
    } finally {
        if (serverId) deleteServerFeaturesSnapshot({ serverId });
        await fixture.dispose();
    }
}, 120_000);

it('explains missing Unsplash setup on search and placement without mislabeling a provider outage', async () => {
    const { t } = await import('@/text');
    let outage = false;
    const fixture = await createArtifactInventoryDemandHarness({ handleRequest: async url => {
        if (url.pathname === UNSPLASH_MEDIA_SOURCE_PATHS_V1.search || url.pathname === UNSPLASH_MEDIA_SOURCE_PATHS_V1.acquire) {
            if (outage) return Response.json({ error: 'unsplash_provider_unavailable' }, { status: 502 });
            return Response.json({ error: 'unsplash_unavailable' }, { status: 404 });
        }
        return null;
    } });
    let serverId: string | undefined;
    try {
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        if (!accountLifetime) throw new Error('Expected the Studio Account lifetime');
        ({ serverId } = accountLifetime.scope);
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features: FeaturesResponseSchema.parse({ features: {
            happierCloud: { builtInContentServices: { enabled: true } },
        } }) } });
        const browse = mountPage(accountLifetime, { accountLifetime, readProjection: () => null });
        const source = { sourceId: UNSPLASH_MEDIA_SOURCE_ID_V1, kind: 'photo' as const };
        const unavailable = { kind: 'refused', code: 'unsplash_unavailable', message: t('errors.unsplashNotConfigured') };
        expect(await browse({ op: 'search', ...source, query: 'mountain' })).toEqual(unavailable);
        expect(await browse({ op: 'acquire', ...source, itemRef: 'mountain' })).toEqual(unavailable);
        outage = true;
        const failed = await browse({ op: 'search', ...source, query: 'forest' });
        expect(failed).toMatchObject({ kind: 'refused', code: 'unsplash_provider_unavailable' });
        expect(failed).not.toHaveProperty('message', unavailable.message);
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features: FeaturesResponseSchema.parse({ features: {
            happierCloud: { builtInContentServices: { enabled: false } },
        } }) } });
        expect(await browse({ op: 'sources', kinds: ['photo'] })).toEqual({ kind: 'sources', sources: [] });
    } finally {
        if (serverId) deleteServerFeaturesSnapshot({ serverId });
        await fixture.dispose();
    }
}, 120_000);

it('browses the approved Iconify sets and keeps starter art available with the Home service off', async () => {
    const calls: URL[] = [];
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M0 0L24 24"/></svg>';
    const fixture = await createArtifactInventoryDemandHarness();
    const fetchBrowser = globalThis.fetch;
    const iconifyBoundary = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = new URL(String(input));
        if (url.origin !== 'https://icons.example.test') return fetchBrowser(input, init);
        calls.push(url);
        if (url.pathname === '/search') {
            if (url.searchParams.get('query') === 'letter') {
                const start = Number(url.searchParams.get('start'));
                const limit = Math.min(128, Number(url.searchParams.get('limit')));
                if (start >= limit) return new Response('Bad request', { status: 400 });
                return Response.json({ start, limit, total: limit,
                    icons: Array.from({ length: limit - start }, (_, index) => `lucide:letter-${index + start}`) });
            }
            return Response.json({ icons: ['lucide:arrow-left', 'unknown:arrow-left'] });
        }
        if (url.pathname === '/collection') return Response.json({ prefix: 'lucide', total: 70,
            uncategorized: Array.from({ length: 70 }, (_, index) => `shape-${index}`) });
        if (url.pathname === '/lucide.json') return Response.json({ prefix: 'lucide', width: 24, height: 24,
            icons: { 'arrow-left': { body: '<path d="M0 0L24 24"/>' } } });
        if (url.pathname === '/lucide/arrow-left.svg') return new Response(svg);
        return new Response(null, { status: 404 });
    });
    let serverId: string | undefined;
    try {
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        if (!accountLifetime) throw new Error('Expected the Studio Account lifetime');
        ({ serverId } = accountLifetime.scope);
        const setHomeEnabled = (enabled: boolean) => primeServerFeaturesSnapshot({ serverId: accountLifetime.scope.serverId,
            snapshot: { status: 'ready', features: FeaturesResponseSchema.parse({
                features: { happierCloud: { builtInContentServices: { enabled } } },
                capabilities: { mediaSources: { iconifyApiUrl: 'https://icons.example.test' } },
            }) } });
        const browse = mountPage(accountLifetime, { accountLifetime, readProjection: () => null });
        const icons = { sourceId: 'happier.iconify', kind: 'icon' } as const;
        const starter = { sourceId: 'happier.iconify-starter', kind: 'icon' } as const;
        setHomeEnabled(true);
        expect(await browse({ op: 'sources', kinds: ['icon'] })).toMatchObject({ sources: [icons, { ...starter, offline: true }] });
        const results = await browse({ op: 'search', ...icons, query: 'arrow left' });
        if (results.kind !== 'results') throw new Error(`Expected icon results, received ${JSON.stringify(results)}`);
        expect(results.collections?.map(collection => collection.id)).toEqual([
            'lucide', 'ph', 'tabler', 'heroicons', 'material-symbols', 'mdi', 'carbon', 'bi', 'octicon', 'radix-icons', 'iconoir', 'fa7-solid', 'fa7-regular',
        ]);
        expect(calls[0]?.searchParams.get('prefixes')).toBe(results.collections?.map(collection => collection.id).join(','));
        expect(results.items).toMatchObject([{ itemRef: 'lucide:arrow-left', collection: 'lucide',
            previewUrl: `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}` }]);
        expect(await browse({ op: 'acquire', ...icons, itemRef: 'lucide:arrow-left' })).toMatchObject({
            kind: 'bytes', mediaType: 'image/svg+xml', contentBase64: Buffer.from(svg).toString('base64'), rights: { label: 'ISC' },
        });

        const firstPage = await browse({ op: 'search', ...icons, query: 'letter' });
        if (firstPage.kind !== 'results') throw new Error('Expected the first search page');
        expect(firstPage.items).toHaveLength(64);
        expect(firstPage.nextCursor).toBe('64');
        const lastPage = await browse({ op: 'search', ...icons, query: 'letter', cursor: firstPage.nextCursor });
        if (lastPage.kind !== 'results') throw new Error('Expected the last search page');
        expect(new Set([...firstPage.items, ...lastPage.items].map(item => item.itemRef)).size).toBe(128);
        expect(lastPage.nextCursor).toBeUndefined();
        // With no word and no set chosen, the first set opens with its first page and its real size.
        const opening = await browse({ op: 'search', ...icons, query: '' });
        if (opening.kind !== 'results') throw new Error('Expected the first set');
        expect(opening.items).toHaveLength(64);
        expect(opening.items[0]).toMatchObject({ itemRef: 'lucide:shape-0', collection: 'lucide' });
        expect(opening.nextCursor).toBe('64');
        expect(opening.collections?.map(collection => collection.itemCount).filter(Boolean)).toEqual([70]);
        const publicRequests = calls.length;

        setHomeEnabled(false);
        expect(await browse({ op: 'sources', kinds: ['icon'] })).toMatchObject({ sources: [{ ...starter, offline: true }] });
        expect(await browse({ op: 'acquire', ...icons, itemRef: 'lucide:arrow-left' })).toEqual({ kind: 'refused', code: 'media_source_unavailable' });
        const local = await browse({ op: 'search', ...starter, query: '', collection: 'lucide' });
        if (local.kind !== 'results') throw new Error('Expected starter icons');
        expect(local.collections?.map(collection => [collection.id, collection.itemCount])).toEqual([['lucide', 12], ['ph', 12], ['heroicons', 12]]);
        expect(local.items).toHaveLength(12);
        expect(await browse({ op: 'acquire', ...starter, itemRef: 'lucide:arrow-left' })).toMatchObject({ kind: 'bytes', mediaType: 'image/svg+xml' });
        expect(calls).toHaveLength(publicRequests);
    } finally {
        iconifyBoundary.mockRestore();
        if (serverId) deleteServerFeaturesSnapshot({ serverId });
        await fixture.dispose();
    }
}, 120_000);

it('reaches contributed sources only for the mounted Account and passes their refusal through', async () => {
    let builtInMediaEnabled = true;
    const { happierCloud } = createRootLayoutFeaturesResponse().features;
    const fixture = await createArtifactInventoryDemandHarness({
        handleRequest: async url => url.pathname === '/v1/features' || url.pathname === '/v1/features/authenticated'
            ? Response.json(createRootLayoutFeaturesResponse({
                features: { happierCloud: { ...happierCloud, builtInContentServices: { enabled: builtInMediaEnabled } } },
            }))
            : null,
    });
    try {
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected the mounted Home Account lifetime');
        const { serverId } = lifetime.scope;
        await getServerFeaturesSnapshot({ serverId, force: true });
        const media = createGifMediaSourceFixture();
        try {
            const other = { ...lifetime, scope: { ...lifetime.scope, accountId: 'someone-else' } };
            const sources: PluginUiBrowseMediaRequestV1 = { op: 'sources', kinds: ['gif'] };
            expect(await mountPage(lifetime, { ...media.context, accountLifetime: other })(sources)).toEqual({ kind: 'sources', sources: [] });

            const browse = mountPage(lifetime, { ...media.context, accountLifetime: lifetime });
            expect(await browse(sources)).toEqual({ kind: 'sources', sources: [{ sourceId: media.sourceId, kind: 'gif', name: 'Gifly', delivery: 'copied' }] });
            const selected = { sourceId: media.sourceId, kind: 'gif' as const };
            expect(await browse({ op: 'search', ...selected, query: 'parrot' })).toMatchObject({ kind: 'results', items: [{ itemRef: 'party-parrot' }, { itemRef: 'ship-it' }] });
            media.execute.mockResolvedValueOnce({ supported: true, result: { ok: true, result: { kind: 'refused', code: 'rate_limited' } } });
            expect(await browse({ op: 'search', ...selected, query: 'parrot' })).toEqual({ kind: 'refused', code: 'rate_limited' });
            builtInMediaEnabled = false;
            expect(await getServerFeaturesSnapshot({ serverId, force: true })).toMatchObject({
                status: 'ready',
                features: { features: { happierCloud: { builtInContentServices: { enabled: false } } } },
            });
            media.execute.mockClear();
            expect(await browse({ op: 'acquire', ...selected, itemRef: 'ship-it' })).toEqual({ kind: 'refused', code: 'media_source_unavailable' });
            expect(media.execute).not.toHaveBeenCalled();
        } finally { media.cleanup(); }
    } finally { await fixture.dispose(); }
});


it('browses and acquires held Alice installed pack bytes after Bob becomes focused', async () => {
    const { createPlainArtifactHomeFixture } = await import('@/dev/testkit/harness/artifactStoreBoundary');
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const { getStorage } = await import('@/sync/domains/state/storageStore');
    const alice = await createPlainArtifactHomeFixture('https://browse-held-alice.test', { accountId: 'alice', currentAccount: true,
        accountSettingsVersion: 1, handleRequest: async path => path === '/v2/account/settings'
            ? Response.json({ content: { t: 'plain', v: {} }, version: 1 }) : null });
    const account = await captureLazyActionAccountContext(alice.home.id);
    const packId = '11111111-1111-4111-8111-000000013131';
    const coldPackIds = ['11111111-1111-4111-8111-000000013132', '11111111-1111-4111-8111-000000013133'];
    const seed = (owner: typeof account, label: string, contentBase64: string, artifactId = packId) => owner.createArtifactDocument({ artifactId,
        header: { kind: ASSET_PACK_ARTIFACT_KIND_V1, title: label },
        body: JSON.stringify({ kind: 'asset', itemType: 'sticker', version: '1', items: [
            { id: 'same-member', label, mediaType: 'image/png', contentBase64 },
        ] }),
    });
    let focused: Awaited<ReturnType<typeof createPlainArtifactHomeFixture>> | undefined;
    let bob: typeof account | undefined;
    try {
        await seed(account, 'Alice ship', 'QUFBQQ==');
        for (const id of coldPackIds) await seed(account, 'Alice cold pack', 'QUFBQQ==', id);
        const aliceReads: string[] = [];
        const aliceBodyReads: string[] = [];
        const browse = mountPage(account.accountLifetime, { accountLifetime: account.accountLifetime, readProjection: () => null });
        const initial = await browse({ op: 'sources', kinds: ['sticker'] });
        if (initial.kind !== 'sources') throw new Error('Expected the mounted installed source list');
        const source = initial.sources.find(source => source.kind === 'sticker');
        expect(source).toBeDefined();
        const selection = { sourceId: source!.sourceId, kind: 'sticker' as const };
        expect(await browse({ op: 'search', ...selection, collection: packId, query: '' }))
            .toMatchObject({ kind: 'results', items: [{ label: 'Alice ship', previewUrl: 'data:image/png;base64,QUFBQQ==' }] });
        focused = await createPlainArtifactHomeFixture('https://browse-focused-bob.test', { accountId: 'bob', currentAccount: true,
            accountSettingsVersion: 1, handleRequest: async path => path === '/v2/account/settings'
                ? Response.json({ content: { t: 'plain', v: {} }, version: 1 }) : null,
            handleExternalRequest: async (url, init) => {
                const target = new URL(url);
                if (target.origin !== 'https://browse-held-alice.test') return null;
                if (target.pathname === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
                if ((init?.method ?? 'GET') === 'GET' && target.pathname === '/v1/artifacts') aliceReads.push(target.pathname);
                if (target.pathname === '/v1/artifacts/read' && typeof init?.body === 'string') {
                    const { projection, artifactIds } = JSON.parse(init.body);
                    if (projection !== 'headers') aliceBodyReads.push(...artifactIds);
                }
                if ((init?.method ?? 'GET') === 'GET' && target.pathname.startsWith('/v1/artifacts/')) {
                    aliceBodyReads.push(decodeURIComponent(target.pathname.slice('/v1/artifacts/'.length)));
                }
                return await alice.boundary.handle(target.pathname + target.search, init);
            },
        });
        bob = await captureLazyActionAccountContext(focused.home.id);
        await seed(bob, 'Bob secret', 'QkJCQg==');
        expect(getStorage().getState().settingsScope).toEqual(bob.accountLifetime.scope);
        expect(account.accountLifetime.isCurrent()).toBe(true);

        const bobBefore = focused.requests.length;
        expect(await browse({ op: 'search', ...selection, query: 'No matching member' })).toMatchObject({ kind: 'results', items: [] });
        expect(aliceReads).toHaveLength(1);
        expect(aliceBodyReads.filter(id => coldPackIds.includes(id)).sort()).toEqual(coldPackIds);
        expect(focused.requests.slice(bobBefore).filter(request => request.path.startsWith('/v1/artifacts'))).toEqual([]);

        expect(await browse({ op: 'sources', kinds: ['sticker'] })).toMatchObject({ kind: 'sources',
            sources: expect.arrayContaining([expect.objectContaining(selection)]) });
        expect(await browse({ op: 'search', ...selection, collection: packId, query: '' }))
            .toMatchObject({ kind: 'results', items: [{ label: 'Alice ship', previewUrl: 'data:image/png;base64,QUFBQQ==' }] });
        const acquired = await browse({ op: 'acquire', ...selection, itemRef: packAssetKey({ packId, assetId: 'same-member', version: '1' }) });
        expect(acquired).toMatchObject({ kind: 'bytes', mediaType: 'image/png', contentBase64: 'QUFBQQ==' });
    } finally { bob?.dispose(); await focused?.dispose(); account.dispose(); await alice.dispose(); }
});

it('consumes the installed KLIPY Action result without opening a second Home fallback', async () => {
    const homeCalls: string[] = [];
    const fixture = await createArtifactInventoryDemandHarness({ handleRequest: async url => {
        if (url.pathname === KLIPY_MEDIA_SOURCE_PATHS_V1.search) {
            homeCalls.push('search');
            return Response.json({ kind: 'results', items: [{ itemRef: 'from-home', label: 'From Home' }] });
        }
        if (url.pathname === KLIPY_MEDIA_SOURCE_PATHS_V1.acquire) {
            homeCalls.push('acquire');
            return Response.json({ kind: 'link', url: 'https://media.example/from-home.gif', rights: { label: 'KLIPY' }, credit: null });
        }
        return null;
    } });
    const accountLifetime = captureActiveServerAccountScopeLifetime();
    if (!accountLifetime) {
        await fixture.dispose();
        throw new Error('Expected the mounted Account lifetime');
    }
    const { serverId } = accountLifetime.scope;
    const media = createGifMediaSourceFixture({ pluginId: 'happier.klipy', serverId, displayName: 'KLIPY' });
    const publish = (enabled: boolean) => primeServerFeaturesSnapshot({ serverId, snapshot: {
        status: 'ready', features: FeaturesResponseSchema.parse({
            features: { happierCloud: { builtInContentServices: { enabled } } },
            capabilities: { mediaSources: { klipyConfigured: true } },
        }),
    } });
    const scope = { ...media.context, accountLifetime };
    const browse = mountPage(accountLifetime, scope);
    const expression = { kind: 'linked_gif', providerId: media.sourceId, vendorId: 'from-home', label: 'From Home', attribution: 'KLIPY' } as const;
    const missingPersonalKey = { supported: true, result: { ok: true, result: { kind: 'refused', code: 'klipy_not_configured' } } } as const;
    try {
        publish(true);
        const search = { op: 'search', sourceId: media.sourceId, kind: 'gif', query: 'Ship' } as const;
        expect(await browse(search)).toMatchObject({ kind: 'results', items: [{ itemRef: 'party-parrot' }, { itemRef: 'ship-it' }] });
        expect(homeCalls).toEqual([]);

        media.execute.mockResolvedValueOnce(missingPersonalKey);
        expect(await browse(search)).toEqual({ kind: 'refused', code: 'klipy_not_configured' });
        const afterSearch = media.execute.mock.calls.length;
        expect(await resolveLinkedGif(scope, expression, { askBeforeLoadingExternalGifs: true, consent: false }))
            .toEqual({ kind: 'consent_required', label: 'From Home' });
        expect(media.execute).toHaveBeenCalledTimes(afterSearch);
        expect(homeCalls).toEqual([]);

        media.execute.mockResolvedValueOnce({ supported: true, result: { ok: true, result: {
            kind: 'link', url: 'https://media.example/from-home.gif', rights: { label: 'KLIPY' }, credit: null,
        } } });
        expect(await resolveLinkedGif(scope, expression, { askBeforeLoadingExternalGifs: true, consent: true }))
            .toEqual({ kind: 'linked', label: 'From Home', attribution: 'KLIPY', url: 'https://media.example/from-home.gif' });
        const afterLoad = media.execute.mock.calls.length;
        publish(false);
        expect(await browse({ op: 'sources', kinds: ['gif'] })).toEqual({ kind: 'sources', sources: [] });
        expect(await resolveLinkedGif(scope, expression, { askBeforeLoadingExternalGifs: false, consent: true }))
            .toEqual({ kind: 'unavailable', label: 'From Home' });
        expect(media.execute).toHaveBeenCalledTimes(afterLoad);
        expect(homeCalls).toEqual([]);
    } finally {
        media.cleanup();
        await fixture.dispose();
    }
});
