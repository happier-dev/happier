import { Platform } from 'react-native';
import { isHappierCloudServerUrl } from '@happier-dev/cli-common/happierCloud';
import { HAPPIER_CLOUD_TERMS_VERSION } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import type { AccountContinuationIntent } from '@happier-dev/cli-common/accountService';
import { canonicalizeKeyChallengeV2AudienceOrigin } from '@happier-dev/protocol/auth/keyChallenge';

import { readHomeEnrollmentTransportFailure } from '@/auth/enrollment/homeEnrollmentTransport';
import { createAuthenticationFailure, isHomeIdentityMismatch } from '@/auth/flows/authenticationFailure';
import { finalizeMtlsKeyedEnrollment } from '@/auth/flows/finalizeMtlsKeyedEnrollment';
import { prepareCertificateBrowserProof, resolveHomeCertificateSignInSources } from '@/auth/flows/homeCertificateSignIn';
import { resolveMtlsBrowserStartUrl } from '@/auth/flows/resolveMtlsBrowserStartUrl';
import { normalizeAccountDirectoryEndpoint, TokenStorage, type PendingAccountDirectoryAuth } from '@/auth/storage/tokenStorage';
import { requestHostedTermsAcceptance } from '@/components/account/auth/requestHostedTermsAcceptance';
import {
    isServerFeaturesProbeRetryable,
    readServerFeaturesCertificateFailure,
    verifyHomeEndpointIdentity,
} from '@/sync/api/capabilities/serverFeaturesClient';
import { createServerFetchAtEndpoint, readHomeTransportFailure } from '@/sync/http/client';
import { withApprovedHomeCertificateDispatch } from '@/sync/runtime/homeCarrierPolicy';
import { isManagedHomeClientCertificateLocked, readHomeClientCertificateBinding } from '@/sync/runtime/homeClientCertificates/runtime';
import { HomeClientCertificateTransportError, readHomeClientCertificateRefusal } from '@/sync/runtime/homeClientCertificates/types';
import { desktopHostKind } from '@/utils/platform/desktopHost';
import { HappyError } from '@/utils/errors/errors';

import {
    acquireAccountServiceAuthTransport,
    completeAccountServiceCredential,
    resolveAccountServiceContactEndpoint,
    type AccountDirectoryAuthTransport,
    type VerifiedAccountServiceAuthority,
} from './accountDirectoryAuthClient';
import { createAccountServiceReturn } from './accountDirectoryNavigation';

const directoryCertificatePurpose = 'account_directory' as const;
const provider = 'mtls';

type ProvisioningMode = 'plain' | 'e2ee';

/**
 * Asked when the service has no Account for the certificate just used: how to create one, `null` when
 * the person declines, `not_offered` when the service creates none with a certificate.
 */
export type ChooseCertificateAccountCreation = (
    pending: PendingAccountDirectoryAuth,
    signal?: AbortSignal,
) => Promise<ProvisioningMode | 'not_offered' | null>;

type CertificateResult =
    | Awaited<ReturnType<typeof completeAccountServiceCredential>>
    | Readonly<{ kind: 'browser'; url: string; pending: PendingAccountDirectoryAuth }>;

function methodOff() {
    return new HappyError('Certificate sign-in is unavailable', false, { kind: 'auth', code: 'method-off' });
}

function readCertificateFailure(status: number, body: unknown): HappyError {
    const code = body !== null && typeof body === 'object' && 'error' in body ? body.error : undefined;
    switch (code) {
        case 'method-off':
        case 'invalid-step-up-request':
            return methodOff();
        case 'invalid-code':
        case 'mtls-required':
        case 'restore-required':
        case 'e2ee-required':
        case 'keyed-authentication-required':
        case 'identity-changed':
        case 'identity-unavailable':
        case 'terms_acceptance_required':
            return new HappyError('Certificate sign-in refused', false, { kind: 'auth', code, status });
        default:
            return createAuthenticationFailure(status, body, directoryCertificatePurpose);
    }
}

