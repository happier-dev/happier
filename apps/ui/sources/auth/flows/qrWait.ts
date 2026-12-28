import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import type { QRAuthKeyPair, HomeQrEnrollmentTarget } from './qrStart';
import { decryptBox } from '@/encryption/libsodium';
import { XWING_DRAFT11_PUBLIC_KEY_BYTES } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { ACCOUNT_DIRECTORY_MAX_HOME_LOGIN_TOKEN_UTF8_BYTES } from '@happier-dev/protocol/auth/accountDirectory';
import { decodeHomeEnrollmentTokenOtherEnvelope, openHomeEnrollmentTokenOther } from '@happier-dev/protocol/crypto/homeEnrollmentTokenOther';
import { isRuntimeActive, subscribeToRuntimeActiveChange } from '@/utils/runtime/isRuntimeActive';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import {
    HOME_QR_SECRET_V2_BYTES,
    claimHomeQrProvisioningResponseV2,
    type HomeQrProvisioningContextV2,
} from '@happier-dev/protocol/crypto/qrProvisioningV2';
import tweetnacl from 'tweetnacl';
import { PAIRING_CONTENT_RELINK_REQUIRED, type PairingProvisioningFailure } from '@happier-dev/protocol/crypto/pairingProvisioning';
import {
    ENROLLMENT_POLL_IDLE_DELAY_MS,
    enrollmentPollingBackoffMs,
} from '@/auth/enrollment/enrollmentPollingBackoff';
import { trackAuthEnrollmentTransientRetry } from '@/track';
import { openContextualXWingBox } from '@/sync/encryption/nativeCryptoWorker/openContextualXWingBox';
import { NativeCryptoWorkerUnavailableError } from '@/sync/encryption/nativeCryptoWorker/types';
import { readHomeCertificateConnectionFailure, type HomeClientCertificateFailure } from '@/sync/runtime/homeClientCertificates/types';

export type { AuthCredentials } from '@/auth/storage/tokenStorage';
export type { HomeQrEnrollmentTarget } from './qrStart';

/** Terminal, user-actionable wait outcomes. Credentials never appear in failures. */
export type AuthQrWaitTerminalReason =
    | 'cancelled'
    | PairingProvisioningFailure
    | typeof PAIRING_CONTENT_RELINK_REQUIRED
    | 'rejected'
    | 'wrong_target'
    | 'malformed_response'
    | 'update_required'
    | NativeCryptoWorkerUnavailableError['code'];

export type AuthQrWaitResult =
    | Readonly<{ ok: true; credentials: AuthCredentials; homeServerIdentityId: string | null }>
    | Readonly<{ ok: false; reason: AuthQrWaitTerminalReason }>
    | Readonly<{ ok: false; reason: 'client_certificate'; failure: HomeClientCertificateFailure }>;

export type AuthQrWaitOptions = Readonly<{
    onProgress?: (dots: number) => void;
    shouldCancel?: () => boolean;
    /** Cancels the currently in-flight target request as well as future polls. */
    signal?: AbortSignal;
    /** Enrollment deadline; polling never continues past it. */
    expiresAtMs?: number;
    v2Context?: Readonly<Omit<HomeQrProvisioningContextV2, 'requesterPublicKey'> & {
        bindingProof: string;
    }>;
}>;

// Bounded payload limits for the authorized account-auth response.
const TOKEN_ENCRYPTED_MAX_CHARS = 8_192;
const RESPONSE_MAX_CHARS = 8_192;

function decodeBoundedBase64(value: unknown, maxChars: number): Uint8Array | null {
    if (typeof value !== 'string' || value.length === 0 || value.length > maxChars) return null;
    try {
        const decoded = decodeBase64(value);
        return encodeBase64(decoded) === value ? decoded : null;
    } catch {
        return null;
    }
}

function decodeUtf8Strict(value: Uint8Array): string | null {
    try {
        const decoded = new TextDecoder('utf-8', { fatal: true }).decode(value);
        return decoded.length > 0 && decoded.trim() === decoded ? decoded : null;
    } catch {
        return null;
    }
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
    const actual = Object.keys(value).sort();
    const expected = [...keys].sort();
    return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}

export function waitForQrPollOrVisibilityChange(active: boolean, delayMs: number, signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted) return Promise.resolve(false);
    return new Promise((resolve) => {
        const finish = (continueWaiting: boolean) => {
            if (timer !== undefined) clearTimeout(timer);
            unsubscribe();
            signal?.removeEventListener('abort', onAbort);
            resolve(continueWaiting);
        };
        const onAbort = () => finish(false);
        const onVisibilityChange = () => {
            if (isRuntimeActive() !== active) finish(true);
        };
        const timer = active ? setTimeout(() => finish(true), delayMs) : undefined;
        const unsubscribe = subscribeToRuntimeActiveChange(onVisibilityChange);
        signal?.addEventListener('abort', onAbort, { once: true });
        if (signal?.aborted) onAbort();
        else onVisibilityChange();
    });
}

