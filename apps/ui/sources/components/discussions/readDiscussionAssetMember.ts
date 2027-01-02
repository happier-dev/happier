import { ArtifactCreateIdV1Schema } from '@happier-dev/protocol/artifacts/artifactIdV1';
import { ASSET_PACK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import {
    HAPPIER_COMMUNITY_SOURCE_ID, isCommunityIndexCatalogUrlV1,
    makeRegistryPublishedAssetPackIdV1, readRegistryPublishedAssetMemberAddressV1, readRegistryPublishedAssetReferenceV1, REGISTRY_ACTION_OUTPUT_SCHEMAS_V1, type RegistrySourceDescriptorV1,
    decodeRegistryAssetPackBodyV1, readRegistryAssetArtifactVersionV1, readRegistryAssetMemberBytesV1,
    parseHappierCatalogV1, readInlineHappierCatalogItemV1, RegistryAssetMediaTypeV1Schema, RegistryFetchErrorV1,
    type HappierCatalogV1, type RegistryAssetMemberBytesV1, type RegistryAssetMessageReferenceV1,
} from '@happier-dev/protocol/registries';

import { readInstalledAssetPacks, readLoadedInstalledAssetPacks } from '@/components/store/catalog/storeAssetsInstalled';
import { areAccountSettingsScopesEqual } from '@/sync/domains/settings/scope/accountSettingsScope';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { captureServerCredentialAccountScopeLifetime, readCurrentServerCredentialAccountScopeLifetime, resolveServerCredentialAccountScope } from '@/sync/domains/scope/serverCredentialAccountScope';
import { readServerUnreachableFetchCode } from '@/sync/runtime/connectivity/transientConnectivityErrors';
import { createScopedResolutionSingleFlight } from '@/sync/runtime/orchestration/serverScopedRpc/scopedResolutionSingleFlight';
import { mergeAbortSignals } from '@/utils/runtime/abortSignals';
import { scopedHomeActionExecutor } from '@/sync/ops/actions/scopedHomeActionExecutor';
import { runtimeFetch } from '@/utils/system/runtimeFetch';
import { createUiRegistryHttpV1 } from '@/registries/registryHttpV1';
import { APP_HAPPIER_COMMUNITY_SOURCE } from '@/registries/appRegistrySources';
import { resolvePublicPackAssetStoreReference } from '@/components/store/catalog/resolvePublicPackAssetStoreReference';
import { readRegistryFailureStatus } from '@/registries/describeRegistrySourceStatus';
import { captureActionAccountTransport, captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';

async function readPrivatePack(scope: ServerAccountScope, packId: string, version: string, signal?: AbortSignal) {
    const bodyVersion = readRegistryAssetArtifactVersionV1(version);
    if (bodyVersion === null) return null;
    const account = await captureLazyActionAccountContext(scope.serverId, signal, undefined, scope);
    try {
        const artifact = await account.readArtifact(packId, { revision: { bodyVersion }, signal });
        if (artifact?.rawHeader?.kind !== ASSET_PACK_ARTIFACT_KIND_V1) return null;
        if (typeof artifact.body === 'string') {
            if (!artifact.isDecrypted || signal?.aborted || !account.accountLifetime.isCurrent()) return null;
            return decodeRegistryAssetPackBodyV1(new TextEncoder().encode(artifact.body));
        }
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
    if (!publication) return null;
    const transport = await captureActionAccountTransport(scope, signal);
    try {
        let indexOrigin: string | null = null;
        if (publication.sourceId) {
            // The message names a catalog, never a request URL. Only a built-in or configured source can supply it.
            const source = publication.sourceId === HAPPIER_COMMUNITY_SOURCE_ID ? APP_HAPPIER_COMMUNITY_SOURCE
                : (await readSources()).find(candidate => candidate.id === publication.sourceId);
            if (source?.enabled && 'token' in source && source.token) {
                // The registry's own reader sends the person's token, only to that registry.
                const actionId = 'registries.items.read';
                const read = await scopedHomeActionExecutor(scope)(actionId, { kind: 'asset', sourceId: publication.sourceId,
                    itemId: publication.itemId, version: publication.version }, { surface: 'ui', authority: 'present_user', signal });
                if (signal?.aborted || !transport.accountLifetime.isCurrent()) return null;
                if (!read.ok) {
                    const status = readRegistryFailureStatus(read.details, read.errorCode);
                    if (status?.state === 'unreachable') throw new RegistryFetchErrorV1(status);
                    return null;
                }
                const { item } = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1[actionId].parse(read.result);
                return item.payload.kind === 'asset' ? readRegistryAssetMemberBytesV1(item.payload, reference) : null;
            }
            const catalogUrl = source?.enabled && 'url' in source && source.format === 'happier-catalog' ? source.url : null;
            if (!catalogUrl || signal?.aborted || !transport.accountLifetime.isCurrent()) return null;
            if (!isCommunityIndexCatalogUrlV1(catalogUrl)) {
                const opened = await readCatalog(catalogUrl);
                if (!opened || signal?.aborted || !transport.accountLifetime.isCurrent()) return null;
                const item = readInlineHappierCatalogItemV1(opened.catalog, {
                    sourceId: publication.sourceId, itemId: publication.itemId, version: publication.version, kind: 'asset', fetchedAt: opened.fetchedAt,
                });
                return item.payload.kind === 'asset' ? readRegistryAssetMemberBytesV1(item.payload, reference) : null;
            }
            indexOrigin = catalogUrl;
        }
        const address = readRegistryPublishedAssetMemberAddressV1(reference);
        if (!address) return null;
        const response = indexOrigin
            ? await runtimeFetch(new URL(address.path, indexOrigin), { credentials: 'omit', redirect: 'error', signal })
            : await transport.request(address.path, { signal }, { includeAuth: false });
        if (response.status === 503) throw new RegistryFetchErrorV1({ state: 'unreachable' });
        if (!response.ok) return null;
        const mediaType = RegistryAssetMediaTypeV1Schema.safeParse(response.headers.get('content-type')?.split(';', 1)[0]);
        if (!mediaType.success) return null;
        const bytes = new Uint8Array(await response.arrayBuffer());
        return !signal?.aborted && transport.accountLifetime.isCurrent() ? { mediaType: mediaType.data, bytes } : null;
    } finally { transport.dispose(); }
}

/** The published pack a message names. An older reference has the name of a listing in the message's own Home alone. */
function readPublishedPackId(reference: RegistryAssetMessageReferenceV1, serverId: string): string | null {
    const listing = resolvePublicPackAssetStoreReference(reference, serverId);
    return listing && makeRegistryPublishedAssetPackIdV1(listing);
}

// These reads share pending work within one credential binding. A later reopen
// reacquires the exact contents, so withdrawal or purge is immediately visible.
const privatePacks = createScopedResolutionSingleFlight<Awaited<ReturnType<typeof readPrivatePack>>>();
const publicMembers = createScopedResolutionSingleFlight<RegistryAssetMemberBytesV1 | null>();
const configuredSources = createScopedResolutionSingleFlight<RegistrySourceDescriptorV1[]>();
const publicCatalogs = createScopedResolutionSingleFlight<Awaited<ReturnType<ReadPublicCatalog>>>();

export async function readDiscussionAssetMembers(scope: ServerAccountScope, references: readonly RegistryAssetMessageReferenceV1[],
    signal?: AbortSignal): Promise<(RegistryAssetMemberBytesV1 | null)[]> {
    if (references.length === 0) return [];
    const unavailable = () => references.map(() => null);
    if (signal?.aborted) return unavailable();
    let lifetime = readCurrentServerCredentialAccountScopeLifetime(scope.serverId);
    if (!lifetime) {
        const binding = await resolveServerCredentialAccountScope(scope.serverId);
        if (binding.kind !== 'bound') return unavailable();
        lifetime = captureServerCredentialAccountScopeLifetime(binding);
    }
    if (!areAccountSettingsScopesEqual(lifetime.scope, scope)) return unavailable();
    const retired = new AbortController();
    const retirement = lifetime.onRetire(() => retired.abort());
    const cancellation = mergeAbortSignals([signal, retired.signal]);
    const options = { scope: lifetime, signal: cancellation.signal };
    try {
        let held: ReturnType<typeof readLoadedInstalledAssetPacks> | undefined;
        let installed: ReturnType<typeof readInstalledAssetPacks> | undefined;
        const packIds = references.map(reference => readPublishedPackId(reference, scope.serverId) ?? reference.packId);
        const readInstalledMember = (packs: Awaited<ReturnType<typeof readInstalledAssetPacks>>, reference: RegistryAssetMessageReferenceV1) => {
            const publishedPackId = readPublishedPackId(reference, scope.serverId);
            for (const entry of packs) {
                if (publishedPackId === null ? entry.packId !== reference.packId : entry.publishedPackId !== publishedPackId) continue;
                const member = readRegistryAssetMemberBytesV1(entry.pack, reference);
                if (member) return member;
            }
            return null;
        };
        const readOfflineMember = async (error: unknown, reference: RegistryAssetMessageReferenceV1) => {
            // What the owner answers always wins. The Account's copy is only an offline fallback.
            const catalogUnavailable = error instanceof RegistryFetchErrorV1 && error.status.state === 'unreachable';
            if (cancellation.signal.aborted || (!catalogUnavailable && !readServerUnreachableFetchCode(error))) return null;
            held ??= readLoadedInstalledAssetPacks(lifetime, new Set(packIds));
            const member = readInstalledMember(held, reference);
            if (member) return member;
            installed ??= readInstalledAssetPacks(cancellation.signal, undefined, packIds, lifetime);
            return readInstalledMember(await installed, reference);
        };
        return await Promise.all(references.map(async reference => {
            try {
                if (ArtifactCreateIdV1Schema.safeParse(reference.packId).success) {
                    return await privatePacks.run(JSON.stringify([reference.packId, reference.version]),
                        shared => readPrivatePack(scope, reference.packId, reference.version, shared), options)
                        .then(pack => readRegistryAssetMemberBytesV1(pack, reference), error => readOfflineMember(error, reference));
                }
                const key = JSON.stringify([reference.packId, reference.version, reference.assetId]);
                return await publicMembers.run(key, shared => readPublicMember(scope, reference,
                    () => configuredSources.run('asset-sources', sourceSignal => readConfiguredSources(scope, sourceSignal),
                        { scope: lifetime, signal: shared }),
                    url => publicCatalogs.run(url, async catalogSignal => {
                        const http = createUiRegistryHttpV1((input, init) => runtimeFetch(input, { ...init, redirect: 'error' }), catalogSignal);
                        const result = await http.getJson(url);
                        if (!result.ok) throw new RegistryFetchErrorV1(result.status);
                        return { catalog: parseHappierCatalogV1(result.value), fetchedAt: result.fetchedAt };
                    }, { scope: lifetime, signal: shared }), shared), options).catch(error => readOfflineMember(error, reference));
            } catch {
                // The authored label stays readable when this exact member cannot be opened.
                return null;
            }
        }));
    } finally {
        retirement.dispose();
        cancellation.dispose();
    }
}
