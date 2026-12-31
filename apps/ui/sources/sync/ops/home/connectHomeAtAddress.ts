import { HomeApplicationOriginV1Schema, isHomeApplicationTransportDowngrade, isHttpHomeApplicationUrl, isPrivateHttpHomeApplicationUrl } from '@happier-dev/protocol/auth/homeApplicationOriginV1';
import type { HomeConnectionDescriptorV1 } from '@happier-dev/protocol/auth/accountDirectory';
import { TokenStorage } from '@/auth/storage/tokenStorage';

import {
    resolveEndpointReachabilityRemediation,
    type EndpointReachabilityRemediation,
} from '@/components/serverReachability/remediation';
import { observeAuthenticatedServerFeaturesFresh, primeServerFeaturesSnapshot, probeServerFeaturesAtUrl, readServerFeaturesCertificateFailure } from '@/sync/api/capabilities/serverFeaturesClient';
import { adoptHomeProfileWithCredentials, type AdoptHomeProfileWithCredentialsInput } from '@/sync/domains/server/adoptHomeProfile';
import { readHomeAddressSelection, resolveHomeConnectionAddress, resolveHttpsHomeAddressForUnselectedHttp, type HomeAddressSelection } from '@/sync/domains/server/homeAddressSelection';
import { createServerFetchAtEndpoint } from '@/sync/http/client';
import {
    adoptHomeProfile,
    defaultHomeNameForAddress,
    findServerProfileAwaitingIdentity,
    getSavedHomeConnectionAddress,
    getServerProfileById,
    HomeProfileAdoptionConflictError,
    isActiveServerSelectionExplicit,
    isKeptHomeAddress,
    resolveLinkOnlyHomeDescriptor,
    resolveServerProfileForPortableIdentity,
    setServerProfileIdentityForUrl,
    type ServerProfile,
} from '@/sync/domains/server/serverProfiles';
import { canonicalizeServerUrl, createServerUrlComparableKey, resolveHomeClientCertificateOrigin } from '@/sync/domains/server/url/serverUrlCanonical';
import { isLoopbackServerUrl } from '@/sync/domains/server/url/serverUrlClassification';
import { createEndpointReadinessProbe, isWebMixedContentBlocked, type EndpointReadinessProbeResult } from '@/sync/runtime/connectivity/createEndpointReadinessProbe';
import { SERVER_PEER_LIVENESS_WINDOW_MS } from '@/sync/runtime/connectivity/serverReachabilityTuning';
import { mergeAbortSignals } from '@/utils/runtime/abortSignals';
import {
    commitVerifiedHomeClientCertificate,
    prepareHomeClientCertificateEndpoint,
    readSavedHomeClientCertificateBindingId,
    type PreparedHomeCertificateEndpoint,
} from '@/sync/runtime/homeClientCertificates/runtime';
import type { HomeCertificateAttempt } from '@/sync/runtime/homeClientCertificates/selection';
import { HomeClientCertificateTransportError, readHomeClientCertificateFailureCode, type HomeClientCertificateFailure } from '@/sync/runtime/homeClientCertificates/types';
import { isDesktopHost } from '@/utils/platform/desktopHost';

import { resolveSavedHomeCertificateOrigins, retireUnusedSavedHomeCertificates } from './retireUnusedSavedHomeCertificates';

export type HomeAddressChangeConfirmation = Readonly<{ previousUrl: string; nextUrl: string; advertisedUrl?: string }>;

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
    /** Actions without an address entry surface do not carry a person's typed choice. */
    addressEnteredByPerson?: false;
    /** Before a saved Home, and the sign-in kept for it, moves to an address this device hasn't used for it. */
    confirmCanonicalUrl: (addressChange: HomeAddressChangeConfirmation) => Promise<boolean>;
    /** An Action can ask for the Home's main address. A person's device keeps the address that just answered. */
    useMainAddress?: boolean;
}>;

/** Every question a connection can need answered. A caller with a person present asks all of them. */
export type HomeAddressQuestions = Readonly<Pick<ConnectHomeAtAddressInput, 'confirmCanonicalUrl'>>;

