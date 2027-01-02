import { KeyChallengeV2IssueResponseSchema, canonicalizeKeyChallengeV2AudienceOrigin } from '@happier-dev/protocol/auth/keyChallenge';
import { createNativeEmailProvisionContinuationV1, NATIVE_AUTH_EMAIL_PROVISION_PATH_V1, NativeEmailPasswordProvisionResponseV1Schema, type NativeAccountAdmissionV1, type NativeEmailPasswordProvisionResponseV1 } from '@happier-dev/protocol/auth/nativeAuthEmailRoutes';
import { encodePasswordCredentialFieldV1 } from '@happier-dev/protocol/auth/accountPasswordCredential';
import type { HostedTermsAcceptance } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { z } from 'zod/mini';

import { enrollCreatedAccountServicePq } from '@/auth/flows/enrollCreatedAccountPq';
import { authChallengeProofV3, readReportedHomeAddress } from '@/auth/flows/challenge';
import { confirmAlternateIssuedHomeAddress, prepareHomeChallengePath, readContactedHomeAddress } from '@/auth/flows/homeAddressTrust';
import { buildContentKeyBinding } from '@/auth/oauth/contentKeyBinding';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { encodeBase64 } from '@/encryption/base64';
import { getRandomBytesAsync } from '@/platform/cryptoRandom';
import { createServerFetchAtEndpoint, type ServerFetch } from '@/sync/http/client';
import { assertSameHomeAnswers } from '@/sync/runtime/connectivity/serverReachabilitySupervisorPool';
import { HappyError } from '@/utils/errors/errors';

import type { EmailPasswordLoginTarget } from './loginEmailPassword';
import { preparePasswordCredentialMaterialV1, preparePasswordSignInKey } from './preparePasswordCredential';

export type EmailPasswordProvisionInput = Readonly<{
    target: EmailPasswordLoginTarget;
    email: string;
    password: string;
    /** Exactly the mode the Home's effective `provision` action admits. */
    accountMode: 'plain' | 'e2ee';
    admission: NativeAccountAdmissionV1;
    termsAcceptance?: HostedTermsAcceptance;
    signal?: AbortSignal;
    isCurrent?: () => boolean;
    /** Create the Account for account-service sign-in: the server answers with its Directory credential. */
    credentialTarget?: 'account_directory';
}>;

export type EmailPasswordProvisionResult = Readonly<{
    credentials: AuthCredentials;
    accountId: string;
    teamId: string | null;
    /** Present for E2EE only: the one canonical recovery key to disclose. */
    recoverySecret: Uint8Array | null;
}>;

async function postProvision(request: ServerFetch, body: unknown): Promise<NativeEmailPasswordProvisionResponseV1> {
    const response = await request(NATIVE_AUTH_EMAIL_PROVISION_PATH_V1, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    }, { includeAuth: false, retry: 'none' });
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) {
        const parsed = z.object({ error: z.string() }).safeParse(payload);
        throw new HappyError('Account creation failed', response.status >= 500 || response.status === 429, {
            kind: response.status >= 500 ? 'server' : 'auth',
            status: response.status,
            ...(parsed.success ? { code: parsed.data.error } : {}),
        });
    }
    return NativeEmailPasswordProvisionResponseV1Schema.parse(payload);
}

/**
 * Create one fresh native email/password Account in the exact requested mode.
 *
 * Everything the Home must verify — mailbox proof, admission bearer, signing
 * proof and content-key binding — is prepared here and committed by the Home's
 * single atomic fresh-Account transaction. Once it succeeds, enroll the Account
 * Service's recipient and signing keys before returning the new credential.
 */
