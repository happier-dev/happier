import {
    UNSPLASH_MEDIA_SOURCE_ID_V1,
    type PluginMediaKindV1,
    type PluginUiBrowseMediaRequestV1,
    type PluginUiBrowseMediaResultV1,
    type PluginUiMediaSourceV1,
} from '@happier-dev/protocol/plugins/contributions/media-source';

import { packAssetKey, readPackAssetKey, projectInstalledPackMember, type InstalledAssetPackEntry } from '@/components/store/catalog/resolveAssetPackPickerData';
import { readInstalledAssetPackHeaders, readInstalledAssetPacks, readLoadedInstalledAssetPacks } from '@/components/store/catalog/storeAssetsInstalled';
import { getCachedServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { createCopiedStockMediaSource } from '@/sync/api/mediaSources/copiedStockMediaClient';
import { createUnsplashMediaClient } from '@/sync/api/mediaSources/unsplashMediaClient';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import { createIconifyMediaSource, iconifyStarterSource } from './iconifyMediaSource';
import { readHomeBuiltInMediaServicesEnabled, resolvePluginMediaSources, type PluginMediaSourceHostContext } from './resolvePluginMediaSources';

export const INSTALLED_PACKS_MEDIA_SOURCE_ID = 'happier.packs';

/** One postMessage carries a page of inline pack art. */
const INSTALLED_PACK_PAGE_ITEMS = 48;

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

function packMembers(packs: readonly InstalledAssetPackEntry[]) {
    return packs.flatMap(entry => entry.pack.items.flatMap(member => {
        const ref = projectInstalledPackMember(entry, member);
        return ref ? [{ entry, member, itemRef: packAssetKey(ref), label: ref.label }] : [];
    }));
}

function packCollection(entry: InstalledAssetPackEntry) {
    return {
        id: entry.packId, title: entry.title, itemCount: entry.pack.items.length,
        ...(entry.pack.rights ? { rights: entry.pack.rights } : {}),
        ...(entry.publishedPackId ? {} : { own: true as const }),
    };
}

function createInstalledPacksSource(kind: PluginMediaKindV1, lifetime: ServerAccountScopeLifetime,
    headers: Awaited<ReturnType<typeof readInstalledAssetPackHeaders>>): BrowsableMediaSource {
    const readPacks = (collection: string, signal?: AbortSignal) =>
        readInstalledAssetPacks(signal, undefined, collection, lifetime);
    return {
        source: installedPacksSource(kind),
        async search({ query, collection, cursor }, signal) {
            const needle = query.trim().toLowerCase();
            const start = cursor ? Number(cursor) : 0;
            const end = start + INSTALLED_PACK_PAGE_ITEMS;
            const selected = collection === undefined ? headers : headers.filter(header => header.packId === collection);
            const matches: ReturnType<typeof packMembers> = [];
            const loaded = new Map(readLoadedInstalledAssetPacks(lifetime).map(entry => [entry.packId, entry]));
            let unread = false;
            for (const [index, header] of selected.entries()) {
                // The existing catalog owner acquires one selected body. Stop before asking for the next pack
                // once the requested page is full; later pages and full searches still visit every needed pack.
                const held = loaded.get(header.packId);
                const packs = held ? [held] : await readPacks(header.packId, signal);
                for (const entry of packs) loaded.set(entry.packId, entry);
                for (const match of packMembers(packs.filter(entry => entry.pack.itemType === kind))) {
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
            const collections = headers.flatMap<NonNullable<SearchPage['collections']>[number]>(header => {
                const entry = loaded.get(header.packId);
                if (entry?.pack.itemType === kind) return [packCollection(entry)];
                // Headers carry no media kind. Keep their choices until read; a selected wrong-kind pack
                // keeps its heading while showing the ordinary empty state.
                if (entry && header.packId !== collection) return [];
                return [{ id: header.packId, title: header.title, ...(header.publication ? {} : { own: true as const }) }];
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
                for (const header of headers) {
                    if (header.packId !== ref.packId && (header.publication?.packId !== ref.packId || header.publication.version !== ref.version)) continue;
                    const [entry] = await readPacks(header.packId, signal);
                    if (!entry || entry.pack.itemType !== kind) continue;
                    const { pack } = entry;
                    const member = pack.items.find(candidate => candidate.id === ref.assetId);
                    const projected = member && projectInstalledPackMember(entry, member);
                    if (!member || !projected || packAssetKey(projected) !== itemRef) continue;
                    return { kind: 'bytes', mediaType: member.mediaType, contentBase64: member.contentBase64,
                        rights: pack.rights ?? { label: t('settingsPets.store.notStated') }, credit: pack.credit ?? null };
                }
            }
            return { kind: 'refused', code: 'pack_asset_unavailable' };
        },
    };
}

function createUnsplashSource(lifetime: ServerAccountScopeLifetime): BrowsableMediaSource {
    const client = createUnsplashMediaClient(lifetime);
    const describeRefusal = (result: Extract<PluginUiBrowseMediaResultV1<'search'>, { kind: 'refused' }>) =>
        result.code === 'unsplash_unavailable' ? { ...result, message: t('common.unavailable') } : result;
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
        ...(kind === 'illustration' && configured?.pixabayConfigured ? [createCopiedStockMediaSource('pixabay', accountLifetime)] : []),
        ...(iconify ? [iconify] : []),
        ...(kind === 'icon' ? [iconifyStarterSource] : []),
        ...(packs ? [packs] : []),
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

/** The one catalog a mounted page browses: the Home's photo service, installed packs, then contributed sources. */
export async function browseMediaSources(request: PluginUiBrowseMediaRequestV1, context: BrowseMediaContext,
    signal?: AbortSignal): Promise<PluginUiBrowseMediaResultV1> {
    // The installed inventory belongs to the active Account. External source searches have no Store demand.
    const active = request.op === 'sources' || request.sourceId === INSTALLED_PACKS_MEDIA_SOURCE_ID
        ? captureActiveServerAccountScopeLifetime() : null;
    const lifetime = active && areServerAccountScopesEqual(active.scope, context.accountLifetime.scope) ? active : null;
    const headers = lifetime ? await readInstalledAssetPackHeaders(lifetime, signal) : [];
    const installed = (kind: PluginMediaKindV1) => lifetime && headers.length > 0 ? createInstalledPacksSource(kind, lifetime, headers) : undefined;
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
