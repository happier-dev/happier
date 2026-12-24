import type { HomeConnectionDescriptorV1 } from '@happier-dev/protocol/auth/accountDirectory';
import { TokenStorage } from '@/auth/storage/tokenStorage';

import {
    resolveEndpointReachabilityRemediation,
    type EndpointReachabilityRemediation,
} from '@/components/serverReachability/remediation';
import { observeAuthenticatedServerFeaturesFresh, primeServerFeaturesSnapshot, probeServerFeaturesAtUrl, readServerFeaturesCertificateFailure } from '@/sync/api/capabilities/serverFeaturesClient';
import { adoptHomeProfileWithCredentials, type AdoptHomeProfileWithCredentialsInput } from '@/sync/domains/server/adoptHomeProfile';
import { readHomeAddressSelection, resolveHomeConnectionAddress, type HomeAddressSelection } from '@/sync/domains/server/homeAddressSelection';
import { createServerFetchAtEndpoint } from '@/sync/http/client';
import {
    adoptHomeProfile,
    defaultHomeNameForAddress,
    isActiveServerSelectionExplicit,
    resolveServerProfileForPortableIdentity,
    type ServerProfile,
} from '@/sync/domains/server/serverProfiles';
import { canonicalizeServerUrl, createServerUrlComparableKey, resolveHomeClientCertificateOrigin } from '@/sync/domains/server/url/serverUrlCanonical';
import { isInsecureRemoteHttpServerUrl, isLoopbackServerUrl } from '@/sync/domains/server/url/serverUrlClassification';
import { createEndpointReadinessProbe, isWebMixedContentBlocked, type EndpointReadinessProbeResult } from '@/sync/runtime/connectivity/createEndpointReadinessProbe';
import { SERVER_PEER_LIVENESS_WINDOW_MS } from '@/sync/runtime/connectivity/serverReachabilityTuning';
import { mergeAbortSignals } from '@/utils/runtime/abortSignals';
import {
    cancelHomeClientCertificateAttempt,
    commitVerifiedHomeClientCertificate,
    prepareHomeClientCertificateEndpoint,
    stageHomeClientCertificateReuse,
    supportsHomeClientCertificateReuse,
    type PreparedHomeCertificateEndpoint,
} from '@/sync/runtime/homeClientCertificates/runtime';
import type { HomeCertificateAttempt } from '@/sync/runtime/homeClientCertificates/selection';
import { HomeClientCertificateTransportError, readHomeClientCertificateFailureCode, type HomeClientCertificateFailure } from '@/sync/runtime/homeClientCertificates/types';
import { log } from '@/log';
import { isDesktopHost } from '@/utils/platform/desktopHost';

export type HomeAddressChangeConfirmation = Readonly<{ previousUrl: string; nextUrl: string }>;
/** The two addresses the Keep/Use choice is between: the one entered and the one the Home advertises. */
export type CanonicalAddressChoice = Readonly<{ enteredUrl: string; canonicalUrl: string }>;
export type HomeCertificateReuseChoice = Readonly<{ sourceOrigin: string; targetOrigin: string; signal?: AbortSignal }>;

export type ConnectHomeAtAddressInput = Readonly<{
    serverUrl: string;
    displayName?: string;
    source?: 'manual' | 'url' | 'notification';
    /** A supplied link's claimed Home: an address reporting another identity is refused before anything is saved. */
    expectedServerIdentityId?: string;
    /** A link can introduce advisory transport facts, without choosing a different public address. */
    advisoryDescriptor?: HomeConnectionDescriptorV1;
    signal?: AbortSignal;
    certificateAttempt?: HomeCertificateAttempt | null;
    confirmInsecureHttp: () => Promise<boolean>;
    confirmCanonicalUrl: (addressChange?: HomeAddressChangeConfirmation, choice?: CanonicalAddressChoice) => Promise<boolean>;
    /** Null, on both certificate questions, means nobody is there to ask. */
    confirmCertificateReuse: ((choice: HomeCertificateReuseChoice) => Promise<'reuse' | 'choose' | 'keep'>) | null;
    chooseCertificateForCanonicalAddress: ((input: Readonly<{
        address: string;
        failure?: HomeClientCertificateFailure;
        signal?: AbortSignal;
    }>) => Promise<HomeCertificateAttempt | null>) | null;
}>;

