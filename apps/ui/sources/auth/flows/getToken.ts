import { authChallengeProofV3 } from './challenge';
import { createAuthenticationFailure, createHomeIdentityMismatchFailure, createKeySignInUnavailableFailure } from './authenticationFailure';
import { discoverAccountProofSuite } from './discoverAccountProofSuite';
import { confirmAlternateIssuedHomeAddress, readContactedHomeAddress, requestChallengeAtContactedHome } from './homeAddressTrust';
import { encodeBase64 } from '@/encryption/base64';
import { deriveContentPublicKey } from '@/sync/encryption/encryption';
import sodium from '@/encryption/libsodium.lib';
import {
    probeServerFeaturesAtUrl,
    type ServerFeaturesSnapshot,
} from '@/sync/api/capabilities/serverFeaturesClient';
import { buildRetryLaterProbeResultFromResponse } from '@happier-dev/connection-supervisor';
import { HomeSignInRenewalUnavailableError } from '@/sync/runtime/connectivity/transientConnectivityErrors';
import * as serverHttp from '@/sync/http/client';
import type { ServerFetch, ServerFetchOptions } from '@/sync/http/client';
import { bufferResponse } from '@/sync/http/bufferResponse';
import { canonicalizeKeyChallengeV2AudienceOrigin, KeyChallengeV2IssueResponseSchema, type KeyChallengeProofSuite, type KeyChallengeV2AuthRequest, type KeyChallengeV2IssueResponse } from '@happier-dev/protocol/auth/keyChallenge';
import { signAccountContentKeyBindingV1 } from '@happier-dev/protocol/crypto/accountContentKeyBindingV1';
import type { TeamInvitationAccountAdmissionV1 } from '@happier-dev/protocol/auth/accountAdmission';
import type { HostedTermsAcceptance } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { t } from '@/text';
import { HappyError } from '@/utils/errors/errors';
import { isTokenExpired } from '@/utils/auth/parseToken';
import type { PreparedHomeCertificateEndpoint } from '@/sync/runtime/homeClientCertificates/runtime';
import { HomeClientCertificateTransportError } from '@/sync/runtime/homeClientCertificates/types';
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
    credentialTarget: AuthCredentialTarget;
    confirmAlternateAddress?: false;
    contactedAddress: string | null;
    onProofSent?: () => void;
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

async function throwAuthenticationFailure(
    response: Pick<Response, 'status' | 'json' | 'headers'>,
    params: AuthTokenCoreParams,
): Promise<never> {
    if (params.replacesBearer && (response.status === 429 || response.status >= 500)) {
        throw new HomeSignInRenewalUnavailableError(buildRetryLaterProbeResultFromResponse(response, `HTTP ${response.status}`));
    }
    const body: unknown = await response.json().catch(() => null);
    throw readKeyAuthenticationFailure(response.status, body, params);
}

