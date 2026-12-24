import { authChallenge, authChallengeProofV3 } from './challenge';
import { createAuthenticationFailure, createHomeIdentityMismatchFailure, createKeySignInUnavailableFailure } from './authenticationFailure';
import { discoverAccountProofSuite } from './discoverAccountProofSuite';
import { confirmAlternateIssuedHomeAddress } from './homeAddressTrust';
import { encodeBase64 } from '@/encryption/base64';
import { deriveContentPublicKey } from '@/sync/encryption/encryption';
import sodium from '@/encryption/libsodium.lib';
import {
    probeServerFeaturesAtUrl,
    type ServerFeaturesSnapshot,
} from '@/sync/api/capabilities/serverFeaturesClient';
import * as serverHttp from '@/sync/http/client';
import type { ServerFetch, ServerFetchOptions } from '@/sync/http/client';
import { bufferResponse } from '@/sync/http/bufferResponse';
import { canonicalizeKeyChallengeV2AudienceOrigin, KeyChallengeV2IssueResponseSchema, type KeyChallengeAuthRequest, type KeyChallengeProofSuite, type KeyChallengeV2IssueResponse } from '@happier-dev/protocol/auth/keyChallenge';
import { readServerEnabledBit } from '@happier-dev/protocol/features/serverEnabledBit';
import { signAccountContentKeyBindingV1 } from '@happier-dev/protocol/crypto/accountContentKeyBindingV1';
import type { TeamInvitationAccountAdmissionV1 } from '@happier-dev/protocol/auth/accountAdmission';
import type { HostedTermsAcceptance } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { HappyError } from '@/utils/errors/errors';
import type { PreparedHomeCertificateEndpoint } from '@/sync/runtime/homeClientCertificates/runtime';
import type { HomeCarrier } from '@/sync/runtime/homeCarrier';

type AuthRequest = (
    path: string,
    init?: RequestInit,
    options?: ServerFetchOptions,
) => Promise<Response>;

type AuthCredentialTarget = 'ordinary_home' | 'account_directory';

function resolveKeyAuthPaths(target: AuthCredentialTarget): Readonly<{
    challenge: string;
    redeem: string;
}> {
    return target === 'account_directory'
        ? {
            challenge: '/v1/auth/account-directory/challenge',
            redeem: '/v1/auth/account-directory',
        }
        : {
            challenge: '/v1/auth/challenge',
            redeem: '/v1/auth',
        };
}

type AuthTokenCoreParams = Readonly<{
    secret: Uint8Array;
    locator?: Uint8Array;
    expectedAccountId?: string;
    expectedServerIdentityId?: string;
    admission?: TeamInvitationAccountAdmissionV1;
    termsAcceptance?: HostedTermsAcceptance;
    requireExistingAccount?: true;
    /** Existing Account bearer carried only on the Home proof redemption. */
    replacesBearer?: string;
    /**
     * A challenge the Home already issued for this exact Account inside a
     * verified native flow. Reusing it is what carries that flow's server-owned
     * evidence into the credential; issuing a second challenge here would
     * silently downgrade the credential's recorded provenance.
     */
    issuedChallenge?: KeyChallengeV2IssueResponse;
    proofSuite: KeyChallengeProofSuite | 'discover';
    requireKeyChallengeV2: boolean;
    credentialTarget: AuthCredentialTarget;
    request: AuthRequest;
    probe: () => Promise<ServerFeaturesSnapshot>;
    resolveAudience: (features: ServerFeaturesSnapshot & { status: 'ready' }) => Readonly<{
        origin: string;
        serverIdentityId: string;
    }>;
}>;

function readObservedServerIdentityId(
    snapshot: ServerFeaturesSnapshot & { status: 'ready' },
): string | null {
    return String(
        snapshot.serverIdentityId
        ?? snapshot.features.capabilities.serverIdentity.serverIdentityId
        ?? '',
    ).trim() || null;
}


