import {
    ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1,
    ACCOUNT_REFRESH_BOOTSTRAP_HTTP_PATH_V1,
    AccountRefreshCredentialErrorV1Schema,
    AccountRefreshCredentialRequestV1Schema,
    AccountRefreshCredentialResponseV1Schema,
} from '@happier-dev/protocol/auth/refreshCredential';
import { auth } from '@/app/auth/auth';
import { RefreshCredentialBootstrapRefusedError, renewRefreshCredentialInTx } from '@/app/auth/refreshCredentials';
import { readBearerCredential } from '@/app/api/utils/verifyRequestPrincipal';
import { resolveApiHotEndpointRateLimit } from '@/app/api/utils/apiRateLimitCatalog';
import { eventRouter } from '@/app/events/eventRouter';
import { inTx } from '@/storage/inTx';
import type { Fastify } from '../../types';

export function registerRefreshCredentialRoute(app: Fastify): void {
    app.post(ACCOUNT_REFRESH_BOOTSTRAP_HTTP_PATH_V1, {
        config: { rateLimit: resolveApiHotEndpointRateLimit(process.env, 'auth.keyChallenge.redeem') },
        schema: { response: { 200: AccountRefreshCredentialResponseV1Schema, 401: AccountRefreshCredentialErrorV1Schema } },
    }, async (request, reply) => {
        const bearer = readBearerCredential(request.headers.authorization);
        const current = bearer ? await auth.verifyTokenForRoute(bearer) : null;
        const mintedAuthority = current?.authTokenMintedAuthority;
        const signIn = current?.signIn ? { existing: current.signIn.id } as const
            : current?.legacySignIn && current.tokenEpoch !== undefined
                ? { replaces: { tokenEpoch: current.tokenEpoch } } as const : null;
        if (!current || !signIn || !mintedAuthority
            || (current.authTokenKind !== 'account' && current.authTokenKind !== 'terminal'
                && current.authTokenKind !== 'account_directory')) {
            return reply.code(401).send({ error: 'invalid_refresh_credential' });
        }
        const issued = await inTx(tx => auth.createRefreshableTokenInTx(tx, current.userId, current.extras, {
            signIn, kind: current.authTokenKind,
            authority: mintedAuthority,
            ...(current.authenticationEvidence ? { authenticationEvidence: current.authenticationEvidence } : {}),
        })).catch(error => {
            if (error instanceof RefreshCredentialBootstrapRefusedError) return null;
            throw error;
        });
        if (!issued) return reply.code(401).send({ error: 'invalid_refresh_credential' });
        return reply.send(issued);
    });
    app.post(ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1, {
        config: { rateLimit: resolveApiHotEndpointRateLimit(process.env, 'auth.keyChallenge.redeem') },
        schema: {
            body: AccountRefreshCredentialRequestV1Schema,
            response: {
                200: AccountRefreshCredentialResponseV1Schema,
                401: AccountRefreshCredentialErrorV1Schema,
            },
        },
    }, async (request, reply) => {
        const result = await inTx(async tx => {
            const renewal = await renewRefreshCredentialInTx(tx, request.body.refreshCredential, new Date());
            if (renewal.status !== 'rotated' && renewal.status !== 'grace') return renewal;
            const token = await auth.createRefreshAccessTokenInTx(tx, renewal.accountId, renewal.signInId, renewal.context);
            return { status: 'renewed' as const, token, refreshCredential: renewal.credential };
        });
        if (result.status === 'revoked') eventRouter.disconnectSignInSockets(result.accountId, result.signInId);
        if (result.status !== 'renewed') return reply.code(401).send({ error: 'invalid_refresh_credential' });
        return reply.send({ token: result.token, refreshCredential: result.refreshCredential });
    });
}
