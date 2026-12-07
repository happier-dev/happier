import { ArtifactCreateIdV1Schema } from '@happier-dev/protocol/artifacts/artifactIdV1';
import { ASSET_PACK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { COMMUNITY_INDEX_HTTP_PATH_V1, decodeRegistryAssetPackBodyV1, readRegistryAssetArtifactVersionV1,
    readRegistryAssetMemberBytesV1, type RegistryAssetPackPayloadV1 } from '@happier-dev/protocol/registries';
import { z } from 'zod/mini';

import { isRestrictedAuthTokenDeniedForRoute } from '@/app/api/utils/apiTokenRouteAdmission';
import { makeHttpEntityTag, matchesHttpIfNoneMatch } from '@/app/api/utils/httpEntityTag';
import { verifyRequestPrincipal } from '@/app/api/utils/verifyRequestPrincipal';
import { readPlainArtifactRevisionBlob } from '@/app/artifacts/artifactBlobService';
import { isServerFeatureEnabledForHome } from '@/app/features/catalog/serverFeatureGate';
import { readRequestHomeLoginEligibilityEnv } from '@/app/home/settings/requestHomeEnv';
import { inReadSnapshot, type Tx } from '@/storage/inTx';
import type { Fastify } from '../../types';

type ReadPublishedPack = (tx: Tx, input: Readonly<{
    packId: string;
    version: string;
    allowRetained: boolean;
}>) => Promise<RegistryAssetPackPayloadV1 | null>;

async function readPlainArtifactPack(accountId: string, packId: string, version: string): Promise<RegistryAssetPackPayloadV1 | null> {
    const bodyVersion = readRegistryAssetArtifactVersionV1(version);
    if (bodyVersion === null) return null;
    const bytes = await readPlainArtifactRevisionBlob({ actorAccountId: accountId, artifactId: packId,
        bodyVersion, plainKind: ASSET_PACK_ARTIFACT_KIND_V1 });
    return bytes ? decodeRegistryAssetPackBodyV1(bytes) : null;
}

export function registerExactAssetReadRoutes(app: Fastify, readPublishedPack: ReadPublishedPack): void {
    for (const purpose of ['store', 'message'] as const) {
        const path = purpose === 'store'
            ? `${COMMUNITY_INDEX_HTTP_PATH_V1}/listings/:packId/versions/:version/assets/:assetId`
            : `${COMMUNITY_INDEX_HTTP_PATH_V1}/assets/:packId/versions/:version/:assetId`;
        app.get(path, { schema: { params: z.strictObject({ packId: z.string(), version: z.string(), assetId: z.string() }) } },
            async (request, reply) => {
                const { packId, version, assetId } = request.params;
                const artifactAddress = ArtifactCreateIdV1Schema.safeParse(packId).success;
                reply.header('Cache-Control', 'no-store');
                let pack: RegistryAssetPackPayloadV1 | null = null;
                if (artifactAddress && purpose === 'message') {
                    const auth = await verifyRequestPrincipal({ authorizationHeader: request.headers.authorization,
                        allowLegacyHomeToken: true, readEnv: () => readRequestHomeLoginEligibilityEnv(request) });
                    if (auth.status === 'verified' && !isRestrictedAuthTokenDeniedForRoute({ authTokenKind: auth.principal.kind })) {
                        pack = await readPlainArtifactPack(auth.principal.accountId, packId, version);
                    }
                } else if (!artifactAddress && await isServerFeatureEnabledForHome('communityIndex', { request })) {
                    pack = await inReadSnapshot(tx => readPublishedPack(tx, { packId, version, allowRetained: purpose === 'message' }));
                }
                const member = readRegistryAssetMemberBytesV1(pack, { version, assetId });
                if (!member) return reply.code(404).send({ kind: 'unavailable' });

                const bytes = Buffer.from(member.bytes);
                reply.header('X-Content-Type-Options', 'nosniff')
                    .header('Content-Security-Policy', "sandbox; default-src 'none'; style-src 'unsafe-inline'")
                    .type(member.mediaType);
                if (!artifactAddress) {
                    const etag = makeHttpEntityTag(bytes);
                    reply.header('Cache-Control', 'public, no-cache, must-revalidate').header('ETag', etag);
                    if (matchesHttpIfNoneMatch(request.headers['if-none-match'], etag)) return reply.code(304).send();
                }
                return reply.send(bytes);
            });
    }
}