function readNestedBoolean(
    value: unknown,
    path: readonly string[],
): boolean | undefined {
    let current: unknown = value;
    for (const segment of path) {
        if (!current || typeof current !== 'object' || Array.isArray(current)) return undefined;
        current = (current as Record<string, unknown>)[segment];
    }
    return typeof current === 'boolean' ? current : undefined;
}

async function throwAuthenticationFailure(response: Pick<Response, 'status' | 'json'>, target: AuthCredentialTarget): Promise<never> {
    throw createAuthenticationFailure(response.status, await response.json().catch(() => null), target);
}

function readAuthToken(payload: unknown): string {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        throw new Error('Authentication failed: invalid auth response.');
    }
    const token = (payload as { token?: unknown }).token;
    if (typeof token !== 'string' || token.trim().length === 0) {
        throw new Error('Authentication failed: invalid auth response.');
    }
    return token;
}

/** An older Home names no Team; `null` says the invited Account's seat waits for approval. */
function readAdmittedTeamId(payload: unknown): string | null | undefined {
    const teamId = (payload as { teamId?: unknown }).teamId;
    return teamId === null || typeof teamId === 'string' ? teamId : undefined;
}

type RedeemedKeyProof = Readonly<{ homeId: string; suite: KeyChallengeProofSuite }>;