/** Every question a connection can need answered. A caller with a person present asks all of them. */
export type HomeAddressQuestions = Readonly<{
    [Question in 'confirmInsecureHttp' | 'confirmCanonicalUrl' | 'confirmCertificateReuse' | 'chooseCertificateForCanonicalAddress']:
        NonNullable<ConnectHomeAtAddressInput[Question]>;
}>;

export type HomeAddressCertificateDecision = Pick<HomeAddressQuestions,
    'confirmCertificateReuse' | 'chooseCertificateForCanonicalAddress'>;

type HomeAddressCertificateTrials = {
    entered: PreparedHomeCertificateEndpoint | null;
    advertised: Readonly<{ address: string; attempt: HomeCertificateAttempt; cancel?: () => Promise<void> }> | null;
};

export type ConnectHomeAtAddressResult =
    | Readonly<{ kind: 'invalid_address' | 'declined' | 'mixed_content' }>
    | Readonly<{ kind: 'identity_mismatch'; home: string }>
    | Readonly<{
        kind: 'unreachable';
        remediation: EndpointReachabilityRemediation | null;
        cause?: Exclude<EndpointReadinessProbeResult, { status: 'ready' }>;
        certificateFailure?: HomeClientCertificateFailure;
    }>
    | Readonly<{ kind: 'connected'; profile: ServerProfile }>;

function throwIfAborted(signal: AbortSignal | undefined): void {
    if (!signal?.aborted) return;
    const error = new Error('Home connection cancelled');
    error.name = 'AbortError';
    throw error;
}

/**
 * Connects a manually entered or supplied Home address without changing device focus. Every
 * check and confirmation finishes before writing a certificate binding or profile. After a
 * successful native binding write, settle its captured profile even if the caller has left.
 */
export async function connectHomeAtAddress(input: ConnectHomeAtAddressInput): Promise<ConnectHomeAtAddressResult> {
    throwIfAborted(input.signal);
    const enteredUrl = canonicalizeServerUrl(input.serverUrl);
    if (!enteredUrl) return { kind: 'invalid_address' };

    if (isInsecureRemoteHttpServerUrl(enteredUrl)) {
        const accepted = await input.confirmInsecureHttp();
        throwIfAborted(input.signal);
        if (!accepted) return { kind: 'declined' };
    }

    const certificates: HomeAddressCertificateTrials = { entered: null, advertised: null };
    try {
        certificates.entered = await prepareHomeClientCertificateEndpoint(input.serverUrl, input.certificateAttempt, input.signal);
        return await connectAtPreparedAddress(input, enteredUrl, certificates);
    } catch (error) {
        if (error instanceof HomeClientCertificateTransportError) {
            return { kind: 'unreachable', remediation: null, certificateFailure: { code: error.code } };
        }
        throw error;
    } finally {
        await Promise.all([certificates.entered?.endpoint.release(), certificates.advertised?.cancel?.()]);
    }
}

export async function observeHomeAddressReadiness(
    enteredUrl: string,
    signal?: AbortSignal,
    certificateEndpoint?: PreparedHomeCertificateEndpoint | null,
    redirect?: 'error',
) {
    const speculativeProbe = new AbortController();
    const featureSignal = mergeAbortSignals([signal, speculativeProbe.signal]);
    const probes: { features?: ReturnType<typeof probeServerFeaturesAtUrl> } = {};
    let readiness: EndpointReadinessProbeResult;
    let snapshot: Awaited<ReturnType<typeof probeServerFeaturesAtUrl>> | undefined;
    try {
        readiness = await createEndpointReadinessProbe({
            endpoint: enteredUrl,
            token: null,
            purpose: 'home_address_connection',
            ...(certificateEndpoint ? { certificateEndpoint } : {}),
            ...(signal ? { signal: signal } : {}),
            onAdmitted: () => {
                probes.features = probeServerFeaturesAtUrl({
                    endpointUrl: enteredUrl,
                    // A healthy public probe cannot settle an unanswered feature request.
                    timeoutMs: SERVER_PEER_LIVENESS_WINDOW_MS,
                    // The Home just answered: a failure cached before it came back (a Retry) is stale.
                    force: true,
                    signal: featureSignal.signal,
                    redirect,
                    ...(certificateEndpoint ? { certificateEndpoint } : {}),
                });
                // Cancellation can settle discovery before readiness consumes it.
                void probes.features.catch(() => {});
            },
        })();
        throwIfAborted(signal);
        if (readiness.status === 'ready') {
            snapshot = await probes.features;
            throwIfAborted(signal);
        }
    } finally {
        speculativeProbe.abort();
        featureSignal.dispose();
    }
    return { readiness, snapshot };
}

