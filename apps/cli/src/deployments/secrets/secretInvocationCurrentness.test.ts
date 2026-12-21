import { describe, expect, it, vi } from 'vitest';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import {
    ExternalActionExecutionAuthorizationV1Schema,
    type ExternalActionExecutionAuthorizationV1,
} from '@happier-dev/protocol/actions/externalActionApi';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { prepareApiTokenDeploymentAccountProjection } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { readDeploymentAuthorizationFailure } from '../deploymentAuthorizationFailure';
import { assertDeploymentSecretInvocationCurrent } from './secretInvocationCurrentness';

const accountId = 'account-owner';
const tokenId = '11111111-1111-4111-8111-111111111111';

function createSignedTokenAuthorization(isCurrent: () => Promise<boolean>): ExternalActionExecutionAuthorizationV1 {
    return {
        ...ExternalActionExecutionAuthorizationV1Schema.parse({
            v: 1,
            token: 'signed-execution',
            binding: {
                serverIdentityId: 'srv_home',
                accountId,
                principalId: accountId,
                credentialId: tokenId,
                grant: API_TOKEN_FULL_GRANT_V1,
                accountEncryptionMode: 'plain',
                machineId: 'machine-a',
                installationId: 'installation-a',
                custodianAccountId: accountId,
                actionId: 'action.invoke',
                requestId: 'request-1',
                requestEnvelopeDigest: 'a'.repeat(43),
                target: { kind: 'machine', machineId: 'machine-a' },
            },
        }),
        requesterHttpProjection: {
            accountId,
            serverId: 'srv_home',
            serverIdentityId: 'srv_home',
            serverHttpBaseUrl: 'https://token.test',
            accountEncryptionMode: 'plain',
            isCurrent,
            createRequestHeaders: async () => ({ 'x-test-root': 'signed' }),
        },
    };
}

