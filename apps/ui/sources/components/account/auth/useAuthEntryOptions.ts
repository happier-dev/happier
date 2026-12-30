import { SIGN_IN_SILENT_HOME_NOTICE_MS } from '@/sync/runtime/connectivity/serverReachabilityTuning';
import * as React from 'react';
import type { FeaturesResponse } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import type { ProjectedAuthenticationCatalog } from '@happier-dev/cli-common/authentication/authMethodCatalog';
import type { HomeTargetInput } from '@happier-dev/cli-common/homeTarget';
import type { HomeSignInServicePolicyV1 } from '@happier-dev/protocol/features/payload/featuresResponseSchema';

import type { AccountDirectoryAuthTransport } from '@/auth/accountDirectory/accountDirectoryAuthClient';
import type { acquireHomeAuthenticationTransport, HomeEnrollmentTransport } from '@/auth/enrollment/homeEnrollmentTransport';
import { fetchHomeAuthEntry, readHomeAuthEntryRefusal, type HomeAuthEntryRefusal } from '@/auth/entry/authEntryClient';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { useFeatureLocalPolicySettings } from '@/hooks/server/useFeatureLocalPolicySettings';
import { resolveRuntimeFeatureDecisionFromSnapshot } from '@/sync/domains/features/featureDecisionRuntime';
import {
    getCachedServerFeaturesSnapshot,
    getServerFeaturesSnapshot,
    probeServerFeaturesAtUrl,
    subscribeServerFeaturesSnapshot,
    type ServerFeaturesSnapshot,
    type VerifiedHomeServerFeaturesObservation,
} from '@/sync/api/capabilities/serverFeaturesClient';
import { createServerUrlComparableKey } from '@/sync/domains/server/url/serverUrlCanonical';
import { toServerUrlDisplay } from '@/sync/domains/server/url/serverUrlDisplay';
import { t } from '@/text';
import { getServerRetentionPolicy, type PublicRetentionPolicyEndpoint } from '@/sync/api/capabilities/serverRetentionPolicyClient';
import { createServerFetchAtEndpoint, createServerFetchForPublicDiscovery, resolvePublicDiscoveryRuntimeOrigin } from '@/sync/http/client';
import { formatServerRetentionDisclosure } from '@/sync/domains/server/retention/formatServerRetentionPolicy';
import type { RelayRetentionDisclosureState } from '@/components/onboarding/unauthShell/RelayRetentionDisclosure';
import {
    areServerProfileIdentifiersEquivalent,
    getServerProfileById,
    resolveLinkOnlyHomeDescriptor,
    isServerProfilePersonalHomeBootstrapCompleted,
} from '@/sync/domains/server/serverProfiles';
import { getActiveServerHomeCarrier, getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { isManagedHomeClientCertificateLocked } from '@/sync/runtime/homeClientCertificates/runtime';
import { readHomeClientCertificateFailure, type HomeClientCertificateFailure } from '@/sync/runtime/homeClientCertificates/types';
import {
    projectAuthEntryMethodCapabilities,
    projectAuthenticationMethodCapabilities,
    type HomeAuthenticationAction,
} from '@/auth/capabilities/authMethodCapabilities';
import { resolveHomeDisplayAddress, resolveHomeDisplayLabel, resolveHomeDisplayName } from '@/components/settings/server/homeDisplayName';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { log } from '@/log';
import type { HomeResponseIncompatibleCause } from '@/sync/api/capabilities/decodeBoundedJsonResponse';
import { useAccountServiceEntryOptions, type AccountServiceEntryOptions } from './useAccountServiceEntryOptions';

export type IncompatibleHomeCause = HomeResponseIncompatibleCause | 'enrollment_identity_mismatch';

type AuthEntryServerAvailability = 'loading' | 'ready' | 'legacy' | 'unavailable' | 'incompatible';

export type AuthEntryOptions = Readonly<{
    authenticationCatalog?: ProjectedAuthenticationCatalog;
    authenticationActions?: readonly HomeAuthenticationAction[];
    automaticAuthenticationAction?: HomeAuthenticationAction;
    /** Exact ready /v1/features observation verified by Welcome for the current Home. */
    verifiedServerFeatures?: VerifiedHomeServerFeaturesObservation;
    /** The effective Home and this client both admit device pairing. */
    homePairingAvailable?: boolean;
    /** Home named by selection or its serving web origin; absent for a generic fallback profile. */
    requestedHomeTarget?: HomeTargetInput;
    homeTarget?: HomeTargetInput;
    homeLabel?: string;
    /** The Home's own name; absent while it has none (`homeLabel` then calls the current Home "This Home"). */
    homeName?: string;
    /** Identity-bound receipt that this target is this device's managed Personal Home. */
    isPersonalHome?: true;
    homeTransport?: AccountDirectoryAuthTransport;
    signInServicePolicy?: HomeSignInServicePolicyV1;
    observedHomeServerIdentityId?: string;
    serverAvailability: AuthEntryServerAvailability;
    /**
     * The live auth-entry probe failed while the released feature contract
     * answered, so the options come from that catalog. Welcome keeps the
     * Home usable and offers one retry rather than hiding it.
     */
    authEntryUnavailable: boolean;
    authEntryRefusal?: HomeAuthEntryRefusal;
    certificateFailure?: Readonly<{
        failure: HomeClientCertificateFailure;
        locked: boolean;
        repairTarget?: Readonly<{ profileId: string; address: string }>;
    }>;
    /** Why an `incompatible` Home could not be used. Diagnostic only; `update_required` carries its refusal instead. */
    incompatibleCause?: IncompatibleHomeCause;
    /** The Home's canonical address: its identity and signed audience, never what the person is shown. */
    serverUrlForCopy: string;
    /**
     * The address the person is shown for the active Home: the one they chose to connect at. A Home known only from a
     * link claims its address, so it is the one that answered; null while none has, or for a Home reached directly.
     */
    homeAddress?: string | null;
    showAuthActions: boolean;
    /** What the Home deletes, or that it could not be checked; never absent once the Home answered. */
    retentionDisclosure?: RelayRetentionDisclosureState | null;
    retryServerCheck: () => void;
}>;

/** Welcome's one observation of the selected Home and its effective sign-in service. */
export function useWelcomeAuthEntryOptions(): Readonly<{
    authEntryOptions: AuthEntryOptions;
    accountServiceEntry: AccountServiceEntryOptions;
    showSelectedSignInService: () => void;
}> {
    const authEntryOptions = useAuthEntryOptions();
    const requestedHomeUrl = authEntryOptions.requestedHomeTarget ? authEntryOptions.serverUrlForCopy : null;
    const [serviceSelectionHome, setServiceSelectionHome] = React.useState<string | null>();
    const selectedInWelcome = serviceSelectionHome === requestedHomeUrl;
    const showSelectedSignInService = React.useCallback(() => setServiceSelectionHome(requestedHomeUrl), [requestedHomeUrl]);
    const accountServiceEntry = useAccountServiceEntryOptions(!selectedInWelcome && authEntryOptions.requestedHomeTarget
        ? {
            kind: 'home',
            target: authEntryOptions.requestedHomeTarget,
            policy: authEntryOptions.signInServicePolicy,
            selfService: {
                endpointUrl: authEntryOptions.serverUrlForCopy,
                expectedServerIdentityId: authEntryOptions.observedHomeServerIdentityId,
                ...authEntryOptions.homeTransport,
            },
        }
        : { kind: 'none' });
    return {
        authEntryOptions,
        accountServiceEntry: selectedInWelcome ? { ...accountServiceEntry, selectedInWelcome: true } : accountServiceEntry,
        showSelectedSignInService,
    };
}

type ObservedAuthEntryOptions = Pick<
    AuthEntryOptions,
    | 'showAuthActions'
    | 'authEntryUnavailable'
    | 'authEntryRefusal'
    | 'certificateFailure'
    | 'incompatibleCause'
    | 'authenticationCatalog'
    | 'authenticationActions'
    | 'automaticAuthenticationAction'
    | 'signInServicePolicy'
    | 'observedHomeServerIdentityId'
    | 'retentionDisclosure'
> & Readonly<{ pairingFeatures?: FeaturesResponse }>;

function createUnobservedAuthEntryOptions(): ObservedAuthEntryOptions {
    return {
        authenticationCatalog: { provenance: 'legacy', methods: [] },
        authenticationActions: [],
        signInServicePolicy: undefined,
        observedHomeServerIdentityId: undefined,
        authEntryUnavailable: false,
        showAuthActions: false,
        retentionDisclosure: null,
    };
}

export type UsableAuthEntryObservation = Readonly<{
    serverAvailability: Extract<AuthEntryServerAvailability, 'ready' | 'legacy'>;
    options: ObservedAuthEntryOptions & Readonly<{
        authenticationActions: readonly HomeAuthenticationAction[];
    }>;
}>;

/**
 * Projects a usable Home's entry actions: the auth-entry projection when the
 * Home served one, otherwise the released feature catalog (with the legacy
 * key-provision fallback). Shared by the focused-Home entry and exact saved-Home
 * authentication so both advertise identical methods for the same Home.
 */
export function createUsableAuthEntryObservation(input: Readonly<{
    features: FeaturesResponse | null;
    entryProjection: Parameters<typeof projectAuthEntryMethodCapabilities>[0] | null;
    authEntryUnavailable: boolean;
}>): UsableAuthEntryObservation {
    const authMethodCapabilities = input.entryProjection
        ? projectAuthEntryMethodCapabilities(input.entryProjection)
        : projectAuthenticationMethodCapabilities(input.features);
    const observedHomeServerIdentityId = input.features?.capabilities.serverIdentity?.serverIdentityId ?? undefined;

    if (
        !authMethodCapabilities.usesStructuredMethods
        && authMethodCapabilities.legacyEnabledSignupMethodIds.length === 0
        && authMethodCapabilities.legacyEnabledLoginMethodIds.length === 0
    ) {
        return {
            serverAvailability: 'legacy',
            options: {
                authenticationCatalog: authMethodCapabilities.catalog,
                authenticationActions: [{
                    method: { id: 'key_challenge', enabledActions: [{ id: 'provision', mode: 'keyed' }] },
                    action: { id: 'provision', mode: 'keyed' },
                    execution: { kind: 'generated_key' },
                }],
                pairingFeatures: input.features ?? undefined,
                signInServicePolicy: input.features?.signInService,
                ...(observedHomeServerIdentityId ? { observedHomeServerIdentityId } : {}),
                authEntryUnavailable: input.authEntryUnavailable,
                showAuthActions: true,
                },
        };
    }

    return {
        serverAvailability: 'ready',
        options: {
            authenticationCatalog: authMethodCapabilities.catalog,
            authenticationActions: authMethodCapabilities.authenticationActions,
            ...(authMethodCapabilities.automaticAuthenticationAction
                ? { automaticAuthenticationAction: authMethodCapabilities.automaticAuthenticationAction } : {}),
            pairingFeatures: input.features ?? undefined,
            signInServicePolicy: input.entryProjection
                ? input.entryProjection.signInService
                : input.features?.signInService,
            ...(observedHomeServerIdentityId ? { observedHomeServerIdentityId } : {}),
            authEntryUnavailable: input.authEntryUnavailable,
            showAuthActions: true,
            retentionDisclosure: null,
        },
    };
}

function createCachedAuthEntryObservation(
    snapshot: ServerFeaturesSnapshot | null,
): UsableAuthEntryObservation | null {
    if (!snapshot || snapshot.status === 'error') return null;
    if (snapshot.status === 'unsupported' && snapshot.reason === 'invalid_payload') return null;
    return createUsableAuthEntryObservation({
        features: snapshot.status === 'ready' ? snapshot.features : null,
        entryProjection: null,
        authEntryUnavailable: false,
    });
}

/**
 * Reads the Home's retention policy for the pre-sign-in disclosure. A policy that answered becomes
 * its summary; a failed read becomes "could not check" with a retry that forces a new read, so the
 * disclosure never falls silent (silence would read as "nothing is deleted").
 */
function readRetentionDisclosure(params: Readonly<{
    /** The Home as it is saved now; null once this device looks at another one. */
    resolveEndpoint: () => PublicRetentionPolicyEndpoint | null;
    force: boolean;
    isCurrent: () => boolean;
    apply: (disclosure: RelayRetentionDisclosureState | null) => void;
}>): void {
    const publicEndpoint = params.isCurrent() ? params.resolveEndpoint() : null;
    if (!publicEndpoint) return;
    void getServerRetentionPolicy({ publicEndpoint, force: params.force }).then((read) => {
        if (!params.isCurrent()) return;
        if (read.status === 'ready') {
            const summary = formatServerRetentionDisclosure(read.policy);
            params.apply(summary ? { kind: 'summary', summary } : null);
            return;
        }
        // Saving what the Home just announced retires the read under way: ask again as it is saved now.
        if (getActiveServerSnapshot().generation !== publicEndpoint.generation) {
            readRetentionDisclosure(params);
            return;
        }
        params.apply({ kind: 'unreadable', retry: () => readRetentionDisclosure({ ...params, force: true }) });
    });
}

function isSameRetentionDisclosure(
    current: RelayRetentionDisclosureState | null,
    next: RelayRetentionDisclosureState | null,
): boolean {
    if (current === null || next === null) return current === next;
    if (current.kind === 'summary' && next.kind === 'summary') return current.summary === next.summary;
    return false;
}

/** Canonical deterministic provider choice for keyed account provisioning surfaces. */
export function resolvePreferredProvisionProviderId(features: FeaturesResponse | null): string | null {
    const methods = projectAuthenticationMethodCapabilities(features);
    return methods.configuredKeyedProvisionProviderIds[0]
        ?? methods.keyedProvisionProviderIds[0]
        ?? null;
}

export function useAuthEntryOptions(): AuthEntryOptions {
    const activeServerSnapshot = useActiveServerSnapshot();
    const featureSettings = useFeatureLocalPolicySettings();
    const activeProfile = activeServerSnapshot.serverId
        ? getServerProfileById(activeServerSnapshot.serverId)
        : null;
    const activeHomeName = resolveHomeDisplayName(activeProfile);
    const activeHomeCarrier = activeServerSnapshot.serverId ? getActiveServerHomeCarrier() : null;
    const chosenAddress = !activeProfile || activeProfile.descriptorProvenance !== 'advisory-only' || !activeProfile.homeConnectionDescriptor
        ? false : !resolveLinkOnlyHomeDescriptor(activeProfile);
    const enrollmentDescriptor = !activeServerSnapshot.runtimeOrigin && !activeHomeCarrier && !chosenAddress
        ? activeProfile?.homeConnectionDescriptor
        : undefined;
    const [enrollmentRead, setEnrollmentRead] = React.useState<Readonly<{
        serverId: string;
        descriptor: typeof enrollmentDescriptor;
        transport: HomeEnrollmentTransport;
    }> | null>(null);
    const [verifiedServerFeatures, setVerifiedServerFeatures] = React.useState<Readonly<{
        key: string;
        observation: VerifiedHomeServerFeaturesObservation;
    }> | null>(null);
    const readCachedServerFeaturesSnapshot = React.useCallback(
        () => getCachedServerFeaturesSnapshot({ serverId: activeServerSnapshot.serverId || undefined }),
        [activeServerSnapshot.serverId],
    );
    const cachedServerFeaturesSnapshot = React.useSyncExternalStore(
        subscribeServerFeaturesSnapshot,
        readCachedServerFeaturesSnapshot,
        readCachedServerFeaturesSnapshot,
    );
    const cachedObservation = React.useMemo(
        () => createCachedAuthEntryObservation(cachedServerFeaturesSnapshot),
        [cachedServerFeaturesSnapshot],
    );
    const cachedObservationRef = React.useRef(cachedObservation);
    cachedObservationRef.current = cachedObservation;
    const activeObservationKey = createServerUrlComparableKey(activeServerSnapshot.serverUrl) ?? activeServerSnapshot.serverUrl;
    const initialObservationRef = React.useRef(cachedObservation);
    const [serverAvailability, setServerAvailability] = React.useState<AuthEntryServerAvailability>(
        () => initialObservationRef.current?.serverAvailability ?? 'loading',
    );
    const [serverCheckNonce, setServerCheckNonce] = React.useState(0);
    const [serverFeaturesRecoveryNonce, setServerFeaturesRecoveryNonce] = React.useState(0);
    const retryAuthEntry = React.useRef<(() => void) | null>(null);
    const consumedForcedServerCheckNonceRef = React.useRef(0);
    const consumedRecoveredServerFeaturesSnapshotRef = React.useRef<ServerFeaturesSnapshot | null>(null);
    const [options, setOptions] = React.useState<ObservedAuthEntryOptions>(
        () => initialObservationRef.current?.options ?? createUnobservedAuthEntryOptions(),
    );
    const lastUsableObservationRef = React.useRef<Readonly<{
        key: string;
        observation: UsableAuthEntryObservation;
    }> | null>(initialObservationRef.current
        ? { key: activeObservationKey, observation: initialObservationRef.current }
        : null);

    const serverUrlForCopy = React.useMemo(() => {
        const raw = activeServerSnapshot?.serverUrl ? String(activeServerSnapshot.serverUrl).trim() : '';
        return raw || t('status.unknown');
    }, [activeServerSnapshot?.serverUrl]);

    const activeServerComparableKey = React.useMemo(
        () => createServerUrlComparableKey(activeServerSnapshot?.serverUrl ?? '') ?? '',
        [activeServerSnapshot?.serverUrl],
    );
    React.useEffect(() => {
        if (serverAvailability !== 'unavailable') return;
        if (!cachedServerFeaturesSnapshot || cachedServerFeaturesSnapshot.status === 'error') return;
        if (consumedRecoveredServerFeaturesSnapshotRef.current === cachedServerFeaturesSnapshot) return;

        consumedRecoveredServerFeaturesSnapshotRef.current = cachedServerFeaturesSnapshot;
        setServerFeaturesRecoveryNonce((value) => value + 1);
    }, [cachedServerFeaturesSnapshot, serverAvailability]);

    React.useEffect(() => {
        let mounted = true;
        let authEntryController: AbortController | null = null;
        let silentHomeNotice: ReturnType<typeof setTimeout> | undefined;
        const enrollmentPolicyController = new AbortController();
        let enrollmentTransport: HomeEnrollmentTransport | null = null;
        let directAdmission: Awaited<ReturnType<typeof acquireHomeAuthenticationTransport>> | null = null;
        const directRuntimeOrigin = resolvePublicDiscoveryRuntimeOrigin(activeServerSnapshot);
        const releaseDiscoveryTransport = () => {
            if (enrollmentTransport || directAdmission) enrollmentPolicyController.abort();
            if (enrollmentTransport) {
                fireAndForget(enrollmentTransport.close(), { tag: 'useAuthEntryOptions.releaseEnrollmentTransport' });
                enrollmentTransport = null;
            }
            if (directAdmission) {
                fireAndForget(directAdmission.close(), { tag: 'useAuthEntryOptions.releaseDiscoveryTransport' });
                directAdmission = null;
            }
        };
        setEnrollmentRead(null);
        setVerifiedServerFeatures(null);
        const retainedObservation = lastUsableObservationRef.current?.key === activeObservationKey
            ? lastUsableObservationRef.current.observation
            : cachedObservationRef.current;
        const commitUsableObservation = (observation: UsableAuthEntryObservation, preserveRetention = false) => {
            if (!mounted) return;
            clearTimeout(silentHomeNotice);
            lastUsableObservationRef.current = { key: activeObservationKey, observation };
            setOptions((current) => preserveRetention
                ? { ...observation.options, retentionDisclosure: current.retentionDisclosure }
                : observation.options);
            setServerAvailability(observation.serverAvailability);
        };
        const commitRetainedUnavailable = (observation: UsableAuthEntryObservation) => {
            if (mounted) setVerifiedServerFeatures(null);
            commitUsableObservation({
                ...observation,
                options: { ...observation.options, authEntryUnavailable: true },
            });
        };
        const commitTerminalUnavailable = (
            availability: Extract<AuthEntryServerAvailability, 'unavailable' | 'incompatible'>,
            authEntryRefusal?: HomeAuthEntryRefusal,
            incompatibleCause?: IncompatibleHomeCause,
            certificateFailure?: AuthEntryOptions['certificateFailure'],
        ) => {
            if (!mounted) return;
            clearTimeout(silentHomeNotice);
            // A closed code only: never the address, a body or an id.
            if (incompatibleCause) log.log(`[auth-entry] Home incompatible: ${incompatibleCause}`);
            lastUsableObservationRef.current = null;
            setVerifiedServerFeatures(null);
            setOptions({ ...createUnobservedAuthEntryOptions(), authEntryRefusal, incompatibleCause, certificateFailure });
            setServerAvailability(availability);
        };
        const commitCertificateFailure = (failure: HomeClientCertificateFailure, address = directRuntimeOrigin) => commitTerminalUnavailable(
            'unavailable', undefined, undefined,
            {
                failure,
                locked: isManagedHomeClientCertificateLocked(address),
                ...(activeProfile ? { repairTarget: { profileId: activeProfile.id, address } } : {}),
            },
        );
        const forceServerCheck = serverCheckNonce > consumedForcedServerCheckNonceRef.current;
        if (forceServerCheck) {
            consumedForcedServerCheckNonceRef.current = serverCheckNonce;
        }

        async function readObservation(verifiedFeatures?: ServerFeaturesSnapshot) {
            authEntryController?.abort('welcome-auth-entry-retry');
            const controller = new AbortController();
            authEntryController = controller;
            try {
                if (!verifiedFeatures) {
                    if (retainedObservation) {
                        commitUsableObservation(retainedObservation);
                    } else if (mounted) {
                        silentHomeNotice = setTimeout(() => commitTerminalUnavailable('unavailable'), SIGN_IN_SILENT_HOME_NOTICE_MS);
                        setServerAvailability('loading');
                        setOptions(createUnobservedAuthEntryOptions());
                    }

                    // Sign-in owns an anonymous, mount-scoped enrollment carrier.
                    // It does not publish or replace the authenticated active lease.
                    if (enrollmentDescriptor) {
                        const { resolveHomeEnrollmentTransport } = await import('@/auth/enrollment/homeEnrollmentTransport');
                        const resolved = await resolveHomeEnrollmentTransport(enrollmentDescriptor, {
                            certificate: { signal: controller.signal },
                        });
                        if (!resolved.ok) {
                            if (resolved.certificateRepair) {
                                commitCertificateFailure(resolved.certificateRepair.failure, resolved.certificateRepair.address);
                            } else {
                                commitTerminalUnavailable('unavailable');
                            }
                            return;
                        }
                        enrollmentTransport = resolved.transport;
                        if (!mounted) {
                            releaseDiscoveryTransport();
                            return;
                        }
                    } else if (!activeHomeCarrier && activeServerSnapshot.carrier !== 'iroh') {
                        // Both anonymous probes and the follow-on policy read use the same admitted HTTPS identity.
                        const { acquireHomeAuthenticationTransport } = await import('@/auth/enrollment/homeEnrollmentTransport');
                        const acquired = await acquireHomeAuthenticationTransport({
                            runtimeOrigin: directRuntimeOrigin, certificateScope: 'home', signal: controller.signal,
                        });
                        if (!mounted || controller.signal.aborted) {
                            await acquired.close();
                            return;
                        }
                        directAdmission = acquired;
                    }
                }

                const directCertificate = directAdmission?.transport.certificateEndpoint;
                const homeEndpoint = enrollmentTransport ? {
                    endpointUrl: enrollmentTransport.canonicalServerUrl,
                    runtimeOrigin: enrollmentTransport.runtimeOrigin ?? undefined,
                    ...(enrollmentTransport.homeCarrier ? { homeCarrier: enrollmentTransport.homeCarrier } : {}),
                    ...(enrollmentTransport.certificateEndpoint ? { certificateEndpoint: enrollmentTransport.certificateEndpoint } : {}),
                    serverId: enrollmentTransport.homeServerIdentityId,
                } : {
                    endpointUrl: activeServerSnapshot.serverUrl,
                    // A saved Home can be in use at another address than its own; only a carrier answers without one.
                    runtimeOrigin: activeHomeCarrier ? activeServerSnapshot.runtimeOrigin : directRuntimeOrigin,
                    ...(activeHomeCarrier ? { homeCarrier: activeHomeCarrier } : {}),
                    ...(directCertificate ? { certificateEndpoint: directCertificate } : {}),
                    serverId: activeServerSnapshot.serverId,
                };

                // Independent observations share the mount/target cancellation lifetime.
                const [featuresSnapshot, authEntry] = await Promise.all([
                        verifiedFeatures ?? (enrollmentTransport ? probeServerFeaturesAtUrl({
                            ...homeEndpoint,
                            force: forceServerCheck,
                            signal: controller.signal,
                        }) : getServerFeaturesSnapshot({
                            signal: controller.signal,
                            // A retry nonce grants one forced revalidation. Keeping force
                            // sticky after the retry succeeds would force unrelated cache recovery.
                            force: forceServerCheck,
                        })),
                        fetchHomeAuthEntry({
                            signal: controller.signal,
                            ...homeEndpoint,
                        }).then((entry) => {
                            // A failed entry read can already ask for Retry while the feature catalog is still in flight.
                            // Let that catalog finish so a usable released fallback can still take over.
                            if (entry.kind === 'unavailable' && !retainedObservation && !verifiedFeatures
                                && !controller.signal.aborted) {
                                commitTerminalUnavailable('unavailable');
                            }
                            return entry;
                        }),
                ]);
                if (!mounted || controller.signal.aborted) return;
                retryAuthEntry.current = null;

                if (featuresSnapshot.status === 'error') {
                    releaseDiscoveryTransport();
                    if (featuresSnapshot.certificateFailure) {
                        commitCertificateFailure(featuresSnapshot.certificateFailure, homeEndpoint.runtimeOrigin ?? directRuntimeOrigin);
                    } else if (retainedObservation) {
                        commitRetainedUnavailable(retainedObservation);
                    } else {
                        commitTerminalUnavailable('unavailable');
                    }
                    return;
                }

                if (featuresSnapshot.status === 'unsupported' && featuresSnapshot.reason === 'invalid_payload') {
                    releaseDiscoveryTransport();
                    commitTerminalUnavailable('incompatible', undefined, featuresSnapshot.cause);
                    return;
                }

                if (enrollmentTransport && (featuresSnapshot.status !== 'ready'
                    || featuresSnapshot.features.capabilities.serverIdentity.serverIdentityId !== enrollmentTransport.homeServerIdentityId)) {
                    releaseDiscoveryTransport();
                    commitTerminalUnavailable('incompatible', undefined, 'enrollment_identity_mismatch');
                    return;
                }

                if (authEntry.kind === 'incompatible'
                    || (authEntry.kind === 'ready' && authEntry.projection.state === 'update_required')) {
                    releaseDiscoveryTransport();
                    commitTerminalUnavailable(
                        'incompatible',
                        readHomeAuthEntryRefusal(authEntry),
                        authEntry.kind === 'incompatible' ? authEntry.cause : undefined,
                    );
                    return;
                }
                if (authEntry.kind === 'ready' && authEntry.projection.state !== 'ready') {
                    releaseDiscoveryTransport();
                    // The Home answered and refused entry. That is its decision,
                    // not an outage to paper over with the feature catalog.
                    commitTerminalUnavailable('unavailable', readHomeAuthEntryRefusal(authEntry));
                    return;
                }
                // A failed live probe (outage or timeout of the request-scoped
                // auth-entry route) never hides a Home the released feature
                // contract already described: degrade to that catalog exactly
                // like an older Home without auth entry and let Welcome show a
                // notice with one retry.
                const authEntryUnavailable = authEntry.kind === 'unavailable';
                if (authEntryUnavailable) {
                    // Retry the failed read on this exact transport, retaining the accepted feature observation.
                    retryAuthEntry.current = () => { void readObservation(featuresSnapshot); };
                }
                const features = featuresSnapshot.status === 'ready' ? featuresSnapshot.features : null;
                const observation = createUsableAuthEntryObservation({
                    features,
                    // Only a Home projection that actually carries entry actions can be
                    // projected; a terminal refusal is not a method catalog.
                    entryProjection: authEntry.kind === 'ready' && authEntry.projection.state === 'ready'
                        ? authEntry.projection
                        : null,
                    authEntryUnavailable,
                });
                if (!verifiedFeatures && enrollmentTransport) {
                    setEnrollmentRead({
                        serverId: activeServerSnapshot.serverId,
                        descriptor: enrollmentDescriptor,
                        transport: enrollmentTransport,
                    });
                }
                if (featuresSnapshot.status === 'ready') {
                    const observedIdentity = featuresSnapshot.serverIdentityId
                        ?? featuresSnapshot.features.capabilities.serverIdentity.serverIdentityId
                        ?? undefined;
                    setVerifiedServerFeatures({
                        key: activeObservationKey,
                        observation: {
                            snapshot: featuresSnapshot,
                            endpointUrl: homeEndpoint.endpointUrl,
                            ...(homeEndpoint.runtimeOrigin ? { runtimeOrigin: homeEndpoint.runtimeOrigin } : {}),
                            ...(enrollmentTransport?.homeCarrier
                                ? { homeCarrierEndpointId: enrollmentTransport.homeCarrier.endpointId }
                                : activeHomeCarrier
                                    ? { homeCarrierEndpointId: activeHomeCarrier.endpointId }
                                    : {}),
                            serverId: enrollmentTransport
                                ? enrollmentTransport.homeServerIdentityId
                                : activeServerSnapshot.serverId,
                            ...(observedIdentity ? { serverIdentityId: observedIdentity } : {}),
                            source: enrollmentTransport ? 'endpoint_probe' : 'active_snapshot',
                        },
                    });
                } else {
                    setVerifiedServerFeatures(null);
                }
                commitUsableObservation(observation, !!verifiedFeatures);
                if (!verifiedFeatures && features && observation.serverAvailability === 'ready') {
                    // Features can publish a stable identity before returning. Start the
                    // policy read on that publication only while it still describes this Home.
                    // Auth-entry Retry retires one attempt. The policy belongs to the admitted Home.
                    const isPolicyTargetCurrent = () => mounted && !enrollmentPolicyController.signal.aborted;
                    const admittedDiscovery = enrollmentTransport?.createRequest({ credentials: null })
                        ?? (directCertificate ? createServerFetchAtEndpoint({ ...homeEndpoint, credentials: null }) : undefined);
                    const policyServerId = enrollmentTransport?.homeServerIdentityId;
                    readRetentionDisclosure({
                        resolveEndpoint: () => {
                            const policySnapshot = getActiveServerSnapshot();
                            if (policySnapshot !== activeServerSnapshot && (
                                !areServerProfileIdentifiersEquivalent(policySnapshot.serverId, activeServerSnapshot.serverId)
                                || policySnapshot.serverUrl !== activeServerSnapshot.serverUrl
                                || policySnapshot.runtimeOrigin !== activeServerSnapshot.runtimeOrigin
                                || getActiveServerHomeCarrier() !== activeHomeCarrier
                            )) return null;
                            const requestPolicy = createServerFetchForPublicDiscovery(policySnapshot, admittedDiscovery);
                            return {
                                serverId: policyServerId ?? policySnapshot.serverId,
                                endpointUrl: homeEndpoint.endpointUrl,
                                generation: policySnapshot.generation,
                                request: (path, init) => requestPolicy(path, { ...init, signal: enrollmentPolicyController.signal }),
                                signal: enrollmentPolicyController.signal,
                                features,
                            };
                        },
                        force: false,
                        isCurrent: isPolicyTargetCurrent,
                        apply: (retentionDisclosure) => setOptions((current) => (
                            !current.showAuthActions || isSameRetentionDisclosure(current.retentionDisclosure ?? null, retentionDisclosure)
                                ? current
                                : { ...current, retentionDisclosure }
                        )),
                    });
                }
            } catch (error) {
                if (!mounted || controller.signal.aborted) return;
                retryAuthEntry.current = null;
                releaseDiscoveryTransport();
                const failure = readHomeClientCertificateFailure(error);
                if (failure) commitCertificateFailure(failure);
                else if (retainedObservation) commitRetainedUnavailable(retainedObservation);
                else commitTerminalUnavailable('unavailable');
            }
        }
        void readObservation();

        return () => {
            mounted = false;
            clearTimeout(silentHomeNotice);
            retryAuthEntry.current = null;
            authEntryController?.abort('welcome-auth-entry-unmounted');
            releaseDiscoveryTransport();
        };
    // Metadata/identity publication does not retire an anonymous Home observation.
    // Real target/transport changes do; recovery is signaled by the feature cache owner.
    }, [activeObservationKey, activeServerComparableKey, activeServerSnapshot.runtimeOrigin, activeHomeCarrier, enrollmentDescriptor, serverCheckNonce, serverFeaturesRecoveryNonce]);

    const carrierSnapshot = activeHomeCarrier ? getActiveServerSnapshot() : null;
    const exactActiveHomeCarrier = carrierSnapshot?.serverId === activeServerSnapshot.serverId
        && carrierSnapshot.generation === activeServerSnapshot.generation
        ? activeHomeCarrier
        : null;
    const exactEnrollmentTransport = enrollmentRead?.serverId === activeServerSnapshot.serverId
        && enrollmentRead.descriptor === enrollmentDescriptor
        ? enrollmentRead.transport : null;
    const contactedHome = activeHomeCarrier || activeServerSnapshot.carrier === 'iroh' ? null
        : activeServerSnapshot.runtimeOrigin
            ? { kind: 'https' as const, applicationUrl: activeServerSnapshot.runtimeOrigin }
            : exactEnrollmentTransport?.authenticatedCredentialDestination;
    const { pairingFeatures, ...observedOptions } = options;
    const exactPairingFeatures = lastUsableObservationRef.current?.key === activeObservationKey ? pairingFeatures : undefined;
    const homePairingAvailable = React.useMemo(() => exactPairingFeatures !== undefined
        && resolveRuntimeFeatureDecisionFromSnapshot({
            featureId: 'auth.pairing.boundQrV2',
            settings: featureSettings,
            snapshot: { status: 'ready', features: exactPairingFeatures },
        })?.state === 'enabled', [exactPairingFeatures, featureSettings]);
    return {
        serverAvailability,
        serverUrlForCopy,
        ...(verifiedServerFeatures?.key === activeObservationKey
            && (!enrollmentDescriptor || exactEnrollmentTransport !== null)
            ? { verifiedServerFeatures: verifiedServerFeatures.observation }
            : {}),
        ...(activeServerSnapshot.serverId ? {
            homeTarget: { kind: 'saved_profile', profileRef: activeServerSnapshot.serverId } as const,
            ...(activeServerSnapshot.isSelectionExplicit === true
                ? { requestedHomeTarget: { kind: 'saved_profile', profileRef: activeServerSnapshot.serverId } as const }
                : {}),
            homeLabel: resolveHomeDisplayLabel(activeProfile, activeServerSnapshot.serverId),
            ...(activeProfile ? { homeAddress: activeProfile.descriptorProvenance !== 'advisory-only' || chosenAddress
                ? resolveHomeDisplayAddress(activeProfile)
                : contactedHome?.kind === 'https' ? toServerUrlDisplay(contactedHome.applicationUrl) : null } : {}),
            ...(activeHomeName ? { homeName: activeHomeName } : {}),
            ...(isServerProfilePersonalHomeBootstrapCompleted(activeProfile)
                ? { isPersonalHome: true as const }
                : {}),
            ...(exactActiveHomeCarrier
                ? { homeTransport: { homeCarrier: exactActiveHomeCarrier } }
                : activeServerSnapshot.runtimeOrigin
                    ? { homeTransport: { runtimeOrigin: activeServerSnapshot.runtimeOrigin } }
                    : exactEnrollmentTransport
                        ? { homeTransport: {
                            ...(exactEnrollmentTransport.runtimeOrigin ? { runtimeOrigin: exactEnrollmentTransport.runtimeOrigin } : {}),
                            ...(exactEnrollmentTransport.homeCarrier ? { homeCarrier: exactEnrollmentTransport.homeCarrier } : {}),
                        } }
                    : {}),
        } : {}),
        ...observedOptions,
        homePairingAvailable,
        ...(enrollmentDescriptor && !exactEnrollmentTransport ? {
            showAuthActions: false,
            serverAvailability: serverAvailability === 'ready' || serverAvailability === 'legacy' ? 'loading' as const : serverAvailability,
        } : {}),
        retryServerCheck: React.useCallback(() => {
            if (retryAuthEntry.current) retryAuthEntry.current();
            else setServerCheckNonce((value) => value + 1);
        }, []),
    };
}