async function authGetTokenCore(params: AuthTokenCoreParams): Promise<Readonly<{
    credentials: AuthCredentials;
    admittedTeamId?: string | null;
    proof?: RedeemedKeyProof;
}>> {
    const authPaths = resolveKeyAuthPaths(params.credentialTarget);
    const serverFeaturesSnapshot = await params.probe();
    const mayUseReleasedV1Fallback =
        params.credentialTarget === 'ordinary_home'
        && params.expectedAccountId === undefined
        && params.expectedServerIdentityId === undefined
        && !params.requireKeyChallengeV2;
    // Only a Home that has no feature answer speaks the released v1 proof. A busy or unreachable
    // Home would refuse that proof as a wrong signature, so the person is asked to try again.
    if (serverFeaturesSnapshot.status === 'error'
        || (serverFeaturesSnapshot.status !== 'ready' && !mayUseReleasedV1Fallback)) {
        throw new HappyError(
            'Authentication failed: server capability probe did not return a valid response.',
            true,
            {
                kind:
                    serverFeaturesSnapshot.status === 'error'
                    && serverFeaturesSnapshot.reason === 'response_status'
                        ? 'server'
                        : 'network',
            },
        );
    }
    const readyServerFeaturesSnapshot = serverFeaturesSnapshot.status === 'ready'
        ? serverFeaturesSnapshot
        : null;
    if (readyServerFeaturesSnapshot) {
        const observedServerIdentityId = readObservedServerIdentityId(
            readyServerFeaturesSnapshot,
        );
        if (
            params.expectedServerIdentityId
            && observedServerIdentityId !== params.expectedServerIdentityId
        ) {
            // The address now answers as another Home (for example a reset server): the same
            // refusal as a challenge from another identity, so sign-in names it instead of failing bare.
            throw createHomeIdentityMismatchFailure();
        }

        // Newer servers advertise this gate under the feature payload. Older
        // servers omit it, and omission remains compatible with v1 login.
        const keyChallengeEnabledRaw = readNestedBoolean(
            readyServerFeaturesSnapshot.features,
            ['features', 'auth', 'login', 'keyChallenge', 'enabled'],
        );
        if (keyChallengeEnabledRaw === false) {
            throw createKeySignInUnavailableFailure('Authentication failed: key-challenge login is disabled on this server.');
        }
    }

    const supportsKeyChallengeV2 =
        readyServerFeaturesSnapshot?.features.capabilities.auth.keyChallenge.v2 === true;
    const requireKeyChallengeV2 =
        params.requireKeyChallengeV2
        || params.credentialTarget === 'account_directory'
        || params.proofSuite === 'ml-dsa-65';
    if (requireKeyChallengeV2 && !supportsKeyChallengeV2) {
        const message = 'Authentication failed: key-challenge v2 is required for Account-bound login.';
        // A Home that is still starting has no identity yet and can offer this a moment later.
        if (!readyServerFeaturesSnapshot || !readObservedServerIdentityId(readyServerFeaturesSnapshot)) throw new Error(message);
        throw createKeySignInUnavailableFailure(message);
    }

    const prepareBody = async (proofSuite: KeyChallengeProofSuite): Promise<KeyChallengeAuthRequest> => {
        if (supportsKeyChallengeV2 && readyServerFeaturesSnapshot) {
            let issuedChallenge = params.issuedChallenge;
            if (!issuedChallenge) {
                const issueResponse = await params.request(authPaths.challenge, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                    },
                    body: JSON.stringify(
                        params.expectedAccountId
                            ? { expectedAccountId: params.expectedAccountId }
                            : {},
                    ),
                }, { includeAuth: false });
                if (!issueResponse.ok) {
                    await throwAuthenticationFailure(issueResponse, params.credentialTarget);
                }
                let issuePayload: unknown;
                try {
                    issuePayload = await issueResponse.json();
                } catch {
                    throw new Error('Authentication failed: invalid key-challenge v2 response.');
                }
                const parsedIssue = KeyChallengeV2IssueResponseSchema.safeParse(issuePayload);
                if (!parsedIssue.success) {
                    throw new Error('Authentication failed: invalid key-challenge v2 response.');
                }
                issuedChallenge = parsedIssue.data;
            }
            const expectedAudience = params.resolveAudience(readyServerFeaturesSnapshot);
            const acceptAlternateOrigin =
                issuedChallenge.audience.origin !== expectedAudience.origin
                && await confirmAlternateIssuedHomeAddress({
                    issued: issuedChallenge.audience,
                    expected: expectedAudience,
                });
            const challengeInput = {
                challenge: issuedChallenge,
                expectedAudience,
                ...(acceptAlternateOrigin ? { acceptAlternateOrigin: true as const } : {}),
                ...(params.expectedAccountId ? { expectedAccountId: params.expectedAccountId } : {}),
                ...(params.requireExistingAccount ? { requireExistingAccount: true as const } : {}),
            };
            const credentialKind = params.credentialTarget === 'account_directory' ? 'account_directory' : 'account';
            const assertion = await authChallengeProofV3(params.secret, {
                ...challengeInput, proofSuite, purpose: credentialKind, credentialKind, locator: params.locator,
            });
            return {
                proofSuite,
                challengeId: issuedChallenge.challengeId,
                signature: encodeBase64(assertion.signature),
                publicKey: encodeBase64(assertion.publicKey),
                ...(params.expectedAccountId ? { expectedAccountId: params.expectedAccountId } : {}),
                ...(params.admission ? { admission: params.admission } : {}),
                ...(params.termsAcceptance ? { termsAcceptance: params.termsAcceptance } : {}),
                ...(params.requireExistingAccount ? { requireExistingAccount: true } : {}),
            };
        }
        const assertion = authChallenge(params.secret, params.expectedAccountId
            ? { expectedAccountId: params.expectedAccountId }
            : undefined);
        return {
            challenge: encodeBase64(assertion.challenge),
            signature: encodeBase64(assertion.signature),
            publicKey: encodeBase64(assertion.publicKey),
            ...(params.expectedAccountId ? { expectedAccountId: params.expectedAccountId } : {}),
            ...(params.admission ? { admission: params.admission } : {}),
            ...(params.termsAcceptance ? { termsAcceptance: params.termsAcceptance } : {}),
        };
    };

    // A v2 Home can repair a proven 0.2 Account's missing content-key binding
    // during ordinary secret-key sign-in, even without content-key sharing.
    // Retain the released v1 feature negotiation for older Homes.
    const supportsContentKeys = readyServerFeaturesSnapshot
        ? readServerEnabledBit(readyServerFeaturesSnapshot.features, 'sharing.contentKeys') === true
        : false;
    let contentBinding: Pick<KeyChallengeAuthRequest, 'contentPublicKey' | 'contentPublicKeySig'> = {};
    if (params.locator === undefined && (supportsContentKeys || supportsKeyChallengeV2 || params.expectedAccountId || params.requireExistingAccount)) {
        const contentPublicKey = await deriveContentPublicKey(params.secret);

        const signingKeyPair = sodium.crypto_sign_seed_keypair(params.secret);
        const contentPublicKeySig = signAccountContentKeyBindingV1({
            accountSigningSecretKey: signingKeyPair.privateKey,
            contentPublicKey,
        });

        contentBinding = { contentPublicKey: encodeBase64(contentPublicKey), contentPublicKeySig: encodeBase64(contentPublicKeySig) };
    }

    const redeem = async (body: KeyChallengeAuthRequest) => await params.request(authPaths.redeem, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            ...(supportsKeyChallengeV2 && params.credentialTarget === 'ordinary_home'
                && params.requireExistingAccount && params.expectedAccountId && params.replacesBearer
                ? { Authorization: `Bearer ${params.replacesBearer}` }
                : {}),
        },
        body: JSON.stringify({ ...body, ...contentBinding }),
    }, { includeAuth: false });
    const redeemProof = async (proofSuite: KeyChallengeProofSuite) => await redeem(await prepareBody(proofSuite));
    const isProofRefusal = async (answer: Response): Promise<boolean> => {
        if (answer.status !== 401) return false;
        const failure: unknown = await answer.json().catch(() => null);
        if (typeof failure === 'object' && failure !== null && 'error' in failure && failure.error === 'Invalid signature') return true;
        // The body is read; name its cause here.
        throw createAuthenticationFailure(answer.status, failure, params.credentialTarget);
    };
    const requestedSuite = params.proofSuite === 'discover' ? 'ml-dsa-65' : params.proofSuite;
    const { result: response, suite } = supportsKeyChallengeV2 && params.proofSuite === 'discover' && !params.issuedChallenge
        ? await discoverAccountProofSuite({ redeem: redeemProof, isProofRefusal, knownAccountKey: params.expectedAccountId !== undefined })
        : { result: await redeemProof(requestedSuite), suite: requestedSuite };
    if (!response.ok) {
        await throwAuthenticationFailure(response, params.credentialTarget);
    }
    const payload: unknown = await response.json();
    return {
        credentials: { token: readAuthToken(payload) },
        admittedTeamId: readAdmittedTeamId(payload),
        ...(supportsKeyChallengeV2 && readyServerFeaturesSnapshot
            ? { proof: { homeId: params.resolveAudience(readyServerFeaturesSnapshot).serverIdentityId, suite } }
            : {}),
    };
}