// Gateways answer 401 with an `error` of their own. A Home's refusal holds only `error` and `code`, and must keep that
// shape: a field added there would read as a gateway here, and the page would offer Retry instead of Sign in again.
function readKeyAuthenticationFailure(status: number, body: unknown, params: AuthTokenCoreParams): Error {
    if (params.replacesBearer && status === 401 && body && typeof body === 'object'
        && Object.keys(body).some(key => key !== 'error' && key !== 'code')) {
        return new HomeSignInRenewalUnavailableError();
    }
    return createAuthenticationFailure(status, body, params.credentialTarget);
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
    proof: RedeemedKeyProof;
}>> {
    const authPaths = resolveKeyAuthPaths(params.credentialTarget);
    const serverFeaturesSnapshot = await params.probe();
    if (serverFeaturesSnapshot.status !== 'ready') {
        if (params.replacesBearer && serverFeaturesSnapshot.status === 'error') {
            if (serverFeaturesSnapshot.certificateFailure) {
                throw new HomeClientCertificateTransportError(serverFeaturesSnapshot.certificateFailure.code);
            }
            if (serverFeaturesSnapshot.retryLater) {
                throw new HomeSignInRenewalUnavailableError({
                    status: 'retry_later', ...serverFeaturesSnapshot.retryLater, errorMessage: `HTTP ${serverFeaturesSnapshot.httpStatus}`,
                });
            }
        }
        if (serverFeaturesSnapshot.status === 'unsupported' && serverFeaturesSnapshot.reason === 'invalid_payload') {
            throw new HappyError(t('welcome.homeIncompatibleReason'), true, {
                kind: 'server',
                code: serverFeaturesSnapshot.reason,
            });
        }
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
    const observedServerIdentityId = readObservedServerIdentityId(serverFeaturesSnapshot);
    const offersKeyChallenge = serverFeaturesSnapshot.features.capabilities.auth.keyChallenge.v2 === true;
    const keyLoginDisabled = readNestedBoolean(
        serverFeaturesSnapshot.features,
        ['features', 'auth', 'login', 'keyChallenge', 'enabled'],
    ) === false && !(offersKeyChallenge && params.issuedChallenge);
    if (!offersKeyChallenge && !keyLoginDisabled && !observedServerIdentityId) {
        // A Home that is still starting has no identity yet and can offer this a moment later.
        throw new HappyError('Authentication failed: this Home is still starting.', true, { kind: 'server' });
    }
    if (
        params.expectedServerIdentityId
        && observedServerIdentityId !== params.expectedServerIdentityId
    ) {
        // The address now answers as another Home (for example a reset server): the same
        // refusal as a challenge from another identity, so sign-in names it instead of failing bare.
        throw createHomeIdentityMismatchFailure();
    }
    const replacesBearer = params.credentialTarget === 'ordinary_home'
        && params.requireExistingAccount && params.expectedAccountId ? params.replacesBearer : undefined;
    // Switching key sign-in off stops new sign-ins. A current one may still renew; the Home decides.
    if (keyLoginDisabled && !(offersKeyChallenge && replacesBearer && !isTokenExpired(replacesBearer))) {
        throw createKeySignInUnavailableFailure('Authentication failed: key-challenge login is disabled on this server.');
    }
    if (!offersKeyChallenge) {
        throw createKeySignInUnavailableFailure('Authentication failed: this server does not offer key-challenge login.');
    }

    const expectedAudience = params.resolveAudience(serverFeaturesSnapshot);
    const challengePath = requestChallengeAtContactedHome(
        authPaths.challenge,
        params.contactedAddress,
        expectedAudience.origin,
        serverFeaturesSnapshot.features.capabilities.server.canonicalServerUrl,
    );
    // One sign-in can try two proofs, each with its own challenge: the person answers once per address.
    let confirmedAlternateOrigin: string | undefined;
    const prepareBody = async (proofSuite: KeyChallengeProofSuite): Promise<KeyChallengeV2AuthRequest> => {
        let issuedChallenge: KeyChallengeV2IssueResponse | undefined = params.issuedChallenge;
        if (!issuedChallenge) {
            const issueResponse = await params.request(challengePath, {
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
                await throwAuthenticationFailure(issueResponse, params);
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
        const { origin, serverIdentityId } = issuedChallenge.audience;
        const acceptAlternateOrigin =
            origin !== null
            && origin !== expectedAudience.origin
            && (origin === confirmedAlternateOrigin || await confirmAlternateIssuedHomeAddress({
                issued: { origin },
                expected: expectedAudience,
                contactedAddress: params.contactedAddress,
                confirm: params.confirmAlternateAddress,
            }));
        if (acceptAlternateOrigin) confirmedAlternateOrigin = origin;
        const credentialKind = params.credentialTarget === 'account_directory' ? 'account_directory' : 'account';
        const assertion = await authChallengeProofV3(params.secret, {
            challenge: issuedChallenge,
            expectedAudience,
            readReportedAddress: async () => serverFeaturesSnapshot.features.capabilities.server.canonicalServerUrl,
            ...(acceptAlternateOrigin ? { acceptAlternateOrigin: true as const } : {}),
            ...(params.expectedAccountId ? { expectedAccountId: params.expectedAccountId } : {}),
            ...(params.requireExistingAccount ? { requireExistingAccount: true as const } : {}),
            proofSuite, purpose: credentialKind, credentialKind, locator: params.locator,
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
            ...(proofSuite === 'ed25519' ? await createFirstContentBinding() : {}),
        };
    };

    // A new Account registers its content key, and the Home can repair a proven 0.2 Account that lacks one.
    // An Account with an ML-DSA-65 key has both keys stored already.
    const createFirstContentBinding = async (): Promise<Pick<KeyChallengeV2AuthRequest, 'contentPublicKey' | 'contentPublicKeySig'>> => {
        const contentPublicKey = await deriveContentPublicKey(params.secret);
        const contentPublicKeySig = signAccountContentKeyBindingV1({
            accountSigningSecretKey: sodium.crypto_sign_seed_keypair(params.secret).privateKey,
            contentPublicKey,
        });
        return { contentPublicKey: encodeBase64(contentPublicKey), contentPublicKeySig: encodeBase64(contentPublicKeySig) };
    };

    const redeem = async (body: KeyChallengeV2AuthRequest) => await params.request(authPaths.redeem, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            ...(replacesBearer ? { Authorization: `Bearer ${replacesBearer}` } : {}),
        },
        body: JSON.stringify(body),
    }, { includeAuth: false, ...(params.onProofSent ? { onIssued: params.onProofSent } : {}) });
    const redeemProof = async (proofSuite: KeyChallengeProofSuite) => await redeem(await prepareBody(proofSuite));
    const isProofRefusal = async (answer: Response): Promise<boolean> => {
        if (answer.status !== 401) return false;
        const failure: unknown = await answer.json().catch(() => null);
        const refusal = readKeyAuthenticationFailure(answer.status, failure, params);
        if ('code' in refusal && refusal.code === 'invalid-signature') return true;
        throw refusal;
    };
    const requestedSuite = params.proofSuite === 'discover' ? 'ml-dsa-65' : params.proofSuite;
    const { result: response, suite } = params.proofSuite === 'discover' && !params.issuedChallenge
        ? await discoverAccountProofSuite({ redeem: redeemProof, isProofRefusal, knownAccountKey: params.expectedAccountId !== undefined })
        : { result: await redeemProof(requestedSuite), suite: requestedSuite };
    if (!response.ok) {
        await throwAuthenticationFailure(response, params);
    }
    const payload: unknown = await response.json();
    return {
        credentials: { token: readAuthToken(payload) },
        admittedTeamId: readAdmittedTeamId(payload),
        proof: { homeId: expectedAudience.serverIdentityId, suite },
    };
}

export type AuthGetTokenAtEndpointParams = Readonly<{
    endpointUrl: string;
    /** Routes the request. A direct origin can be requested as an audience, excluding a carrier or substituted native tunnel. */
    runtimeOrigin?: string;
    /**
     * Address fact this flow did not receive from `endpointUrl` itself — a scanned
     * or pasted Home descriptor's canonical URL. First contact is judged against
     * it; without one, the contacted endpoint is the anchor. A `canonicalServerUrl`
     * read back from a saved profile is not one, because the endpoint's own feature
     * response can rewrite it.
     */
    addressAnchorUrl?: string;
    /** A background lookup may only use its established Home address. */
    confirmAlternateAddress?: false;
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
    termsAcceptance?: HostedTermsAcceptance;
    /** Refuse to turn an unknown recovery key into a newly provisioned Account. */
    requireExistingAccount?: true;
    /** Existing Account bearer carried only on the Home proof redemption. */
    replacesBearer?: string;
    /** Reuse a challenge the Home already issued inside a verified native flow. */
    issuedChallenge?: KeyChallengeV2IssueResponse;
    proofSuite?: KeyChallengeProofSuite | 'discover';
    onRedeemedKeyProof?: (proof: RedeemedKeyProof) => void;
    /** The proof left this device: without an answer the Home may still have made the Account. */
    onProofSent?: () => void;
    /** What the invitation in `admission` came to: the joined Team, or `null` while its seat waits for approval. */
    onAdmittedTeam?: (teamId: string | null) => void;
    secret: Uint8Array;
    locator?: Uint8Array;
    /** Selects the dedicated server-controlled restricted mint route. */
    credentialTarget?: 'account_directory';
    /** Reuse the exact ready snapshot already verified during explicit endpoint discovery. */
    verifiedServerFeaturesSnapshot?: ServerFeaturesSnapshot & { status: 'ready' };
}>;

function isReusableVerifiedServerFeaturesSnapshot(params: Readonly<{
    snapshot: (ServerFeaturesSnapshot & { status: 'ready' }) | undefined;
    expectedServerIdentityId: string | null;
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
    return snapshot.features.capabilities.auth.keyChallenge.v2 === true;
}

function isStaleCapabilityAuthFailure(error: unknown): boolean {
    return error instanceof HappyError && error.code === undefined
        && (error.status === 404 || error.status === 405 || error.status === 501);
}

/**
 * Authenticate against an explicitly selected Home/Account Service endpoint.
 * The selected address anchors the proof. A directly contacted address may be
 * requested as the challenge audience when the Home serves several addresses.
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
    }) ? params.verifiedServerFeaturesSnapshot : undefined;
    const runAuthCore = (probe: () => Promise<ServerFeaturesSnapshot>) => authGetTokenCore({
        secret: params.secret,
        locator: params.locator,
        ...(params.expectedAccountId ? { expectedAccountId: params.expectedAccountId } : {}),
        ...(params.admission ? { admission: params.admission } : {}),
        ...(params.termsAcceptance ? { termsAcceptance: params.termsAcceptance } : {}),
        ...(rotated || params.requireExistingAccount ? { requireExistingAccount: true } : {}),
        ...(params.replacesBearer ? { replacesBearer: params.replacesBearer } : {}),
        ...(expectedServerIdentityId ? { expectedServerIdentityId } : {}),
        ...(params.issuedChallenge ? { issuedChallenge: params.issuedChallenge } : {}),
        proofSuite,
        credentialTarget,
        confirmAlternateAddress: params.confirmAlternateAddress,
        contactedAddress: credentialTarget === 'ordinary_home'
            ? readContactedHomeAddress(endpointRequest, params.homeCarrier) : null,
        onProofSent: params.onProofSent,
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
                && isStaleCapabilityAuthFailure(error);
            if (!shouldFallbackToLiveProbe) throw error;
            authResult = await runAuthCore(liveProbe);
        }
    } else {
        authResult = await runAuthCore(liveProbe);
    }
    const { credentials, proof, admittedTeamId } = authResult;
    assertCurrent();
    if (admittedTeamId !== undefined) params.onAdmittedTeam?.(admittedTeamId);
    params.onRedeemedKeyProof?.(proof);
    return credentials;
}