export type ConnectHomeAtAddressResult =
    /** `needsHttps`: a correct public address that lacks only HTTPS. */
    | Readonly<{ kind: 'invalid_address'; secureAddress?: string; needsHttps?: true }>
    | Readonly<{ kind: 'declined' | 'mixed_content' }>
    | Readonly<{ kind: 'identity_mismatch'; home: string }>
    | Readonly<{
        kind: 'unreachable';
        remediation: EndpointReachabilityRemediation | null;
        cause?: Exclude<EndpointReadinessProbeResult, { status: 'ready' }>;
        certificateFailure?: HomeClientCertificateFailure;
        /** The Home answered, but with something this App can't read (a newer or much older Home). */
        incompatible?: true;
    }>
    | Readonly<{ kind: 'connected'; profile: ServerProfile }>;

/** `prepared`: the address answered as the Home and every question is answered; `save` makes it a saved Home. */
type PreparedHomeConnection = Exclude<ConnectHomeAtAddressResult, { kind: 'connected' }>
    | Readonly<{ kind: 'prepared'; save: (signal?: AbortSignal) => Promise<ServerProfile> }>;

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
    const prepared = await prepareHomeAtAddress(input);
    if (prepared.kind !== 'prepared') return prepared;
    // Once the certificate is saved, its Home is settled even if the caller has left.
    try {
        return { kind: 'connected', profile: await prepared.save(input.certificateAttempt ? undefined : input.signal) };
    } catch (error) {
        if (error instanceof HomeProfileAdoptionConflictError && error.code === 'identity_mismatch') {
            return { kind: 'identity_mismatch', home: error.home ?? defaultHomeNameForAddress(input.serverUrl) };
        }
        throw error;
    }
}