function readCertificateResponse(response: Response, body: unknown): Record<string, unknown> {
    if (!response.ok) {
        const failure = readCertificateFailure(response.status, body);
        if ((response.status === 400 && (!failure.code || failure.code === 'invalid-step-up-request'))
            || response.status === 404) throw methodOff();
        throw failure;
    }
    if (!body || typeof body !== 'object' || !('success' in body) || body.success !== true) {
        throw new Error('Invalid certificate sign-in response');
    }
    return Object.fromEntries(Object.entries(body));
}

export async function beginAccountDirectoryCertificateSignIn(input: Readonly<{
    service: VerifiedAccountServiceAuthority;
    intent: AccountContinuationIntent;
    returnTo: string;
    accountEntryReturnTo?: string;
    automatic?: boolean;
    provisioningMode?: ProvisioningMode;
    chooseAccountCreation?: ChooseCertificateAccountCreation;
    signal?: AbortSignal;
}>): Promise<CertificateResult> {
    const endpoint = await resolveAccountServiceContactEndpoint(input.service.endpointUrl);
    const serverIdentityId = input.service.serverIdentityId;
    if (!endpoint || !endpoint.startsWith('https://') || !serverIdentityId) throw methodOff();

    const desktop = desktopHostKind() === 'tauri';
    const native = desktop || Platform.OS !== 'web';
    const webOrigin = !native ? globalThis.location?.origin : undefined;
    if (!native && !webOrigin) throw methodOff();
    const binding = native ? await readHomeClientCertificateBinding(endpoint, 'accountService') : null;
    const sources = resolveHomeCertificateSignInSources(binding, native && isManagedHomeClientCertificateLocked(endpoint, 'accountService'));
    const browser = native ? !sources.device : webOrigin !== new URL(endpoint).origin;
    if (browser && !sources.browser) throw new HomeClientCertificateTransportError(
        binding?.status === 'failed' ? binding.code : 'client_certificate_unavailable',
    );
    if (input.automatic && (browser || input.provisioningMode)) return { kind: 'cancelled', accountCredentialCommitted: false };

    const { callbackUrl, proof, proofHash, desktopAttemptId } = await prepareCertificateBrowserProof(webOrigin, desktop);
    const pending: PendingAccountDirectoryAuth = {
        endpoint, serverIdentityId, canonicalServerUrl: input.service.canonicalServerUrl,
        provider, purpose: directoryCertificatePurpose, credentialTarget: directoryCertificatePurpose,
        mode: 'keyless', proof, ...(browser ? { state: proofHash } : {}),
        ...(desktopAttemptId ? { desktopAttemptId } : {}),
        ...(input.provisioningMode ? { nonce: input.provisioningMode } : {}),
        entryIntent: input.intent, returnTo: input.returnTo,
        ...(input.accountEntryReturnTo ? { accountEntryReturnTo: input.accountEntryReturnTo } : {}),
        // The service expires the claim. A new sign-in can replace this local verifier.
        createdAt: Date.now(), expiresAt: Number.MAX_SAFE_INTEGER,
    };

    input.signal?.throwIfAborted();
    if (!createAccountServiceReturn(pending)) throw new Error('Invalid Account Service destination');
    if (!await TokenStorage.setPendingAccountDirectoryAuth(pending, { automatic: input.automatic })) {
        if (input.automatic) return { kind: 'cancelled', accountCredentialCommitted: false };
        throw new Error('Could not retain Account Service sign-in');
    }
    let browserStarted = false;
    try {
        input.signal?.throwIfAborted();
        if (browser) {
            callbackUrl.searchParams.set('credentialKind', directoryCertificatePurpose);
            callbackUrl.searchParams.set('accountServiceEndpoint', endpoint);
            callbackUrl.searchParams.set('accountServiceIdentity', serverIdentityId);
            callbackUrl.searchParams.set('state', proofHash);
            const query = new URLSearchParams({
                returnTo: callbackUrl.href, proofHash, purpose: directoryCertificatePurpose,
            });
            const url = resolveMtlsBrowserStartUrl(`/v1/auth/mtls/start?${query}`, endpoint);
            if (!url) throw methodOff();
            browserStarted = true;
            return { kind: 'browser', url, pending };
        }
        return await redeemOrCreateAccount(pending, input.provisioningMode, input.automatic ? undefined : input.chooseAccountCreation, (mode) =>
            redeemCertificate(pending, mode, undefined, proofHash, input.signal), input.signal);
    } finally {
        if (!browserStarted) await TokenStorage.clearPendingAccountDirectoryAuth(pending, { expected: pending }).catch(() => false);
    }
}

