import type { FastifyReply } from 'fastify';
import { ArtifactCreateIdV1Schema } from '@happier-dev/protocol/artifacts/artifactIdV1';
import { ASSET_PACK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { COMMUNITY_INDEX_HTTP_PATH_V1, COMMUNITY_INDEX_LISTING_MEDIA_HTTP_ROUTE_V1, CommunityIndexListingMediaParamsV1Schema,
    decodeRegistryAssetPackBodyV1, readRegistryAssetArtifactVersionV1,
    readRegistryAssetMemberBytesV1, type RegistryAssetPackPayloadV1 } from '@happier-dev/protocol/registries';
import { z } from 'zod/mini';

import { isRestrictedAuthTokenDeniedForRoute } from '@/app/api/utils/apiTokenRouteAdmission';
import { verifyRequestPrincipal } from '@/app/api/utils/verifyRequestPrincipal';
import { readPlainArtifactRevisionBlob } from '@/app/artifacts/artifactBlobService';
import type { PublishedCommunityAssetMemberReadResult, readCommunityIndexListingMediaInTx } from '@/app/communityIndex/read';
import { isServerFeatureEnabledForHome } from '@/app/features/catalog/serverFeatureGate';
import { readRequestHomeLoginEligibilityEnv } from '@/app/home/settings/requestHomeEnv';
import { readSessionAccessAuthenticationFromRequest, type SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { inReadSnapshot, type Tx } from '@/storage/inTx';
import type { Fastify } from '../../types';

type ReadPublishedAssetMember = (tx: Tx, input: Readonly<{
    packId: string;
    version: string;
    assetId: string;
    allowRetained: boolean;
    ifNoneMatch?: string | string[] | undefined;
}>) => Promise<PublishedCommunityAssetMemberReadResult>;

async function readPlainArtifactPack(accountId: string, authentication: SessionAccessAuthentication, packId: string, version: string): Promise<RegistryAssetPackPayloadV1 | null> {
    const bodyVersion = readRegistryAssetArtifactVersionV1(version);
    if (bodyVersion === null) return null;
    const bytes = await readPlainArtifactRevisionBlob({ actorAccountId: accountId, authentication, artifactId: packId,
        bodyVersion, plainKind: ASSET_PACK_ARTIFACT_KIND_V1 });
    return bytes ? decodeRegistryAssetPackBodyV1(bytes) : null;
}

const unavailable = { status: 'unavailable' } as const;

function sendPublishedExactAsset(reply: FastifyReply, result: PublishedCommunityAssetMemberReadResult) {
    if (result.status === 'unavailable') {
        return reply.header('Cache-Control', 'no-store').code(404).send({ kind: 'unavailable' });
    }
    reply.header('X-Content-Type-Options', 'nosniff')
        .header('Content-Security-Policy', "sandbox; default-src 'none'; style-src 'unsafe-inline'")
        .type(result.mediaType)
        .header('Cache-Control', 'public, no-cache, must-revalidate')
        .header('ETag', result.etag);
    if (result.status === 'not_modified') return reply.code(304).send();
    return reply.send(Buffer.from(result.bytes));
}

export function registerExactAssetReadRoutes(
    app: Fastify, readPublishedAssetMember: ReadPublishedAssetMember, readListingMedia: typeof readCommunityIndexListingMediaInTx,
): void {
    app.get(COMMUNITY_INDEX_LISTING_MEDIA_HTTP_ROUTE_V1, { schema: { params: CommunityIndexListingMediaParamsV1Schema } },
        async (request, reply) => {
            if (!await isServerFeatureEnabledForHome('communityIndex', { request })) return sendPublishedExactAsset(reply, unavailable);
            const result = await inReadSnapshot(tx => readListingMedia(tx, {
                ...request.params, ifNoneMatch: request.headers['if-none-match'],
            }));
            return sendPublishedExactAsset(reply, result);
        });
    for (const purpose of ['store', 'message'] as const) {
        const path = purpose === 'store'
            ? `${COMMUNITY_INDEX_HTTP_PATH_V1}/listings/:packId/versions/:version/assets/:assetId`
            : `${COMMUNITY_INDEX_HTTP_PATH_V1}/assets/:packId/versions/:version/:assetId`;
        app.get(path, { schema: { params: z.strictObject({ packId: z.string(), version: z.string(), assetId: z.string() }) } },
            async (request, reply) => {
                const { packId, version, assetId } = request.params;
                const artifactAddress = ArtifactCreateIdV1Schema.safeParse(packId).success;
                reply.header('Cache-Control', 'no-store');
                if (artifactAddress && purpose === 'message') {
                    const auth = await verifyRequestPrincipal({ authorizationHeader: request.headers.authorization,
                        allowLegacyHomeToken: true, readEnv: () => readRequestHomeLoginEligibilityEnv(request) });
                    const pack = auth.status === 'verified' && auth.principal.authority !== 'session_runtime' && !isRestrictedAuthTokenDeniedForRoute({ authTokenKind: auth.principal.kind })
                        ? await readPlainArtifactPack(auth.principal.accountId, readSessionAccessAuthenticationFromRequest({
                            authAuthority: auth.principal.authority, authTokenAuthenticationEvidence: auth.principal.authenticationEvidence }), packId, version)
                        : null;
                    const member = readRegistryAssetMemberBytesV1(pack, { version, assetId });
                    if (!member) return reply.code(404).send({ kind: 'unavailable' });
                    reply.header('X-Content-Type-Options', 'nosniff')
                        .header('Content-Security-Policy', "sandbox; default-src 'none'; style-src 'unsafe-inline'")
                        .type(member.mediaType);
                    return reply.send(Buffer.from(member.bytes));
                }
                if (!artifactAddress && await isServerFeatureEnabledForHome('communityIndex', { request })) {
                    const result = await inReadSnapshot(tx => readPublishedAssetMember(tx, {
                        packId, version, assetId, allowRetained: purpose === 'message', ifNoneMatch: request.headers['if-none-match'],
                    }));
                    return sendPublishedExactAsset(reply, result);
                }
                return reply.code(404).send({ kind: 'unavailable' });
            });
    }
}