export type AuthGetTokenAtEndpointParams = Readonly<{
    endpointUrl: string;
    /** Ephemeral request address; never used as the signed auth audience. */
    runtimeOrigin?: string;
    /**
     * Address fact this flow did not receive from `endpointUrl` itself — a scanned
     * or pasted Home descriptor's canonical URL. First contact is judged against
     * it; without one, the contacted endpoint is the anchor. A `canonicalServerUrl`
     * read back from a saved profile is not one, because the endpoint's own feature
     * response can rewrite it.
     */
    addressAnchorUrl?: string;
    /** Semantic browser/native carrier for this exact Home request. */
    homeCarrier?: HomeCarrier;
    certificateEndpoint?: PreparedHomeCertificateEndpoint;
    signal?: AbortSignal;
    /** Captured flow lifetime; checked before each authentication request and result. */
    isCurrent?: () => boolean;
    serverId?: string;
    canonicalServerUrl?: string;
    serverIdentityId?: string;
    expectedAccountId?: string;
    admission?: TeamInvitationAccountAdmissionV1;
    /** Refuse to turn an unknown recovery key into a newly provisioned Account. */
    requireExistingAccount?: true;
    /** Existing Account bearer carried only on the Home proof redemption. */
    replacesBearer?: string;
    /** Reuse a challenge the Home already issued inside a verified native flow. */
    issuedChallenge?: KeyChallengeV2IssueResponse;
    proofSuite?: KeyChallengeProofSuite | 'discover';
    onRedeemedKeyProof?: (proof: RedeemedKeyProof) => void;
    /** What the invitation in `admission` came to: the joined Team, or `null` while its seat waits for approval. */
    onAdmittedTeam?: (teamId: string | null) => void;
    secret: Uint8Array;
    locator?: Uint8Array;
    requireKeyChallengeV2: boolean;
    /** Selects the dedicated server-controlled restricted mint route. */
    credentialTarget?: 'account_directory';
    /** Reuse the exact ready snapshot already verified during explicit endpoint discovery. */
    verifiedServerFeaturesSnapshot?: ServerFeaturesSnapshot & { status: 'ready' };
}>;