async function connectAtPreparedAddress(
    input: ConnectHomeAtAddressInput,
    enteredUrl: string,
    certificates: HomeAddressCertificateTrials,
): Promise<ConnectHomeAtAddressResult> {
    const certificateEndpoint = certificates.entered;
    const { readiness, snapshot } = await observeHomeAddressReadiness(
        enteredUrl, input.signal, certificateEndpoint, input.advisoryDescriptor ? 'error' : undefined,
    );
    if (readiness.status === 'retry_later' && readiness.blockedBy === 'mixed_content') {
        return { kind: 'mixed_content' };
    }
    if (readiness.status !== 'ready') {
        const remediation = await resolveEndpointReachabilityRemediation({
            endpointUrl: enteredUrl,
            readiness,
            isDesktopShell: isDesktopHost(),
            signal: input.signal,
        });
        throwIfAborted(input.signal);
        const certificateFailure = readiness.status === 'server_unreachable'
            ? readHomeClientCertificateFailureCode(readiness.failure?.code) : undefined;
        return { kind: 'unreachable', remediation, cause: readiness, ...(certificateFailure ? { certificateFailure } : {}) };
    }
    if (snapshot?.status !== 'ready') {
        const certificateFailure = readServerFeaturesCertificateFailure(snapshot);
        return { kind: 'unreachable', remediation: null, ...(certificateFailure ? { certificateFailure } : {}) };
    }
    const observedCanonicalAddress = snapshot.features.capabilities.server?.canonicalServerUrl ?? '';
    const observedCanonicalUrl = canonicalizeServerUrl(observedCanonicalAddress);
    const advisoryDescriptor = input.advisoryDescriptor;
    const descriptorCanonicalUrl = advisoryDescriptor ? canonicalizeServerUrl(advisoryDescriptor.canonicalServerUrl) : '';
    const advertisedUrl = descriptorCanonicalUrl || observedCanonicalUrl;
    const learnedIdentity = snapshot.serverIdentityId
        ?? snapshot.features.capabilities.serverIdentity?.serverIdentityId
        ?? undefined;

    const resolution = learnedIdentity ? resolveServerProfileForPortableIdentity(learnedIdentity) : null;
    const existing = resolution?.kind === 'resolved' ? resolution.profile : null;
    const expectedIdentity = input.expectedServerIdentityId?.trim();
    if ((expectedIdentity && learnedIdentity?.trim() !== expectedIdentity)
        || (advisoryDescriptor && (learnedIdentity !== advisoryDescriptor.homeServerIdentityId
            || (observedCanonicalUrl && observedCanonicalUrl !== descriptorCanonicalUrl)))) {
        return { kind: 'identity_mismatch', home: existing?.name ?? defaultHomeNameForAddress(enteredUrl) };
    }
    const previousSelection = existing ? readHomeAddressSelection(existing) : undefined;
    let useCanonical = true;
    if (advertisedUrl && advertisedUrl !== enteredUrl) {
        if (isLoopbackServerUrl(advertisedUrl) && !isLoopbackServerUrl(enteredUrl)) {
            // A Home reached at another address cannot be reached at a loopback address,
            // which names the device itself rather than the Home.
            useCanonical = false;
        } else if (advisoryDescriptor) {
            // A different public origin in a cross-device link never makes the same address choice.
            useCanonical = true;
        } else if (isWebMixedContentBlocked(advertisedUrl)) {
            if (!learnedIdentity) return { kind: 'mixed_content' };
            useCanonical = false;
        } else if (learnedIdentity) {
            // The answer can only be saved against the Home's identity, so it is asked only then.
            useCanonical = previousSelection?.enteredUrl === enteredUrl
                && previousSelection.canonicalServerUrl === advertisedUrl
                ? previousSelection.useCanonical
                : await input.confirmCanonicalUrl(undefined, { enteredUrl, canonicalUrl: advertisedUrl });
        }
        throwIfAborted(input.signal);
    }

    if (useCanonical && advertisedUrl && advertisedUrl !== enteredUrl && isInsecureRemoteHttpServerUrl(advertisedUrl)) {
        const accepted = await input.confirmInsecureHttp();
        throwIfAborted(input.signal);
        if (!accepted && (advisoryDescriptor || !learnedIdentity)) return { kind: 'declined' };
        if (!accepted) useCanonical = false;
    }

    if (useCanonical && certificateEndpoint && advertisedUrl && new URL(advertisedUrl).origin !== certificateEndpoint.origin) {
        useCanonical = Boolean(!advisoryDescriptor && learnedIdentity && resolveHomeClientCertificateOrigin(observedCanonicalAddress)
            && await selectProtectedAdvertisedAddress(input, certificates, certificateEndpoint, advertisedUrl, learnedIdentity));
        throwIfAborted(input.signal);
    }

    const canonicalServerUrl = advertisedUrl || existing?.canonicalServerUrl || existing?.serverUrl || enteredUrl;
    let migration: Pick<AdoptHomeProfileWithCredentialsInput, 'credentials' | 'descriptor'> | undefined;
    throwIfAborted(input.signal);
    if (existing && learnedIdentity) {
        const previousUrl = existing.canonicalServerUrl ?? existing.serverUrl;
        const canonicalChanged = createServerUrlComparableKey(previousUrl) !== createServerUrlComparableKey(canonicalServerUrl);
        const unknownAddress = !useCanonical
            && createServerUrlComparableKey(enteredUrl) !== createServerUrlComparableKey(existing.serverUrl)
            && enteredUrl !== previousSelection?.enteredUrl;
        if (canonicalChanged || unknownAddress) {
            const credentials = await TokenStorage.getCredentialsForServerUrl(
                // Retained pre-fix profiles may have a different canonical metadata
                // URL. The credential owner admits only their established serverUrl.
                existing.serverUrl,
                { serverId: learnedIdentity, storageReadFailure: 'surface' },
            );
            throwIfAborted(input.signal);
            // Public discovery can persist a build's startup hint before a supplied
            // Home is opened. That hint is not a saved address-change authority.
            // Preserve consent for every chosen, adopted or authenticated Home.
            const unusedStartupHint = !credentials
                && !isActiveServerSelectionExplicit()
                && existing.lastUsedAt === 0
                && !existing.canonicalServerUrl
                && !existing.homeConnectionDescriptor
                && (existing.source === 'stack-env' || existing.source === 'url' || existing.source === 'preconfigured');
            if (!unusedStartupHint) {
                // Selecting Keep does not grant permission to route a saved Home's
                // future sign-in to an origin claiming its identity, even while signed out.
                const accepted = await input.confirmCanonicalUrl({ previousUrl, nextUrl: enteredUrl });
                throwIfAborted(input.signal);
                if (!accepted) return { kind: 'declined' };
            }
            if (credentials) {
                // A public identity claim alone cannot authorize forwarding an incumbent
                // credential to another origin, including an address supplied by a link.
                // The public projection cannot replace a saved generation. Observe the
                // exact descriptor at the address the user reached, without staging a
                // profile or switching focus before identity and credentials are proven.
                const observation = await observeAuthenticatedServerFeaturesFresh({
                    request: createServerFetchAtEndpoint({
                        endpointUrl: enteredUrl,
                        serverId: learnedIdentity,
                        credentials,
                        ...(certificateEndpoint ? { certificateEndpoint } : {}),
                        ...(input.signal ? { signal: input.signal } : {}),
                    }),
                });
                throwIfAborted(input.signal);
                if (observation.status !== 'ready') return { kind: 'unreachable', remediation: null };
                const descriptor = observation.features.homeConnectionDescriptor;
                if (observation.serverIdentityId !== learnedIdentity
                    || (descriptor && descriptor.homeServerIdentityId !== learnedIdentity)) {
                    return { kind: 'identity_mismatch', home: existing.name };
                }
                if ((existing.homeConnectionDescriptor && !descriptor)
                    || (descriptor && createServerUrlComparableKey(descriptor.canonicalServerUrl)
                        !== createServerUrlComparableKey(canonicalServerUrl))) {
                    return { kind: 'unreachable', remediation: null };
                }
                if (canonicalChanged) {
                    migration = {
                        descriptor: descriptor ?? { serverUrl: canonicalServerUrl, canonicalServerUrl, homeServerIdentityId: learnedIdentity },
                        credentials,
                    };
                }
            }
            if (!migration && canonicalChanged && existing.homeConnectionDescriptor) return { kind: 'unreachable', remediation: null };
        }
    }
    const settlement = await saveVerifiedCertificates(input, enteredUrl, certificates);
    if (settlement.keepEnteredAddress) useCanonical = false;
    const signal = settlement.committed ? undefined : input.signal;
    // A linked Home can establish its exact HTTPS address without establishing
    // the link's descriptor. Retain the verified address as the device's choice.
    const exactLinkedHttpsAddress = (advisoryDescriptor || existing?.descriptorProvenance === 'advisory-only') && advertisedUrl === enteredUrl
        && resolveHomeClientCertificateOrigin(enteredUrl);
    const choseBetweenAddresses = advertisedUrl !== enteredUrl && (!advisoryDescriptor || !useCanonical);
    // The answer persists only as a selection against the Home's portable identity.
    const addressSelection: HomeAddressSelection | undefined = learnedIdentity && advertisedUrl
        && (exactLinkedHttpsAddress || choseBetweenAddresses)
        ? { serverIdentityId: learnedIdentity, enteredUrl, canonicalServerUrl: advertisedUrl, useCanonical }
        : undefined;
    if (migration) {
        const profile = await adoptHomeProfileWithCredentials({
            ...migration,
            source: existing?.source ?? input.source ?? 'manual',
            preserveUserLabel: true,
            ...(addressSelection ? { addressSelection } : {}),
            descriptorAuthority: 'current_connection_observation',
            ...(signal ? { shouldCancel: () => signal.aborted } : {}),
        });
        return { kind: 'connected', profile };
    }
    const saved = await adoptHomeProfile({
        descriptor: existing?.homeConnectionDescriptor ?? advisoryDescriptor ?? {
            serverUrl: canonicalServerUrl,
            canonicalServerUrl,
            displayName: input.displayName?.trim() || defaultHomeNameForAddress(enteredUrl),
            ...(learnedIdentity ? { homeServerIdentityId: learnedIdentity } : {}),
        },
        source: existing?.source ?? input.source ?? 'manual',
        preserveUserLabel: true,
        ...(advisoryDescriptor ? { descriptorAuthority: 'advisory' as const } : {}),
        ...(addressSelection ? { addressSelection } : {}),
    }, signal);
    // The admitted endpoint already returned a public feature snapshot. Share it with
    // the profile's consumers only when they will use that same endpoint.
    if (createServerUrlComparableKey(resolveHomeConnectionAddress(saved)) === createServerUrlComparableKey(enteredUrl)) {
        primeServerFeaturesSnapshot({ serverId: saved.id, snapshot });
    }
    return { kind: 'connected', profile: saved };
}