export async function completeAccountDirectoryCertificateReturn(
    params: Readonly<Record<string, unknown>>,
    signal?: AbortSignal,
    waitForRetry?: () => Promise<void>,
    chooseAccountCreation?: ChooseCertificateAccountCreation,
): Promise<Exclude<CertificateResult, { kind: 'browser' }>> {
    const endpoint = typeof params.accountServiceEndpoint === 'string'
        ? normalizeAccountDirectoryEndpoint(params.accountServiceEndpoint) : null;
    const serverIdentityId = typeof params.accountServiceIdentity === 'string' ? params.accountServiceIdentity : '';
    if (params.credentialKind !== directoryCertificatePurpose || !endpoint || !serverIdentityId) {
        throw readCertificateFailure(401, { error: 'invalid-code' });
    }
    const target = { endpoint, serverIdentityId };
    const pending = await TokenStorage.getPendingAccountDirectoryAuth(target);
    if (!pending || pending.provider !== provider || !pending.proof || !pending.state
        || pending.state !== params.state || pending.desktopAttemptId !== params.desktopAttemptId) {
        throw readCertificateFailure(401, { error: 'invalid-code' });
    }
    try {
        if (typeof params.error === 'string') {
            throw readCertificateFailure(403, { error: params.error });
        }
        if (typeof params.code !== 'string' || !params.code.trim()) {
            throw readCertificateFailure(401, { error: 'invalid-code' });
        }
        const mode = pending.nonce === 'plain' || pending.nonce === 'e2ee' ? pending.nonce : undefined;
        const { code } = params;
        return await redeemOrCreateAccount(pending, mode, chooseAccountCreation, (chosen) =>
            redeemCertificate(pending, chosen, code, undefined, signal, waitForRetry), signal);
    } finally {
        await TokenStorage.clearPendingAccountDirectoryAuth(target, { expected: pending }).catch(() => false);
    }
}

/** The refusal leaves the certificate proof usable, so the same one creates the Account the person then asks for. */
async function redeemOrCreateAccount<T>(
    pending: PendingAccountDirectoryAuth,
    provisioningMode: ProvisioningMode | undefined,
    chooseAccountCreation: ChooseCertificateAccountCreation | undefined,
    redeem: (mode: ProvisioningMode | undefined) => Promise<T>,
    signal: AbortSignal | undefined,
) {
    try {
        return await redeem(provisioningMode);
    } catch (error) {
        if (provisioningMode || !chooseAccountCreation || signal?.aborted
            || !(error instanceof HappyError) || error.code !== 'keyed-authentication-required') throw error;
        const choice = await chooseAccountCreation(pending, signal);
        if (choice === 'not_offered') throw error;
        if (!choice || signal?.aborted) return { kind: 'cancelled', accountCredentialCommitted: false } as const;
        return await redeem(choice);
    }
}

type CertificateRequest = <T>(path: string, init: RequestInit, consume: (response: Response) => Promise<T>) => Promise<T>;

