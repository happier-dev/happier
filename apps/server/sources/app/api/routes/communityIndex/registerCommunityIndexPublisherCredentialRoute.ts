import { z } from 'zod/mini';
import { AccountDirectoryRouteErrorResponseV1Schema } from '@happier-dev/protocol/auth/accountDirectory';
import { COMMUNITY_INDEX_PUBLISH_SCOPE_V1 } from '@happier-dev/protocol/auth/authToken';
import {
    COMMUNITY_INDEX_PUBLISHER_CREDENTIAL_HTTP_PATH_V1,
    CommunityIndexPublisherCredentialV1Schema,
} from '@happier-dev/protocol/registries';

import type { Fastify } from '@/app/api/types';
import { resolveApiHotEndpointRateLimit } from '@/app/api/utils/apiRateLimitCatalog';
import { AccountRouteAuthenticationForbiddenResponseSchema } from '@/app/api/utils/enableAuthentication';
import { auth, AccountSignInMissingError } from '@/app/auth/auth';
import { createServerFeatureGatePreHandler } from '@/app/features/catalog/serverFeatureGate';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';

export function registerCommunityIndexPublisherCredentialRoute(app: Fastify): void {
    app.post(COMMUNITY_INDEX_PUBLISHER_CREDENTIAL_HTTP_PATH_V1, {
        config: {
            allowAccountDirectoryToken: true,
            rateLimit: resolveApiHotEndpointRateLimit(process.env, 'accountDirectory.mutate'),
        },
        preHandler: [createServerFeatureGatePreHandler('communityIndex'), app.authenticate],
        schema: { response: {
            200: CommunityIndexPublisherCredentialV1Schema,
            401: AccountDirectoryRouteErrorResponseV1Schema,
            403: z.union([
                z.strictObject({ error: z.literal('directory_sign_in_required') }),
                AccountDirectoryRouteErrorResponseV1Schema,
                AccountRouteAuthenticationForbiddenResponseSchema,
            ]),
        } },
    }, async (request, reply) => {
        if (request.authTokenKind !== 'account_directory' || !request.authSignInId) {
            return reply.code(403).send({ error: 'directory_sign_in_required' });
        }
        try {
            const token = await auth.createToken(request.userId, {
                communityIndexPublisher: {
                    issuerKind: 'cloud_account_service',
                    issuerServerIdentityId: await getOrCreateServerIdentityId(process.env),
                    scope: COMMUNITY_INDEX_PUBLISH_SCOPE_V1,
                },
            }, {
                kind: 'community_index_publisher', authority: 'account_automation',
                signIn: { existing: request.authSignInId },
            });
            return reply.header('Cache-Control', 'no-store').send({ token });
        } catch (error) {
            if (error instanceof AccountSignInMissingError) return reply.code(401).send({ error: 'invalid_token' });
            throw error;
        }
    });
}
