import * as React from 'react';
import { HomeCarrierPolicyError } from '@happier-dev/cli-common/homeEnrollment';

import { acquireAccountServiceAuthTransport } from '@/auth/accountDirectory/accountDirectoryAuthClient';
import { fetchHomeAuthEntry, readHomeAuthEntryRefusal, type HomeAuthEntryRefusal, type HomeAuthEntryFetchResult } from '@/auth/entry/authEntryClient';
import { probeServerFeaturesAtUrl, type ServerFeaturesSnapshot, type VerifiedHomeServerFeaturesObservation } from '@/sync/api/capabilities/serverFeaturesClient';
import type { ServerProfile } from '@/sync/domains/server/serverProfiles';

import { isManagedHomeClientCertificateLocked } from '@/sync/runtime/homeClientCertificates/runtime';
import { HomeClientCertificateTransportError, readHomeClientCertificateFailure, type HomeClientCertificateFailure } from '@/sync/runtime/homeClientCertificates/types';

import { createUsableAuthEntryObservation, type AuthEntryOptions, type UsableAuthEntryObservation } from './useAuthEntryOptions';

type HomeAuthTransport = Awaited<ReturnType<typeof acquireAccountServiceAuthTransport>>['transport'];
type AuthenticationActions = UsableAuthEntryObservation['options']['authenticationActions'];

export type ExactSavedHomeAuthenticationCatalog = Readonly<{
    state: 'loading' | 'ready' | 'unavailable';
    /** The Home's own advertised methods; empty until `ready`. */
    actions: AuthenticationActions;
    /** Public entry decision from this Home. Undefined until it can be verified. */
    automaticMethodId?: string | null;
    transport: HomeAuthTransport | null;
    verifiedServerFeatures?: VerifiedHomeServerFeaturesObservation;
    /** Whether an `unavailable` Home answered as incompatible rather than unreachable. */
    incompatible: boolean;
    /** Another Home answers at the saved address (a reinstalled Home, or a reused address); asking again cannot help. */
    differentHome: boolean;
    refusal?: HomeAuthEntryRefusal;
    certificateFailure?: AuthEntryOptions['certificateFailure'];
    retry: () => void;
}>;

type EntryTarget = Readonly<{
    canonicalServerUrl: string;
    homeServerIdentityId: string;
    attempt: number;
    profileId: string;
    settingsRevision?: number;
    policyRevision?: number;
}>;
type EntryObservation = Readonly<{
    target: EntryTarget;
    transport: HomeAuthTransport | null;
    entry: HomeAuthEntryFetchResult;
    featuresSnapshot: ServerFeaturesSnapshot | null;
    verifiedServerFeatures?: VerifiedHomeServerFeaturesObservation;
    differentHome?: boolean;
    certificateFailure?: AuthEntryOptions['certificateFailure'];
}>;

const NO_ACTIONS: AuthenticationActions = [];

/**
 * The authentication methods one exact saved Home advertises, read from that
 * Home itself — never from whichever Home is focused. It owns the Home's auth
 * transport (acquired and closed per Home), the Home's auth-entry projection
 * with the released feature catalog as the unsupported-endpoint fallback, and
 * aborts in-flight reads when the profile changes.
 */
