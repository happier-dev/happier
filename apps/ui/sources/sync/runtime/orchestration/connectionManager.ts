import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { retireLocalAccountPresentation } from '@/sync/domains/scope/activeServerAccountScope';
import { TokenStorage, areCredentialsEqual, homeAccountCredentialScope, subscribeHomeCredentialMutations, type AuthCredentials, type HomeCredentialMutationEvent } from '@/auth/storage/tokenStorage';
import { resolveAuthCredentialsScopeKey } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { areServerProfileIdentifiersEquivalent, getServerProfileById, resolveHomeCarrierDescriptor } from '@/sync/domains/server/serverProfiles';
import {
    captureActiveServerRuntimeTarget,
    getActiveServerHomeCarrier,
    subscribeActiveServer,
    publishActiveServerRuntimeOrigin,
    releaseActiveServerRuntimeOrigin,
} from '@/sync/domains/server/serverRuntime';
import { ServerScopedTransportUnavailableError } from './serverScopedRpc/resolveServerScopedTransport';
import '@/sync/localHydration';
import { sync, syncHydrateLocalState, syncRestore, syncSwitchServer, type SyncServerTarget } from '@/sync/sync';
import { abortServerFetches } from '@/sync/http/client';
import { refreshAuthenticatedServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { SERVER_PEER_LIVENESS_WINDOW_MS } from '@/sync/runtime/connectivity/serverReachabilityTuning';
import { isRetryOfKnownFailure } from '@happier-dev/connection-supervisor';
import { clearHomeAdmission, hasPendingHomeAdmission, publishHomeAdmission, readHomeAdmission, readHomeOpenFailure, homeAdmissionCarrierVerdict, type HomeAdmissionVerdict } from '@/sync/runtime/connectivity/homeAdmissionReadiness';
import {
    invalidateAllServerReachabilitySupervisors,
    startServerReachabilitySupervisor,
    stopServerReachabilitySupervisor,
    subscribeServerReachabilityState,
    type ServerReachabilityLease,
} from '@/sync/runtime/connectivity/serverReachabilitySupervisorPool';
import { getIrohHomeTunnelRuntime } from '@/sync/runtime/nativeIrohTunnels/runtime';
import {
    acquireEligibleHomeCarrier,
    readHomeApplicationCarrierEligibility,
    type AcquiredHomeCarrier,
} from '@/sync/runtime/homeCarrierPolicy';
import type { HomeCarrier } from '@/sync/runtime/homeCarrier';
import { startNativeLoopbackTunnelRuntimeAppStateLifecycle } from '@/sync/runtime/nativeLoopbackTunnels/runtime';
import { isServerRuntimeTransportPublished } from '@/sync/runtime/nativeLoopbackTunnels/runtimeOrigin';
import type { IrohHomeTunnelRuntime, IrohHomeTunnelAcquireInput, IrohHomeRuntimeOriginLease } from '@/sync/runtime/nativeIrohTunnels/types';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { refreshDegradedHomeDescriptor } from './refreshDegradedHomeDescriptor';
import type { LocalSettings } from '@/sync/domains/settings/localSettings';
import { createServerUrlComparableKey } from '@/sync/domains/server/url/serverUrlCanonical';
import {
    getAppliedActiveServerId,
    getAppliedActiveServerSnapshot,
    isAppliedActiveServerRuntimeAvailable,
    publishAppliedActiveServerRuntimeAvailability,
    publishAppliedActiveServerSnapshot,
    publishApplyingActiveServerId,
    registerAppliedActiveServerCredentialAuthorityRetirer,
} from './appliedActiveServerRuntime';

export {
    getAppliedActiveServerId,
    getAppliedActiveServerSnapshot,
    isAppliedActiveServerRuntimeAvailable,
    subscribeAppliedActiveServer,
    subscribeAppliedActiveServerRuntimeAvailability,
    subscribeApplyingActiveServer,
    type AppliedActiveServerSnapshot,
} from './appliedActiveServerRuntime';

let activeSwitchPromise: Promise<AuthCredentials | null> | null = null;
let switchAdmission: ReturnType<typeof observeRestoreAdmission> | null = null;
// The cold restore's transport phase. Boot paints once restore's local phase has
// run, so the UI can ask for a switch, retry or disconnect while the carrier is
// still pending; those wait here instead of racing a second bootstrap.
let coldRestore: {
    snapshot: ReturnType<typeof getActiveServerSnapshot>;
    credentials: AuthCredentials;
    carrierEligibility: ReturnType<typeof readHomeApplicationCarrierEligibility>;
    admission: ReturnType<typeof observeRestoreAdmission>;
    discovery: AbortController;
    promise: Promise<void>;
} | null = null;
const coldRestoreListeners = new Set<() => void>();

/** First-paint consumers wait only while the connection owner's cold restore is active. */
export function isColdActiveServerRestorePending(): boolean {
    return coldRestore !== null;
}

export function subscribeColdActiveServerRestore(listener: () => void): () => void {
    coldRestoreListeners.add(listener);
    return () => { coldRestoreListeners.delete(listener); };
}

function notifyColdRestoreListeners(): void {
    for (const listener of coldRestoreListeners) listener();
}

/** Persist this device's carrier choice and ask the existing connection owner to apply it. */
export function commitHomeApplicationCarrierEligibility(
    value: LocalSettings['homeApplicationCarrierEligibility'],
    write: (value: LocalSettings['homeApplicationCarrierEligibility']) => void,
): void {
    write(value);
    fireAndForget(retryActiveServerConnection(), {
        tag: 'connectionManager.homeApplicationCarrierEligibility',
    });
}

async function awaitColdRestore(): Promise<void> {
    while (coldRestore) await coldRestore.promise.catch(() => undefined);
}
let lastAppliedGeneration = -1;
// The private credential identity the singleton Sync runtime was applied with
// (`null` = signed out). A same-bearer content-key replacement is a new authority
// just as a sign-in is; neither can reuse the old runtime's encryption material.
let appliedCredentialScopeKey: string | null = null;
let requestedGeneration = -1;
let activeRecovery: Readonly<{
    snapshot: ReturnType<typeof getActiveServerSnapshot>;
    promise: Promise<void>;
}> | null = null;
let recoveryRuntime: IrohHomeTunnelRuntime | null = null;
let recoveryUnsubscribe: (() => void) | null = null;

let stopFailedApplyRecovery: (() => void) | null = null;

/**
 * A failed apply has no socket, so nothing else is watching this Home. The reachability
 * owner's probe and backoff decide when to try again, and a foreground reprobe supersedes
 * that wait. Only a new `online` publication retries: a Home that answers its probe while
 * the apply keeps failing gets no loop, and the visible Retry stays available.
 */
function recoverFailedApplyWhenHomeAnswers(
    snapshot: Readonly<ReturnType<typeof getActiveServerSnapshot>>,
    credentials: AuthCredentials | null,
    admissionVerdict = readHomeAdmission(snapshot)?.verdict,
): void {
    // Retry owns this failed attempt; do not arm another automatic admission.
    // A pre-existing offline subscription remains available to a manual Retry.
    if (activeRecovery && capturePublicationTargetForSnapshot(activeRecovery.snapshot)) return;
    if (admissionVerdict && 'retryable' in admissionVerdict && !admissionVerdict.retryable) return;
    stopFailedApplyRecovery?.();
    stopFailedApplyRecovery = null;
    const token = credentials?.token?.trim();
    if (!token || isAppliedActiveServerRuntimeAvailable() || !capturePublicationTargetForSnapshot(snapshot)) return;
    // The bearer goes only to an address the carrier policy selected. A Home whose apply
    // published no carrier (unavailable) is watched through its public health instead; once it
    // answers, Retry runs the carrier policy, which checks the Home before any sign-in leaves.
    const probeToken = isServerRuntimeTransportPublished(snapshot) ? token : null;
    let subscribed = false;
    const stop = (): void => {
        if (stopFailedApplyRecovery === stop) stopFailedApplyRecovery = null;
        unsubscribe();
        unsubscribeFocus();
        fireAndForget(stopServerReachabilitySupervisor(snapshot.serverUrl, probeToken), {
            tag: 'connectionManager.failedApplyRecovery.stop',
        });
    };
    const unsubscribe = subscribeServerReachabilityState(snapshot.serverUrl, (state) => {
        if (!subscribed || !capturePublicationTargetForSnapshot(snapshot)) return;
        if (state.phase !== 'online') return;
        stop();
        fireAndForget(retryActiveServerConnection(), {
            tag: 'connectionManager.failedApplyRecovery.retry',
        });
    }, probeToken);
    const unsubscribeFocus = subscribeActiveServer(() => {
        if (!capturePublicationTargetForSnapshot(snapshot)) stop();
    });
    subscribed = true;
    stopFailedApplyRecovery = stop;
    fireAndForget(startServerReachabilitySupervisor({
        serverUrl: snapshot.serverUrl,
        token: probeToken,
        ...(snapshot.runtimeOrigin ? { runtimeOrigin: snapshot.runtimeOrigin } : {}),
        homeCarrier: getActiveServerHomeCarrier(),
    }), { tag: 'connectionManager.failedApplyRecovery.start' });
}

function readCredentialScopeKey(credentials: AuthCredentials | null): string | null {
    return credentials ? resolveAuthCredentialsScopeKey(credentials) : null;
}

/** Retire changed applied authority before the existing Auth owner starts its async refresh. */
export function retireAppliedActiveServerCredentialAuthorityIfChanged(event: HomeCredentialMutationEvent): boolean {
    if (!areServerProfileIdentifiersEquivalent(event.serverId, getAppliedActiveServerSnapshot().serverId)) return false;
    const credentials = event.kind === 'credentials_set' ? event.credentials : null;
    const scopeKey = credentials === undefined ? undefined : readCredentialScopeKey(credentials);
    if (scopeKey !== undefined && scopeKey === appliedCredentialScopeKey) return false;
    // During cold restore there may be no applied scope yet. The storage write still
    // names its predecessor, so same-sign-in renewal cannot abort the live apply.
    if (scopeKey && event.previousCredentials && scopeKey === readCredentialScopeKey(event.previousCredentials)) return false;
    publishAppliedActiveServerRuntimeAvailability(false);
    abortServerFetches();
    return true;
}

registerAppliedActiveServerCredentialAuthorityRetirer(retireAppliedActiveServerCredentialAuthorityIfChanged);

/**
 * Whether the focused runtime is applied and available for this credential scope on this Home.
 * Applying it includes Sync's Account currentness read. Credential retirement withdraws admission
 * when the sign-in or its encryption material changes.
 */
export function isAppliedActiveServerCredentialAdmitted(serverId: string, credentials: AuthCredentials): boolean {
    return isAppliedActiveServerRuntimeAvailable()
        && areServerProfileIdentifiersEquivalent(serverId, getAppliedActiveServerId())
        && appliedCredentialScopeKey !== null
        && appliedCredentialScopeKey === readCredentialScopeKey(credentials);
}

/** A scoped capture may use a renewed bearer with the same admitted application credentials. */
export function isCapturedActiveServerCredentialAdmitted(
    serverId: string,
    captured: AuthCredentials | undefined,
    engineCredentials: AuthCredentials,
): captured is AuthCredentials {
    return captured !== undefined
        && isAppliedActiveServerCredentialAdmitted(serverId, captured)
        && readCredentialScopeKey(captured) === readCredentialScopeKey(engineCredentials);
}

function startActiveIrohRecoveryLifecycle(runtime: IrohHomeTunnelRuntime): void {
    if (recoveryRuntime === runtime && recoveryUnsubscribe) return;
    recoveryUnsubscribe?.();
    recoveryRuntime = runtime;
    recoveryUnsubscribe = runtime.subscribeRecoveryRequired((event) => {
        if (!event.activePublication) return;
        const snapshot = getActiveServerSnapshot();
        const profile = getServerProfileById(snapshot.serverId);
        if (profile?.serverIdentityId?.trim() !== event.homeServerIdentityId) return;
        fireAndForget((async () => {
            if (event.reason === 'degraded') {
                const credentials = await resolveCredentialsForActiveServer(snapshot);
                if (!credentials || !capturePublicationTargetForSnapshot(snapshot)) return;
                if (!await refreshDegradedHomeDescriptor(profile, credentials)) return;
                if (getActiveServerSnapshot().serverId !== snapshot.serverId) return;
                await runtime.releaseLeasesForStaleTargets();
            }
            await retryActiveServerConnection();
        })(), {
            tag: 'connectionManager.retryActiveServerConnection.nativeIrohRecovery',
        });
    });
}
export async function resolveCredentialsForActiveServer(
    snapshot: Readonly<ReturnType<typeof getActiveServerSnapshot>>,
): Promise<AuthCredentials | null> {
    if (!snapshot.serverUrl || !snapshot.serverId) {
        return await TokenStorage.getCredentials();
    }
    const stored = await TokenStorage.getCredentialsForServerUrl(snapshot.serverUrl, {
        serverId: snapshot.serverId,
    });
    if (!stored || (!('secret' in stored) && !stored.refreshCredential)) return stored;
    const profile = getServerProfileById(snapshot.serverId);
    const descriptor = profile ? resolveHomeCarrierDescriptor(profile) : null;
    try {
        const { refreshStoredCredentialsForServer, tokenExpiresSoon } = await import('@/auth/storage/refreshStoredCredentials');
        if (!tokenExpiresSoon(stored.token)) return stored;
        const renew = (routing?: { homeCarrier?: HomeCarrier; runtimeOrigin?: string }) =>
            refreshStoredCredentialsForServer({
                serverUrl: snapshot.serverUrl, serverId: snapshot.serverId, credentials: stored,
                ...routing,
            });
        if (!descriptor) return await renew() ?? stored;
        const provisional = await acquireEligibleHomeCarrier({
            descriptor, verification: { kind: 'enrollment' }, acquireNative: acquireNativeHomeTunnel,
        });
        try {
            if (provisional.kind === 'browser_iroh') {
                return await renew({ homeCarrier: provisional.carrier }) ?? stored;
            }
            if (provisional.kind === 'native_iroh' || provisional.kind === 'https') {
                return await renew({ runtimeOrigin: provisional.kind === 'native_iroh'
                    ? provisional.lease.runtimeOrigin : provisional.runtimeOrigin }) ?? stored;
            }
            throw new ServerScopedTransportUnavailableError();
        } finally {
            if (provisional.kind === 'browser_iroh' || provisional.kind === 'native_iroh') {
                await provisional.release().catch(() => undefined);
            }
        }
    } catch {
        // A temporary failure leaves the held credential available to Retry.
        return stored;
    }
}

function bootstrapAppliedCredentials(credentials: AuthCredentials | null, target: SyncServerTarget): void {
    if (!credentials || 'secret' in credentials || credentials.refreshCredential) return;
    // Bootstrap upgrades a usable bearer. It starts only after the Home was applied
    // and uses the carrier already admitted for that Home.
    fireAndForget(import('@/auth/storage/refreshStoredCredentials').then(({ refreshStoredCredentialsForServer }) =>
        refreshStoredCredentialsForServer({
            serverUrl: target.serverUrl,
            serverId: target.serverId,
            credentials,
            bootstrap: true,
            ...(target.runtimeOrigin ? { runtimeOrigin: target.runtimeOrigin } : {}),
            ...(target.homeCarrier ? { homeCarrier: target.homeCarrier } : {}),
        })), { tag: 'connectionManager.bootstrapAppliedCredentials', logError: false });
}

async function acquireNativeHomeTunnel(input: IrohHomeTunnelAcquireInput): Promise<IrohHomeRuntimeOriginLease> {
    startNativeLoopbackTunnelRuntimeAppStateLifecycle();
    const irohRuntime = getIrohHomeTunnelRuntime();
    startActiveIrohRecoveryLifecycle(irohRuntime);
    return await irohRuntime.ensureHomeTunnel(input);
}

function isActiveSwitchTargetCurrent(
    snapshot: Readonly<ReturnType<typeof getActiveServerSnapshot>>,
    targetGeneration: number,
): boolean {
    const currentSnapshot = getActiveServerSnapshot();
    return currentSnapshot.generation === snapshot.generation
        && currentSnapshot.serverId === snapshot.serverId
        && currentSnapshot.serverUrl === snapshot.serverUrl
        && Math.max(requestedGeneration, currentSnapshot.generation) <= targetGeneration;
}

function capturePublicationTargetForSnapshot(
    snapshot: Readonly<ReturnType<typeof getActiveServerSnapshot>>,
): ReturnType<typeof captureActiveServerRuntimeTarget> | null {
    const current = getActiveServerSnapshot();
    if (
        current.serverId !== snapshot.serverId
        || current.serverUrl !== snapshot.serverUrl
        || current.generation !== snapshot.generation
    ) return null;
    return captureActiveServerRuntimeTarget();
}

function capturePreparedSyncTarget(
    snapshot: Readonly<ReturnType<typeof getActiveServerSnapshot>>,
): SyncServerTarget | null {
    const current = getActiveServerSnapshot();
    if (
        current.serverId !== snapshot.serverId
        || current.serverUrl !== snapshot.serverUrl
        || current.generation !== snapshot.generation
    ) return null;
    return {
        serverId: current.serverId,
        serverUrl: current.serverUrl,
        generation: current.generation,
        ...(current.runtimeOrigin ? { runtimeOrigin: current.runtimeOrigin } : {}),
        ...(current.carrier ? { carrier: current.carrier } : {}),
        homeCarrier: getActiveServerHomeCarrier(),
    };
}

function isPublicationTargetCurrent(
    target: ReturnType<typeof captureActiveServerRuntimeTarget>,
): boolean {
    const current = captureActiveServerRuntimeTarget();
    return current.serverId === target.serverId && current.generation === target.generation;
}

/**
 * Focused-Home browser Iroh carriers this switch owner holds, keyed by lease.
 * A browser has no loopback listener to lease, so these handles — not a runtime
 * origin — are what the switch owns and must release when the Home, credential,
 * or generation changes.
 *
 * It is a keyed collection rather than one slot for the same reason the native
 * runtime keeps `publicationsByLeaseId`: a lease whose release failed stays
 * owned here so a later switch, retry, or logout retries exactly that lease,
 * and acquiring the next carrier can never overwrite that custody. Secondary
 * Homes are owned by the concurrent-server cache and are never released here.
 */
type AcquiredBrowserHomeCarrier = Extract<AcquiredHomeCarrier, { kind: 'browser_iroh' }>['carrier'];

const activeBrowserHomeCarriers = new Map<string, Readonly<{
    carrier: AcquiredBrowserHomeCarrier;
    release: () => Promise<void>;
    target: ReturnType<typeof captureActiveServerRuntimeTarget>;
}>>();

/**
 * Unpublishes and releases every retained focused-Home carrier. It runs before
 * any acquisition, so a superseded lease is always released exactly once per
 * attempt. Unpublishing first means a failed release still leaves no transport
 * published for this Home.
 */
async function releaseActiveBrowserHomeCarriers(): Promise<void> {
    for (const [leaseId, published] of [...activeBrowserHomeCarriers]) {
        releaseActiveServerRuntimeOrigin({ target: published.target, leaseId });
        try {
            await published.release();
            if (activeBrowserHomeCarriers.get(leaseId) === published) {
                activeBrowserHomeCarriers.delete(leaseId);
            }
        } catch {
            // Retain custody so the next switch, retry, or logout releases this
            // exact lease again. A failed release must not block the switch.
        }
    }
}

/**
 * Acquires and publishes the focused Home's Iroh carrier before
 * `syncSwitchServer`, so the existing `serverFetch` and Socket.IO readers
 * resolve the same transport for this same active generation. A browser uses
 * the relay-only semantic carrier (it cannot bind the native loopback listener);
 * every other host keeps the native lease and its verified runtime origin. A
 * Home without an adopted Iroh endpoint (or without an endpoint-scoped
 * credential) keeps the established canonical HTTPS/SSH behavior unchanged, and
 * any carrier from a prior Home/generation is released during the switch.
 */
async function ensureIrohHomeTunnelForActiveSwitch(
    snapshot: Readonly<ReturnType<typeof getActiveServerSnapshot>>,
    credentials: AuthCredentials | null,
    publicationTarget: ReturnType<typeof captureActiveServerRuntimeTarget>,
    onCarrierVerdict?: (selection: AcquiredHomeCarrier) => void,
    onReadyLease?: (lease: ServerReachabilityLease) => void,
    verifiedHttpsOrigin?: string,
): Promise<void> {
    const token = credentials?.token?.trim() ?? '';
    const profile = getServerProfileById(snapshot.serverId);
    const descriptor = profile ? resolveHomeCarrierDescriptor(profile) : null;
    // A prior focused-Home carrier never survives a switch or a credential loss:
    // the publication below is the only thing that may reinstate one.
    await releaseActiveBrowserHomeCarriers();
    if (!isPublicationTargetCurrent(publicationTarget)) {
        throw new ServerScopedTransportUnavailableError();
    }
    if (!token || !credentials || !profile || !descriptor) {
        if (!token) await getIrohHomeTunnelRuntime().releaseActiveHomeTunnels();
        await getIrohHomeTunnelRuntime().releaseLeasesForStaleTargets();
        return;
    }

    if (readHomeApplicationCarrierEligibility() === 'standard_only') {
        await getIrohHomeTunnelRuntime().releaseActiveHomeTunnels();
    }

    const httpsLeaseId = `https-fallback:${publicationTarget.serverId}:${publicationTarget.generation}`;
    const acquired = verifiedHttpsOrigin
        ? { kind: 'https' as const, runtimeOrigin: verifiedHttpsOrigin }
        : await acquireEligibleHomeCarrier({
            descriptor,
            verification: { kind: 'authenticated', token },
            credentials,
            ...(onReadyLease ? { onReadyLease } : {}),
            // The focused lifecycle retains publication and recovery duties.
            acquireNative: acquireNativeHomeTunnel,
        });
    onCarrierVerdict?.(acquired);
    if (acquired.kind === 'fail_closed' || acquired.kind === 'unavailable') {
        if (acquired.kind === 'unavailable') throw new ServerScopedTransportUnavailableError();
        // A refused proof ends the address's earlier admission; an outage does not.
        releaseActiveServerRuntimeOrigin({ target: publicationTarget, leaseId: httpsLeaseId });
        if (acquired.fallbackAllowed) throw new ServerScopedTransportUnavailableError();
        throw acquired.error;
    }
    if (acquired.kind === 'native_iroh') return;
    if (acquired.kind === 'https') {
        if (!publishActiveServerRuntimeOrigin({
            target: publicationTarget,
            leaseId: httpsLeaseId,
            runtimeOrigin: acquired.runtimeOrigin,
            carrier: 'https',
        })) {
            throw new ServerScopedTransportUnavailableError();
        }
        return;
    }

    const carrier = acquired.carrier;
    activeBrowserHomeCarriers.set(carrier.leaseId, {
        carrier,
        release: acquired.release,
        target: publicationTarget,
    });
    if (!publishActiveServerRuntimeOrigin({
        target: publicationTarget,
        leaseId: carrier.leaseId,
        homeCarrier: carrier,
        carrier: 'iroh',
    })) {
        // Focus moved while the carrier was being acquired. The caller keeps
        // exact release custody and fails closed before Sync sees the target.
        await releaseActiveBrowserHomeCarriers();
        throw new ServerScopedTransportUnavailableError();
    }
}

/**
 * Single-shot recovery owner for the focused Home. Native terminal events,
 * foreground reprobes, and the visible Retry action all reacquire the verified
 * runtime origin here before asking the existing Sync lifecycle to reconnect.
 */
export async function retryActiveServerConnection(): Promise<void> {
    if (activeRecovery && capturePublicationTargetForSnapshot(activeRecovery.snapshot)) {
        // Asking again ends the read the earlier Retry still waits on; its attempt starts over.
        switchAdmission?.supersede();
        return await activeRecovery.promise;
    }
    const snapshot = getActiveServerSnapshot();
    const promise = (async () => {
        // A silent read, a long reachability backoff or a probe the Home never
        // answered must not hold this Retry. Replace them first: carrier
        // preparation below waits on this Home's readiness verdict.
        coldRestore?.discovery.abort();
        abortServerFetches();
        fireAndForget(invalidateAllServerReachabilitySupervisors(), {
            tag: 'connectionManager.retryActiveServerConnection.reachability',
        });
        if (
            !isAppliedActiveServerRuntimeAvailable()
            ||
            getAppliedActiveServerId() !== snapshot.serverId
            || getAppliedActiveServerSnapshot().generation !== snapshot.generation
        ) {
            // A failed staged switch has no applied socket for this target to
            // retry. Re-enter the serialized switch owner so credentials,
            // carrier and Sync are prepared as one exact target transaction.
            await switchConnectionToActiveServer();
            return;
        }
        const credentials = await resolveCredentialsForActiveServer(snapshot);
        const publicationTarget = capturePublicationTargetForSnapshot(snapshot);
        if (!publicationTarget) return;
        await ensureIrohHomeTunnelForActiveSwitch(snapshot, credentials, publicationTarget);
        if (!isPublicationTargetCurrent(publicationTarget)) return;
        sync.retryNow();
    })();
    const recovery = { snapshot, promise };
    activeRecovery = recovery;
    try {
        await promise;
    } finally {
        if (activeRecovery === recovery) activeRecovery = null;
    }
}

async function applyPendingServerSwitches(): Promise<AuthCredentials | null> {
    await awaitColdRestore();
    while (true) {
        const snapshot = getActiveServerSnapshot();
        const targetGeneration = Math.max(requestedGeneration, snapshot.generation);

        const credentials = await resolveCredentialsForActiveServer(snapshot);
        if (!isActiveSwitchTargetCurrent(snapshot, targetGeneration)) continue;
        const canReuseAppliedRuntime = (
            targetGeneration <= lastAppliedGeneration
            && isAppliedActiveServerRuntimeAvailable()
            && getAppliedActiveServerSnapshot().serverId === snapshot.serverId
            && getAppliedActiveServerSnapshot().serverUrl === snapshot.serverUrl
            && getAppliedActiveServerSnapshot().generation === targetGeneration
            && appliedCredentialScopeKey === readCredentialScopeKey(credentials)
        );
        if (canReuseAppliedRuntime) {
            return credentials;
        }

        requestedGeneration = targetGeneration;
        abortServerFetches();
        const publicationTarget = capturePublicationTargetForSnapshot(snapshot);
        if (!publicationTarget) continue;
        const admission = credentials && hasPendingHomeAdmission() && !isAppliedActiveServerRuntimeAvailable()
            ? observeRestoreAdmission(snapshot, credentials) : null;
        switchAdmission = admission;
        let syncTarget: NonNullable<ReturnType<typeof capturePreparedSyncTarget>>;
        let handoffLease: ServerReachabilityLease | null = null;
        const captureHandoffLease = (lease: ServerReachabilityLease) => {
            const previous = handoffLease;
            handoffLease = lease;
            if (previous) void previous.release().catch(() => {});
        };
        try {
            await ensureIrohHomeTunnelForActiveSwitch(snapshot, credentials, publicationTarget, admission?.onCarrier, captureHandoffLease);
            if (!isActiveSwitchTargetCurrent(snapshot, targetGeneration) || admission?.retired()) continue;
            const prepared = capturePreparedSyncTarget(snapshot);
            if (!prepared) continue;
            syncTarget = prepared;
            // The applied snapshot still names the last successful Home, but it cannot
            // serve as the transport once this switch has started resetting Sync.
            publishApplyingActiveServerId(snapshot.serverId, targetGeneration);
            await syncSwitchServer(credentials, { ...syncTarget, onHomeAdmission: admission?.read });
        } catch (error) {
            // A person's Retry replaced this attempt and its held read.
            if (admission?.superseded()) continue;
            // A newer staged target superseded this bootstrap while Sync was
            // awaiting its own target-bound setup. Keep the singleton fenced
            // and continue the serialized owner with that newer target.
            if (!isActiveSwitchTargetCurrent(snapshot, targetGeneration)) continue;
            // A same-Home sign-out or credential replacement also supersedes
            // the captured bootstrap without changing the Home generation.
            const currentCredentials = await resolveCredentialsForActiveServer(snapshot);
            if (readCredentialScopeKey(currentCredentials) !== readCredentialScopeKey(credentials)) continue;
            admission?.fail(error);
            throw error;
        } finally {
            const lease = handoffLease;
            handoffLease = null;
            if (lease) await lease.release().catch(() => {});
            admission?.dispose();
            if (switchAdmission === admission) switchAdmission = null;
        }
        lastAppliedGeneration = targetGeneration;
        appliedCredentialScopeKey = readCredentialScopeKey(credentials);
        publishAppliedActiveServerSnapshot(syncTarget);
        // The running Account replaces the saved view a failed cold restore left on screen.
        retireLocalAccountPresentation(snapshot);
        if (credentials) clearHomeAdmission();
        stopFailedApplyRecovery?.();
        bootstrapAppliedCredentials(credentials, syncTarget);
    }
}

export async function switchConnectionToActiveServer(): Promise<AuthCredentials | null> {
    const snapshot = getActiveServerSnapshot();
    requestedGeneration = Math.max(requestedGeneration, snapshot.generation);
    if (!activeSwitchPromise) {
        activeSwitchPromise = applyPendingServerSwitches();
    }

    try {
        return await activeSwitchPromise;
    } catch (error) {
        const failed = getActiveServerSnapshot();
        const credentials = await resolveCredentialsForActiveServer(failed).catch(() => null);
        recoverFailedApplyWhenHomeAnswers(failed, credentials, readHomeAdmission(failed)?.verdict);
        throw error;
    } finally {
        activeSwitchPromise = null;
    }
}

/**
 * Disconnects the focused server without consulting persisted credentials.
 * First-key recovery deliberately keeps rejected credentials as recovery
 * custody, so the ordinary switch operation must not be used for retirement.
 */
export async function disconnectActiveServerConnection(): Promise<void> {
    await awaitColdRestore();
    if (activeSwitchPromise) {
        await activeSwitchPromise.catch(() => null);
    }
    stopFailedApplyRecovery?.();
    const snapshot = getActiveServerSnapshot();
    const publicationTarget = capturePublicationTargetForSnapshot(snapshot);
    if (!publicationTarget) return;
    retireLocalAccountPresentation(snapshot);
    requestedGeneration = Math.max(requestedGeneration, snapshot.generation);
    publishAppliedActiveServerRuntimeAvailability(false);
    abortServerFetches();
    await ensureIrohHomeTunnelForActiveSwitch(snapshot, null, publicationTarget);
    await syncSwitchServer(null);
    lastAppliedGeneration = Math.max(lastAppliedGeneration, snapshot.generation);
    appliedCredentialScopeKey = null;
    publishAppliedActiveServerSnapshot(snapshot, false);
}

/**
 * Retire the focused connection only while it still belongs to the Home that
 * emitted an asynchronous credential-invalidity fact. The invalidation bus is
 * intentionally asynchronous, so consulting whichever Home is focused after
 * waiting would let an old Home disconnect its successor.
 */
export async function disconnectActiveServerConnectionIfCurrent(target: Readonly<{
    serverId: string;
    serverUrl: string;
    generation?: number;
}>): Promise<boolean> {
    if (activeSwitchPromise) {
        await activeSwitchPromise.catch(() => null);
    }
    const snapshot = getActiveServerSnapshot();
    if (
        snapshot.serverId !== target.serverId
        || createServerUrlComparableKey(snapshot.serverUrl) !== createServerUrlComparableKey(target.serverUrl)
        || (target.generation !== undefined && snapshot.generation !== target.generation)
    ) {
        return false;
    }
    await disconnectActiveServerConnection();
    return true;
}

/** Project only the result of work this restore already owns. */
function observeRestoreAdmission(
    target: ReturnType<typeof getActiveServerSnapshot>,
    credentials: AuthCredentials,
) {
    let retired = false;
    let superseded = false;
    const controller = new AbortController();
    const scopeKey = readCredentialScopeKey(credentials);
    const accountId = homeAccountCredentialScope(target.serverId, credentials.token)?.accountId;
    const isCurrent = () => capturePublicationTargetForSnapshot(target) !== null;
    const attemptIsCurrent = () => !retired && isCurrent();
    const publish = (verdict: HomeAdmissionVerdict) => {
        if (!attemptIsCurrent()) return;
        const previous = readHomeAdmission(target)?.verdict;
        // Sustaining the same restore or selecting a carrier is progress only;
        // the next answer, not an in-flight notification, replaces a known outage.
        if ((verdict.kind === 'connecting' || verdict.kind === 'selected')
            && isRetryOfKnownFailure({ phase: 'connecting', attempt: 1 },
                previous !== undefined && 'retryable' in previous && previous.retryable)) return;
        publishHomeAdmission(target, verdict, accountId);
    };
    publish({ kind: 'connecting' });
    const dispose = subscribeHomeCredentialMutations(event => {
        if (!areServerProfileIdentifiersEquivalent(event.serverId, target.serverId)
            || event.credentials && readCredentialScopeKey(event.credentials) === scopeKey) return;
        retired = true;
        controller.abort();
        if (isCurrent() && readHomeAdmission(target)?.verdict.kind !== 'auth_failed') {
            publishHomeAdmission(target, { kind: 'auth_failed', code: 'credential_scope_retired', retryable: false }, accountId);
        }
    });
    return { dispose, signal: controller.signal, retired: () => retired, superseded: () => superseded,
        supersede: () => {
            superseded = true;
            retired = true;
            controller.abort();
        },
        read: { isCurrent: attemptIsCurrent, publish, signal: controller.signal },
        /** An attempt that ended without a refusal or outage of its own still ends in an error with Retry. */
        fail: (error: unknown) => {
            const verdict = readHomeAdmission(target)?.verdict;
            if (!verdict || !('retryable' in verdict)) publish(readHomeOpenFailure(error));
        },
        onCarrier: (selection: AcquiredHomeCarrier) => publish(homeAdmissionCarrierVerdict(selection)),
    };
}

/**
 * Cold-restore entrypoint. The local phase runs synchronously, before this returns:
 * this Account/Home's warm cache reaches the store before the carrier is asked for,
 * so an unreachable Home still paints its last-known list. The returned promise is
 * the transport phase: the verified carrier is prepared before Sync reads its origin.
 */
export function restoreConnectionToActiveServer(credentials: AuthCredentials): Promise<void> {
    const snapshot = getActiveServerSnapshot();
    const carrierEligibility = readHomeApplicationCarrierEligibility();
    const pending = coldRestore;
    if (pending
        && !pending.admission.retired()
        && pending.snapshot.serverId === snapshot.serverId
        && pending.snapshot.serverUrl === snapshot.serverUrl
        && pending.snapshot.generation === snapshot.generation
        && pending.carrierEligibility === carrierEligibility
        && areCredentialsEqual(pending.credentials, credentials)) {
        return pending.promise;
    }
    syncHydrateLocalState(credentials, {
        serverId: snapshot.serverId,
        serverUrl: snapshot.serverUrl,
        generation: snapshot.generation,
    });
    stopFailedApplyRecovery?.();
    const publicationTarget = capturePublicationTargetForSnapshot(snapshot);
    if (!publicationTarget) return Promise.reject(new ServerScopedTransportUnavailableError());
    abortServerFetches();
    pending?.discovery.abort();
    const admission = observeRestoreAdmission(snapshot, credentials);
    const discovery = new AbortController();
    const transport = restoreTransportToActiveServer(credentials, snapshot, publicationTarget, admission, discovery);
    const attempt = { snapshot, credentials, carrierEligibility, admission, discovery, promise: transport };
    const clearColdRestore = (): boolean => {
        if (coldRestore !== attempt) return false;
        coldRestore = null;
        notifyColdRestoreListeners();
        return true;
    };
    coldRestore = attempt;
    notifyColdRestoreListeners();
    void transport.then(clearColdRestore, () => {
        if (!clearColdRestore()) return;
        const recoveryTarget = capturePreparedSyncTarget(attempt.snapshot);
        if (recoveryTarget) recoverFailedApplyWhenHomeAnswers(recoveryTarget, credentials);
    });
    return transport;
}

async function restoreTransportToActiveServer(
    credentials: AuthCredentials,
    snapshot: ReturnType<typeof getActiveServerSnapshot>,
    publicationTarget: ReturnType<typeof captureActiveServerRuntimeTarget>,
    admission: ReturnType<typeof observeRestoreAdmission>,
    discovery: AbortController,
): Promise<void> {
    let syncTarget: NonNullable<ReturnType<typeof capturePreparedSyncTarget>>;
    let handoffLease: ServerReachabilityLease | null = null;
    const captureHandoffLease = (lease: ServerReachabilityLease) => {
        const previous = handoffLease;
        handoffLease = lease;
        if (previous) void previous.release().catch(() => {});
    };
    try {
        await ensureIrohHomeTunnelForActiveSwitch(snapshot, credentials, publicationTarget, admission.onCarrier, captureHandoffLease);
        const initialTarget = capturePreparedSyncTarget(snapshot);
        if (!initialTarget || admission.retired()) throw new ServerScopedTransportUnavailableError();
        const profile = getServerProfileById(snapshot.serverId);
        const descriptor = profile?.homeConnectionDescriptor;
        const expectedIdentity = descriptor?.homeServerIdentityId ?? profile?.serverIdentityId;
        // A saved Home can have a verified identity and an HTTPS address before it has
        // ever observed the exact descriptor. That first observation can also retire Sync's target.
        const firstHttpsDiscovery = Boolean(expectedIdentity) && !descriptor && initialTarget.carrier === undefined
            && new URL(initialTarget.runtimeOrigin ?? initialTarget.serverUrl).protocol === 'https:';
        if (expectedIdentity && (initialTarget.carrier === 'https' || firstHttpsDiscovery) && !discovery.signal.aborted) {
            // Complete exact descriptor discovery before reading Account data on a generation it can retire.
            const retire = () => discovery.abort();
            const nextDescriptorGeneration = (current: ReturnType<typeof getActiveServerSnapshot>) =>
                current.serverId === snapshot.serverId && current.serverUrl === snapshot.serverUrl
                && current.generation === snapshot.generation + 1
                && (getServerProfileById(current.serverId)?.homeConnectionDescriptor?.revision ?? 0) > (descriptor?.revision ?? 0);
            const unsubscribe = subscribeActiveServer(current => {
                if (current.generation !== snapshot.generation && !nextDescriptorGeneration(current)) retire();
            });
            const admissionSignal = admission.signal;
            admissionSignal.addEventListener('abort', retire, { once: true });
            const features = await refreshAuthenticatedServerFeaturesSnapshot({
                credentials, serverId: snapshot.serverId, signal: discovery.signal,
                timeoutMs: SERVER_PEER_LIVENESS_WINDOW_MS,
                scopedTransport: {
                    canonicalServerUrl: initialTarget.serverUrl,
                    runtimeOrigin: initialTarget.runtimeOrigin ?? initialTarget.serverUrl,
                    carrier: initialTarget.carrier ?? 'https',
                    ...(initialTarget.homeCarrier ? { homeCarrier: initialTarget.homeCarrier } : {}),
                    release: async () => {},
                },
            }).finally(() => {
                unsubscribe();
                admissionSignal.removeEventListener('abort', retire);
            });
            const current = getActiveServerSnapshot();
            if (current.generation !== snapshot.generation) {
                const observed = features.status === 'ready' ? features.features.homeConnectionDescriptor : undefined;
                const selected = getServerProfileById(current.serverId)?.homeConnectionDescriptor;
                if (admission.retired() || !nextDescriptorGeneration(current) || !observed
                    || observed.homeServerIdentityId !== expectedIdentity
                    || (observed !== selected && !sameStrictJsonValue(observed, selected, { omitUndefinedObjectMembers: true }))
                    || coldRestore?.admission !== admission
                    || coldRestore.carrierEligibility !== readHomeApplicationCarrierEligibility()) {
                    throw new ServerScopedTransportUnavailableError();
                }
                publicationTarget = captureActiveServerRuntimeTarget();
                admission.dispose();
                snapshot = current;
                admission = observeRestoreAdmission(snapshot, credentials);
                coldRestore.snapshot = snapshot;
                coldRestore.admission = admission;
                // A revision-only update can keep this attempt's already admitted
                // HTTPS origin. Carrier leases and changed routing require fresh admission.
                const sameDescriptor = descriptor && sameStrictJsonValue({ ...descriptor, revision: observed.revision }, selected, { omitUndefinedObjectMembers: true });
                const verifiedHttpsOrigin = sameDescriptor ? initialTarget.runtimeOrigin : undefined;
                await ensureIrohHomeTunnelForActiveSwitch(snapshot, credentials, publicationTarget,
                    admission.onCarrier, captureHandoffLease, verifiedHttpsOrigin);
            }
        }
        const prepared = capturePreparedSyncTarget(snapshot);
        if (!prepared || admission.retired() || discovery.signal.aborted || coldRestore?.admission !== admission) {
            throw new ServerScopedTransportUnavailableError();
        }
        syncTarget = prepared;
        publishApplyingActiveServerId(prepared.serverId, prepared.generation);
        await syncRestore(credentials, { ...prepared, onHomeAdmission: admission.read });
    } catch (error) {
        // An aborted discovery was replaced by a newer attempt, which reports for itself.
        if (!discovery.signal.aborted) admission.fail(error);
        throw error;
    } finally {
        const lease = handoffLease;
        handoffLease = null;
        if (lease) await lease.release().catch(() => {});
        admission.dispose();
    }
    if (!capturePreparedSyncTarget(snapshot) || admission.retired() || coldRestore?.admission !== admission) {
        throw new ServerScopedTransportUnavailableError();
    }
    lastAppliedGeneration = Math.max(lastAppliedGeneration, snapshot.generation);
    appliedCredentialScopeKey = readCredentialScopeKey(credentials);
    publishAppliedActiveServerSnapshot(syncTarget);
    retireLocalAccountPresentation(snapshot);
    clearHomeAdmission();
    stopFailedApplyRecovery?.();
    bootstrapAppliedCredentials(credentials, syncTarget);
}