describe('assertDeploymentSecretInvocationCurrent', () => {
    it('checks the shared HTTP projection once per preflight on the signed token path', async () => {
        const httpIsCurrent = vi.fn(async () => true);
        const authorization = createSignedTokenAuthorization(httpIsCurrent);
        const prepared = await prepareApiTokenDeploymentAccountProjection(authorization, undefined, { metadataOnly: true });
        if (!prepared) throw new Error('Expected token account projection');
        try {
            expect(httpIsCurrent).toHaveBeenCalledTimes(0);
            await assertDeploymentSecretInvocationCurrent({ externalActionExecutionAuthorization: authorization });
            expect(httpIsCurrent).toHaveBeenCalledTimes(1);
        } finally {
            prepared.dispose();
        }
    });

    it('maps disposed token custody to requester_account_not_current without calling transport', async () => {
        const httpIsCurrent = vi.fn(async () => true);
        const authorization = createSignedTokenAuthorization(httpIsCurrent);
        const prepared = await prepareApiTokenDeploymentAccountProjection(authorization, undefined, { metadataOnly: true });
        if (!prepared) throw new Error('Expected token account projection');
        prepared.dispose();

        const error = await assertDeploymentSecretInvocationCurrent({ externalActionExecutionAuthorization: authorization })
            .catch((caught: unknown) => caught);
        expect(readDeploymentAuthorizationFailure(error)).toMatchObject({
            errorCode: 'action_forbidden',
            error: 'action_forbidden (requester_account_not_current)',
        });
        expect(httpIsCurrent).toHaveBeenCalledTimes(0);
    });

    it('maps aborted preparation custody to requester_account_not_current without calling transport', async () => {
        const httpIsCurrent = vi.fn(async () => true);
        const authorization = createSignedTokenAuthorization(httpIsCurrent);
        const prepController = new AbortController();
        const prepared = await prepareApiTokenDeploymentAccountProjection(
            authorization,
            prepController.signal,
            { metadataOnly: true },
        );
        if (!prepared) throw new Error('Expected token account projection');
        try {
            prepController.abort();
            const error = await assertDeploymentSecretInvocationCurrent({ externalActionExecutionAuthorization: authorization })
                .catch((caught: unknown) => caught);
            expect(readDeploymentAuthorizationFailure(error)).toMatchObject({
                errorCode: 'action_forbidden',
                error: 'action_forbidden (requester_account_not_current)',
            });
            expect(httpIsCurrent).toHaveBeenCalledTimes(0);
        } finally {
            prepared.dispose();
        }
    });

    it('maps stale token transport to requester_http_not_current with a single projection call', async () => {
        const httpIsCurrent = vi.fn(async () => false);
        const authorization = createSignedTokenAuthorization(httpIsCurrent);
        const prepared = await prepareApiTokenDeploymentAccountProjection(authorization, undefined, { metadataOnly: true });
        if (!prepared) throw new Error('Expected token account projection');
        try {
            const error = await assertDeploymentSecretInvocationCurrent({ externalActionExecutionAuthorization: authorization })
                .catch((caught: unknown) => caught);
            expect(readDeploymentAuthorizationFailure(error)).toMatchObject({
                errorCode: 'action_forbidden',
                error: 'action_forbidden (requester_http_not_current)',
            });
            expect(httpIsCurrent).toHaveBeenCalledTimes(1);
        } finally {
            prepared.dispose();
        }
    });

    it('maps pre-aborted and in-flight cancellation to cancelled', async () => {
        const preAborted = new AbortController();
        preAborted.abort();
        const httpIsCurrent = vi.fn(async () => true);
        const authorization = createSignedTokenAuthorization(httpIsCurrent);
        const prepared = await prepareApiTokenDeploymentAccountProjection(authorization, undefined, { metadataOnly: true });
        if (!prepared) throw new Error('Expected token account projection');
        try {
            const earlyError = await assertDeploymentSecretInvocationCurrent(
                { externalActionExecutionAuthorization: authorization },
                preAborted.signal,
            ).catch((caught: unknown) => caught);
            expect(parseActionExecuteFailure(earlyError)).toMatchObject({
                ok: false,
                errorCode: 'cancelled',
                error: 'cancelled',
            });
            expect(httpIsCurrent).toHaveBeenCalledTimes(0);

            const inFlight = new AbortController();
            httpIsCurrent.mockImplementationOnce(async () => {
                inFlight.abort();
                return true;
            });
            const inFlightError = await assertDeploymentSecretInvocationCurrent(
                { externalActionExecutionAuthorization: authorization },
                inFlight.signal,
            ).catch((caught: unknown) => caught);
            expect(parseActionExecuteFailure(inFlightError)).toMatchObject({
                ok: false,
                errorCode: 'cancelled',
                error: 'cancelled',
            });
            expect(httpIsCurrent).toHaveBeenCalledTimes(1);
        } finally {
            prepared.dispose();
        }
    });

    it('preserves independent custody and transport refusals for non-token projections', async () => {
        const accountIsCurrent = vi.fn(async () => false);
        const httpIsCurrent = vi.fn(async () => true);
        const base = createSignedTokenAuthorization(httpIsCurrent);
        const authorization: ExternalActionExecutionAuthorizationV1 = {
            ...base,
            requesterAccountProjection: {
                accountId,
                serverId: 'srv_home',
                accountEncryptionMode: 'plain',
                isCurrent: accountIsCurrent,
                projectAccountRowCipher: { open: () => { throw new Error('unused'); } },
                readArtifact: async () => null,
            },
        };

        const custodyError = await assertDeploymentSecretInvocationCurrent({ externalActionExecutionAuthorization: authorization })
            .catch((caught: unknown) => caught);
        expect(readDeploymentAuthorizationFailure(custodyError)).toMatchObject({
            errorCode: 'action_forbidden',
            error: 'action_forbidden (requester_account_not_current)',
        });
        expect(accountIsCurrent).toHaveBeenCalledTimes(1);
        expect(httpIsCurrent).toHaveBeenCalledTimes(0);

        accountIsCurrent.mockResolvedValue(true);
        httpIsCurrent.mockResolvedValue(false);
        const transportError = await assertDeploymentSecretInvocationCurrent({ externalActionExecutionAuthorization: authorization })
            .catch((caught: unknown) => caught);
        expect(readDeploymentAuthorizationFailure(transportError)).toMatchObject({
            errorCode: 'action_forbidden',
            error: 'action_forbidden (requester_http_not_current)',
        });
        expect(accountIsCurrent).toHaveBeenCalledTimes(2);
        expect(httpIsCurrent).toHaveBeenCalledTimes(1);
    });

    it('preserves existing requesterAccountProjection.isCurrent() semantics for direct callers', async () => {
        let transportLive = true;
        const httpIsCurrent = vi.fn(async () => transportLive);
        const authorization = createSignedTokenAuthorization(httpIsCurrent);
        const prepared = await prepareApiTokenDeploymentAccountProjection(authorization, undefined, { metadataOnly: true });
        if (!prepared) throw new Error('Expected token account projection');
        try {
            expect(await authorization.requesterAccountProjection!.isCurrent()).toBe(true);
            transportLive = false;
            expect(await authorization.requesterAccountProjection!.isCurrent()).toBe(false);
            transportLive = true;
            prepared.dispose();
            expect(await authorization.requesterAccountProjection!.isCurrent()).toBe(false);
        } finally {
            prepared.dispose();
        }
    });
});