async function withApprovedAccountServiceClaim<T>(
    pending: PendingAccountDirectoryAuth,
    signal: AbortSignal | undefined,
    run: (request: CertificateRequest, transport: AccountDirectoryAuthTransport) => Promise<T>,
    waitForRetry?: () => Promise<void>,
): Promise<T> {
    const { endpoint, serverIdentityId, canonicalServerUrl } = pending;
    while (true) {
        signal?.throwIfAborted();
        const acquired = await acquireAccountServiceAuthTransport({ endpoint, serverIdentityId, canonicalServerUrl, signal }).catch((error: unknown) => {
            if (isHomeIdentityMismatch(error)) throw readCertificateFailure(403, { error: 'identity-changed' });
            const failure = readHomeEnrollmentTransportFailure(error);
            if (failure === 'iroh_transport_unavailable' || failure === 'relays_missing' || readHomeTransportFailure(error)) return null;
            throw error;
        });
        if (acquired) {
            const { transport, close } = acquired;
            try {
                const runtimeOrigin = transport.runtimeOrigin ?? endpoint;
                const identity = await verifyHomeEndpointIdentity({
                    canonicalServerUrl: endpoint, runtimeOrigin, serverIdentityId,
                    homeCarrier: transport.homeCarrier, certificateEndpoint: transport.certificateEndpoint,
                    redirect: 'error', force: true, signal,
                });
                if (identity.kind === 'verified') {
                    const request = createServerFetchAtEndpoint({
                        endpointUrl: endpoint, serverId: serverIdentityId, ...transport, runtimeOrigin, credentials: null, signal,
                    });
                    return await run(
                        (path, init, consume) => request(path, { ...init, redirect: 'error' }, { retry: 'none', recoveryRead: false }, consume),
                        { ...transport, runtimeOrigin },
                    );
                }
                if (identity.kind === 'identity_mismatch'
                    || (identity.observation.status === 'error' && identity.observation.reason === 'identity_conflict')) {
                    throw readCertificateFailure(403, { error: 'identity-changed' });
                }
                const certificateFailure = readServerFeaturesCertificateFailure(identity.observation);
                if (certificateFailure && certificateFailure.code !== 'http_bad_request') {
                    throw new HomeClientCertificateTransportError(certificateFailure.code, runtimeOrigin);
                }
                if (!isServerFeaturesProbeRetryable(identity.observation)
                    && !(identity.observation.status === 'error' && identity.observation.reason === 'home_unreachable')) {
                    throw new HappyError('Could not verify the Account Service', false, { kind: 'auth' });
                }
            } finally {
                await close().catch(() => {});
            }
        }

        // Only contact before sending the browser code can be retried.
        signal?.throwIfAborted();
        if (!waitForRetry) throw new HappyError('Account Service unavailable', true, { kind: 'network' });
        await waitForRetry();
        signal?.throwIfAborted();
        const current = await TokenStorage.getPendingAccountDirectoryAuth(pending);
        if (current?.proof !== pending.proof) throw readCertificateFailure(401, { error: 'invalid-code' });
    }
}