async function selectProtectedAdvertisedAddress(
    input: ConnectHomeAtAddressInput,
    certificates: HomeAddressCertificateTrials,
    source: PreparedHomeCertificateEndpoint,
    address: string,
    expectedIdentity: string,
): Promise<boolean> {
    const independent = await verifyAdvertisedHomeAddress(address, expectedIdentity, null, input.signal);
    const targetOrigin = resolveHomeClientCertificateOrigin(address);
    if (!targetOrigin) return independent.verified;
    let advertised: HomeAddressCertificateTrials['advertised'] = null;
    if (independent.hasBinding) return independent.verified;
    if (independent.verified) {
        if (!supportsHomeClientCertificateReuse || !input.confirmCertificateReuse) return true;
        const decision = await input.confirmCertificateReuse({ sourceOrigin: source.origin, targetOrigin,
            ...(input.signal ? { signal: input.signal } : {}),
        });
        throwIfAborted(input.signal);
        if (decision === 'keep') return false;
        if (decision === 'reuse') {
            try {
                advertised = { address, ...await stageHomeClientCertificateReuse(source, address, input.signal) };
            } catch (error) {
                if (error instanceof HomeClientCertificateTransportError) return false;
                throw error;
            }
        }
    } else {
        const code = independent.failure?.code;
        if (code !== 'client_certificate_required' && code !== 'client_certificate_rejected' && code !== 'http_bad_request') return false;
    }
    if (!advertised && input.chooseCertificateForCanonicalAddress) {
        const failure = independent.verified ? undefined : independent.failure;
        const attempt = await input.chooseCertificateForCanonicalAddress({ address, failure, signal: input.signal });
        if (attempt) advertised = { address, attempt, cancel: () => cancelHomeClientCertificateAttempt(address, attempt) };
    }
    if (!advertised) return false;
    try {
        const checked = await verifyAdvertisedHomeAddress(address, expectedIdentity, advertised.attempt, input.signal);
        if (!checked.verified) return false;
        certificates.advertised = advertised;
        return true;
    } finally {
        if (certificates.advertised !== advertised) await advertised.cancel?.();
    }
}

