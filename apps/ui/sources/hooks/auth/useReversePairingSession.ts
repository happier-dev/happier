import { getHomeEnrollmentTokenRecipientProfile } from '@happier-dev/protocol/crypto/homeEnrollmentTokenRecipient';
import * as React from 'react';

import { acquireHomeAuthenticationTransport, resolveHomeEnrollmentTransport } from '@/auth/enrollment/homeEnrollmentTransport';
import { authQRStart, type HomeQrEnrollmentTarget, type QRAuthKeyPair } from '@/auth/flows/qrStart';
import { closeHomeAuthenticationTransport } from '@/auth/flows/withHomeAuthenticationTransport';
import { authQRWait, runVisibleQrPoll, waitForQrPollOrVisibilityChange } from '@/auth/flows/qrWait';
import { buildRenderableHomeQrInviteDeepLink } from '@/auth/pairing/pairingUrl';
import { resolveReversePairingHome, type ReversePairingHomeFailure } from '@/auth/pairing/resolveReversePairingHome';
import { isDataKeyAuthCredentials, isRotatedContentAuthCredentials, needsPairingContentRelink, TokenStorage } from '@/auth/storage/tokenStorage';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { pairingRequest } from '@/sync/api/account/apiPairingAuth';
import { isServerFeaturesProbeRetryable, observeAuthenticatedServerFeaturesFresh, probeServerFeaturesAtUrl, type ServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import {
    adoptHomeProfileWithCredentials,
    finalizeRetainedHomeProfileAdoption,
    HomeProfileAdoptionPartialCommitError,
    isHomeProfileAdoptionPartialCommitFailure,
    type HomeProfileAdoptionPartialCommitFailure,
} from '@/sync/domains/server/adoptHomeProfile';
import { homeTransportFields } from '@/sync/runtime/homeCarrier';
import { readHomeCertificateConnectionFailure, readHomeClientCertificateFailure, type HomeClientCertificateFailure, type HomeClientCertificateRepair } from '@/sync/runtime/homeClientCertificates/types';
import { getSavedHomeConnectionAddress, getServerProfileById, setServerProfileIdentityForUrl } from '@/sync/domains/server/serverProfiles';
import { createServerUrlComparableKey } from '@/sync/domains/server/url/serverUrlCanonical';
import { parseToken } from '@/utils/auth/parseToken';
import { isRuntimeActive, subscribeToRuntimeActiveChange } from '@/utils/runtime/isRuntimeActive';
import { computeHomeQrBindingProofV2, createHomeQrReverseInviteV2, deriveHomeQrRendezvousSecretV2, type HomeQrInviteV2 } from '@happier-dev/protocol/crypto/qrProvisioningV2';
import { PAIRING_CONTENT_RELINK_REQUIRED, type PairingProvisioningFailure } from '@happier-dev/protocol/crypto/pairingProvisioning';
import type { HomeConnectionDescriptorV1 } from '@happier-dev/protocol/auth/accountDirectory';
import { confirmAccountKeyReplacement } from '@/components/account/confirmAccountKeyDiscard';
import { enrollmentPollingBackoffMs } from '@/auth/enrollment/enrollmentPollingBackoff';
import { NATIVE_CRYPTO_WORKER_UNAVAILABLE_CODE } from '@/sync/encryption/nativeCryptoWorker/types';
import { admitDirectHomeQrV2 } from '@happier-dev/cli-common/homeEnrollment';

export type ReversePairingPresentation =
    | Readonly<{ phase: 'generating' }>
    /** No saved Home matches the requested target: the person picks one before a code can exist. */
    | Readonly<{ phase: 'no_target' }>
    | Readonly<{ phase: 'target_failure'; reason: ReversePairingHomeFailure; descriptor?: HomeConnectionDescriptorV1; certificateFailure?: HomeClientCertificateFailure; certificateRepair?: HomeClientCertificateRepair }>
    | Readonly<{ phase: 'ready'; invite: HomeQrInviteV2; link: string; qrAvailable: boolean; descriptor: HomeConnectionDescriptorV1 }>
    | Readonly<{ phase: 'adding'; descriptor: HomeConnectionDescriptorV1; expiresAtMs: number }>
    | Readonly<{ phase: 'succeeded'; descriptor: HomeConnectionDescriptorV1; profileId: string }>
    | Readonly<{ phase: 'expired'; descriptor: HomeConnectionDescriptorV1; renew: boolean }>
    | Readonly<{ phase: 'invalid'; descriptor?: HomeConnectionDescriptorV1; reason?: Exclude<PairingProvisioningFailure, 'expired'> | typeof PAIRING_CONTENT_RELINK_REQUIRED }>
    /** The person left the code for another way in, or cancelled it: nothing failed. */
    | Readonly<{ phase: 'cancelled'; descriptor?: HomeConnectionDescriptorV1 }>
    | Readonly<{ phase: 'rejected' | 'account_key_kept' | 'pairing_disabled' | 'code_generation_failed' | 'update_required'; descriptor?: HomeConnectionDescriptorV1 }>
    | Readonly<{
        phase: 'retryable_error';
        descriptor?: HomeConnectionDescriptorV1;
        partialCommit: HomeProfileAdoptionPartialCommitFailure | null;
    }>;

type ReverseAttempt = {
    generation: number;
    controller: AbortController;
    target: HomeQrEnrollmentTarget | null;
    authorityClaimed: boolean;
    presentationAttached: boolean;
    resumeAfterRepair?: () => void;
};

type TargetFailure = Readonly<{ reason: ReversePairingHomeFailure; certificateFailure?: HomeClientCertificateFailure }>;

/** The gateway turned this device's certificate away before the Home was reached. A bare 400 names no cause. */
function certificateTargetFailure(certificateFailure: HomeClientCertificateFailure | undefined): TargetFailure | undefined {
    return certificateFailure ? { reason: 'network', certificateFailure } : undefined;
}

function readTargetProbeFailure(snapshot: ServerFeaturesSnapshot): TargetFailure | undefined {
    if (snapshot.status !== 'error') return undefined;
    return certificateTargetFailure(snapshot.certificateFailure)
        ?? (snapshot.reason === 'response_status' ? undefined : { reason: snapshot.reason });
}

function isTransientStatus(status: number): boolean {
    return status === 0 || status === 408 || status === 429 || status >= 500;
}

/** Owns one credentialless, known-target requester-displayed QR lifecycle in memory. */
export function useReversePairingSession(params: Readonly<{
    enabled: boolean;
    targetProfileId: string | null;
    renewOnExpiry?: boolean;
    repairAccountId?: string;
    beforeAdoption?: (signal: AbortSignal) => Promise<(() => void) | undefined>;
}>): Readonly<{
    presentation: ReversePairingPresentation;
    canCancel: boolean;
    canRetryRetainedHome: boolean;
    retryRetainedHome: () => Promise<void>;
    start: () => Promise<void>;
    cancel: () => Promise<void>;
}> {
    const [presentation, setPresentation] = React.useState<ReversePairingPresentation>({ phase: 'generating' });
    const attemptRef = React.useRef<ReverseAttempt | null>(null);
    const generationRef = React.useRef(0);
    const startedRef = React.useRef(false);
    const retainedAdoptionRef = React.useRef<Readonly<{
        descriptor: HomeConnectionDescriptorV1;
        expiresAtMs: number;
        failure: HomeProfileAdoptionPartialCommitError;
        finish: () => ReturnType<typeof finalizeRetainedHomeProfileAdoption>;
    }> | null>(null);

    const retryRetainedHome = React.useCallback(async () => {
        const retry = retainedAdoptionRef.current;
        if (!retry) return;
        retainedAdoptionRef.current = null;
        const { descriptor, expiresAtMs, failure, finish } = retry;
        setPresentation({ phase: 'adding', descriptor, expiresAtMs });
        try {
            const profile = await finish();
            if (profile) {
                setPresentation({ phase: 'succeeded', descriptor, profileId: profile.id });
                return;
            }
        } catch {
            retainedAdoptionRef.current = retry;
        }
        setPresentation({ phase: 'retryable_error', descriptor, partialCommit: failure });
    }, []);

    const isCurrent = React.useCallback((attempt: ReverseAttempt) => (
        attemptRef.current === attempt
        && generationRef.current === attempt.generation
        && !attempt.controller.signal.aborted
    ), []);

    const retire = React.useCallback(async (attempt: ReverseAttempt) => {
        if (attemptRef.current === attempt) attemptRef.current = null;
        const target = attempt.target;
        attempt.target = null;
        await target?.close().catch(() => {});
    }, []);

    const publish = React.useCallback((attempt: ReverseAttempt, next: ReversePairingPresentation) => {
        if (attempt.presentationAttached && isCurrent(attempt)) setPresentation(next);
    }, [isCurrent]);

    const cancel = React.useCallback(async () => {
        const attempt = attemptRef.current;
        if (!attempt || attempt.authorityClaimed) return;
        generationRef.current += 1;
        attempt.controller.abort();
        await retire(attempt);
        setPresentation((current) => ({
            phase: 'cancelled',
            ...('descriptor' in current && current.descriptor ? { descriptor: current.descriptor } : {}),
        }));
    }, [retire]);

    const start = React.useCallback(async () => {
        if (!params.enabled) return;
        if (attemptRef.current) {
            attemptRef.current.resumeAfterRepair?.();
            return;
        }
        retainedAdoptionRef.current = null;
        const generation = generationRef.current + 1;
        generationRef.current = generation;
        const attempt: ReverseAttempt = {
            generation,
            controller: new AbortController(),
            target: null,
            authorityClaimed: false,
            presentationAttached: true,
        };
        attemptRef.current = attempt;
        setPresentation({ phase: 'generating' });

        let releasePresentation: (() => void) | undefined;
        let adopted = false;
        try {
            // Resolve only the caller-selected stored Home. Ambient focus and fallback profiles
            // are deliberately not enrollment authority.
            const profile = params.targetProfileId ? getServerProfileById(params.targetProfileId) : null;
            if (!profile) {
                publish(attempt, { phase: 'no_target' });
                return;
            }
            const repairAccountId = params.repairAccountId;
            const repairCredentials = repairAccountId ? await TokenStorage.getCredentialsForServerUrl(profile.serverUrl, { serverId: profile.id }) : null;
            if (!isCurrent(attempt)) return;
            if (repairAccountId && (!needsPairingContentRelink(repairCredentials) || parseToken(repairCredentials.token) !== repairAccountId)) {
                publish(attempt, { phase: 'invalid' });
                return;
            }
            let admission = resolveReversePairingHome(profile);
            let publicDiscovery: ServerFeaturesSnapshot | undefined;
            if (!admission) {
                const discovery = await acquireHomeAuthenticationTransport({
                    ...(profile.descriptorProvenance === 'advisory-only' && profile.serverIdentityId
                        ? { serverIdentityId: profile.serverIdentityId, canonicalServerUrl: profile.canonicalServerUrl ?? profile.serverUrl }
                        : { runtimeOrigin: getSavedHomeConnectionAddress({
                            canonicalServerUrl: profile.canonicalServerUrl ?? profile.serverUrl, serverIdentityId: profile.id,
                        }) }),
                    certificateScope: 'home', signal: attempt.controller.signal,
                });
                try {
                    publicDiscovery = await probeServerFeaturesAtUrl({
                        endpointUrl: profile.serverUrl,
                        ...discovery.transport,
                        serverId: profile.id,
                        force: true,
                        signal: attempt.controller.signal,
                    });
                } finally {
                    await closeHomeAuthenticationTransport(discovery.close);
                }
                if (!isCurrent(attempt)) return;
                const failure = readTargetProbeFailure(publicDiscovery);
                if (failure) {
                    publish(attempt, { phase: 'target_failure', ...failure });
                    return;
                }
                if (isServerFeaturesProbeRetryable(publicDiscovery)) {
                    publish(attempt, { phase: 'retryable_error', partialCommit: null });
                    return;
                }
                if (publicDiscovery.status === 'ready') {
                    admission = resolveReversePairingHome(profile, {
                        serverIdentityId: publicDiscovery.serverIdentityId ?? null,
                        descriptor: publicDiscovery.features.homeConnectionDescriptor,
                    });
                }
            }
            if (admission && 'reason' in admission) {
                publish(attempt, { phase: 'target_failure', reason: admission.reason });
                return;
            }
            if (!admission) {
                // A Home that answered but offers no credentialless request for this device has
                // this sign-in way off; any other refusal stays an invalid target.
                publish(attempt, publicDiscovery?.status === 'ready' ? { phase: 'pairing_disabled' } : { phase: 'invalid' });
                return;
            }
            const { descriptor } = admission;
            const transportResolution = await resolveHomeEnrollmentTransport(descriptor);
            if (!isCurrent(attempt)) {
                if (transportResolution.ok) await transportResolution.transport.close().catch(() => {});
                return;
            }
            if (!transportResolution.ok) {
                const { certificateRepair } = transportResolution;
                publish(attempt, certificateRepair
                    ? { phase: 'target_failure', reason: 'network', certificateFailure: certificateRepair.failure, certificateRepair, descriptor }
                    : { phase: 'retryable_error', descriptor, partialCommit: null });
                return;
            }
            let target: HomeQrEnrollmentTarget = { ...transportResolution.transport, serverId: profile.id };
            attempt.target = target;
            const featureSnapshot = publicDiscovery ?? await probeServerFeaturesAtUrl({
                endpointUrl: target.endpointUrl,
                ...homeTransportFields(target),
                serverId: profile.id,
                force: true,
                signal: attempt.controller.signal,
            });
            if (!isCurrent(attempt)) return;
            const failure = readTargetProbeFailure(featureSnapshot);
            if (failure) {
                publish(attempt, { phase: 'target_failure', ...failure, descriptor });
                return;
            }
            if (featureSnapshot.status !== 'ready') {
                publish(attempt, { phase: 'invalid', descriptor });
                return;
            }
            if (featureSnapshot.serverIdentityId !== descriptor.homeServerIdentityId) {
                publish(attempt, { phase: 'target_failure', reason: 'identity_conflict', descriptor });
                return;
            }
            if (admitDirectHomeQrV2(featureSnapshot.features).kind !== 'admitted') {
                publish(attempt, { phase: 'pairing_disabled', descriptor });
                return;
            }

            let material: Awaited<ReturnType<typeof createHomeQrReverseInviteV2>>;
            try {
                material = await createHomeQrReverseInviteV2({
                    home: descriptor,
                    recipientProfile: getHomeEnrollmentTokenRecipientProfile(),
                    nowMs: Date.now(),
                    randomBytes: getRandomBytes,
                    ttlMs: featureSnapshot.features.capabilities.auth.pairing?.ttlMs,
                });
            } catch {
                publish(attempt, { phase: 'code_generation_failed', descriptor });
                return;
            }
            if (!isCurrent(attempt)) return;
            const keypair: QRAuthKeyPair = {
                publicKey: material.requesterPublicKey,
                secretKey: material.requesterSecretKey,
            };
            const started = await authQRStart(keypair, target, { signal: attempt.controller.signal });
            if (!isCurrent(attempt)) return;
            if (!started.ok) {
                if (started.reason === 'client_certificate') {
                    publish(attempt, { phase: 'target_failure', reason: 'network', certificateFailure: started.failure, descriptor });
                    return;
                }
                publish(attempt, {
                    phase: started.reason === 'transient' ? 'retryable_error' : 'invalid',
                    descriptor,
                    ...(started.reason === 'transient' ? { partialCommit: null } : {}),
                } as ReversePairingPresentation);
                return;
            }
            const renderable = buildRenderableHomeQrInviteDeepLink({ invite: material.invite });
            if (!renderable.ok && renderable.reason === 'invalid_invite') {
                publish(attempt, { phase: 'invalid', descriptor });
                return;
            }
            const ready = {
                phase: 'ready',
                invite: material.invite,
                link: renderable.link,
                qrAvailable: renderable.ok,
                descriptor,
            } as const;
            publish(attempt, ready);

            const bindingProof = computeHomeQrBindingProofV2({
                direction: material.invite.direction,
                qrSecret: material.qrSecret,
                pairId: material.invite.pairId,
                homeServerIdentityId: descriptor.homeServerIdentityId,
                requesterPublicKey: material.requesterPublicKey,
                expiresAtMs: material.invite.expiresAtMs,
            });
            const pairingParams = {
                pairId: material.invite.pairId,
                secret: encodeBase64(deriveHomeQrRendezvousSecretV2(material.qrSecret), 'base64url'),
                publicKey: encodeBase64(material.requesterPublicKey),
                homeServerIdentityId: descriptor.homeServerIdentityId,
                expiresAtMs: material.invite.expiresAtMs,
                bindingProof,
            };
            let failures = 0;
            const { expiresAtMs } = material.invite;
            const { signal } = attempt.controller;
            // Keep the accepted invitation and the original deadline while its exact gateway is repaired.
            const repairTransport = async (initialFailure: HomeClientCertificateFailure): Promise<boolean> => {
                const destination = target.authenticatedCredentialDestination;
                const address = destination?.kind === 'https' ? destination.applicationUrl : null;
                let failure = initialFailure;
                const showFailure = () => publish(attempt, {
                    phase: 'target_failure', reason: 'network', descriptor, certificateFailure: failure,
                    ...(address ? { certificateRepair: { address, failure } } : {}),
                });
                while (isCurrent(attempt) && Date.now() < expiresAtMs) {
                    if (!isRuntimeActive()) {
                        if (!await waitForQrPollOrVisibilityChange(false, 0, signal)) return false;
                        continue;
                    }
                    const resumed = await runVisibleQrPoll(repairSignal => new Promise<true>(resolve => {
                        const finish = () => {
                            attempt.resumeAfterRepair = undefined;
                            repairSignal.removeEventListener('abort', finish);
                            resolve(true);
                        };
                        attempt.resumeAfterRepair = finish;
                        repairSignal.addEventListener('abort', finish, { once: true });
                        showFailure();
                    }), expiresAtMs, signal);
                    if (!resumed || !isCurrent(attempt)) continue;
                    if (address) {
                        const replacement = await runVisibleQrPoll(repairSignal => resolveHomeEnrollmentTransport(descriptor, {
                            runtimeOrigin: address, runtimeCarrier: 'https', certificate: { signal: repairSignal },
                        }).then(async resolution => {
                            if (resolution.ok && repairSignal.aborted) await resolution.transport.close().catch(() => {});
                            return resolution;
                        }), expiresAtMs, signal);
                        if (!replacement || !isCurrent(attempt)) {
                            if (replacement?.ok) await replacement.transport.close().catch(() => {});
                            continue;
                        }
                        if (!replacement.ok) {
                            failure = replacement.certificateRepair?.failure ?? failure;
                            continue;
                        }
                        void target.close().catch(() => {});
                        target = { ...replacement.transport, serverId: profile.id };
                        attempt.target = target;
                    }
                    publish(attempt, ready);
                    return true;
                }
                publish(attempt, { phase: 'expired', descriptor, renew: true });
                return false;
            };
            while (isCurrent(attempt)) {
                if (Date.now() >= expiresAtMs) {
                    publish(attempt, { phase: 'expired', descriptor, renew: true });
                    return;
                }
                if (!isRuntimeActive()) {
                    if (!await waitForQrPollOrVisibilityChange(false, 0, signal)) return;
                    continue;
                }
                const request = await runVisibleQrPoll(
                    requestSignal => pairingRequest(pairingParams, target, { signal: requestSignal }),
                    expiresAtMs,
                    signal,
                ).catch(async (error: unknown) => {
                    const failure = readHomeCertificateConnectionFailure(error);
                    if (failure && !failure.retryable) {
                        await repairTransport({ code: failure.code });
                        return null;
                    }
                    if (failure?.retryable || error instanceof TypeError) {
                        return { ok: false, reason: 'http_error', status: 0 } as const;
                    }
                    throw error;
                });
                if (!isCurrent(attempt)) return;
                if (request === null) continue;
                if (request.ok) break;
                // In the requester-displayed direction, the authenticated scanner owns
                // row creation. A 404 is therefore the expected pre-row wait until that
                // trusted device has scanned this still-visible invite. Once the tuple is
                // installed, authQRWait owns disappearance/expiry as a terminal outcome.
                if (request.reason !== 'not_found' && !isTransientStatus(request.status)) {
                    publish(attempt, { phase: 'invalid', descriptor });
                    return;
                }
                failures += 1;
                const remainingMs = expiresAtMs - Date.now();
                const waitMs = Math.min(enrollmentPollingBackoffMs(failures), Math.max(0, remainingMs));
                if (waitMs > 0 && isRuntimeActive() && !await waitForQrPollOrVisibilityChange(true, waitMs, signal)) return;
            }
            if (!isCurrent(attempt)) return;
            // Requester registration is not trusted-device completion. Keep the exact
            // invite visible while the authenticated scanner verifies and commits the response.
            const waitForApproval = () => authQRWait(keypair, target, {
                signal: attempt.controller.signal,
                expiresAtMs: material.invite.expiresAtMs,
                v2Context: {
                    direction: material.invite.direction,
                    pairId: material.invite.pairId,
                    homeServerIdentityId: descriptor.homeServerIdentityId,
                    qrSecret: material.qrSecret,
                    bindingProof,
                    issuedAtMs: material.invite.issuedAtMs,
                    expiresAtMs: material.invite.expiresAtMs,
                },
            });
            let result = await waitForApproval();
            while (isCurrent(attempt) && !result.ok && result.reason === 'client_certificate') {
                if (!await repairTransport(result.failure)) return;
                result = await waitForApproval();
            }
            if (!isCurrent(attempt)) return;
            if (!result.ok) {
                if (result.reason === 'expired') {
                    // An early server refusal keeps the explicit recovery instead of registering in a loop.
                    publish(attempt, { phase: 'expired', descriptor, renew: Date.now() >= expiresAtMs });
                } else if (result.reason === NATIVE_CRYPTO_WORKER_UNAVAILABLE_CODE || result.reason === 'update_required') {
                    publish(attempt, { phase: 'update_required', descriptor });
                } else if (result.reason === 'rejected') {
                    publish(attempt, { phase: 'rejected', descriptor });
                } else if (result.reason === 'unknown_pairing_envelope' || result.reason === 'wrong_pairing_transcript'
                    || result.reason === PAIRING_CONTENT_RELINK_REQUIRED) {
                    publish(attempt, { phase: 'invalid', descriptor, reason: result.reason });
                } else {
                    publish(attempt, result.reason === 'cancelled'
                        ? { phase: 'retryable_error', descriptor, partialCommit: null }
                        : { phase: 'invalid', descriptor });
                }
                return;
            }
            if (repairAccountId && (!(isRotatedContentAuthCredentials(result.credentials)
                || (isDataKeyAuthCredentials(result.credentials) && result.credentials.encryption.contentRoot !== undefined))
                || parseToken(result.credentials.token) !== repairAccountId)) {
                publish(attempt, { phase: 'invalid', descriptor });
                return;
            }
            // The authenticated Home has now returned a sealed response bound to this
            // requester's immutable key. Credential adoption is the first non-cancellable
            // local commit boundary.
            attempt.authorityClaimed = true;
            publish(attempt, { phase: 'adding', descriptor, expiresAtMs: material.invite.expiresAtMs });
            if (attempt.presentationAttached && params.beforeAdoption) {
                releasePresentation = await params.beforeAdoption(signal);
                if (!isCurrent(attempt)) return;
            }
            let adoptionDescriptor = descriptor;
            if (admission.requiresAuthenticatedObservation) {
                const observation = await observeAuthenticatedServerFeaturesFresh({
                    request: target.createRequest({ serverId: profile.id, credentials: result.credentials }),
                });
                if (!isCurrent(attempt)) return;
                const published = observation.status === 'ready' ? observation.features.homeConnectionDescriptor : undefined;
                if (!published || observation.status !== 'ready' || observation.serverIdentityId !== descriptor.homeServerIdentityId
                    || published.homeServerIdentityId !== descriptor.homeServerIdentityId
                    || createServerUrlComparableKey(published.canonicalServerUrl) !== createServerUrlComparableKey(descriptor.canonicalServerUrl)) {
                    publish(attempt, { phase: 'retryable_error', descriptor, partialCommit: null });
                    return;
                }
                // Adoption writes the credential under this Home's identity, so the saved Home has to carry it first.
                const observed = await setServerProfileIdentityForUrl(profile.serverUrl, observation.serverIdentityId);
                if (!isCurrent(attempt)) return;
                if (observed?.serverIdentityId !== descriptor.homeServerIdentityId) {
                    publish(attempt, { phase: 'target_failure', reason: 'identity_conflict', descriptor });
                    return;
                }
                adoptionDescriptor = published;
            }
            // A repair replaces exactly the sign-in it checked, for the same Account and key.
            if (!repairCredentials) {
                const replaces = await confirmAccountKeyReplacement({
                    serverUrl: adoptionDescriptor.canonicalServerUrl, serverId: adoptionDescriptor.homeServerIdentityId,
                }, result.credentials);
                if (!isCurrent(attempt)) return;
                if (!replaces) {
                    publish(attempt, { phase: 'account_key_kept', descriptor });
                    return;
                }
            }
            let adoptedProfileId: string;
            try {
                const adoptedProfile = await adoptHomeProfileWithCredentials({
                    descriptor: adoptionDescriptor,
                    source: 'qr',
                    preserveUserLabel: true,
                    credentials: result.credentials,
                    ...(repairCredentials ? { expectedCredentials: repairCredentials } : {}),
                    shouldCancel: () => !isCurrent(attempt!),
                });
                adoptedProfileId = adoptedProfile.id;
                adopted = true;
            } catch (error) {
                if (!isCurrent(attempt)) return;
                if (error instanceof HomeProfileAdoptionPartialCommitError && error.canRetry) {
                    retainedAdoptionRef.current = {
                        descriptor: adoptionDescriptor,
                        expiresAtMs: material.invite.expiresAtMs,
                        failure: error,
                        finish: () => finalizeRetainedHomeProfileAdoption({
                            descriptor: adoptionDescriptor,
                            source: 'qr',
                            preserveUserLabel: true,
                            credentials: result.credentials,
                        }, error),
                    };
                }
                publish(attempt, {
                    phase: 'retryable_error',
                    descriptor,
                    partialCommit: isHomeProfileAdoptionPartialCommitFailure(error) ? error : null,
                });
                return;
            }
            if (isCurrent(attempt)) {
                publish(attempt, { phase: 'succeeded', descriptor: adoptionDescriptor, profileId: adoptedProfileId });
            }
        } catch (error) {
            if (!isCurrent(attempt)) return;
            const descriptor = attempt.target?.descriptor;
            const failure = certificateTargetFailure(readHomeClientCertificateFailure(error));
            if (failure) {
                publish(attempt, { phase: 'target_failure', ...failure, ...(descriptor ? { descriptor } : {}) });
                return;
            }
            publish(attempt, {
                phase: 'retryable_error',
                ...(descriptor ? { descriptor } : {}),
                partialCommit: null,
            });
        } finally {
            if (!adopted || !attempt.presentationAttached) releasePresentation?.();
            await retire(attempt);
        }
    }, [isCurrent, params.beforeAdoption, params.enabled, params.repairAccountId, params.targetProfileId, publish, retire]);

    React.useEffect(() => {
        if (!params.enabled || startedRef.current) return;
        startedRef.current = true;
        void start();
    }, [params.enabled, start]);

    const renewExpired = params.renewOnExpiry !== false && presentation.phase === 'expired' && presentation.renew;
    React.useEffect(() => {
        if (!params.enabled || !renewExpired) return;
        const renewWhenVisible = () => {
            if (isRuntimeActive()) void start();
        };
        const unsubscribe = subscribeToRuntimeActiveChange(renewWhenVisible);
        renewWhenVisible();
        return unsubscribe;
    }, [params.enabled, renewExpired, start]);

    React.useEffect(() => () => {
        const attempt = attemptRef.current;
        if (!attempt) return;
        attempt.presentationAttached = false;
        if (attempt.authorityClaimed) return;
        generationRef.current += 1;
        attempt.controller.abort();
        void retire(attempt);
    }, [retire]);

    return {
        presentation,
        canCancel: attemptRef.current !== null
            && !attemptRef.current.authorityClaimed
            && (presentation.phase === 'ready' || presentation.phase === 'target_failure'),
        canRetryRetainedHome: retainedAdoptionRef.current !== null,
        retryRetainedHome,
        start,
        cancel,
    };
}
