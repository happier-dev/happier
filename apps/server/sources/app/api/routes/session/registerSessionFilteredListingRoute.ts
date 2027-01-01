import { readRequestHomeEnv } from '@/app/home/settings/requestHomeEnv';
import { SESSION_LIST_ACTION_ID_V1, SESSION_TRANSCRIPT_GET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { isApiTokenGrantActionAllowedV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { SessionEmbedFilteredListResponseV1Schema, SessionListQueryResponseV1Schema, SessionRuntimeManagedSubtreeListResponseV1Schema } from '@happier-dev/protocol/sessions/listing/response';
import { SessionListQueryV1Schema, SessionListUnavailableQueryV1Schema } from '@happier-dev/protocol/sessions/listing/query';
import { z } from 'zod/mini';
import { projectSessionTurnWaitingHttpResponse } from '@/app/clientCompatibility/sessionTurnWaitingCompatibility';

import { resolveApiHotEndpointRateLimit } from '@/app/api/utils/apiRateLimitCatalog';
import { readAccountStoredContentCompatibilityForHttpRequest } from '@/app/clientCompatibility/accountStoredContentCompatibility';
import { createServerFeatureGatePreHandler } from '@/app/features/catalog/serverFeatureGate';
import {
    createSessionMetadataListRepresentabilityWhere,
    createSessionMetadataPrivacyUpgradeRequiredResponse,
    isSessionMetadataPrivacyUpgradeRequiredError,
} from '@/app/session/metadata/sessionMetadataRecipientProjection';
import {
    listSessionsForAccount,
    SessionListInvalidCursorError,
    SessionListUnavailableQueryError,
    SessionListCredentialScopeDeniedError,
} from '@/app/session/listing/service';
import { createV2SessionListServerTiming } from '@/app/session/listing/timing';
import { type Fastify } from '../../types';
import { readSessionAccessAuthenticationFromRequest } from '@/app/session/access/sessionAccessAuthentication';

const FILTERED_LISTING_UNAVAILABLE_RESPONSE_SCHEMA = z.union([
    z.strictObject({ error: z.literal('not_found') }),
    SessionListUnavailableQueryV1Schema,
]);
const FILTERED_LISTING_METADATA_UPGRADE_RESPONSE_SCHEMA = z.strictObject({
    error: z.literal('Session metadata privacy upgrade required'),
    code: z.literal('metadata_privacy_upgrade_required'),
});
const FILTERED_LISTING_INVALID_CURSOR_RESPONSE_SCHEMA = z.strictObject({
    error: z.literal('Invalid cursor format'),
});

const EMBED_FILTERED_LISTING_QUERY_SCHEMA = z.pick(z.strictObject(SessionListQueryV1Schema.shape), {
    v: true, storage: true, includeInactive: true, scope: true, attention: true, audiences: true,
    tagIds: true, folderIds: true, cursor: true, limit: true,
}).check(z.refine(query => query.scope === 'all_accessible' && query.attention === 'any'
    && query.audiences.include.length === 0 && query.audiences.exclude.length === 0
    && ((query.folderIds?.length ?? 0) > 0 || query.tagIds.include.length > 0)));

const FILTERED_LISTING_FORBIDDEN_RESPONSE_SCHEMA = z.strictObject({ error: z.enum(['present_user_required', 'credential_scope_denied']) });

/** The route stays unavailable until the canonical feature catalog enables it. */
export function registerSessionFilteredListingRoute(app: Fastify): void {
    app.post<{
        Body: z.infer<typeof SessionListQueryV1Schema>;
        Reply: NonNullable<Awaited<ReturnType<typeof listSessionsForAccount>>>
            | z.infer<typeof FILTERED_LISTING_INVALID_CURSOR_RESPONSE_SCHEMA>
            | z.infer<typeof FILTERED_LISTING_FORBIDDEN_RESPONSE_SCHEMA>
            | z.infer<typeof FILTERED_LISTING_UNAVAILABLE_RESPONSE_SCHEMA>
            | z.infer<typeof FILTERED_LISTING_METADATA_UPGRADE_RESPONSE_SCHEMA>;
    }>('/v2/sessions/query', {
        preSerialization: projectSessionTurnWaitingHttpResponse,
        preHandler: [
            createServerFeatureGatePreHandler('sessions.filteredListing'),
            app.authenticate,
        ],
        schema: {
            body: SessionListQueryV1Schema,
            response: {
                200: z.union([SessionListQueryResponseV1Schema, SessionRuntimeManagedSubtreeListResponseV1Schema,
                    SessionEmbedFilteredListResponseV1Schema]),
                400: FILTERED_LISTING_INVALID_CURSOR_RESPONSE_SCHEMA,
                403: FILTERED_LISTING_FORBIDDEN_RESPONSE_SCHEMA,
                404: FILTERED_LISTING_UNAVAILABLE_RESPONSE_SCHEMA,
                409: FILTERED_LISTING_METADATA_UPGRADE_RESPONSE_SCHEMA,
            },
        },
        config: {
            rateLimit: resolveApiHotEndpointRateLimit(process.env, 'sessions.list'),
            allowApiToken: true,
            allowScopedApiToken: true,
            restrictedCredentialBinding: { scope: 'session_managed_subtree', session: 'body.underSessionId' },
        },
    }, async (request, reply) => {
        const principal = request.externalActionExecutionAuthorized ? undefined : request.apiTokenPrincipal;
        if (principal && (principal.parentTokenId !== null || principal.embedConfig === null
            || !isApiTokenGrantActionAllowedV1(principal.grant, SESSION_LIST_ACTION_ID_V1)
            || !isApiTokenGrantActionAllowedV1(principal.grant, SESSION_TRANSCRIPT_GET_ACTION_ID_V1)
            || !EMBED_FILTERED_LISTING_QUERY_SCHEMA.safeParse(request.body).success)) {
            return reply.code(403).send({ error: 'credential_scope_denied' });
        }
        const timing = createV2SessionListServerTiming(request);
        try {
            const payload = await listSessionsForAccount({
                userId: request.userId,
                authentication: readSessionAccessAuthenticationFromRequest(request),
                source: principal ? { kind: 'embed', query: request.body, embedTokenId: principal.credentialId }
                    : { kind: 'query', query: request.body },
                retentionEnv: await readRequestHomeEnv(request),
                timing,
                rowRepresentabilityWhere: createSessionMetadataListRepresentabilityWhere(
                    readAccountStoredContentCompatibilityForHttpRequest(request),
                ),
            });
            if (!payload) return;
            timing.apply(reply);
            if (principal) return reply.send(SessionEmbedFilteredListResponseV1Schema.parse(payload));
            if (request.sessionRuntimePrincipal) return reply.send(SessionRuntimeManagedSubtreeListResponseV1Schema.parse(payload));
            return reply.send(payload);
        } catch (error) {
            if (error instanceof SessionListCredentialScopeDeniedError) {
                return reply.code(403).send({ error: error.code });
            }
            if (error instanceof SessionListInvalidCursorError) {
                return reply.code(400).send({ error: 'Invalid cursor format' });
            }
            if (error instanceof SessionListUnavailableQueryError) {
                return reply.code(404).send({
                    error: 'not_found',
                    code: 'filtered_session_listing_unavailable',
                    reason: error.reason,
                });
            }
            if (isSessionMetadataPrivacyUpgradeRequiredError(error)) {
                return reply.code(409).send(createSessionMetadataPrivacyUpgradeRequiredResponse());
            }
            throw error;
        }
    });
}