/** Both requester polling phases use the same foreground and deadline boundary. */
export async function runVisibleQrPoll<T>(
    request: (signal: AbortSignal) => Promise<T>,
    expiresAtMs: number | undefined,
    signal?: AbortSignal,
): Promise<T | null> {
    if (!isRuntimeActive() || signal?.aborted) return null;
    const controller = new AbortController();
    const abortRequest = () => controller.abort();
    const deadline = expiresAtMs === undefined ? undefined : setTimeout(abortRequest, Math.max(0, expiresAtMs - Date.now()));
    let hidden = false;
    const stopWatching = subscribeToRuntimeActiveChange(() => {
        if (isRuntimeActive()) return;
        hidden = true;
        if (deadline !== undefined) clearTimeout(deadline);
        abortRequest();
    });
    signal?.addEventListener('abort', abortRequest, { once: true });
    const expired = () => expiresAtMs !== undefined && Date.now() >= expiresAtMs;
    try {
        const result = await request(controller.signal);
        return hidden || signal?.aborted || expired() ? null : result;
    } catch (error) {
        if (hidden || signal?.aborted || expired()) return null;
        throw error;
    } finally {
        if (deadline !== undefined) clearTimeout(deadline);
        signal?.removeEventListener('abort', abortRequest);
        stopWatching();
    }
}

function clampPollDelayToExpiry(delayMs: number, expiresAtMs: number | undefined): number {
    if (expiresAtMs === undefined) return delayMs;
    return Math.max(0, Math.min(delayMs, expiresAtMs - Date.now()));
}

/**
 * Poll the explicit target Home until it authorizes this device's enrollment. Transport
 * failures retry with bounded backoff and jitter until the deadline; malformed, oversized,
 * unbound-legacy, and wrong-target responses fail closed with typed reasons.
 */