async function verifyAdvertisedHomeAddress(
    address: string,
    expectedIdentity: string,
    attempt: HomeCertificateAttempt | null,
    signal?: AbortSignal,
): Promise<Readonly<{ verified: true; hasBinding: boolean } | { verified: false; hasBinding: boolean; failure?: HomeClientCertificateFailure }>> {
    let prepared: PreparedHomeCertificateEndpoint | null = null;
    try {
        prepared = await prepareHomeClientCertificateEndpoint(address, attempt, signal);
        const { readiness, snapshot } = await observeHomeAddressReadiness(address, signal, prepared);
        if (readiness.status === 'ready' && snapshot?.status === 'ready'
            && (snapshot.serverIdentityId ?? snapshot.features.capabilities.serverIdentity?.serverIdentityId) === expectedIdentity) {
            return { verified: true, hasBinding: prepared !== null };
        }
        const failure = readiness.status === 'server_unreachable'
            ? readHomeClientCertificateFailureCode(readiness.failure?.code)
            : readServerFeaturesCertificateFailure(snapshot);
        return { verified: false, hasBinding: prepared !== null, ...(failure ? { failure } : {}) };
    } catch (error) {
        if (error instanceof HomeClientCertificateTransportError) {
            return { verified: false, hasBinding: true, failure: { code: error.code } };
        }
        throw error;
    } finally {
        await prepared?.endpoint.release();
    }
}