export async function provisionEmailPasswordAccount(
    input: EmailPasswordProvisionInput,
): Promise<EmailPasswordProvisionResult> {
    const assertCurrent = () => {
        if (input.signal?.aborted || input.isCurrent?.() === false) {
            const error = new Error('Account creation cancelled');
            error.name = 'AbortError';
            throw error;
        }
    };
    assertCurrent();
    const endpointRequest = createServerFetchAtEndpoint({
        ...input.target,
        credentials: null,
        ...(input.signal ? { signal: input.signal } : {}),
    });
    const requestWithHomeIdentity: ServerFetch = async (path, init, options) => {
        assertCurrent();
        // As in `loginEmailPassword`: another machine may have this address by now.
        if (!input.target.homeCarrier) {
            await assertSameHomeAnswers({
                serverUrl: input.target.canonicalServerUrl,
                runtimeOrigin: input.target.runtimeOrigin || input.target.endpointUrl,
                serverIdentityId: input.target.serverIdentityId,
                ...(input.signal ? { signal: input.signal } : {}),
            });
            assertCurrent();
        }
        return endpointRequest(path, init, options);
    };
    const request: ServerFetch = async (path, init, options) => {
        const response = await requestWithHomeIdentity(path, init, options);
        assertCurrent();
        return response;
    };

    if (input.accountMode === 'plain') {
        const passwordKey = await preparePasswordSignInKey(input.password, input.signal);
        const created = await postProvision(request, {
            v: 1,
            email: input.email,
            admission: input.admission,
            ...(input.termsAcceptance ? { termsAcceptance: input.termsAcceptance } : {}),
            account: { mode: 'plain', ...passwordKey },
            ...(input.credentialTarget ? { credentialTarget: input.credentialTarget } : {}),
        });
        return {
            credentials: { token: created.token },
            accountId: created.accountId,
            teamId: created.teamId,
            recoverySecret: null,
        };
    }

    const secret = await getRandomBytesAsync(32);
    let succeeded = false;
    try {
        const prepared = await preparePasswordCredentialMaterialV1({
            password: input.password,
            secret,
            ...(input.signal ? { signal: input.signal } : {}),
        });
        assertCurrent();
        const operation = createNativeEmailProvisionContinuationV1(input);
        if (!operation) throw new HappyError('Account creation failed', false, { kind: 'auth' });
        const credentialKind = input.credentialTarget ?? 'account';
        const origin = canonicalizeKeyChallengeV2AudienceOrigin(input.target.addressAnchorUrl);
        if (!origin) throw new HappyError('Account creation failed', false, { kind: 'config' });
        const expectedAudience = { origin, serverIdentityId: input.target.serverIdentityId };
        const contactedAddress = credentialKind === 'account' ? readContactedHomeAddress(endpointRequest, input.target.homeCarrier) : null;
        const readReportedAddress = () => readReportedHomeAddress(request);
        const challengePath = await prepareHomeChallengePath(
            '/v1/auth/challenge', contactedAddress, origin, readReportedAddress,
        );
        const issueResponse = await request(challengePath, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ continuation: operation }),
        }, { includeAuth: false, retry: 'none' });
        if (!issueResponse.ok) {
            throw new HappyError('Account creation failed', issueResponse.status >= 500, {
                kind: 'auth', status: issueResponse.status,
            });
        }
        const challenge = KeyChallengeV2IssueResponseSchema.parse(await issueResponse.json());
        const acceptAlternateOrigin =
            challenge.audience.origin !== expectedAudience.origin
            && await confirmAlternateIssuedHomeAddress({
                issued: challenge.audience,
                expected: expectedAudience,
                contactedAddress,
            });
        assertCurrent();
        const assertion = await authChallengeProofV3(secret, {
            proofSuite: "ed25519", purpose: operation.kind, credentialKind,
            challenge,
            expectedAudience,
            readReportedAddress,
            continuation: { operation, credentialKind },
            ...(acceptAlternateOrigin ? { acceptAlternateOrigin: true } : {}),
        });
        const binding = await buildContentKeyBinding(secret);
        assertCurrent();
        // Keep a confirmed provision answer even if the operation was cancelled while it was arriving.
        const directory = input.credentialTarget === 'account_directory';
        const created = await postProvision(directory ? requestWithHomeIdentity : request, {
            v: 1,
            email: input.email,
            admission: input.admission,
            ...(input.termsAcceptance ? { termsAcceptance: input.termsAcceptance } : {}),
            account: {
                mode: 'e2ee',
                authKey: prepared.authKey,
                envelope: prepared.envelope,
                proof: {
                    challengeId: challenge.challengeId,
                    proofSuite: 'ed25519',
                    publicKey: encodeBase64(assertion.publicKey),
                    signature: encodeBase64(assertion.signature),
                    contentPublicKey: binding.contentPublicKey,
                    contentPublicKeySig: binding.contentPublicKeySig,
                },
            },
            ...(input.credentialTarget ? { credentialTarget: input.credentialTarget } : {}),
        });
        if (directory) {
            try {
                await enrollCreatedAccountServicePq({
                    ...input.target, credentials: { token: created.token }, signal: input.signal,
                }, {
                    homeId: input.target.serverIdentityId,
                    accountId: created.accountId,
                    recoverySecret: secret,
                    credentialIsCurrent: async () => input.signal?.aborted !== true && input.isCurrent?.() !== false,
                    signal: input.signal,
                });
                assertCurrent();
            } catch (error) {
                try {
                    const { discloseProvisionedRecoveryKey } = await import('@/components/account/auth/completeHomeCredentialAuthentication');
                    await discloseProvisionedRecoveryKey(secret, {
                        kind: 'account_service', serverIdentityId: input.target.serverIdentityId,
                    }, false);
                } catch {
                    // Recovery-key disclosure cannot replace an enrollment failure.
                }
                throw error;
            }
        }
        succeeded = true;
        return {
            credentials: { token: created.token, secret: encodePasswordCredentialFieldV1(secret) },
            accountId: created.accountId,
            teamId: created.teamId,
            recoverySecret: secret,
        };
    } finally {
        if (!succeeded) secret.fill(0);
    }
}
