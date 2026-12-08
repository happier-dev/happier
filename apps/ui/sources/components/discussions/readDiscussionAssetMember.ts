import { ArtifactCreateIdV1Schema } from '@happier-dev/protocol/artifacts/artifactIdV1';
import { ASSET_PACK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import {
    COMMUNITY_INDEX_HTTP_PATH_V1, CommunityIndexSlugV1Schema, CommunityIndexVersionV1Schema,
    decodeRegistryAssetPackBodyV1, readRegistryAssetArtifactVersionV1, readRegistryAssetMemberBytesV1,
    RegistryAssetMediaTypeV1Schema, type RegistryAssetMemberBytesV1, type RegistryAssetMessageReferenceV1,
} from '@happier-dev/protocol/registries';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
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

async function readPublicMember(scope: ServerAccountScope, reference: RegistryAssetMessageReferenceV1, signal?: AbortSignal) {
    const slug = CommunityIndexSlugV1Schema.safeParse(reference.packId);
    const version = CommunityIndexVersionV1Schema.safeParse(reference.version);
    if (!slug.success || slug.data !== reference.packId || !version.success || version.data !== reference.version
        || reference.assetId === '.' || reference.assetId === '..') return null;
    const transport = await captureActionAccountTransport(scope, signal);
    try {
        const response = await transport.request(
            `${COMMUNITY_INDEX_HTTP_PATH_V1}/assets/${slug.data}/versions/${encodeURIComponent(version.data)}/${encodeURIComponent(reference.assetId)}`,
            { signal }, { includeAuth: false },
        );
        if (!response.ok) return null;
        const mediaType = RegistryAssetMediaTypeV1Schema.safeParse(response.headers.get('content-type')?.split(';', 1)[0]);
        if (!mediaType.success) return null;
        const bytes = new Uint8Array(await response.arrayBuffer());
        return !signal?.aborted && transport.accountLifetime.isCurrent() ? { mediaType: mediaType.data, bytes } : null;
    } finally { transport.dispose(); }
}

/** An opened reference carries an exact address. Each mounted demand shares only its private pack reads. */
export function readDiscussionAssetMembers(scope: ServerAccountScope, references: readonly RegistryAssetMessageReferenceV1[],
    signal?: AbortSignal): Promise<(RegistryAssetMemberBytesV1 | null)[]> {
    const packs = new Map<string, ReturnType<typeof readPrivatePack>>();
    return Promise.all(references.map(async reference => {
        try {
            if (!ArtifactCreateIdV1Schema.safeParse(reference.packId).success) return await readPublicMember(scope, reference, signal);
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
