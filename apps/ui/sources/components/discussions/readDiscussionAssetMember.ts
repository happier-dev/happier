import { ArtifactCreateIdV1Schema } from '@happier-dev/protocol/artifacts/artifactIdV1';
import { ASSET_PACK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import {
    COMMUNITY_INDEX_HTTP_PATH_V1,
    HAPPIER_COMMUNITY_CATALOG_URL, HAPPIER_COMMUNITY_SOURCE_ID, isCommunityIndexCatalogUrlV1,
    readRegistryPublishedAssetReferenceV1, REGISTRY_ACTION_OUTPUT_SCHEMAS_V1, type RegistrySourceDescriptorV1,
    decodeRegistryAssetPackBodyV1, readRegistryAssetArtifactVersionV1, readRegistryAssetMemberBytesV1,
    parseHappierCatalogV1, readInlineHappierCatalogItemV1, RegistryAssetMediaTypeV1Schema,
    type HappierCatalogV1, type RegistryAssetMemberBytesV1, type RegistryAssetMessageReferenceV1,
} from '@happier-dev/protocol/registries';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { scopedHomeActionExecutor } from '@/sync/ops/actions/scopedHomeActionExecutor';
import { runtimeFetch } from '@/utils/system/runtimeFetch';
import { createUiRegistryHttpV1 } from '@/registries/registryHttpV1';
import { captureActionAccountTransport, captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';

async function readPrivatePack(scope: ServerAccountScope, packId: string, version: string, signal?: AbortSignal) {
    const bodyVersion = readRegistryAssetArtifactVersionV1(version);
    if (bodyVersion === null) return null;
    const account = await captureLazyActionAccountContext(scope.serverId, signal, undefined, scope);
    try {
        const artifact = await account.readArtifact(packId, { revision: { bodyVersion }, signal });
        if (artifact?.rawHeader?.kind !== ASSET_PACK_ARTIFACT_KIND_V1) return null;
        const read = account.retainArtifactBinaryRead(artifact);
        if (!read) return null;
        const bytes = await account.readCapturedArtifactBinary(read, signal);
        if (signal?.aborted || !account.accountLifetime.isCurrent()) return null;
        return decodeRegistryAssetPackBodyV1(bytes);
    } finally { account.dispose(); }
}

async function readConfiguredSources(scope: ServerAccountScope, signal?: AbortSignal): Promise<RegistrySourceDescriptorV1[]> {
    const actionId = 'registries.sources.list';
    const result = await scopedHomeActionExecutor(scope)(actionId, { kind: 'asset' }, { surface: 'ui', authority: 'present_user', signal });
    return result.ok ? REGISTRY_ACTION_OUTPUT_SCHEMAS_V1[actionId].parse(result.result).sources : [];
}

type ReadPublicCatalog = (url: string) => Promise<{ catalog: HappierCatalogV1; fetchedAt: number } | null>;

async function readPublicMember(scope: ServerAccountScope, reference: RegistryAssetMessageReferenceV1,
    readSources: () => Promise<RegistrySourceDescriptorV1[]>,
    readCatalog: ReadPublicCatalog, signal?: AbortSignal) {
    const publication = readRegistryPublishedAssetReferenceV1(reference);
    if (!publication || reference.assetId === '.' || reference.assetId === '..') return null;
    const transport = await captureActionAccountTransport(scope, signal);
    try {
        const path = `${COMMUNITY_INDEX_HTTP_PATH_V1}/assets/${publication.itemId}/versions/${encodeURIComponent(publication.version)}/${encodeURIComponent(reference.assetId)}`;
        let response: Response;
        if (publication.sourceId) {
            // The message names a catalog, never a request URL. Only a built-in or configured source can supply it.
            const source = publication.sourceId === HAPPIER_COMMUNITY_SOURCE_ID ? undefined
                : (await readSources()).find(candidate => candidate.id === publication.sourceId);
            const catalogUrl = publication.sourceId === HAPPIER_COMMUNITY_SOURCE_ID ? HAPPIER_COMMUNITY_CATALOG_URL
                : source?.enabled && 'url' in source && source.format === 'happier-catalog' && !source.token ? source.url : null;
            if (!catalogUrl || signal?.aborted || !transport.accountLifetime.isCurrent()) return null;
            if (!isCommunityIndexCatalogUrlV1(catalogUrl)) {
                const opened = await readCatalog(catalogUrl);
                if (!opened || signal?.aborted || !transport.accountLifetime.isCurrent()) return null;
                const item = readInlineHappierCatalogItemV1(opened.catalog, {
                    sourceId: publication.sourceId, itemId: publication.itemId, version: publication.version, kind: 'asset', fetchedAt: opened.fetchedAt,
                });
                return item.payload.kind === 'asset' ? readRegistryAssetMemberBytesV1(item.payload, reference) : null;
            }
            response = await runtimeFetch(new URL(path, catalogUrl), { credentials: 'omit', redirect: 'error', signal });
        } else {
            // Existing short slugs address the message's own Home.
            response = await transport.request(path, { signal }, { includeAuth: false });
        }
        if (!response.ok) return null;
        const mediaType = RegistryAssetMediaTypeV1Schema.safeParse(response.headers.get('content-type')?.split(';', 1)[0]);
        if (!mediaType.success) return null;
        const bytes = new Uint8Array(await response.arrayBuffer());
        return !signal?.aborted && transport.accountLifetime.isCurrent() ? { mediaType: mediaType.data, bytes } : null;
    } finally { transport.dispose(); }
}

/** An opened reference carries an exact address. Each mounted demand shares its pack and Catalog reads. */
export function readDiscussionAssetMembers(scope: ServerAccountScope, references: readonly RegistryAssetMessageReferenceV1[],
    signal?: AbortSignal): Promise<(RegistryAssetMemberBytesV1 | null)[]> {
    const packs = new Map<string, ReturnType<typeof readPrivatePack>>();
    let sources: Promise<RegistrySourceDescriptorV1[]> | undefined;
    const readSources = () => sources ??= readConfiguredSources(scope, signal);
    const catalogs = new Map<string, ReturnType<ReadPublicCatalog>>();
    const readCatalog: ReadPublicCatalog = url => {
        let pending = catalogs.get(url);
        if (!pending) {
            const http = createUiRegistryHttpV1((input, init) => runtimeFetch(input, { ...init, redirect: 'error' }), signal);
            pending = http.getJson(url).then(result => result.ok
                ? { catalog: parseHappierCatalogV1(result.value), fetchedAt: result.fetchedAt }
                : null);
            catalogs.set(url, pending);
        }
        return pending;
    };
    return Promise.all(references.map(async reference => {
        try {
            if (!ArtifactCreateIdV1Schema.safeParse(reference.packId).success) return await readPublicMember(scope, reference, readSources, readCatalog, signal);
            const key = JSON.stringify([reference.packId, reference.version]);
            let opened = packs.get(key);
            if (!opened) {
                opened = readPrivatePack(scope, reference.packId, reference.version, signal);
                packs.set(key, opened);
            }
            const pack = await opened;
            return pack && !signal?.aborted ? readRegistryAssetMemberBytesV1(pack, reference) : null;
        } catch {
            // The authored label stays readable when this exact member cannot be opened.
            return null;
        }
    }));
}
