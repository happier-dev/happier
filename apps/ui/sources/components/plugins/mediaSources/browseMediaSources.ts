import {
    UNSPLASH_MEDIA_SOURCE_ID_V1,
    type PluginMediaKindV1,
    type PluginUiBrowseMediaRequestV1,
    type PluginUiBrowseMediaResultV1,
    type PluginUiMediaSourceV1,
} from '@happier-dev/protocol/plugins/contributions/media-source';

import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { makeRegistryPublishedAssetPackIdV1, type RegistryItemV1, type RegistryListPageV1 } from '@happier-dev/protocol/registries';
import { REGISTRY_ITEMS_LIST_ACTION_ID_V1, REGISTRY_ITEMS_READ_ACTION_ID_V1 } from '@happier-dev/protocol/registries/registryActionIdsV1';
import { packAssetKey, readPackAssetKey, projectInstalledPackMember, type InstalledAssetPackEntry } from '@/components/store/catalog/resolveAssetPackPickerData';
import { matchesPackType, readInstalledAssetPackBody, readInstalledAssetPackHeaders, readLoadedInstalledAssetPacks } from '@/components/store/catalog/storeAssetsInstalled';
import { describeRegistrySourceFailure } from '@/registries/describeRegistrySourceStatus';
import { RegistryActionFailure } from '@/registries/registryActionFailure';
import { scopedHomeActionExecutor } from '@/sync/ops/actions/scopedHomeActionExecutor';
import { getCachedServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { createCopiedStockMediaSource } from '@/sync/api/mediaSources/copiedStockMediaClient';
import { createUnsplashMediaClient } from '@/sync/api/mediaSources/unsplashMediaClient';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import { createIconifyMediaSource, iconifyStarterSource } from './iconifyMediaSource';
import { readHomeBuiltInMediaServicesEnabled, resolvePluginMediaSources, type PluginMediaSourceHostContext } from './resolvePluginMediaSources';

export const INSTALLED_PACKS_MEDIA_SOURCE_ID = 'happier.packs';

/** One postMessage carries a page of inline pack art. */
const PACK_PAGE_ITEMS = 48;

type SearchRequest = Omit<Extract<PluginUiBrowseMediaRequestV1, { op: 'search' }>, 'op' | 'sourceId' | 'kind'>;
type SearchPage = Extract<PluginUiBrowseMediaResultV1<'search'>, { kind: 'results' }>;
type BrowsableMediaSource = Readonly<{
    source: PluginUiMediaSourceV1;
    search(input: SearchRequest, signal?: AbortSignal): Promise<PluginUiBrowseMediaResultV1<'search'>>;
    acquire(itemRef: string, signal?: AbortSignal): Promise<PluginUiBrowseMediaResultV1<'acquire'>>;
}>;

export type BrowseMediaContext = Readonly<{
    accountLifetime: ServerAccountScopeLifetime;
    /** The mounted surface's plugin dispatch context, or null when it belongs to another Account. */
    readMediaContext: () => PluginMediaSourceHostContext;
}>;

/** Installed Store packs answer like any other source: each pack is one collection. */
function installedPacksSource(kind: PluginMediaKindV1): PluginUiMediaSourceV1 {
    return { sourceId: INSTALLED_PACKS_MEDIA_SOURCE_ID, kind, name: t('capabilities.store.kinds.asset.title'), delivery: 'copied', offline: true };
}

function packMembers(entry: InstalledAssetPackEntry) {
    return entry.pack.items.flatMap(member => {
        const ref = projectInstalledPackMember(entry, member);
        return ref ? [{ entry, member, itemRef: packAssetKey(ref), label: ref.label }] : [];
    });
}

function packCollection(entry: InstalledAssetPackEntry, madeHere: boolean) {
    return {
        id: entry.packId, title: entry.title, itemCount: entry.pack.items.length,
        ...(entry.pack.rights ? { rights: entry.pack.rights } : {}),
        ...(madeHere ? { own: true as const } : {}),
    };
}

type PackHeader = Pick<Awaited<ReturnType<typeof readInstalledAssetPackHeaders>>[number], 'packId' | 'title' | 'publication' | 'madeHere'>;
type PackRefusal = Extract<PluginUiBrowseMediaResultV1<'search'>, { kind: 'refused' }>;
type PackCatalog<Header> = Readonly<{ headers: readonly Header[]; failure?: PackRefusal }>;

/** Both shelves use the same member search, attribution and placement. Only the pack reader differs. */
function createPacksSource<Header extends PackHeader>(source: PluginUiMediaSourceV1, lifetime: ServerAccountScopeLifetime,
    readHeaders: (signal?: AbortSignal) => Promise<PackCatalog<Header> | PackRefusal>,
    readPack: (header: Header, signal?: AbortSignal) =>
        Promise<InstalledAssetPackEntry | PackRefusal | undefined>): BrowsableMediaSource {
    const { kind } = source;
    return {
        source,
        async search({ query, collection, cursor }, signal) {
            const catalog = await readHeaders(signal);
            if ('kind' in catalog) return catalog;
            const { headers } = catalog;
            const needle = query.trim().toLowerCase();
            const start = cursor ? Number(cursor) : 0;
            const end = start + PACK_PAGE_ITEMS;
            const selected = collection === undefined ? headers : headers.filter(header => header.packId === collection);
            const matches: ReturnType<typeof packMembers> = [];
            const loaded = new Map(source.offline ? readLoadedInstalledAssetPacks(lifetime).map(entry => [entry.packId, entry] as const) : []);
            let failure = collection === undefined || selected.length === 0 ? catalog.failure : undefined;
            let unread = false;
            for (const [index, header] of selected.entries()) {
                // The existing catalog owner acquires one selected body. Stop before asking for the next pack
                // once the requested page is full; later pages and full searches still visit every needed pack.
                if (signal?.aborted || !lifetime.isCurrent()) break;
                const entry = loaded.get(header.packId) ?? await readPack(header, signal);
                if (!entry) continue;
                if ('kind' in entry) { failure ??= entry; continue; }
                loaded.set(entry.packId, entry);
                if (entry.pack.itemType !== kind) continue;
                for (const match of packMembers(entry)) {
                    if (!needle || match.label.toLowerCase().includes(needle) || match.entry.title.toLowerCase().includes(needle)) {
                        matches.push(match);
                    }
                }
                if (matches.length >= end) {
                    unread = index + 1 < selected.length;
                    break;
                }
            }
            if (signal?.aborted || !lifetime.isCurrent()) return { kind: 'results', items: [] };
            if (failure && matches.length <= start) return failure;
            const collections = headers.flatMap<NonNullable<SearchPage['collections']>[number]>(header => {
                const entry = loaded.get(header.packId);
                if (entry?.pack.itemType === kind) return [packCollection(entry, header.madeHere)];
                // Older installed headers carry no media kind. Keep their choices until read; a selected wrong-kind pack
                // keeps its heading while showing the ordinary empty state.
                if (entry && header.packId !== collection) return [];
                return [{ id: header.packId, title: header.title, ...(header.madeHere ? { own: true as const } : {}) }];
            });
            return {
                kind: 'results',
                items: matches.slice(start, end).map(({ entry, member, itemRef, label }) => ({
                    itemRef, label, collection: entry.packId,
                    previewUrl: `data:${member.mediaType};base64,${member.contentBase64}`,
                    ...(entry.pack.credit ? { credit: entry.pack.credit } : {}),
                })),
                collections,
                ...(end < matches.length || unread ? { nextCursor: String(end) } : {}),
            };
        },
        async acquire(itemRef, signal) {
            const ref = readPackAssetKey(itemRef);
            if (ref) {
                const catalog = await readHeaders(signal);
                if ('kind' in catalog) return catalog;
                for (const header of catalog.headers) {
                    if (header.packId !== ref.packId && (header.publication?.packId !== ref.packId || header.publication.version !== ref.version)) continue;
                    const entry = await readPack(header, signal);
                    if (entry && 'kind' in entry) return entry;
                    if (!entry || entry.pack.itemType !== kind) continue;
                    const { pack } = entry;
                    const member = pack.items.find(candidate => candidate.id === ref.assetId);
                    const projected = member && projectInstalledPackMember(entry, member);
                    if (!member || !projected || packAssetKey(projected) !== itemRef) continue;
                    return { kind: 'bytes', mediaType: member.mediaType, contentBase64: member.contentBase64,
                        rights: pack.rights ?? { label: t('settingsPets.store.notStated') }, credit: pack.credit ?? null };
                }
                if (catalog.failure) return catalog.failure;
            }
            return { kind: 'refused', code: 'pack_asset_unavailable' };
        },
    };
}

function storeFailure(result: ActionExecuteFailure): PackRefusal {
    const error = new RegistryActionFailure(result);
    return { kind: 'refused', code: error.status?.state ?? result.errorCode, message: error.message };
}

/** Listing sources is cheap. Only opening Store requests its enabled asset catalogues for this Account. */
function createStorePacksSource(kind: 'illustration' | 'sticker', lifetime: ServerAccountScopeLifetime): BrowsableMediaSource {
    const source = { sourceId: 'happier.store', kind, name: t('settingsPlugins.surfaces.storeTitle'), delivery: 'copied' } as const;
    return createPacksSource(source, lifetime, async signal => {
        const result = await scopedHomeActionExecutor(lifetime.scope)(REGISTRY_ITEMS_LIST_ACTION_ID_V1,
            { kind: 'asset' }, { surface: 'ui', authority: 'present_user', signal });
        if (!result.ok) return storeFailure(result);
        // The registry host validates Action outputs. Asset catalogues list pack summaries, not member names.
        const { pages } = result.result as { pages: RegistryListPageV1[] };
        const headers = pages.flatMap(page => page.items.flatMap(item => {
            if (item.assetPackMetadata?.itemType !== kind || !item.version) return [];
            const packId = makeRegistryPublishedAssetPackIdV1(item);
            const address = { sourceId: item.sourceId, itemId: item.itemId, version: item.version };
            return packId ? [{ packId, title: item.title, publication: { ...address, packId }, madeHere: false, address }] : [];
        }));
        const failed = pages.find(page => page.status.state !== 'ok')?.status;
        return { headers, ...(failed && failed.state !== 'ok' ? {
            failure: { kind: 'refused', code: failed.state, message: describeRegistrySourceFailure(failed, source.name) },
        } : {}) };
    }, async (header, signal) => {
        const read = await scopedHomeActionExecutor(lifetime.scope)(REGISTRY_ITEMS_READ_ACTION_ID_V1,
            { kind: 'asset', ...header.address }, { surface: 'ui', authority: 'present_user', signal });
        if (!read.ok) return storeFailure(read);
        const { item } = read.result as { item: RegistryItemV1 };
        if (item.payload.kind === 'asset') return { packId: header.packId, publishedPackId: header.packId,
            title: header.title, pack: item.payload };
    });
}

function createUnsplashSource(lifetime: ServerAccountScopeLifetime): BrowsableMediaSource {
    const client = createUnsplashMediaClient(lifetime);
    const describeRefusal = (result: Extract<PluginUiBrowseMediaResultV1<'search'>, { kind: 'refused' }>) =>
        result.code === 'unsplash_unavailable' ? { ...result, message: t('errors.unsplashNotConfigured') } : result;
    return {
        source: { sourceId: UNSPLASH_MEDIA_SOURCE_ID_V1, kind: 'photo', name: 'Unsplash', delivery: 'linked' },
        async search({ query, cursor }, signal) {
            if (!query.trim()) return { kind: 'results', items: [] };
            const result = await client.search({ query, ...(cursor ? { cursor } : {}) }, signal);
            if (result.kind === 'refused') return describeRefusal(result);
            return { kind: 'results',
                items: result.value.items.map(photo => ({ itemRef: photo.photoId, label: photo.label, previewUrl: photo.previewUrl,
                    credit: { text: photo.credit.text, url: photo.credit.url } })),
                ...(result.value.nextCursor ? { nextCursor: result.value.nextCursor } : {}),
            };
        },
        async acquire(photoId, signal) {
            const result = await client.acquire(photoId, signal);
            return result.kind === 'refused' ? describeRefusal(result) : { kind: 'linked_image', image: result.value };
        },
    };
}

function resolveBrowsableMediaSources(kind: PluginMediaKindV1, { accountLifetime, readMediaContext }: BrowseMediaContext,
    packs?: BrowsableMediaSource): readonly BrowsableMediaSource[] {
    const { scope } = accountLifetime;
    const media = readMediaContext();
    const contributed = areServerAccountScopesEqual(media.accountLifetime?.scope, scope) ? resolvePluginMediaSources({ ...media, kind }) : [];
    const builtInServicesEnabled = readHomeBuiltInMediaServicesEnabled(scope.serverId);
    const home = builtInServicesEnabled ? getCachedServerFeaturesSnapshot({ serverId: scope.serverId }) : null;
    const configured = home?.status === 'ready' ? home.features.capabilities.mediaSources : undefined;
    const iconify = kind === 'icon' && builtInServicesEnabled ? createIconifyMediaSource(configured?.iconifyApiUrl) : null;
    return [
        ...(kind === 'photo' && builtInServicesEnabled ? [createUnsplashSource(accountLifetime)] : []),
        ...(kind === 'photo' && configured?.pexelsConfigured ? [createCopiedStockMediaSource('pexels', accountLifetime)] : []),
        ...(iconify ? [iconify] : []),
        ...(kind === 'icon' ? [iconifyStarterSource] : []),
        ...(packs ? [packs] : []),
        ...(kind === 'illustration' || kind === 'sticker' ? [createStorePacksSource(kind, accountLifetime)] : []),
        ...(kind === 'illustration' && configured?.pixabayConfigured ? [createCopiedStockMediaSource('pixabay', accountLifetime)] : []),
        ...contributed.map((source): BrowsableMediaSource => ({
            source: { sourceId: source.id, kind, name: source.providerName, delivery: 'copied' },
            async search(input, searchSignal) {
                const outcome = await source.search(input, searchSignal);
                return outcome.ok ? outcome.result : { kind: 'refused', code: outcome.reason, ...(outcome.message ? { message: outcome.message } : {}) };
            },
            async acquire(itemRef, acquireSignal) {
                const outcome = await source.acquire(itemRef, acquireSignal);
                return outcome.ok ? outcome.result : { kind: 'refused', code: outcome.reason, ...(outcome.message ? { message: outcome.message } : {}) };
            },
        })),
    ];
}

/** The mounted page's media sources include both installed packs and the Account's Store. */
export async function browseMediaSources(request: PluginUiBrowseMediaRequestV1, context: BrowseMediaContext,
    signal?: AbortSignal): Promise<PluginUiBrowseMediaResultV1> {
    // Installed packs use the mounted page's admitted Account. External searches have no Store demand.
    const lifetime = request.op === 'sources' || request.sourceId === INSTALLED_PACKS_MEDIA_SOURCE_ID
        ? context.accountLifetime : null;
    const headers = lifetime ? await readInstalledAssetPackHeaders(lifetime, signal) : [];
    const installed = (kind: PluginMediaKindV1) => {
        if (!lifetime || kind === 'gif') return;
        const matching = headers.filter(header => matchesPackType(header.itemType, kind));
        if (matching.length) return createPacksSource(installedPacksSource(kind), lifetime, async () => ({ headers: matching }), (header, readSignal) =>
            readInstalledAssetPackBody(lifetime, header.packId, readSignal));
    };
    if (request.op === 'sources') {
        const sources = request.kinds.flatMap(kind => resolveBrowsableMediaSources(kind, context, installed(kind)).map(candidate => candidate.source));
        return { kind: 'sources', sources };
    }
    const selected = resolveBrowsableMediaSources(request.kind, context, installed(request.kind))
        .find(candidate => candidate.source.sourceId === request.sourceId);
    if (!selected) return { kind: 'refused', code: 'media_source_unavailable' };
    if (request.op === 'acquire') return selected.acquire(request.itemRef, signal);
    const { op: _op, sourceId: _sourceId, kind: _kind, ...input } = request;
    return selected.search(input, signal);
}