export function useExactSavedHomeAuthenticationCatalog(
    profile: ServerProfile | null,
    configurationRevision?: Readonly<{ settings: number | undefined; policy: number }>,
): ExactSavedHomeAuthenticationCatalog {
    const homeServerIdentityId = profile?.serverIdentityId?.trim() || null;
    const canonicalServerUrl = homeServerIdentityId ? profile?.canonicalServerUrl ?? profile?.serverUrl ?? null : null;
    const [attempt, setAttempt] = React.useState(0);
    const consumedRetryAttempt = React.useRef(0);
    const profileId = profile?.id;
    const settingsRevision = configurationRevision?.settings;
    const policyRevision = configurationRevision?.policy;
    const target = React.useMemo<EntryTarget | null>(() => canonicalServerUrl && homeServerIdentityId && profileId
        ? { canonicalServerUrl, homeServerIdentityId, attempt, profileId, settingsRevision, policyRevision }
        : null, [attempt, canonicalServerUrl, homeServerIdentityId, policyRevision, profileId, settingsRevision]);
    const [observation, setObservation] = React.useState<EntryObservation | null>(null);

    React.useEffect(() => {
        if (!target) return;
        const controller = new AbortController();
        const { signal } = controller;
        let close = async () => {};
        let certificateAddress: string | undefined;
        const certificateFailure = (failure: HomeClientCertificateFailure | undefined, address: string | undefined) =>
            failure && address ? {
                failure,
                locked: isManagedHomeClientCertificateLocked(address),
                repairTarget: { profileId: target.profileId, address },
            } : undefined;
        const loading = (async () => {
            const acquired = await acquireAccountServiceAuthTransport({
                serverIdentityId: target.homeServerIdentityId,
                canonicalServerUrl: target.canonicalServerUrl,
                certificateScope: 'home',
                signal,
            });
            close = acquired.close;
            certificateAddress = acquired.transport.homeCarrier ? undefined : acquired.transport.runtimeOrigin ?? target.canonicalServerUrl;
            if (signal.aborted) return;
            const requestTarget = {
                endpointUrl: target.canonicalServerUrl,
                serverId: target.homeServerIdentityId,
                ...acquired.transport,
                signal,
            };
            const force = target.attempt > consumedRetryAttempt.current;
            consumedRetryAttempt.current = target.attempt;
            // Public auth discovery belongs to the acquired Home. Its own credential write
            // refreshes the signed feature view without invalidating these sign-in methods.
            const [features, entry] = await Promise.allSettled([
                probeServerFeaturesAtUrl({ ...requestTarget, force }),
                fetchHomeAuthEntry(requestTarget),
            ]);
            if (features.status === 'rejected') throw features.reason;
            if (entry.status === 'rejected') throw entry.reason;
            if (signal.aborted) return;
            const snapshot = features.value;
            const failure = (snapshot.status === 'error' ? snapshot.certificateFailure : undefined)
                ?? (entry.value.kind === 'unavailable' ? entry.value.certificateFailure : undefined);
            setObservation({
                certificateFailure: certificateFailure(failure, certificateAddress),
                target,
                transport: acquired.transport,
                entry: entry.value,
                featuresSnapshot: snapshot,
                verifiedServerFeatures: snapshot.status === 'ready' ? {
                    snapshot,
                    endpointUrl: requestTarget.endpointUrl,
                    runtimeOrigin: requestTarget.runtimeOrigin ?? undefined,
                    homeCarrierEndpointId: requestTarget.homeCarrier?.endpointId,
                    serverId: requestTarget.serverId,
                    source: 'endpoint_probe',
                } : undefined,
            });
        })().catch((error: unknown) => {
            if (!signal.aborted) setObservation({
                target, transport: null, entry: { kind: 'unavailable' }, featuresSnapshot: null,
                differentHome: error instanceof HomeCarrierPolicyError && error.code === 'identity_mismatch',
                certificateFailure: certificateFailure(
                    readHomeClientCertificateFailure(error),
                    (error instanceof HomeClientCertificateTransportError ? error.address : undefined) ?? certificateAddress,
                ),
            });
        });
        return () => {
            controller.abort();
            void loading.then(() => close()).catch(() => {
                console.warn('[home-auth] Could not release the saved Home authentication transport');
            });
        };
    }, [target]);

    const retry = React.useCallback(() => {
        setAttempt((value) => value + 1);
    }, []);

    const current = observation?.target === target ? observation : null;
    const entry = current?.entry;
    const snapshot = current?.featuresSnapshot;
    const projection = entry?.kind === 'ready' && entry.projection.state === 'ready' ? entry.projection : null;
    const features = snapshot?.status === 'ready' ? snapshot.features : null;
    const observedHomeServerIdentityId = features?.capabilities.serverIdentity.serverIdentityId;
    const identityConflict = current?.differentHome === true
        || (observedHomeServerIdentityId != null && observedHomeServerIdentityId !== homeServerIdentityId);
    // Older Homes without contextual auth entry still use the released feature catalog.
    const usable = React.useMemo(() => features && (projection || entry?.kind === 'unsupported')
        ? createUsableAuthEntryObservation({ features, entryProjection: projection, authEntryUnavailable: false })
        : null, [entry?.kind, features, projection]);
    if (!target || snapshot?.status === 'error' || snapshot?.status === 'unsupported' || current?.transport === null || identityConflict
        || (features && entry && !usable)) {
        return {
            state: 'unavailable',
            actions: NO_ACTIONS,
            transport: null,
            incompatible: identityConflict || snapshot?.status === 'unsupported' || entry?.kind === 'incompatible'
                || (entry?.kind === 'ready' && entry.projection.state === 'update_required'),
            differentHome: identityConflict,
            refusal: entry && !identityConflict ? readHomeAuthEntryRefusal(entry) : undefined,
            certificateFailure: !identityConflict ? current?.certificateFailure : undefined,
            retry,
        };
    }
    if (!usable || !current) {
        return { state: 'loading', actions: NO_ACTIONS, transport: null, incompatible: false, differentHome: false, retry };
    }
    return {
        state: 'ready',
        automaticMethodId: projection?.scope.kind === 'home' ? projection.autoRedirect?.methodId ?? null : undefined,
        actions: usable.options.authenticationActions,
        transport: current.transport,
        verifiedServerFeatures: current.verifiedServerFeatures,
        incompatible: false,
        differentHome: false,
        retry,
    };
}
