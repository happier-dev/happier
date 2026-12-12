import {
    UNSPLASH_MEDIA_SOURCE_ID_V1,
    type PluginMediaKindV1,
    type PluginUiBrowseMediaRequestV1,
    type PluginUiBrowseMediaResultV1,
    type PluginUiMediaSourceV1,
} from '@happier-dev/protocol/plugins/contributions/media-source';

import { packAssetKey, projectInstalledPackMember, type InstalledAssetPackEntry } from '@/components/store/catalog/resolveAssetPackPickerData';
import { readInstalledAssetPacks } from '@/components/store/catalog/storeAssetsInstalled';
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
function createInstalledPacksSource(kind: PluginMediaKindV1, packs: readonly InstalledAssetPackEntry[]): BrowsableMediaSource {
    const members = packs.flatMap(entry => entry.pack.items.flatMap(member => {
        const ref = projectInstalledPackMember(entry, member);
        return ref ? [{ entry, member, itemRef: packAssetKey(ref), label: ref.label }] : [];
    }));
    return {
        source: { sourceId: INSTALLED_PACKS_MEDIA_SOURCE_ID, kind, name: t('capabilities.store.kinds.asset.title'), delivery: 'copied', offline: true },
        async search({ query, collection, cursor }) {
            const needle = query.trim().toLowerCase();
            const matches = members.filter(({ entry, label }) => (!collection || entry.packId === collection)
                && (!needle || label.toLowerCase().includes(needle) || entry.title.toLowerCase().includes(needle)));
            const start = cursor ? Number(cursor) : 0;
            const end = start + INSTALLED_PACK_PAGE_ITEMS;
            return {
                kind: 'results',
                items: matches.slice(start, end).map(({ entry, member, itemRef, label }) => ({
                    itemRef, label, collection: entry.packId,
                    previewUrl: `data:${member.mediaType};base64,${member.contentBase64}`,
                    ...(entry.pack.credit ? { credit: entry.pack.credit } : {}),
                })),
                collections: packs.map(entry => ({
                    id: entry.packId, title: entry.title, itemCount: entry.pack.items.length,
                    ...(entry.pack.rights ? { rights: entry.pack.rights } : {}),
                    ...(entry.publishedPackId ? {} : { own: true as const }),
                })),
                ...(end < matches.length ? { nextCursor: String(end) } : {}),
            };
        },
        async acquire(itemRef) {
            const found = members.find(candidate => candidate.itemRef === itemRef);
            if (!found) return { kind: 'refused', code: 'pack_asset_unavailable' };
            const { entry: { pack }, member } = found;
            return { kind: 'bytes', mediaType: member.mediaType, contentBase64: member.contentBase64,
                rights: pack.rights ?? { label: t('settingsPets.store.notStated') }, credit: pack.credit ?? null };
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

async function resolveBrowsableMediaSources(kind: PluginMediaKindV1, { accountLifetime, readMediaContext }: BrowseMediaContext,
    signal?: AbortSignal): Promise<readonly BrowsableMediaSource[]> {
    const { scope } = accountLifetime;
    // The installed inventory belongs to the active Account.
    const packs = areServerAccountScopesEqual(captureActiveServerAccountScopeLifetime()?.scope, scope)
        ? (await readInstalledAssetPacks(signal)).filter(entry => entry.pack.itemType === kind) : [];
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
        ...(packs.length > 0 ? [createInstalledPacksSource(kind, packs)] : []),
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
    if (request.op === 'sources') {
        const sources = await Promise.all(request.kinds.map(kind => resolveBrowsableMediaSources(kind, context, signal)));
        return { kind: 'sources', sources: sources.flat().map(candidate => candidate.source) };
    }
    const selected = (await resolveBrowsableMediaSources(request.kind, context, signal))
        .find(candidate => candidate.source.sourceId === request.sourceId);
    if (!selected) return { kind: 'refused', code: 'media_source_unavailable' };
    if (request.op === 'acquire') return selected.acquire(request.itemRef, signal);
    const { op: _op, sourceId: _sourceId, kind: _kind, ...input } = request;
    return selected.search(input, signal);
}