function isReusableVerifiedServerFeaturesSnapshot(params: Readonly<{
    snapshot: (ServerFeaturesSnapshot & { status: 'ready' }) | undefined;
    expectedServerIdentityId: string | null;
    requireKeyChallengeV2: boolean;
}>): boolean {
    const snapshot = params.snapshot;
    if (!snapshot || snapshot.status !== 'ready') return false;
    if (
        params.expectedServerIdentityId
        && readObservedServerIdentityId(snapshot) !== params.expectedServerIdentityId
    ) {
        return false;
    }
    if (readNestedBoolean(snapshot.features, ['features', 'auth', 'login', 'keyChallenge', 'enabled']) === false) {
        return false;
    }
    if (params.requireKeyChallengeV2 && snapshot.features.capabilities.auth.keyChallenge.v2 !== true) {
        return false;
    }
    return true;
}

function isStaleCapabilityAuthFailure(
    error: unknown,
    reusedSnapshot: ServerFeaturesSnapshot & { status: 'ready' },
): boolean {
    if (!(error instanceof HappyError) || error.code !== undefined) return false;
    const usedV2 = reusedSnapshot.features.capabilities.auth.keyChallenge.v2 === true;
    if (usedV2) {
        return error.status === 404 || error.status === 405 || error.status === 501;
    }
    return error.status === 400 || error.status === 404 || error.status === 405 || error.status === 422;
}

/**
 * Authenticate against an explicitly selected Home/Account Service endpoint.
 * `canonicalServerUrl` is the stable v2 audience; any runtime transport origin
 * belongs only to the request factory and is never used for signing.
 */