async function saveVerifiedCertificates(
    input: ConnectHomeAtAddressInput,
    enteredUrl: string,
    certificates: HomeAddressCertificateTrials,
): Promise<Readonly<{ committed: boolean; keepEnteredAddress: boolean }>> {
    throwIfAborted(input.signal);
    let committed = false;
    if (input.certificateAttempt) {
        const failure = await commitVerifiedHomeClientCertificate(enteredUrl, input.certificateAttempt);
        if (failure) {
            throwIfAborted(input.signal);
            throw new HomeClientCertificateTransportError(failure.code);
        }
        committed = true;
    }
    if (certificates.advertised) {
        // Once the entered binding is durable, the unfinished suggested address
        // can still be abandoned. The entered address already proved this Home.
        if (committed && input.signal?.aborted) return { committed, keepEnteredAddress: true };
        const { address, attempt } = certificates.advertised;
        const failure = await commitVerifiedHomeClientCertificate(address, attempt);
        if (failure) {
            if (committed) {
                log.log(`[homeClientCertificate] Kept the verified entered address after the suggested certificate commit failed: ${failure.code}`);
                return { committed, keepEnteredAddress: true };
            }
            throwIfAborted(input.signal);
            throw new HomeClientCertificateTransportError(failure.code);
        }
        certificates.advertised = null;
        committed = true;
    }
    return { committed, keepEnteredAddress: false };
}