async function redeemCertificate(
    pending: PendingAccountDirectoryAuth,
    provisioningMode: ProvisioningMode | undefined,
    browserCode: string | undefined,
    proofHash: string | undefined,
    signal?: AbortSignal,
    waitForRetry?: () => Promise<void>,
) {
    const { endpoint, serverIdentityId, canonicalServerUrl, proof } = pending;
    if (!proof || await resolveAccountServiceContactEndpoint(endpoint) !== endpoint || !endpoint.startsWith('https://')) throw methodOff();
    const hostedPlainProvision = provisioningMode === 'plain' && isHappierCloudServerUrl(canonicalServerUrl);
    if (hostedPlainProvision && !await requestHostedTermsAcceptance(signal)) {
        return { kind: 'cancelled', accountCredentialCommitted: false } as const;
    }
    let recoverySecret: Uint8Array | undefined;
    const current = async () => {
        const pendingNow = await TokenStorage.getPendingAccountDirectoryAuth(pending);
        return !signal?.aborted && pendingNow?.proof === proof;
    };
    try {
        const run = async (request: CertificateRequest, transport: AccountDirectoryAuthTransport) => {
            const complete = async (token: unknown) => {
                if (typeof token !== 'string' || !token.trim()) throw new Error('Invalid Account Service credential');
                return completeAccountServiceCredential(pending, token, {
                    transport, provisionedKey: recoverySecret, isCurrent: current, signal,
                });
            };
            const post = <T>(path: string, body: object, consume: (response: Response) => Promise<T>, requestSignal?: AbortSignal) =>
                request(path, { method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(body), signal: requestSignal }, consume);
            const read = async (response: Response) => {
                if (response.status === 400 && response.headers.get('content-type')?.startsWith('text/html')) {
                    const { code } = await readHomeClientCertificateRefusal(response);
                    if (code !== 'http_bad_request') throw new HomeClientCertificateTransportError(code);
                    throw methodOff();
                }
                return readCertificateResponse(response, await response.json().catch(() => null));
            };
            const path = browserCode ? '/v1/auth/mtls/claim' : '/v1/auth/mtls';
            const credentials = browserCode ? { purpose: directoryCertificatePurpose, code: browserCode, proof }
                : { credentialKind: directoryCertificatePurpose };
            if (provisioningMode !== 'e2ee') {
                return complete((await post(path, {
                    ...credentials,
                    ...(provisioningMode === 'plain' ? { provisionPlain: true } : {}),
                    ...(hostedPlainProvision ? { termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION } } : {}),
                }, read, signal)).token);
            }

            const origin = canonicalizeKeyChallengeV2AudienceOrigin(canonicalServerUrl);
            if (!origin) throw methodOff();
            const enrollment = await post(path, {
                ...credentials, provisionE2ee: true, ...(proofHash ? { proofHash } : {}),
            }, read, signal);
            if (typeof enrollment.pending !== 'string' || !enrollment.pending.trim()
                || (browserCode !== undefined && enrollment.pending !== browserCode)) {
                throw new Error('Invalid certificate enrollment response');
            }
            const result = await finalizeMtlsKeyedEnrollment({
                claim: { code: enrollment.pending, proof },
                home: { canonicalServerUrl, audience: { origin, serverIdentityId } },
                target: { kind: 'account_service', serverIdentityId },
                endpoint: { endpointUrl: endpoint, addressAnchorUrl: endpoint, serverId: serverIdentityId,
                    canonicalServerUrl, serverIdentityId, ...transport, runtimeOrigin: transport.runtimeOrigin ?? undefined,
                    confirmAlternateAddress: false },
                current,
                post: (path, body, requestSignal) => post(path, body, async response => new Response(await response.text(), { status: response.status, headers: response.headers }), requestSignal),
                signal,
            });
            if (!result) return { kind: 'cancelled', accountCredentialCommitted: false } as const;
            let token: unknown;
            try {
                token = 'token' in result.answer ? result.answer.token : readCertificateResponse(result.answer.response, result.answer.json).token;
            } catch (error) {
                result.recoverySecret.fill(0);
                throw error;
            }
            recoverySecret = result.recoverySecret;
            return complete(token);
        };
        const result = browserCode
            ? await withApprovedAccountServiceClaim(pending, signal, run, waitForRetry)
            : await withApprovedHomeCertificateDispatch({
                target: { status: 'ready', applicationUrl: endpoint },
                canonicalAuthUrl: canonicalServerUrl,
                expectedHome: { serverIdentityId, verification: { kind: 'enrollment' } },
                certificateScope: 'accountService', credentials: null, signal,
            }, run);
        if (result.kind === 'authenticated') {
            recoverySecret?.fill(0);
            recoverySecret = undefined;
        }
        return result;
    } finally {
        if (recoverySecret) {
            try {
                const { discloseProvisionedRecoveryKey } = await import('@/components/account/auth/completeHomeCredentialAuthentication');
                await discloseProvisionedRecoveryKey(recoverySecret, { kind: 'account_service', serverIdentityId }, true);
            } catch {
                // Recovery-key disclosure cannot replace an authentication failure.
            } finally {
                recoverySecret.fill(0);
            }
        }
    }
}