export async function authGetTokenAtEndpoint(
    params: AuthGetTokenAtEndpointParams,
): Promise<AuthCredentials> {
    const assertCurrent = () => {
        if (params.signal?.aborted || params.isCurrent?.() === false) {
            const error = new Error('Authentication cancelled');
            error.name = 'AbortError';
            throw error;
        }
    };
    assertCurrent();
    const anchorUrl = String(params.addressAnchorUrl ?? params.endpointUrl ?? '').trim();
    const expectedServerIdentityId = String(params.serverIdentityId ?? '').trim() || null;
    const targetServerId = String(params.serverId ?? expectedServerIdentityId ?? '').trim() || undefined;
    const endpointRequest = serverHttp.createServerFetchAtEndpoint({
        endpointUrl: params.endpointUrl,
        ...(params.runtimeOrigin ? { runtimeOrigin: params.runtimeOrigin } : {}),
        ...(params.homeCarrier ? { homeCarrier: params.homeCarrier } : {}),
        ...(params.certificateEndpoint ? { certificateEndpoint: params.certificateEndpoint } : {}),
        serverId: targetServerId,
        credentials: null,
        signal: params.signal,
    });
    const request: AuthRequest = async (path, init, options) => {
        assertCurrent();
        const response = params.certificateEndpoint
            ? await endpointRequest(path, init, options, bufferResponse)
            : await endpointRequest(path, init, options);
        assertCurrent();
        return response;
    };
    const rotated = params.locator !== undefined;
    if (rotated && params.admission) throw new Error('Rotated recovery key requires an existing Account');
    const credentialTarget: AuthCredentialTarget = params.credentialTarget ?? 'ordinary_home';
    const requireKeyChallengeV2 = rotated || params.requireKeyChallengeV2;
    const proofSuite = rotated ? 'ml-dsa-65'
        : params.proofSuite ?? (!params.issuedChallenge && (params.requireExistingAccount || params.expectedAccountId)
            ? 'discover'
            : 'ed25519');
    const liveProbe = async () => {
        const snapshot = await probeServerFeaturesAtUrl({
            endpointUrl: params.endpointUrl,
            ...(params.runtimeOrigin ? { runtimeOrigin: params.runtimeOrigin } : {}),
            ...(params.homeCarrier ? { homeCarrier: params.homeCarrier } : {}),
            ...(params.certificateEndpoint ? { certificateEndpoint: params.certificateEndpoint } : {}),
            serverId: targetServerId,
            signal: params.signal,
            force: true,
        });
        assertCurrent();
        return snapshot;
    };
    const reusableVerifiedSnapshot = isReusableVerifiedServerFeaturesSnapshot({
        snapshot: params.verifiedServerFeaturesSnapshot,
        expectedServerIdentityId,
        requireKeyChallengeV2: requireKeyChallengeV2
            || credentialTarget === 'account_directory'
            || proofSuite === 'ml-dsa-65',
    }) ? params.verifiedServerFeaturesSnapshot : undefined;
    const runAuthCore = (probe: () => Promise<ServerFeaturesSnapshot>) => authGetTokenCore({
        secret: params.secret,
        locator: params.locator,
        ...(params.expectedAccountId ? { expectedAccountId: params.expectedAccountId } : {}),
        ...(params.admission ? { admission: params.admission } : {}),
        ...(rotated || params.requireExistingAccount ? { requireExistingAccount: true } : {}),
        ...(params.replacesBearer ? { replacesBearer: params.replacesBearer } : {}),
        ...(expectedServerIdentityId ? { expectedServerIdentityId } : {}),
        ...(params.issuedChallenge ? { issuedChallenge: params.issuedChallenge } : {}),
        proofSuite,
        requireKeyChallengeV2,
        credentialTarget,
        request,
        probe,
        resolveAudience: (snapshot) => {
            const origin = canonicalizeKeyChallengeV2AudienceOrigin(anchorUrl);
            const observedIdentity = readObservedServerIdentityId(snapshot);
            if (!origin || !(expectedServerIdentityId ?? observedIdentity)) {
                throw new Error('Authentication failed: selected server identity is unavailable for key-challenge v2.');
            }
            return {
                origin,
                serverIdentityId: expectedServerIdentityId ?? observedIdentity!,
            };
        },
    });
    let authResult: Awaited<ReturnType<typeof authGetTokenCore>>;
    if (reusableVerifiedSnapshot) {
        try {
            authResult = await runAuthCore(async () => reusableVerifiedSnapshot);
        } catch (error) {
            const shouldFallbackToLiveProbe =
                !params.issuedChallenge
                && !params.signal?.aborted
                && params.isCurrent?.() !== false
                && isStaleCapabilityAuthFailure(error, reusableVerifiedSnapshot);
            if (!shouldFallbackToLiveProbe) throw error;
            authResult = await runAuthCore(liveProbe);
        }
    } else {
        authResult = await runAuthCore(liveProbe);
    }
    const { credentials, proof, admittedTeamId } = authResult;
    assertCurrent();
    if (admittedTeamId !== undefined) params.onAdmittedTeam?.(admittedTeamId);
    if (proof) params.onRedeemedKeyProof?.(proof);
    return credentials;
}