/** The same checks and questions for a caller whose person hasn't chosen the Home yet: nothing is saved until `save`. */
export async function prepareHomeAtAddress(input: ConnectHomeAtAddressInput): Promise<PreparedHomeConnection> {
    throwIfAborted(input.signal);
    const enteredUrl = canonicalizeServerUrl(input.serverUrl);
    if (!enteredUrl || !HomeApplicationOriginV1Schema.safeParse(input.serverUrl).success) {
        const needsHttps = /^http:/iu.test(input.serverUrl)
            && HomeApplicationOriginV1Schema.safeParse(input.serverUrl.replace(/^http:/iu, 'https:')).success;
        return { kind: 'invalid_address', ...(needsHttps ? { needsHttps } : {}) };
    }

    let certificateEndpoint: PreparedHomeCertificateEndpoint | null = null;
    try {
        certificateEndpoint = await prepareHomeClientCertificateEndpoint(input.serverUrl, input.certificateAttempt, input.signal);
        return await connectAtPreparedAddress(input, enteredUrl, certificateEndpoint);
    } catch (error) {
        if (error instanceof HomeClientCertificateTransportError) {
            return { kind: 'unreachable', remediation: null, certificateFailure: { code: error.code } };
        }
        throw error;
    } finally {
        await certificateEndpoint?.endpoint.release();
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
    certificateEndpoint: PreparedHomeCertificateEndpoint | null,
): Promise<PreparedHomeConnection> {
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
        const incompatible = snapshot?.status === 'unsupported' && snapshot.reason === 'invalid_payload' && snapshot.cause === 'schema';
        return {
            kind: 'unreachable', remediation: null,
            ...(certificateFailure ? { certificateFailure } : {}), ...(incompatible ? { incompatible } : {}),
        };
    }
    const observedCanonicalAddress = snapshot.features.capabilities.server?.canonicalServerUrl ?? '';
    const observedCanonicalUrl = canonicalizeServerUrl(observedCanonicalAddress);
    const advisoryDescriptor = input.advisoryDescriptor;
    const descriptorCanonicalUrl = advisoryDescriptor ? canonicalizeServerUrl(advisoryDescriptor.canonicalServerUrl) : '';
    const offeredUrl = descriptorCanonicalUrl || observedCanonicalUrl;
    const validOfferedUrl = HomeApplicationOriginV1Schema.safeParse(advisoryDescriptor?.canonicalServerUrl ?? observedCanonicalAddress).success
        ? offeredUrl : '';
    const learnedIdentity = snapshot.serverIdentityId
        ?? snapshot.features.capabilities.serverIdentity?.serverIdentityId
        ?? undefined;

    const resolution = learnedIdentity ? resolveServerProfileForPortableIdentity(learnedIdentity) : null;
    // A saved Home may not know its identity yet. Another address must not become its identity without a question.
    // The entry of the address that just answered is that Home, whatever main address the Home names.
    const answeredEntry = resolution?.kind === 'missing' && validOfferedUrl !== enteredUrl
        ? findServerProfileAwaitingIdentity(enteredUrl) : null;
    const existing = resolution?.kind === 'resolved' ? resolution.profile : answeredEntry ? answeredEntry
        : resolution?.kind === 'missing' && validOfferedUrl !== enteredUrl ? findServerProfileAwaitingIdentity(validOfferedUrl) : null;
    if (existing && (input.source === 'url' || input.source === 'notification')) {
        const secureAddress = resolveHttpsHomeAddressForUnselectedHttp(existing, enteredUrl);
        if (secureAddress) return { kind: 'invalid_address', secureAddress };
    }
    // A link to an HTTP address cannot replace the HTTPS address already used for this Home. Typing it can.
    const linkedToHttpsHome = input.source === 'url' && existing && isHomeApplicationTransportDowngrade(
        getSavedHomeConnectionAddress({
            canonicalServerUrl: existing.canonicalServerUrl ?? existing.serverUrl,
            serverIdentityId: existing.serverIdentityId,
        }), enteredUrl);
    const chosePrivateHttp = !input.advisoryDescriptor && input.source !== 'notification' && !linkedToHttpsHome
        && isPrivateHttpHomeApplicationUrl(enteredUrl);
    const existingMainAddress = existing?.canonicalServerUrl ?? existing?.serverUrl;
    const retainsHttpsMain = existingMainAddress !== undefined
        && isHomeApplicationTransportDowngrade(existingMainAddress, enteredUrl);
    // A fresh Home can use loopback as its signing audience while the App keeps
    // the HTTPS address it reached. A Home's offer cannot downgrade a saved HTTPS route.
    const rejectsOfferedUrl = existing
        ? isHomeApplicationTransportDowngrade(resolveHomeConnectionAddress(existing), validOfferedUrl, existing.canonicalServerUrl)
        : !isLoopbackServerUrl(validOfferedUrl) && isHomeApplicationTransportDowngrade(enteredUrl, validOfferedUrl);
    // A Home can name no address of its own. A person who types another one for it then chooses between that
    // address and the saved main one, like for every other Home; a link keeps the saved address.
    const typedAddress = !advisoryDescriptor && input.source !== 'url' && input.source !== 'notification' && !input.useMainAddress;
    const savedMainAddress = typedAddress && resolution?.kind === 'resolved' ? existingMainAddress : undefined;
    // Compare a person's HTTPS entry to the saved main address when the Home's offer was refused.
    const typedHttpsAddress = typedAddress && input.addressEnteredByPerson !== false && resolveHomeClientCertificateOrigin(enteredUrl);
    const advertisedUrl = retainsHttpsMain ? existingMainAddress
        : (rejectsOfferedUrl ? '' : validOfferedUrl)
            || ((!rejectsOfferedUrl || typedHttpsAddress) ? savedMainAddress : undefined)
            || '';
    const expectedIdentity = input.expectedServerIdentityId?.trim();
    if ((expectedIdentity && learnedIdentity?.trim() !== expectedIdentity)
        || (advisoryDescriptor && (learnedIdentity !== advisoryDescriptor.homeServerIdentityId
            || (observedCanonicalUrl && observedCanonicalUrl !== descriptorCanonicalUrl)))) {
        return { kind: 'identity_mismatch', home: existing?.name ?? defaultHomeNameForAddress(enteredUrl) };
    }
    const previousSelection = existing ? readHomeAddressSelection(existing) : undefined;
    const keptUrl = previousSelection && !previousSelection.useCanonical ? previousSelection.enteredUrl : undefined;
    let useCanonical = true;
    if (advertisedUrl && advertisedUrl !== enteredUrl) {
        if (retainsHttpsMain || (isLoopbackServerUrl(advertisedUrl) && !isLoopbackServerUrl(enteredUrl))
            || (advisoryDescriptor && isHttpHomeApplicationUrl(advertisedUrl))) {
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
            // The address in use just answered, so the device keeps it. It can only be saved against the Home's identity.
            useCanonical = input.useMainAddress === true;
        }
        throwIfAborted(input.signal);
    }

    if (useCanonical && certificateEndpoint && advertisedUrl && new URL(advertisedUrl).origin !== certificateEndpoint.origin) {
        useCanonical = Boolean(!advisoryDescriptor && learnedIdentity && resolveHomeClientCertificateOrigin(observedCanonicalAddress)
            && await answersAsHome(advertisedUrl, learnedIdentity, input.signal));
        throwIfAborted(input.signal);
    }

    // A Home known only from an earlier link follows the link the person just opened, which leads to this address.
    const followsNewLink = Boolean(advisoryDescriptor && existing && existing.source !== 'account-directory'
        && resolveLinkOnlyHomeDescriptor(existing));
    // Typing the address of a Home known only from a link is the person's own choice of it.
    const typedLinkedHome = existing?.descriptorProvenance === 'advisory-only' && existing.source === 'url' && input.source !== 'url';
    const canonicalServerUrl = advertisedUrl || existing?.canonicalServerUrl || existing?.serverUrl || enteredUrl;
    let migration: Pick<AdoptHomeProfileWithCredentialsInput, 'credentials' | 'descriptor'> | undefined;
    let approvedAddressChange = false;
    throwIfAborted(input.signal);
    if (existing && learnedIdentity && !followsNewLink) {
        const previousUrl = existing.canonicalServerUrl ?? existing.serverUrl;
        const canonicalChanged = createServerUrlComparableKey(previousUrl) !== createServerUrlComparableKey(canonicalServerUrl);
        const unknownAddress = (!useCanonical || !existing.serverIdentityId)
            && createServerUrlComparableKey(enteredUrl) !== createServerUrlComparableKey(existing.serverUrl)
            && enteredUrl !== keptUrl;
        if (canonicalChanged || unknownAddress) {
            const credentials = await TokenStorage.getCredentialsForServerUrl(
                // Retained pre-fix profiles may have a different canonical metadata
                // URL. The credential owner admits only their established serverUrl.
                existing.serverUrl,
                { serverId: existing.serverIdentityId ? learnedIdentity : existing.id, storageReadFailure: 'surface' },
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
            // The entry goes on being reached at the address it already has.
            const keepsItsAddress = answeredEntry !== null && !useCanonical;
            if (!unusedStartupHint && !keepsItsAddress) {
                // Typing or opening an address does not grant permission to route a saved Home's
                // future sign-in to an origin claiming its identity, even while signed out.
                const accepted = await input.confirmCanonicalUrl({
                    previousUrl, nextUrl: enteredUrl,
                    ...(canonicalChanged && advertisedUrl ? { advertisedUrl } : {}),
                });
                throwIfAborted(input.signal);
                if (!accepted) return { kind: 'declined' };
                approvedAddressChange = true;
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
                        ...(chosePrivateHttp ? { runtimeOrigin: enteredUrl } : {}),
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
                    || (descriptor
                        && createServerUrlComparableKey(descriptor.canonicalServerUrl) !== createServerUrlComparableKey(canonicalServerUrl)
                        && !(retainsHttpsMain && isHomeApplicationTransportDowngrade(canonicalServerUrl, descriptor.canonicalServerUrl)))) {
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
    throwIfAborted(input.signal);
    if (input.certificateAttempt) {
        const failure = await commitVerifiedHomeClientCertificate(enteredUrl, input.certificateAttempt);
        if (failure) {
            throwIfAborted(input.signal);
            throw new HomeClientCertificateTransportError(failure.code);
        }
    }
    // Retain the exact address that answered without establishing the link's descriptor.
    const exactLinkedAddress = (advisoryDescriptor || existing?.descriptorProvenance === 'advisory-only') && advertisedUrl === enteredUrl
        && (resolveHomeClientCertificateOrigin(enteredUrl) || isHttpHomeApplicationUrl(enteredUrl));
    const differsFromMain = advertisedUrl !== enteredUrl && (!advisoryDescriptor || !useCanonical);
    // Typing the main address ends the use of another one kept before.
    const returnsToMain = advertisedUrl === enteredUrl && keptUrl !== undefined;
    // The address in use persists only as a selection against the Home's portable identity.
    const selectedBy = approvedAddressChange || (input.useMainAddress === true && useCanonical)
        || (typedAddress && input.addressEnteredByPerson !== false)
        ? 'person' : 'automatic';
    const addressSelection: HomeAddressSelection | undefined = learnedIdentity
        && advertisedUrl && (exactLinkedAddress || chosePrivateHttp || differsFromMain || returnsToMain)
        && (selectedBy === 'person' || !existing || !isKeptHomeAddress(existing, keptUrl))
        ? {
            serverIdentityId: learnedIdentity, enteredUrl, canonicalServerUrl,
            useCanonical,
            selectedBy,
        }
        : undefined;
    const publish = async (signal?: AbortSignal): Promise<ServerProfile> => {
        if (answeredEntry) {
            // Adoption finds the entry by its identity; by the main address alone it would add a second one.
            throwIfAborted(signal);
            await setServerProfileIdentityForUrl(enteredUrl, learnedIdentity);
        }
        if (migration) {
            const profile = await adoptHomeProfileWithCredentials({
                ...migration,
                source: existing?.source ?? input.source ?? 'manual',
                preserveUserLabel: true,
                ...(addressSelection ? { addressSelection } : {}),
                descriptorAuthority: 'current_connection_observation',
                ...(signal ? { shouldCancel: () => signal.aborted } : {}),
            });
            return profile;
        }
        const adopted = await adoptHomeProfile({
            descriptor: (followsNewLink ? advisoryDescriptor : existing?.homeConnectionDescriptor) ?? advisoryDescriptor ?? {
                serverUrl: canonicalServerUrl,
                canonicalServerUrl,
                displayName: input.displayName?.trim() || defaultHomeNameForAddress(enteredUrl),
                ...(learnedIdentity ? { homeServerIdentityId: learnedIdentity } : {}),
            },
            source: (followsNewLink || typedLinkedHome ? undefined : existing?.source) ?? input.source ?? 'manual',
            preserveUserLabel: true,
            ...(advisoryDescriptor ? { descriptorAuthority: 'advisory' as const } : {}),
            ...(addressSelection ? { addressSelection } : {}),
        }, signal);
        // A link's description leaves an unused startup entry without its identity. The link only claims that
        // entry's address, so the address itself must have answered as this Home before it gets one.
        const entryAnswered = learnedIdentity && !adopted.serverIdentityId
            && (createServerUrlComparableKey(canonicalServerUrl) === createServerUrlComparableKey(enteredUrl)
                || await answersAsHome(canonicalServerUrl, learnedIdentity, signal));
        const saved = entryAnswered
            ? await setServerProfileIdentityForUrl(canonicalServerUrl, learnedIdentity) ?? adopted
            : adopted;
        // The admitted endpoint already returned a public feature snapshot. Share it with
        // the profile's consumers only when they will use that same endpoint.
        if (createServerUrlComparableKey(resolveHomeConnectionAddress(saved)) === createServerUrlComparableKey(enteredUrl)) {
            primeServerFeaturesSnapshot({ serverId: saved.id, snapshot });
        }
        return saved;
    };
    const save = async (signal?: AbortSignal): Promise<ServerProfile> => {
        throwIfAborted(signal);
        if (!existing || (addressSelection?.selectedBy !== 'person' && !approvedAddressChange)) return publish(signal);
        const origins = resolveSavedHomeCertificateOrigins(getServerProfileById(existing.id));
        if (origins.length === 0) return publish(signal);

        const bindingIds = await Promise.all(origins.map(readSavedHomeClientCertificateBindingId));
        const saved = await publish(signal);
        await retireUnusedSavedHomeCertificates(origins, bindingIds).catch(error => {
            console.warn('[home] Could not retire a displaced Home certificate.', error);
        });
        return saved;
    };
    return { kind: 'prepared', save };
}

/** The main address must answer as this Home, with the certificate saved for it if there is one. */
async function answersAsHome(address: string, expectedIdentity: string, signal?: AbortSignal): Promise<boolean> {
    let prepared: PreparedHomeCertificateEndpoint | null = null;
    try {
        prepared = await prepareHomeClientCertificateEndpoint(address, null, signal);
        const { readiness, snapshot } = await observeHomeAddressReadiness(address, signal, prepared);
        return readiness.status === 'ready' && snapshot?.status === 'ready'
            && (snapshot.serverIdentityId ?? snapshot.features.capabilities.serverIdentity?.serverIdentityId) === expectedIdentity;
    } catch (error) {
        if (error instanceof HomeClientCertificateTransportError) return false;
        throw error;
    } finally {
        await prepared?.endpoint.release();
    }
}