export async function authQRWait(
    keypair: QRAuthKeyPair,
    target: HomeQrEnrollmentTarget,
    options: AuthQrWaitOptions = {},
): Promise<AuthQrWaitResult> {
    const { onProgress, shouldCancel, signal } = options;
    const context = options.v2Context;
    const expiresAtMs = context?.expiresAtMs ?? options.expiresAtMs;
    let dots = 0;
    let transientFailures = 0;

    if (
        !context
        || !target.descriptor
        || context.homeServerIdentityId !== target.descriptor.homeServerIdentityId
        || context.qrSecret.length !== HOME_QR_SECRET_V2_BYTES
        || !context.bindingProof
        || !Number.isSafeInteger(context.issuedAtMs)
        || !Number.isSafeInteger(context.expiresAtMs)
        || context.expiresAtMs <= context.issuedAtMs
    ) {
        return { ok: false, reason: 'update_required' };
    }

    const requestAtEndpoint = target.createRequest({
        ...(target.serverId ? { serverId: target.serverId } : {}),
        credentials: null,
    });

    const terminal = (reason: AuthQrWaitTerminalReason): AuthQrWaitResult => ({ ok: false, reason });

    while (true) {
        if (signal?.aborted || shouldCancel?.()) return terminal('cancelled');
        if (expiresAtMs !== undefined && Date.now() >= expiresAtMs) return terminal('expired');

        if (!isRuntimeActive()) {
            if (!await waitForQrPollOrVisibilityChange(false, 0, signal)) return terminal('cancelled');
            continue;
        }

        try {
            const reply = await runVisibleQrPoll(
                requestSignal => requestAtEndpoint('/v2/auth/account/request', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        publicKey: encodeBase64(keypair.publicKey),
                        pairId: context.pairId,
                        homeServerIdentityId: context.homeServerIdentityId,
                    }),
                    signal: requestSignal,
                }, { includeAuth: false, retry: 'none' }, async (response) => ({
                    ok: response.ok,
                    status: response.status,
                    data: response.ok ? await response.json().catch((error: unknown) => {
                        if (error instanceof SyntaxError) return null;
                        throw error;
                    }) as unknown : null,
                })),
                expiresAtMs,
                signal,
            );
            if (reply === null) continue;
            if (!reply.ok) {
                if (reply.status === 404 || reply.status === 410) return terminal('expired');
                if (reply.status === 403) return terminal('wrong_target');
                if (reply.status >= 400 && reply.status < 500 && reply.status !== 408 && reply.status !== 429) {
                    return terminal('malformed_response');
                }
                transientFailures += 1;
                trackAuthEnrollmentTransientRetry();
            } else {
                const { data } = reply;
                if (!data || typeof data !== 'object') {
                    return terminal('malformed_response');
                }
                const record = data as Record<string, unknown>;
                if (record.state === 'requested') {
                    if (!hasExactKeys(record, ['state'])) return terminal('malformed_response');
                    transientFailures = 0;
                } else if (record.state === 'rejected' || record.state === PAIRING_CONTENT_RELINK_REQUIRED) {
                    if (!hasExactKeys(record, ['state'])) return terminal('malformed_response');
                    return terminal(record.state);
                } else if (record.state === 'authorized') {
                    const protectedToken = keypair.publicKey.length === XWING_DRAFT11_PUBLIC_KEY_BYTES;
                    if (!hasExactKeys(record, protectedToken
                        ? ['state', 'homeAccountId', 'tokenEncrypted', 'response']
                        : ['state', 'tokenEncrypted', 'response'])
                        || typeof record.tokenEncrypted !== 'string') {
                        return terminal('malformed_response');
                    }
                    transientFailures = 0;

                    const responseBytes = decodeBoundedBase64(record.response, RESPONSE_MAX_CHARS);
                    if (!responseBytes) return terminal('malformed_response');
                    const claim = claimHomeQrProvisioningResponseV2(
                        { ...context, requesterPublicKey: keypair.publicKey },
                        responseBytes,
                        Date.now(),
                    );
                    if (!claim.ok) return terminal(claim.reason);
                    const { material } = claim;

                    const maxPlaintextBytes = ACCOUNT_DIRECTORY_MAX_HOME_LOGIN_TOKEN_UTF8_BYTES;
                    let openedToken: Uint8Array | null;
                    if (protectedToken) {
                        if (typeof record.homeAccountId !== 'string' || !record.homeAccountId.trim()) {
                            return terminal('malformed_response');
                        }
                        const envelope = decodeHomeEnrollmentTokenOtherEnvelope(record.tokenEncrypted, 'base64', maxPlaintextBytes);
                        if (!envelope) return terminal('malformed_response');
                        openedToken = await openHomeEnrollmentTokenOther({
                            purpose: 'qr-token',
                            admission: {
                                homeId: context.homeServerIdentityId,
                                accountId: record.homeAccountId,
                                admissionId: context.pairId,
                            },
                            envelope,
                            recipient: keypair,
                            maxPlaintextBytes,
                        }, input => openContextualXWingBox(input, signal)).catch(error => {
                            if (error instanceof NativeCryptoWorkerUnavailableError) throw error;
                            return null;
                        });
                        if (signal?.aborted || shouldCancel?.()) return terminal('cancelled');
                        if (Date.now() >= context.expiresAtMs) return terminal('expired');
                        if (!isRuntimeActive()) continue;
                    } else {
                        const envelope = decodeBoundedBase64(record.tokenEncrypted, TOKEN_ENCRYPTED_MAX_CHARS);
                        openedToken = envelope ? decryptBox(envelope, keypair.secretKey) : null;
                    }
                    if (!openedToken || openedToken.length === 0 || openedToken.length > maxPlaintextBytes) {
                        return terminal('malformed_response');
                    }
                    const token = decodeUtf8Strict(openedToken);
                    if (!token) return terminal('malformed_response');

                    const credentials: AuthCredentials = material.type === 'tokenOnly'
                        ? { token }
                        : material.type === 'rotatedContent' ? {
                            token,
                            rotatedContent: {
                                contentRoot: encodeBase64(material.contentRoot),
                                recoveryLocator: encodeBase64(material.recoveryLocator),
                            },
                        } : {
                            token,
                            encryption: {
                                machineKey: encodeBase64(material.key),
                                contentRoot: encodeBase64(material.contentRoot),
                                publicKey: encodeBase64(tweetnacl.box.keyPair.fromSecretKey(material.key).publicKey),
                            },
                        };

                    return {
                        ok: true,
                        credentials,
                        homeServerIdentityId: context.homeServerIdentityId,
                    };
                } else {
                    return terminal('malformed_response');
                }
            }
        } catch (error) {
            if (signal?.aborted || shouldCancel?.()) return terminal('cancelled');
            if (expiresAtMs !== undefined && Date.now() >= expiresAtMs) return terminal('expired');
            if (error instanceof NativeCryptoWorkerUnavailableError) return terminal(error.code);
            const failure = readHomeCertificateConnectionFailure(error);
            if (failure && !failure.retryable) return { ok: false, reason: 'client_certificate', failure: { code: failure.code } };
            // Polling is long-lived; transport failures must not discard an otherwise
            // valid pairing. Payload-level problems above return terminal results
            // directly instead of throwing.
            transientFailures += 1;
            trackAuthEnrollmentTransientRetry();
        }

        onProgress?.(dots);
        dots += 1;

        const waitMs = transientFailures > 0
            ? enrollmentPollingBackoffMs(transientFailures)
            : ENROLLMENT_POLL_IDLE_DELAY_MS;
        const boundedWaitMs = clampPollDelayToExpiry(waitMs, expiresAtMs);
        if (boundedWaitMs === 0) return terminal('expired');
        if (isRuntimeActive() && !await waitForQrPollOrVisibilityChange(true, boundedWaitMs, signal)) return terminal('cancelled');
    }
}
