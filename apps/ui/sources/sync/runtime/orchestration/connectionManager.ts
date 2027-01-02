import { resolveHomeCarrierPreferredTransport } from '@happier-dev/cli-common/homeEnrollment';
import { log } from '@/log';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { retireLocalAccountPresentation } from '@/sync/domains/scope/activeServerAccountScope';
import { TokenStorage, areCredentialsEqual, holdsAccountE2eeMaterial, homeAccountCredentialScope, isSignInHeldForNewKey, type AuthCredentials, type HomeCredentialMutationEvent } from '@/auth/storage/tokenStorage';
import { resolveAuthCredentialsScopeKey } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import { isPasswordHomeAccountToken } from '@/auth/context/credentialAuthority';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { areServerProfileIdentifiersEquivalent, captureAcceptedHomeDescriptorSuccessor, getServerProfileById, resolveHomeCarrierDescriptor } from '@/sync/domains/server/serverProfiles';
import {
    captureActiveServerRuntimeTarget,
    getActiveServerHomeCarrier,
    getActiveServerCertificateEndpoint,
    subscribeActiveServer,
    publishActiveServerRuntimeOrigin,
    releaseActiveServerRuntimeOrigin,
} from '@/sync/domains/server/serverRuntime';
import { ServerScopedTransportUnavailableError } from './serverScopedRpc/resolveServerScopedTransport';
import {
    admitHomeCredential,
    captureHomeCredentialReadSuccessor,
    publishRecoveredHomeCredential,
    readHomeAccountDepartures,
    readHomeCredentialObservation,
    readObservedHomeCredential,
    registerAppliedActiveServerCredentialAuthorityRetirer,
    retainsObservedHomeCredential,
    subscribeHomeCredentialChange,
    type HomeCredentialChange,
} from './homeAccountChange';
import { retireRefusedHomeRequests, subscribeFocusedConnection, sync, syncHydrateLocalState, syncRestore, syncSwitchServer, type SyncServerTarget } from '@/sync/sync';
import { abortServerFetches } from '@/sync/http/client';
import { Modal } from '@/modal/ModalManager';
import { flushMountedWindowDrafts, prepareMountedWindowPresentationTransfer } from '@/utils/navigation/runGuardedNavigation';
import { subscribeKeylessEncryptedAccount } from '@/sync/api/account/apiAccountEncryptionMode';
import { AccountRecoverySignInRequiredError } from '@/sync/encryption/accountEncryptionMaterialUnavailable';
import { matchesAccountEncryptionObservationCredentials, type AccountEncryptionObservationBinding } from '@/sync/http/accountEncryptionObservationBinding';
import { refreshAuthenticatedServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { SERVER_PEER_LIVENESS_WINDOW_MS } from '@/sync/runtime/connectivity/serverReachabilityTuning';
import { isRetryOfKnownFailure, type ManagedConnectionState } from '@happier-dev/connection-supervisor';
import { clearHomeAdmission, hasPendingHomeAdmission, publishHomeAdmission, readHomeAdmission, readHomeOpenFailure, homeAdmissionCarrierVerdict, type HomeAdmissionVerdict } from '@/sync/runtime/connectivity/homeAdmissionReadiness';
import {
    invalidateAllServerReachabilitySupervisors,
    peekServerReachabilityState,
    recoverServerReachabilityCarrier,
    startServerReachabilitySupervisor,
    deferServerReachabilityAfterFailedOpen,
    stopServerReachabilitySupervisor,
    subscribeServerReachabilityState,
    withdrawServerReachabilityTransport,
    type ServerReachabilityLease,
} from '@/sync/runtime/connectivity/serverReachabilitySupervisorPool';
import { getIrohHomeTunnelRuntime } from '@/sync/runtime/nativeIrohTunnels/runtime';
import {
    acquireEligibleHomeCarrier,
    isTransientHomeCarrierError,
    isTransientHomeCarrierFailure,
    readHomeApplicationCarrierEligibility,
    type AcquiredHomeCarrier,
} from '@/sync/runtime/homeCarrierPolicy';
import { homeTransportFields, type HomeCarrier } from '@/sync/runtime/homeCarrier';
import { startNativeLoopbackTunnelRuntimeAppStateLifecycle } from '@/sync/runtime/nativeLoopbackTunnels/runtime';
import { isServerRuntimeTransportPublished, resolveSavedHomeRuntimeOrigin } from '@/sync/runtime/nativeLoopbackTunnels/runtimeOrigin';
import type { IrohHomeTunnelRuntime, IrohHomeTunnelAcquireInput, IrohHomeRuntimeOriginLease } from '@/sync/runtime/nativeIrohTunnels/types';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { refreshDegradedHomeDescriptor } from './refreshDegradedHomeDescriptor';
import type { LocalSettings } from '@/sync/domains/settings/localSettings';
import {
    prepareHomeClientCertificateEndpoint,
    subscribeHomeClientCertificateEndpointRecovery,
    refreshHeldDesktopHomeClientCertificate,
    type PreparedHomeCertificateEndpoint,
} from '@/sync/runtime/homeClientCertificates/runtime';
import { readHomeClientCertificateFailure } from '@/sync/runtime/homeClientCertificates/types';
import { resolveHomeConnectionAddress } from '@/sync/domains/server/homeAddressSelection';
import { createServerUrlComparableKey, resolveHomeClientCertificateOrigin } from '@/sync/domains/server/url/serverUrlCanonical';
import {
    getAppliedActiveServerId,
    getAppliedActiveServerSnapshot,
    isAppliedActiveServerRuntimeAvailable,
    publishAppliedActiveServerRuntimeAvailability,
    publishAppliedActiveServerSnapshot,
    publishApplyingActiveServerId,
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

async function awaitColdRestore(): Promise<typeof coldRestore> {
    let attempt: typeof coldRestore = null;
    while (coldRestore) {
        attempt = coldRestore;
        await attempt.promise.catch(() => undefined);
    }
    return attempt;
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
    controller: AbortController;
    adoptReplacement: (replacement: Promise<void>) => void;
}> | null = null;
let recoveryRuntime: IrohHomeTunnelRuntime | null = null;
let recoveryUnsubscribe: (() => void) | null = null;

let stopFailedApplyRecovery: (() => void) | null = null;

type FailedCarrierAdmission = Readonly<{
    target: ReturnType<typeof captureActiveServerRuntimeTarget>;
    signal: AbortSignal;
    credentialScopeKey: string | null;
}>;

function isRecoverableIrohCarrierFailure(serverId: string, selection: AcquiredHomeCarrier): boolean {
    if (!isTransientHomeCarrierFailure(selection)) return false;
    const profile = getServerProfileById(serverId);
    const descriptor = profile ? resolveHomeCarrierDescriptor(profile) : null;
    return descriptor !== null && resolveHomeCarrierPreferredTransport(descriptor) === 'iroh';
}

/** A failed apply has no socket. Reachability drives admission until this Home has its own transport. */
function recoverFailedApplyWhenHomeAnswers(
    snapshot: Readonly<ReturnType<typeof getActiveServerSnapshot>>,
    credentials: AuthCredentials | null,
    admissionVerdict = readHomeAdmission(snapshot)?.verdict,
    carrierUnavailable = false,
): void {
    if (admissionVerdict && 'retryable' in admissionVerdict && !admissionVerdict.retryable) return;
    stopFailedApplyRecovery?.();
    stopFailedApplyRecovery = null;
    const token = credentials?.token?.trim();
    const target = capturePublicationTargetForSnapshot(snapshot);
    if (!token || isAppliedActiveServerRuntimeAvailable() || !target) return;
    const transportPublished = isServerRuntimeTransportPublished(getActiveServerSnapshot());
    if (carrierUnavailable && !transportPublished) {
        const recovery = new AbortController();
        const stop = (): void => {
            if (stopFailedApplyRecovery === stop) stopFailedApplyRecovery = null;
            unsubscribeFocus();
            recovery.abort();
        };
        const unsubscribeFocus = subscribeActiveServer(() => {
            if (!isPublicationTargetCurrent(target)) stop();
        });
        stopFailedApplyRecovery = stop;
        fireAndForget((async () => {
            // A staged switch may be returning the failure that started this recovery.
            await activeSwitchPromise?.catch(() => undefined);
            if (!recovery.signal.aborted) await openActiveServerConnection({
                target, signal: recovery.signal, credentialScopeKey: readCredentialScopeKey(credentials),
            });
        })().finally(stop), { tag: 'connectionManager.failedApplyRecovery.carrier' });
        return;
    }
    // Only the already-selected transport may receive credentials on a readiness probe.
    const probeToken = transportPublished ? token : null;
    const certificateEndpoint = getActiveServerCertificateEndpoint() ?? undefined;
    let subscribed = false;
    let attempting = false;
    const stop = (): void => {
        if (stopFailedApplyRecovery === stop) stopFailedApplyRecovery = null;
        unsubscribe();
        unsubscribeFocus();
        fireAndForget(stopServerReachabilitySupervisor(snapshot.serverUrl, probeToken, certificateEndpoint), {
            tag: 'connectionManager.failedApplyRecovery.stop',
        });
    };
    const unsubscribe = subscribeServerReachabilityState(snapshot.serverUrl, (state) => {
        if (!subscribed || attempting || !capturePublicationTargetForSnapshot(snapshot)) return;
        if (state.phase !== 'online') return;
        attempting = true;
        // The network can drop again during this attempt. Opening the Home, or a person's Retry, ends this recovery.
        fireAndForget(retryActiveHomeConnection(undefined, true).catch((error: unknown) => {
            if (stopFailedApplyRecovery !== stop) throw error;
            const verdict = readHomeAdmission(snapshot)?.verdict;
            if (verdict && 'retryable' in verdict && !verdict.retryable) stop();
            else deferServerReachabilityAfterFailedOpen(snapshot.serverUrl, probeToken, certificateEndpoint);
            throw error;
        }).finally(() => { attempting = false; }), {
            tag: 'connectionManager.failedApplyRecovery.retry',
        });
    }, probeToken, certificateEndpoint);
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
        ...(certificateEndpoint ? { certificateEndpoint } : {}),
    }), { tag: 'connectionManager.failedApplyRecovery.start' });
}

function readCredentialScopeKey(credentials: AuthCredentials | null): string | null {
    return credentials ? resolveAuthCredentialsScopeKey(credentials) : null;
}

/** Retire changed applied authority before the existing Auth owner starts its async refresh. */
export function retireAppliedActiveServerCredentialAuthorityIfChanged(
    event: HomeCredentialMutationEvent,
    change?: HomeCredentialChange,
): boolean {
    // Events can arrive before anything applies. Do not initialize the lazy
    // applied snapshot with an unrestored Home while observing those events.
    const serverId = lastAppliedGeneration < 0 ? getActiveServerSnapshot().serverId : getAppliedActiveServerId();
    if (!areServerProfileIdentifiersEquivalent(event.serverId, serverId)) return false;
    const credentials = event.kind === 'credentials_set' ? event.credentials : null;
    const scopeKey = credentials === undefined ? undefined : readCredentialScopeKey(credentials);
    if (scopeKey !== undefined && scopeKey === appliedCredentialScopeKey) return false;
    // During cold restore there may be no applied scope yet. The storage write still
    // names its predecessor, so same-sign-in renewal cannot abort the live apply.
    if (scopeKey && event.previousCredentials) {
        const previousScopeKey = readCredentialScopeKey(event.previousCredentials);
        if (scopeKey === previousScopeKey) return false;
        if (change?.accountLeft === false && event.keyChallengeRenewal === true) {
            if (appliedCredentialScopeKey === previousScopeKey) appliedCredentialScopeKey = scopeKey;
            return false;
        }
    }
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

/** Withdraw the open Account once its Home settles that this sign-in cannot continue. */
async function requireSignInAgain(
    snapshot: Readonly<ReturnType<typeof getActiveServerSnapshot>>, credentials: AuthCredentials,
    verdict: HomeAdmissionVerdict, stillApplies: () => Promise<boolean>, leave: () => Promise<boolean>,
): Promise<void> {
    const applies = async () => await stillApplies() && capturePublicationTargetForSnapshot(snapshot) !== null
        && isAppliedActiveServerCredentialAdmitted(snapshot.serverId, credentials);
    if (!await applies() || !await leave() || !await applies()) return;
    const accountId = homeAccountCredentialScope(snapshot.serverId, credentials.token)?.accountId;
    publishAppliedActiveServerRuntimeAvailability(false);
    // A dialog sits above the workspace and can show this Account's content.
    Modal.hideAll();
    retireRefusedHomeRequests();
    abortServerFetches();
    publishHomeAdmission(snapshot, verdict, accountId);
}

let focusedConnection: ManagedConnectionState | null = null;
let observesFocusedConnection = false;

/** An open page learns that its sign-in was revoked from the focused connection, which has already tried a renewed bearer. */
function observeAppliedSignInRefusal(): void {
    if (!observesFocusedConnection) {
        observesFocusedConnection = true;
        subscribeFocusedConnection(state => {
            const previous = focusedConnection?.phase;
            focusedConnection = state;
            if (state.phase !== previous) checkAppliedSignInRefusal();
        });
        return;
    }
    checkAppliedSignInRefusal();
}

/**
 * Whether the Home refuses this sign-in for good: it refused the renewal as well, or offers none for a recovery key.
 * An outage is not an answer.
 */
async function isSignInRefused(snapshot: Readonly<ReturnType<typeof getActiveServerSnapshot>>, credentials: AuthCredentials): Promise<boolean> {
    const target = capturePreparedSyncTarget(snapshot);
    if (!target) return false;
    if (isSignInHeldForNewKey(credentials)) {
        // This tab waits for a key and only the tab that holds it renews. The refused bearer may be the one before that
        // renewal, or may have expired without one. Any other refusal is about the sign-in itself.
        const applied = readHomeCredentialObservation(snapshot.serverId);
        if (applied && applied.token !== credentials.token) {
            publishRecoveredHomeCredential(snapshot.serverId, applied, credentials);
            return false;
        }
        const { tokenExpiresSoon } = await import('@/auth/storage/refreshStoredCredentials');
        return !tokenExpiresSoon(credentials.token);
    }
    try {
        const { renewRefusedHomeSignIn } = await import('@/auth/storage/refreshStoredCredentials');
        const result = await renewRefusedHomeSignIn({
            serverId: target.serverId,
            serverUrl: target.serverUrl,
            ...homeTransportFields(target),
            token: credentials.token,
        });
        return result.kind === 'refused';
    } catch {
        return false;
    }
}

function requireSignInAgainAfterRefusal(
    snapshot: Readonly<ReturnType<typeof getActiveServerSnapshot>>,
    refused: AuthCredentials,
    stillApplies: () => boolean,
): Promise<void> {
    return requireSignInAgain(snapshot, refused, { kind: 'auth_failed', status: 401, code: 'unauthorized', retryable: false },
        async () => stillApplies() && readHomeCredentialObservation(snapshot.serverId)?.token === refused.token,
        // A revoked device stops showing its Account at once. An unsaved editor can't hold the page open.
        async () => { await flushMountedWindowDrafts(); return true; });
}

/** A Home request can settle renewal while the focused connection is already in auth_failed. */
export async function publishConfirmedHomeSignInRefusal(serverId: string, token: string): Promise<void> {
    const snapshot = getActiveServerSnapshot();
    if (!areServerProfileIdentifiersEquivalent(snapshot.serverId, serverId)) return;
    const refused = readHomeCredentialObservation(snapshot.serverId);
    if (refused?.token !== token) return;
    await requireSignInAgainAfterRefusal(snapshot, refused, () => true);
}

function checkAppliedSignInRefusal(): void {
    if (focusedConnection?.phase !== 'auth_failed' || !isAppliedActiveServerRuntimeAvailable()) return;
    const snapshot = getActiveServerSnapshot();
    fireAndForget((async () => {
        const refused = await TokenStorage.getCredentialsForServerUrl(snapshot.serverUrl, { serverId: snapshot.serverId });
        if (!refused || !await isSignInRefused(snapshot, refused)) return;
        await requireSignInAgainAfterRefusal(snapshot, refused, () => focusedConnection?.phase === 'auth_failed');
    })(), { tag: 'connectionManager.appliedSignInRefused' });
}

/** The sign-in this page applied while its first-key setup was already interrupted. A setup running on this page is not. */
let interruptedFirstKeySetup: string | null = null;
let resumesFirstKeySetup = false;

/** This page is about to finish that setup, or is asking how to continue. Another replay would only add a second answer. */
export function isInterruptedFirstKeySetupInProgress(credentials: AuthCredentials): boolean {
    return resumesFirstKeySetup || interruptedFirstKeySetup === readCredentialScopeKey(credentials);
}

function checkAppliedAccountEncryption(credentials: AuthCredentials | null, observed?: AccountEncryptionObservationBinding): void {
    if (!isAppliedActiveServerRuntimeAvailable()) return;
    const snapshot = getActiveServerSnapshot();
    if (!credentials || holdsAccountE2eeMaterial(credentials) || !isAppliedActiveServerCredentialAdmitted(snapshot.serverId, credentials)) return;
    const scopeKey = readCredentialScopeKey(credentials);

    fireAndForget((async () => {
        const { guardAccountEncryptionFirstKeyCredentialMutation } = await import('@/sync/ops/account/accountEncryptionFirstKeyExternalAuth');
        // The Home publishes to the writer before its migration response arrives.
        // The pending first key belongs to that device's ongoing conversion.
        const guard = await guardAccountEncryptionFirstKeyCredentialMutation(snapshot);
        if (!observed) interruptedFirstKeySetup = guard.kind === 'finish_encryption_setup' ? scopeKey : null;
        const observation = observed ?? sync.getAccountEncryptionObservationBinding(credentials, snapshot.serverId);
        if (!observation || !areServerProfileIdentifiersEquivalent(observation.serverId, snapshot.serverId)
            || !matchesAccountEncryptionObservationCredentials(observation, credentials) || observation.peek()?.mode !== 'e2ee') return;
        const stillApplies = () => capturePublicationTargetForSnapshot(snapshot) !== null
            && isAppliedActiveServerCredentialAdmitted(snapshot.serverId, credentials) && observation.peek()?.mode === 'e2ee';
        if (guard.kind !== 'allowed') {
            if (interruptedFirstKeySetup !== scopeKey || !stillApplies()) return;
            interruptedFirstKeySetup = null;
            resumesFirstKeySetup = true;
            try { await resumeInterruptedFirstKeySetup(snapshot, credentials); } finally { resumesFirstKeySetup = false; }
            return;
        }
        await requireSignInAgain(snapshot, credentials, readHomeOpenFailure(new AccountRecoverySignInRequiredError()), async () =>
            (await guardAccountEncryptionFirstKeyCredentialMutation(snapshot)).kind === 'allowed' && stillApplies(),
            // Signing in replaces the open page: its drafts flush locally, and any other unsaved editor asks first.
            // Keep editing leaves the page open, where the Home already refuses its Plain writes.
            prepareMountedWindowPresentationTransfer);
    })(), { tag: 'connectionManager.checkAppliedAccountEncryption' });
}

/** The Home already uses the key an earlier page left pending: save it, or ask how to continue. */
async function resumeInterruptedFirstKeySetup(target: Readonly<{ serverId: string; serverUrl: string }>, currentCredentials: AuthCredentials): Promise<void> {
    const [{ getCurrentAuth }, { guardAccountEncryptionFirstKeyCredentialMutation, retryPendingAccountEncryptionFirstKeyExternalAuth }] = await Promise.all([
        import('@/auth/context/currentAuth'), import('@/sync/ops/account/accountEncryptionFirstKeyExternalAuth'),
    ]);
    const auth = getCurrentAuth();
    if (!auth) return;
    const home = { serverId: target.serverId, serverUrl: target.serverUrl };
    const resumed = await retryPendingAccountEncryptionFirstKeyExternalAuth({
        currentCredentials, target: home, persistCredentials: auth.loginWithCredentials,
    }).catch(() => null);
    if (resumed) {
        if (resumed.sharedReadersAwaitingEncryption) (await import('@/components/settings/account/presentSharedReadersEncryptionNotice')).presentSharedReadersEncryptionNotice();
        return;
    }
    const { presentFirstKeyCredentialLifecycle } = await import('@/components/account/presentFirstKeyCredentialLifecycle');
    await presentFirstKeyCredentialLifecycle({
        run: async () => {
            const guard = await guardAccountEncryptionFirstKeyCredentialMutation(home);
            return guard.kind === 'allowed' ? { kind: 'completed' } : guard;
        },
        // Without the key this page needs the Home's sign-in card.
        onCompleted: () => checkAppliedAccountEncryption(currentCredentials),
    });
}

subscribeKeylessEncryptedAccount(observation => checkAppliedAccountEncryption(observation.credentials, observation));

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
                const departures = readHomeAccountDepartures(snapshot.serverId);
                const credentials = await resolveCredentialsForActiveServer(snapshot);
                if (!credentials) return;
                const isCurrent = () => capturePublicationTargetForSnapshot(snapshot) !== null
                    && readHomeAccountDepartures(snapshot.serverId) === departures
                    && readObservedHomeCredential(snapshot.serverId, credentials) !== null;
                if (!isCurrent() || !await refreshDegradedHomeDescriptor(profile, credentials)) return;
                await runtime.releaseLeasesForStaleTargets();
                if (!isCurrent()) return;
            }
            await retryActiveHomeConnection();
        })(), {
            tag: 'connectionManager.retryActiveServerConnection.nativeIrohRecovery',
        });
    });
}
export async function resolveCredentialsForActiveServer(
    snapshot: Readonly<ReturnType<typeof getActiveServerSnapshot>>,
): Promise<AuthCredentials | null> {
    if (!snapshot.serverUrl) return null;
    const { readRefreshVault, refreshStoredCredentialsForServer, tokenExpiresSoon } = await import('@/auth/storage/refreshStoredCredentials');
    const target = { serverUrl: snapshot.serverUrl, serverId: snapshot.serverId };
    let readSuccessor = target.serverId ? captureHomeCredentialReadSuccessor(target.serverId) : () => undefined;
    let classified: Readonly<{ token: string; allowed: boolean }> | undefined;
    let shouldRenew = false;
    const currentCandidate = (candidate: AuthCredentials | null): AuthCredentials | null => {
        if (!capturePublicationTargetForSnapshot(snapshot)) return null;
        const successor = readSuccessor();
        return successor ? successor.credentials : candidate;
    };
    const classifyCurrent = async (value: AuthCredentials | null, prepareRenewal = false): Promise<AuthCredentials | null> => {
        let candidate = currentCandidate(value);
        while (candidate) {
            if (candidate.token !== classified?.token) {
                const { kind } = await TokenStorage.classifyPendingExternalAuthFirstKeyRejectedCredential({
                    ...target, token: candidate.token,
                });
                classified = { token: candidate.token, allowed: kind === 'allowed' };
            }
            const current = currentCandidate(value);
            if (current?.token === candidate.token) {
                if (!classified?.allowed) return null;
                shouldRenew = prepareRenewal && Boolean(target.serverId)
                    && ('secret' in current || Boolean(current.refreshCredential))
                    && tokenExpiresSoon(current.token);
                if (shouldRenew) readSuccessor = captureHomeCredentialReadSuccessor(target.serverId);
                else if (target.serverId) admitHomeCredential(target.serverId, current);
                return current;
            }
            candidate = current;
        }
        return null;
    };

    // A serving web Home may still have its legacy URL-scoped credential before
    // this device has saved its profile. Keep that read pinned to the same URL.
    const vaultCredential = target.serverId
        ? await readRefreshVault(target)
        : await TokenStorage.getCredentialsForServerUrl(target.serverUrl);
    const stored = await classifyCurrent(vaultCredential, true);
    if (!stored || !shouldRenew) return stored;
    const profile = getServerProfileById(target.serverId);
    const descriptor = profile ? resolveHomeCarrierDescriptor(profile) : null;
    const renew = (routing?: {
        homeCarrier?: HomeCarrier;
        runtimeOrigin?: string;
        certificateEndpoint?: PreparedHomeCertificateEndpoint;
    }) => {
        const current = currentCandidate(stored);
        if (!current || !areCredentialsEqual(stored, current)) return Promise.resolve(current);
        return refreshStoredCredentialsForServer({ ...target, ...routing, credentials: stored });
    };
    const renewHttps = async (runtimeOrigin: string) => {
        const certificateEndpoint = await prepareHomeClientCertificateEndpoint(runtimeOrigin, null);
        try {
            return await renew({ runtimeOrigin, ...(certificateEndpoint ? { certificateEndpoint } : {}) });
        } finally {
            await certificateEndpoint?.endpoint.release();
        }
    };
    try {
        if (!descriptor) {
            const renewed = await renewHttps(snapshot.serverUrl);
            return classifyCurrent(renewed);
        }
        const provisional = await acquireEligibleHomeCarrier({
            descriptor, verification: { kind: 'enrollment' }, acquireNative: acquireNativeHomeTunnel,
        });
        let renewed: AuthCredentials | null;
        try {
            if (provisional.kind === 'browser_iroh') {
                renewed = await renew({ homeCarrier: provisional.carrier });
            } else if (provisional.kind === 'native_iroh') {
                renewed = await renew({ runtimeOrigin: provisional.lease.runtimeOrigin });
            } else if (provisional.kind === 'https') {
                renewed = await renewHttps(provisional.runtimeOrigin);
            } else {
                throw new ServerScopedTransportUnavailableError();
            }
        } finally {
            if (provisional.kind === 'browser_iroh' || provisional.kind === 'native_iroh') {
                await provisional.release().catch(() => undefined);
            }
        }
        return classifyCurrent(renewed);
    } catch {
        // An outage leaves a usable bearer only if the addressed vault still holds it.
        // If that read also fails, use the local observation or the original bearer.
        const available = await readRefreshVault(target).catch(() => stored);
        return classifyCurrent(available);
    }

}

function bootstrapAppliedCredentials(credentials: AuthCredentials | null, target: SyncServerTarget): void {
    if (!credentials || credentials.refreshCredential) return;
    // Bootstrap upgrades a usable bearer on the transport already admitted for the applied Home.
    if ('secret' in credentials && !isPasswordHomeAccountToken(credentials.token)) {
        fireAndForget(import('@/auth/flows/legacyHomeCredentialExchange').then(({ exchangeLegacyHomeCredentialOnce }) =>
            exchangeLegacyHomeCredentialOnce({
                serverId: target.serverId,
                serverUrl: target.serverUrl,
                ...homeTransportFields(target),
            }, credentials)), { tag: 'connectionManager.bootstrapAppliedCredentials.legacyCredentialExchange' });
        return;
    }
    fireAndForget(import('@/auth/storage/refreshStoredCredentials').then(({ refreshStoredCredentialsForServer }) =>
        refreshStoredCredentialsForServer({
            serverUrl: target.serverUrl,
            serverId: target.serverId,
            credentials,
            bootstrap: true,
            ...(target.runtimeOrigin ? { runtimeOrigin: target.runtimeOrigin } : {}),
            ...(target.homeCarrier ? { homeCarrier: target.homeCarrier } : {}),
            ...(target.certificateEndpoint ? { certificateEndpoint: target.certificateEndpoint } : {}),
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
    const certificateEndpoint = getActiveServerCertificateEndpoint();
    return {
        serverId: current.serverId,
        serverUrl: current.serverUrl,
        generation: current.generation,
        ...(current.runtimeOrigin ? { runtimeOrigin: current.runtimeOrigin } : {}),
        ...(current.carrier ? { carrier: current.carrier } : {}),
        homeCarrier: getActiveServerHomeCarrier(),
        ...(certificateEndpoint ? { certificateEndpoint } : {}),
    };
}

function isPublicationTargetCurrent(
    target: ReturnType<typeof captureActiveServerRuntimeTarget>,
): boolean {
    const current = captureActiveServerRuntimeTarget();
    return current.serverId === target.serverId && current.generation === target.generation;
}

type AcquiredBrowserHomeCarrier = Extract<AcquiredHomeCarrier, { kind: 'browser_iroh' }>['carrier'];

type HeldFocusedHomeLease = Readonly<{
    leaseId: string;
    release: () => Promise<void>;
    target: ReturnType<typeof captureActiveServerRuntimeTarget>;
    carrier?: AcquiredBrowserHomeCarrier;
    certificateEndpoint?: PreparedHomeCertificateEndpoint;
}>;

// Keep exact release custody through retry, switch and logout, including a failed stop.
const heldFocusedHomeLeases = new Set<HeldFocusedHomeLease>();
let certificateRecoveryStarted = false;

function withdrawAppliedHomeTransport(selection: Readonly<{ serverId: string; generation: number }>): boolean {
    const applied = getAppliedActiveServerSnapshot();
    if (applied.serverId !== selection.serverId || applied.generation !== selection.generation) return false;
    publishAppliedActiveServerRuntimeAvailability(false);
    retireRefusedHomeRequests();
    abortServerFetches();
    return true;
}

/** A Home already open when its Account enables encryption can also need Retry. */
export function publishAppliedAccountRecoveryHistoryFailure(
    target: Readonly<{ serverId: string; serverUrl: string }>, credentials: AuthCredentials, error: unknown,
): void {
    const snapshot = getActiveServerSnapshot();
    if (snapshot.serverId !== target.serverId || snapshot.serverUrl !== target.serverUrl
        || !isAppliedActiveServerCredentialAdmitted(snapshot.serverId, credentials)) return;
    const verdict = readHomeOpenFailure(error);
    if (verdict.retryable && withdrawAppliedHomeTransport(snapshot)) publishHomeAdmission(snapshot, verdict);
}

/** Closes the open Home and opens it again from the start, so its answer or refusal is what the page shows. */
async function reopenFocusedCertificateHome(endpoint: PreparedHomeCertificateEndpoint): Promise<void> {
    const held = [...heldFocusedHomeLeases].find(lease => lease.certificateEndpoint === endpoint);
    if (!held || !releaseActiveServerRuntimeOrigin({ target: held.target, leaseId: held.leaseId })) return;
    if (withdrawAppliedHomeTransport(getActiveServerSnapshot())) {
        // The closed Home is being opened again; that attempt's answer is what the page shows.
        publishHomeAdmission(getAppliedActiveServerSnapshot(), { kind: 'connecting' });
    }
    // The Home may take this device without a certificate; otherwise its refusal names what is missing.
    await releaseFocusedHomeLeases([held]);
    if (isPublicationTargetCurrent(held.target)) await retryActiveHomeConnection({ endpoint: null });
}

function startActiveCertificateRecoveryLifecycle(): void {
    if (certificateRecoveryStarted) return;
    certificateRecoveryStarted = true;
    subscribeHomeClientCertificateEndpointRecovery(change => {
        const snapshot = getActiveServerSnapshot();
        if (snapshot.carrier === 'iroh') return;
        const endpoint = getActiveServerCertificateEndpoint();
        if (change.kind === 'endpoint_lost') {
            if (endpoint?.endpoint.leaseId !== change.leaseId) return;
        } else {
            const profile = getServerProfileById(snapshot.serverId);
            const address = snapshot.runtimeOrigin ?? (profile ? resolveHomeConnectionAddress(profile) : snapshot.serverUrl);
            if ((endpoint?.origin ?? resolveHomeClientCertificateOrigin(address)) !== change.origin) return;
            if (!endpoint) {
                if (change.kind !== 'binding_removed') {
                    fireAndForget(retryActiveHomeConnection({ endpoint: null, httpsAddress: address }), {
                        tag: 'connectionManager.addedHomeCertificate',
                    });
                }
                return;
            }
        }
        if (!endpoint || change.kind === 'binding_available') return;
        if (change.kind === 'binding_reconfirmed') {
            const token = readHomeCredentialObservation(snapshot.serverId)?.token ?? null;
            if (peekServerReachabilityState(snapshot.serverUrl, token, endpoint)?.phase === 'online') return;
        }
        if (change.kind === 'binding_removed' || change.kind === 'binding_policy_changed' || change.kind === 'binding_reconfirmed') {
            fireAndForget(reopenFocusedCertificateHome(endpoint), { tag: 'connectionManager.displacedHomeCertificate' });
            return;
        }
        fireAndForget(retryActiveHomeConnection({ endpoint }).catch(async (error: unknown) => {
            // The certificate itself can't be used any more, for example because it expired while the App was away.
            if (!readHomeClientCertificateFailure(error)) throw error;
            await reopenFocusedCertificateHome(endpoint);
        }), {
            tag: 'connectionManager.retryActiveServerConnection.certificateChanged',
        });
    });
}

async function releaseFocusedHomeLeases(held: readonly HeldFocusedHomeLease[]): Promise<void> {
    for (const published of held) {
        if (!heldFocusedHomeLeases.has(published)) continue;
        releaseActiveServerRuntimeOrigin({ target: published.target, leaseId: published.leaseId });
        try {
            await published.release();
            heldFocusedHomeLeases.delete(published);
        } catch {
            // The next switch, retry, or logout can release this exact handle again.
        }
    }
}

async function publishFocusedHttpsEndpoint(
    runtimeOrigin: string,
    target: HeldFocusedHomeLease['target'],
    isCurrent: () => boolean,
    verifiedHttpsBindingId?: string | null,
    signal?: AbortSignal,
): Promise<boolean> {
    const prepared = await prepareHomeClientCertificateEndpoint(runtimeOrigin, null, signal);
    if (!isCurrent()) {
        await prepared?.endpoint.release();
        throw new ServerScopedTransportUnavailableError();
    }
    if (!prepared) return false;
    startNativeLoopbackTunnelRuntimeAppStateLifecycle();
    const leaseId = prepared.endpoint.leaseId;
    const verification = verifiedHttpsBindingId === prepared.bindingId ? { verifiedHttpsBindingId } : {};
    const existing = [...heldFocusedHomeLeases].find(held =>
        held.leaseId === leaseId && held.certificateEndpoint === getActiveServerCertificateEndpoint()
        && held.target.serverId === target.serverId && held.target.generation === target.generation);
    if (existing) {
        await prepared.endpoint.release();
        if (!isCurrent()) throw new ServerScopedTransportUnavailableError();
        return verifiedHttpsBindingId === undefined || publishActiveServerRuntimeOrigin({
            target, leaseId, runtimeOrigin, carrier: 'https', certificateEndpoint: existing.certificateEndpoint, ...verification,
        });
    }
    const held: HeldFocusedHomeLease = { target, leaseId, certificateEndpoint: prepared, release: prepared.endpoint.release };
    heldFocusedHomeLeases.add(held);
    if (!publishActiveServerRuntimeOrigin({ target, leaseId, runtimeOrigin, carrier: 'https', certificateEndpoint: prepared, ...verification })) {
        await releaseFocusedHomeLeases([held]);
        throw new ServerScopedTransportUnavailableError();
    }
    return true;
}

function createReadinessLeaseHandoff() {
    let current: ServerReachabilityLease | null = null;
    const replace = (next: ServerReachabilityLease | null) => {
        const previous = current;
        current = next;
        return previous?.release().catch(() => {});
    };
    return {
        capture: (lease: ServerReachabilityLease) => { void replace(lease); },
        release: () => replace(null),
    };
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
async function ensureHomeTransportForActiveSwitch(
    snapshot: Readonly<ReturnType<typeof getActiveServerSnapshot>>,
    credentials: AuthCredentials | null,
    publicationTarget: ReturnType<typeof captureActiveServerRuntimeTarget>,
    onCarrierVerdict?: (selection: AcquiredHomeCarrier) => void,
    onReadyLease?: (lease: ServerReachabilityLease) => void,
    recoverySignal?: AbortSignal,
    attemptSignal?: AbortSignal,
): Promise<void> {
    startActiveCertificateRecoveryLifecycle();
    const targetIsCurrent = () => !attemptSignal?.aborted && isPublicationTargetCurrent(publicationTarget);
    const token = credentials?.token?.trim() ?? '';
    const profile = getServerProfileById(snapshot.serverId);
    const descriptor = profile ? resolveHomeCarrierDescriptor(profile) : null;
    const heldLeases = [...heldFocusedHomeLeases];
    const applied = getAppliedActiveServerSnapshot();
    const replacingAppliedBrowserCarrier = token && descriptor && credentials
        && applied.serverId === snapshot.serverId && applied.generation === snapshot.generation
        && isAppliedActiveServerCredentialAdmitted(snapshot.serverId, credentials);
    const publishedBrowserCarrier = replacingAppliedBrowserCarrier ? getActiveServerHomeCarrier() : null;
    const incumbent = heldLeases.find(held => held.carrier && held.carrier === publishedBrowserCarrier);
    const incumbentCertificate = token ? getActiveServerCertificateEndpoint() : null;
    const incumbentHttps = heldLeases.find(held => held.certificateEndpoint && held.certificateEndpoint === incumbentCertificate);
    const priorLeases = heldLeases.filter(held => held !== incumbent && held !== incumbentHttps);
    // A same-Home retry can prepare the replacement without withdrawing the
    // incumbent. A new Home or a different Account retires its custody first.
    await releaseFocusedHomeLeases(priorLeases);
    if (!targetIsCurrent()) throw new ServerScopedTransportUnavailableError();
    if (!token || !credentials || !profile || !descriptor) {
        if (token && credentials && profile) {
            const runtimeOrigin = snapshot.runtimeOrigin ?? resolveSavedHomeRuntimeOrigin(snapshot.serverUrl, snapshot.serverId) ?? snapshot.serverUrl;
            const applied = await publishFocusedHttpsEndpoint(runtimeOrigin, publicationTarget, targetIsCurrent, undefined, attemptSignal);
            if (!applied || getActiveServerCertificateEndpoint() !== incumbentCertificate) {
                if (incumbentHttps) await releaseFocusedHomeLeases([incumbentHttps]);
            }
        }
        if (!token) await getIrohHomeTunnelRuntime().releaseActiveHomeTunnels();
        await getIrohHomeTunnelRuntime().releaseLeasesForStaleTargets();
        return;
    }

    const initialEligibility = readHomeApplicationCarrierEligibility();
    const withdrawnNativeTarget = initialEligibility === 'standard_only'
        ? await getIrohHomeTunnelRuntime().releaseActiveHomeTunnels()
        : null;

    const httpsLeaseId = `https-fallback:${publicationTarget.serverId}:${publicationTarget.generation}`;
    const irohRuntime = recoverySignal ? getIrohHomeTunnelRuntime() : null;
    const acquire = (applicationCarrierEligibility?: LocalSettings['homeApplicationCarrierEligibility'], signal?: AbortSignal) => {
        const saved = getServerProfileById(snapshot.serverId);
        const descriptor = saved && resolveHomeCarrierDescriptor(saved);
        if (!descriptor) throw new ServerScopedTransportUnavailableError();
        return acquireEligibleHomeCarrier({
            descriptor,
            verification: { kind: 'authenticated', token },
            credentials,
            ...(applicationCarrierEligibility ? { applicationCarrierEligibility } : {}),
            certificate: { signal: signal ?? attemptSignal },
            ...(signal ? { probeReadinessOnce: true } : onReadyLease ? { onReadyLease } : {}),
            ...(attemptSignal && credentials && !isSignInHeldForNewKey(credentials) ? {
                renewRefusedSignIn: { serverId: snapshot.serverId, signal: signal ?? attemptSignal },
            } : {}),
            // Recovery holds its proof without publishing until the admission supervisor hands it off.
            acquireNative: signal && irohRuntime
                ? (input) => irohRuntime.acquireHomeRuntimeOrigin({ ...input, signal })
                : (input) => acquireNativeHomeTunnel({ ...input, signal: attemptSignal }),
        });
    };
    const isCurrent = () => targetIsCurrent() && !recoverySignal?.aborted
        && (!incumbent || isAppliedActiveServerCredentialAdmitted(snapshot.serverId, credentials));
    if (irohRuntime) {
        await irohRuntime.releaseLeasesForStaleTargets();
        if (!isCurrent()) throw new ServerScopedTransportUnavailableError();
    }
    let acquired: AcquiredHomeCarrier = recoverySignal ? await recoverServerReachabilityCarrier({
        serverUrl: snapshot.serverUrl,
        token,
        signal: recoverySignal,
        admit: async (signal) => {
            const selection = await acquire(undefined, signal);
            if (selection.kind === 'unavailable' && isTransientHomeCarrierError(selection.error)) {
                const saved = getServerProfileById(snapshot.serverId);
                if (saved && isCurrent() && !signal.aborted) {
                    await refreshDegradedHomeDescriptor(saved, credentials).catch(() => {
                        log.log('[connectionManager] Could not refresh the Home descriptor during carrier recovery');
                    });
                }
                throw selection.error;
            }
            return selection;
        },
        isTransient: isTransientHomeCarrierError,
        release: async (selection) => {
            if (selection.kind === 'native_iroh' || selection.kind === 'browser_iroh') await selection.release();
        },
    }) : await acquire();
    let browser = acquired.kind === 'browser_iroh' ? {
        carrier: acquired.carrier, leaseId: acquired.carrier.leaseId, release: acquired.release, target: publicationTarget,
    } : undefined;
    if (browser) heldFocusedHomeLeases.add(browser);
    if (!isCurrent()) {
        if (browser) await releaseFocusedHomeLeases([browser]);
        if (irohRuntime && acquired.kind === 'native_iroh') await acquired.release().catch(() => undefined);
        throw new ServerScopedTransportUnavailableError();
    }

    const recoveredNative = irohRuntime && acquired.kind === 'native_iroh' ? acquired : null;
    let standardOnly = (browser !== undefined || recoveredNative !== null || (incumbent !== undefined && acquired.kind === 'unavailable'))
        && readHomeApplicationCarrierEligibility() === 'standard_only';
    if (standardOnly && (browser || recoveredNative || initialEligibility !== 'standard_only')) {
        // Apply the new policy through the same proof owner before publishing.
        const [standard] = await Promise.all([
            acquire('standard_only'),
            browser ? releaseFocusedHomeLeases([browser]) : recoveredNative?.release().catch(() => undefined),
        ]);
        acquired = standard;
        browser = undefined;
        if (!isCurrent()) throw new ServerScopedTransportUnavailableError();
        standardOnly = acquired.kind === 'unavailable' && readHomeApplicationCarrierEligibility() === 'standard_only';
    }
    onCarrierVerdict?.(acquired);

    if (acquired.kind === 'fail_closed' || acquired.kind === 'unavailable') {
        const withdrewNative = withdrawnNativeTarget?.serverId === publicationTarget.serverId
            && withdrawnNativeTarget.generation === publicationTarget.generation;
        const withdrawsAdmission = acquired.kind === 'fail_closed' || withdrewNative || (incumbent && standardOnly);
        if (withdrawsAdmission) {
            // Retire the exact address that lost its proof or is no longer allowed by device policy.
            const withdrew = withdrewNative || releaseActiveServerRuntimeOrigin({
                target: publicationTarget, leaseId: incumbent?.leaseId ?? incumbentHttps?.leaseId ?? httpsLeaseId,
            });
            if (withdrew) withdrawAppliedHomeTransport(snapshot);
        }
        if (incumbent) {
            const keepsIncumbent = !withdrawsAdmission && getActiveServerHomeCarrier() === incumbent.carrier;
            if (!keepsIncumbent) await releaseFocusedHomeLeases([incumbent]);
        }
        if (incumbentHttps && withdrawsAdmission) await releaseFocusedHomeLeases([incumbentHttps]);
        if (acquired.kind === 'unavailable' || acquired.fallbackAllowed) throw new ServerScopedTransportUnavailableError();
        throw acquired.error;
    }

    if (acquired.kind === 'native_iroh') {
        if (irohRuntime) {
            startNativeLoopbackTunnelRuntimeAppStateLifecycle();
            startActiveIrohRecoveryLifecycle(irohRuntime);
            await irohRuntime.publishHomeTunnel(acquired.lease, publicationTarget);
        }
    } else {
        const published = acquired.kind === 'https'
            ? await publishFocusedHttpsEndpoint(acquired.runtimeOrigin, publicationTarget, isCurrent, acquired.verifiedHttpsBindingId, attemptSignal)
                || (isCurrent() && publishActiveServerRuntimeOrigin({
                target: publicationTarget, leaseId: httpsLeaseId, runtimeOrigin: acquired.runtimeOrigin, carrier: 'https',
                ...(acquired.verifiedHttpsBindingId === null ? { verifiedHttpsBindingId: null } : {}),
            }))
            : publishActiveServerRuntimeOrigin({
                target: publicationTarget, leaseId: acquired.carrier.leaseId, homeCarrier: acquired.carrier, carrier: 'iroh',
            });
        if (!published) {
            if (browser) await releaseFocusedHomeLeases([browser]);
            throw new ServerScopedTransportUnavailableError();
        }
    }
    if (incumbent) await releaseFocusedHomeLeases([incumbent]);
    if (incumbentHttps && getActiveServerCertificateEndpoint() !== incumbentCertificate) {
        await releaseFocusedHomeLeases([incumbentHttps]);
    }
}

/**
 * Single-shot recovery owner for the focused Home. Native terminal events,
 * foreground reprobes, and the visible Retry action all reacquire the verified
 * runtime origin here before asking the existing Sync lifecycle to reconnect.
 */
export function retryActiveServerConnection(): Promise<void> {
    return retryActiveHomeConnection(undefined, false, true);
}

async function retryActiveHomeConnection(certificateChange?: Readonly<{
    endpoint: PreparedHomeCertificateEndpoint | null;
    httpsAddress?: string;
}>, homeAnswered = false, replaceAttempt = false): Promise<void> {
    if (certificateChange && getActiveServerCertificateEndpoint() !== certificateChange.endpoint) return;
    const previous = activeRecovery && capturePublicationTargetForSnapshot(activeRecovery.snapshot) ? activeRecovery : null;
    if (previous && !replaceAttempt) return await previous.promise;
    const controller = new AbortController();
    const { signal } = controller;
    const snapshot = getActiveServerSnapshot();
    const hasAppliedConnection = () => isAppliedActiveServerRuntimeAvailable()
        && getAppliedActiveServerId() === snapshot.serverId
        && getAppliedActiveServerSnapshot().generation === snapshot.generation;
    const run = async () => {
        if (certificateChange && !hasAppliedConnection()) {
            await switchConnectionToActiveServer();
            return;
        }
        // A silent read, a long reachability backoff or a probe the Home never
        // answered must not hold this Retry. Replace them first: carrier
        // preparation below waits on this Home's readiness verdict.
        coldRestore?.discovery.abort();
        coldRestore?.admission.supersede();
        // The same for a switch still asking a silent Home, also when another Home was chosen since.
        switchAdmission?.supersede();
        if (certificateChange) {
            abortServerFetches();
            const credentials = readHomeCredentialObservation(snapshot.serverId);
            await withdrawServerReachabilityTransport(snapshot.serverUrl, credentials?.token ?? null, certificateChange.endpoint ?? undefined);
            if (!capturePublicationTargetForSnapshot(snapshot)
                || getActiveServerCertificateEndpoint() !== certificateChange.endpoint) return;
        } else {
            if (!homeAnswered) stopFailedApplyRecovery?.();
            abortServerFetches('manual-retry', { readOnly: true });
            if (!homeAnswered) fireAndForget(invalidateAllServerReachabilitySupervisors(), {
                tag: 'connectionManager.retryActiveServerConnection.reachability',
            });
            await refreshHeldDesktopHomeClientCertificate(getActiveServerCertificateEndpoint());
        }
        if (signal.aborted) return;
        if (!hasAppliedConnection()) {
            // A failed staged switch has no applied socket for this target to
            // retry. Re-enter the serialized switch owner so credentials,
            // carrier and Sync are prepared as one exact target transaction.
            await switchConnectionToActiveServer();
            return;
        }
        const credentials = await resolveCredentialsForActiveServer(snapshot);
        const publicationTarget = capturePublicationTargetForSnapshot(snapshot);
        if (!publicationTarget || signal.aborted) return;
        const currentCredentials = credentials ? readObservedHomeCredential(snapshot.serverId, credentials) : null;
        if (credentials && !currentCredentials) return;
        if (certificateChange?.httpsAddress) {
            if (currentCredentials && getActiveServerSnapshot().carrier !== 'iroh') {
                await publishFocusedHttpsEndpoint(certificateChange.httpsAddress, publicationTarget,
                    () => !signal.aborted && isPublicationTargetCurrent(publicationTarget) && getActiveServerSnapshot().carrier !== 'iroh',
                    undefined, signal);
            }
            return;
        }
        let answer: AcquiredHomeCarrier | null = null;
        try {
            await ensureHomeTransportForActiveSwitch(snapshot, currentCredentials, publicationTarget, selection => { answer = selection; },
                undefined, undefined, signal);
        } catch (error) {
            if (signal.aborted) return;
            if (answer && isPublicationTargetCurrent(publicationTarget)) {
                const verdict = homeAdmissionCarrierVerdict(answer);
                const recover = isRecoverableIrohCarrierFailure(snapshot.serverId, answer);
                const terminal = 'retryable' in verdict && !verdict.retryable;
                const observed = currentCredentials && readObservedHomeCredential(snapshot.serverId, currentCredentials);
                if (observed && (recover || terminal) && !isServerRuntimeTransportPublished(getActiveServerSnapshot())) {
                    // The native listener may already have unpublished itself before Retry.
                    withdrawAppliedHomeTransport(snapshot);
                }
                if (!isAppliedActiveServerRuntimeAvailable()) {
                    publishHomeAdmission(snapshot, verdict);
                    if (observed && recover) recoverFailedApplyWhenHomeAnswers(snapshot, observed, verdict, true);
                }
            }
            throw error;
        }
        if (signal.aborted || !isPublicationTargetCurrent(publicationTarget)) return;
        if (!certificateChange) sync.retryNow();
    };
    let resolveRecovery!: (replacement?: void | PromiseLike<void>) => void;
    let rejectRecovery!: (error: unknown) => void;
    const promise = new Promise<void>((resolve, reject) => {
        resolveRecovery = resolve;
        rejectRecovery = reject;
    });
    const recovery = { snapshot, promise, controller, adoptReplacement: resolveRecovery };
    activeRecovery = recovery;
    // Keep every Retry caller waiting for the attempt that can still answer.
    previous?.adoptReplacement(promise);
    previous?.controller.abort();
    void run().then(resolveRecovery, rejectRecovery);
    try {
        await promise;
    } finally {
        if (activeRecovery === recovery) activeRecovery = null;
    }
}

async function applyPendingServerSwitches(carrierRecovery?: FailedCarrierAdmission): Promise<AuthCredentials | null> {
    const restored = await awaitColdRestore();
    while (true) {
        const snapshot = getActiveServerSnapshot();
        const targetGeneration = Math.max(requestedGeneration, snapshot.generation);

        const resolved = await resolveCredentialsForActiveServer(snapshot);
        if (!isActiveSwitchTargetCurrent(snapshot, targetGeneration)) continue;
        const credentials = resolved ? readObservedHomeCredential(snapshot.serverId, resolved) : null;
        if (resolved && !credentials) continue;
        // A switch joining the cold opening consumes its refusal. A later sign-in
        // or an explicit Retry starts a new admission with its own authority.
        if (restored && !restored.admission.retired()
            && capturePublicationTargetForSnapshot(restored.snapshot)
            && areCredentialsEqual(credentials, restored.admission.readCredentials())
            && readHomeAdmission(snapshot)?.verdict.kind === 'auth_failed') return credentials;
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
        // No Account follows the one that was open: its dialogs go with its workspace.
        if (!credentials && appliedCredentialScopeKey !== null) Modal.hideAll();
        const publicationTarget = capturePublicationTargetForSnapshot(snapshot);
        if (!publicationTarget) continue;
        const publishesHomeAdmission = hasPendingHomeAdmission() && !isAppliedActiveServerRuntimeAvailable();
        const admission = credentials ? observeRestoreAdmission(snapshot, credentials, publishesHomeAdmission) : null;
        switchAdmission = admission;
        const recoveryForTarget = carrierRecovery && !carrierRecovery.signal.aborted
            && isPublicationTargetCurrent(carrierRecovery.target)
            && carrierRecovery.credentialScopeKey === readCredentialScopeKey(credentials) ? carrierRecovery : undefined;
        const recoverySignal = recoveryForTarget && admission
            ? AbortSignal.any([recoveryForTarget.signal, admission.signal]) : undefined;
        let syncTarget: NonNullable<ReturnType<typeof capturePreparedSyncTarget>>;
        const handoff = createReadinessLeaseHandoff();
        try {
            await ensureHomeTransportForActiveSwitch(snapshot, credentials, publicationTarget, admission?.onCarrier, handoff.capture, recoverySignal, admission?.signal);
            if (!isActiveSwitchTargetCurrent(snapshot, targetGeneration) || admission?.retired()) continue;
            const prepared = capturePreparedSyncTarget(snapshot);
            if (!prepared) continue;
            syncTarget = prepared;
            // The applied snapshot still names the last successful Home, but it cannot
            // serve as the transport once this switch has started resetting Sync.
            publishApplyingActiveServerId(snapshot.serverId, targetGeneration);
            await syncSwitchServer(admission?.readCredentials() ?? credentials, {
                ...syncTarget,
                onHomeAdmission: publishesHomeAdmission ? admission?.read : undefined,
                readPreparedCredentials: admission?.readPreparedCredentials,
            });
        } catch (error) {
            // A person's Retry replaced this attempt and its held read.
            if (admission?.superseded()) continue;
            // A newer staged target superseded this bootstrap while Sync was
            // awaiting its own target-bound setup. Keep the singleton fenced
            // and continue the serialized owner with that newer target.
            if (!isActiveSwitchTargetCurrent(snapshot, targetGeneration)) continue;
            await handoff.release();
            // A same-Home sign-out or credential replacement also supersedes
            // the captured bootstrap without changing the Home generation. Read last: nothing waits after it.
            const currentCredentials = await resolveCredentialsForActiveServer(snapshot);
            if (readCredentialScopeKey(currentCredentials) !== readCredentialScopeKey(credentials)) continue;
            if (!recoverySignal?.aborted) admission?.fail(error);
            if (!recoveryForTarget && admission?.carrierUnavailable()) {
                recoverFailedApplyWhenHomeAnswers(snapshot, currentCredentials, readHomeAdmission(snapshot)?.verdict, true);
            }
            throw error;
        } finally {
            const releasing = handoff.release();
            if (releasing) await releasing;
            admission?.dispose();
            if (switchAdmission === admission) switchAdmission = null;
        }
        lastAppliedGeneration = targetGeneration;
        appliedCredentialScopeKey = readCredentialScopeKey(admission?.readCredentials() ?? credentials);
        publishAppliedActiveServerSnapshot(syncTarget);
        // The running Account replaces the saved view a failed cold restore left on screen.
        retireLocalAccountPresentation(snapshot);
        if (credentials) clearHomeAdmission();
        checkAppliedAccountEncryption(admission?.readCredentials() ?? credentials);
        observeAppliedSignInRefusal();
        stopFailedApplyRecovery?.();
        bootstrapAppliedCredentials(admission?.readCredentials() ?? credentials, syncTarget);
    }
}

export async function switchConnectionToActiveServer(): Promise<AuthCredentials | null> {
    try {
        return await openActiveServerConnection();
    } catch (error) {
        const failed = getActiveServerSnapshot();
        const credentials = await resolveCredentialsForActiveServer(failed).catch(() => null);
        // The Iroh admission recovery, if armed by the failed switch, already owns this wake.
        if (!stopFailedApplyRecovery) recoverFailedApplyWhenHomeAnswers(failed, credentials);
        throw error;
    }
}

function openActiveServerConnection(carrierRecovery?: FailedCarrierAdmission): Promise<AuthCredentials | null> {
    const snapshot = getActiveServerSnapshot();
    requestedGeneration = Math.max(requestedGeneration, snapshot.generation);
    // Only a running attempt is joined. One that ended can't see a sign-in or an answer saved since.
    activeSwitchPromise ??= applyPendingServerSwitches(carrierRecovery).finally(() => { activeSwitchPromise = null; });
    return activeSwitchPromise;
}

/**
 * Disconnects the focused server without consulting persisted credentials.
 * First-key recovery deliberately keeps rejected credentials as recovery
 * custody, so the ordinary switch operation must not be used for retirement.
 */
export async function disconnectActiveServerConnection(): Promise<void> {
    stopFailedApplyRecovery?.();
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
    await ensureHomeTransportForActiveSwitch(snapshot, null, publicationTarget);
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
    const isTarget = () => {
        const snapshot = getActiveServerSnapshot();
        return snapshot.serverId === target.serverId
            && createServerUrlComparableKey(snapshot.serverUrl) === createServerUrlComparableKey(target.serverUrl)
            && (target.generation === undefined || snapshot.generation === target.generation);
    };
    // Another Home's pending switch may never settle and has nothing to do with this one.
    if (!isTarget()) return false;
    stopFailedApplyRecovery?.();
    if (activeSwitchPromise) {
        await activeSwitchPromise.catch(() => null);
    }
    if (!isTarget()) return false;
    await disconnectActiveServerConnection();
    return true;
}

/** Project only the result of work this restore already owns. */
function observeRestoreAdmission(
    target: ReturnType<typeof getActiveServerSnapshot>,
    credentials: AuthCredentials,
    publishesHomeAdmission = true,
) {
    if (target.serverId) admitHomeCredential(target.serverId, credentials, { onlyIfUnseen: true });
    let retired = false;
    let superseded = false;
    const controller = new AbortController();
    let currentCredentials = credentials;
    let carrierUnavailable = false;
    const accountId = homeAccountCredentialScope(target.serverId, credentials.token)?.accountId;
    const isCurrent = () => capturePublicationTargetForSnapshot(target) !== null;
    const attemptIsCurrent = () => !retired && isCurrent();
    const publish = (verdict: HomeAdmissionVerdict) => {
        if (!publishesHomeAdmission || !attemptIsCurrent()) return;
        const previous = readHomeAdmission(target)?.verdict;
        // Sustaining the same restore or selecting a carrier is progress only;
        // the next answer, not an in-flight notification, replaces a known outage.
        if ((verdict.kind === 'connecting' || verdict.kind === 'selected')
            && isRetryOfKnownFailure({ phase: 'connecting', attempt: 1 },
                previous !== undefined && 'retryable' in previous && previous.retryable)) return;
        publishHomeAdmission(target, verdict, accountId);
    };
    publish({ kind: 'connecting' });
    const dispose = subscribeHomeCredentialChange((event, { accountLeft }) => {
        if (!areServerProfileIdentifiersEquivalent(event.serverId, target.serverId)) return;
        if (!accountLeft && event.credentials && retainsObservedHomeCredential(currentCredentials, event)) {
            if (event.previousCredentials && areCredentialsEqual(currentCredentials, event.previousCredentials)) {
                currentCredentials = event.credentials;
            }
            return;
        }
        retired = true;
        controller.abort();
        if (publishesHomeAdmission && isCurrent() && readHomeAdmission(target)?.verdict.kind !== 'auth_failed') {
            publishHomeAdmission(target, { kind: 'auth_failed', code: 'credential_scope_retired', retryable: false }, accountId);
        }
    });
    return { dispose, signal: controller.signal, retired: () => retired, superseded: () => superseded,
        readCredentials: () => currentCredentials,
        readPreparedCredentials: () => {
            if (!attemptIsCurrent()) throw new ServerScopedTransportUnavailableError();
            return currentCredentials;
        },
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
        carrierUnavailable: () => carrierUnavailable,
        onCarrier: (selection: AcquiredHomeCarrier) => {
            carrierUnavailable = isRecoverableIrohCarrierFailure(target.serverId, selection);
            publish(homeAdmissionCarrierVerdict(selection));
        },
    };
}

/**
 * Cold-restore entrypoint. The local phase runs synchronously, before this returns:
 * this Account/Home's warm cache reaches the store before the carrier is asked for,
 * so an unreachable Home still paints its last-known list. The returned promise is
 * the transport phase: the verified carrier is prepared before Sync reads its origin.
 */
export function restoreConnectionToActiveServer(prepared: AuthCredentials): Promise<void> {
    const snapshot = getActiveServerSnapshot();
    const credentials = readObservedHomeCredential(snapshot.serverId, prepared);
    if (!credentials) return Promise.reject(new ServerScopedTransportUnavailableError());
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
    const transport = restoreTransportToActiveServer(snapshot, publicationTarget, admission, discovery);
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
        if (recoveryTarget) recoverFailedApplyWhenHomeAnswers(recoveryTarget, attempt.admission.readCredentials(),
            readHomeAdmission(recoveryTarget)?.verdict, attempt.admission.carrierUnavailable());
    });
    return transport;
}

async function restoreTransportToActiveServer(
    snapshot: ReturnType<typeof getActiveServerSnapshot>,
    publicationTarget: ReturnType<typeof captureActiveServerRuntimeTarget>,
    admission: ReturnType<typeof observeRestoreAdmission>,
    discovery: AbortController,
): Promise<void> {
    let syncTarget: NonNullable<ReturnType<typeof capturePreparedSyncTarget>>;
    const handoff = createReadinessLeaseHandoff();
    try {
        await ensureHomeTransportForActiveSwitch(snapshot, admission.readCredentials(), publicationTarget, admission.onCarrier, handoff.capture, undefined, admission.signal);
        const initialTarget = capturePreparedSyncTarget(snapshot);
        if (!initialTarget || admission.retired()) throw new ServerScopedTransportUnavailableError();
        const profile = getServerProfileById(snapshot.serverId);
        const descriptor = profile?.homeConnectionDescriptor;
        const expectedIdentity = descriptor?.homeServerIdentityId ?? profile?.serverIdentityId;
        // A saved Home can have a verified identity and an HTTPS address before it has
        // ever observed the exact descriptor. That first observation can also retire Sync's target.
        const initialOrigin = initialTarget.runtimeOrigin
            ?? resolveSavedHomeRuntimeOrigin(initialTarget.serverUrl, snapshot.serverId) ?? initialTarget.serverUrl;
        const savedDescriptorMatches = Boolean(
            descriptor
            && expectedIdentity
            && descriptor.homeServerIdentityId === expectedIdentity
            && (!profile?.serverIdentityId || descriptor.homeServerIdentityId === profile.serverIdentityId),
        );
        const firstHttpsDiscovery = Boolean(expectedIdentity) && !descriptor && initialTarget.carrier === undefined
            && new URL(initialOrigin).protocol === 'https:';
        const nextDescriptorGenerationForInitial = expectedIdentity
            ? captureAcceptedHomeDescriptorSuccessor(snapshot, initialOrigin)
            : null;
        if (expectedIdentity && (firstHttpsDiscovery || (initialTarget.carrier === 'https' && !savedDescriptorMatches)) && !discovery.signal.aborted) {
            // Complete exact descriptor discovery before reading Account data on a generation it can retire.
            const retire = () => discovery.abort();
            const nextDescriptorGeneration = nextDescriptorGenerationForInitial!;
            const unsubscribe = subscribeActiveServer(current => {
                if (current.generation !== snapshot.generation && !nextDescriptorGeneration(current)) retire();
            });
            const admissionSignal = admission.signal;
            admissionSignal.addEventListener('abort', retire, { once: true });
            const features = await refreshAuthenticatedServerFeaturesSnapshot({
                credentials: admission.readCredentials(), serverId: snapshot.serverId, signal: discovery.signal,
                timeoutMs: SERVER_PEER_LIVENESS_WINDOW_MS,
                scopedTransport: {
                    canonicalServerUrl: initialTarget.serverUrl,
                    runtimeOrigin: initialOrigin,
                    carrier: initialTarget.carrier ?? 'https',
                    ...(initialTarget.homeCarrier ? { homeCarrier: initialTarget.homeCarrier } : {}),
                    ...(initialTarget.certificateEndpoint ? { certificateEndpoint: initialTarget.certificateEndpoint } : {}),
                    release: async () => {},
                },
            }).finally(() => {
                unsubscribe();
                admissionSignal.removeEventListener('abort', retire);
            });
            // The Home was silent for the whole window: its Account read would only wait for the same answer again.
            if (features.status === 'error' && features.reason === 'timeout') throw new ServerScopedTransportUnavailableError();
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
                admission = observeRestoreAdmission(snapshot, admission.readCredentials());
                coldRestore.snapshot = snapshot;
                coldRestore.admission = admission;
                // Carrier leases and changed routing require fresh admission.
                await ensureHomeTransportForActiveSwitch(snapshot, admission.readCredentials(), publicationTarget,
                    admission.onCarrier, handoff.capture, undefined, admission.signal);
            }
        }
        const prepared = capturePreparedSyncTarget(snapshot);
        if (!prepared || admission.retired() || discovery.signal.aborted || coldRestore?.admission !== admission) {
            throw new ServerScopedTransportUnavailableError();
        }
        syncTarget = prepared;
        publishApplyingActiveServerId(prepared.serverId, prepared.generation);
        await syncRestore(admission.readCredentials(), {
            ...prepared, onHomeAdmission: admission.read, readPreparedCredentials: admission.readPreparedCredentials,
        });
    } catch (error) {
        // An aborted discovery was replaced by a newer attempt, which reports for itself.
        if (!discovery.signal.aborted) admission.fail(error);
        throw error;
    } finally {
        const releasing = handoff.release();
        if (releasing) await releasing;
        admission.dispose();
    }
    const postRestoreActive = getActiveServerSnapshot();
    const descriptorAdvancedDuringRestore = postRestoreActive.generation !== snapshot.generation
        && captureAcceptedHomeDescriptorSuccessor(snapshot, syncTarget.runtimeOrigin ?? syncTarget.serverUrl)(postRestoreActive);
    if ((!capturePreparedSyncTarget(snapshot) && !descriptorAdvancedDuringRestore) || admission.retired() || coldRestore?.admission !== admission) {
        throw new ServerScopedTransportUnavailableError();
    }
    lastAppliedGeneration = Math.max(lastAppliedGeneration, snapshot.generation);
    appliedCredentialScopeKey = readCredentialScopeKey(admission.readCredentials());
    publishAppliedActiveServerSnapshot(syncTarget);
    retireLocalAccountPresentation(snapshot);
    clearHomeAdmission();
    checkAppliedAccountEncryption(admission.readCredentials());
    observeAppliedSignInRefusal();
    stopFailedApplyRecovery?.();
    bootstrapAppliedCredentials(admission.readCredentials(), syncTarget);
    if (descriptorAdvancedDuringRestore) {
        fireAndForget(switchConnectionToActiveServer(), { tag: 'connectionManager.descriptorAdvanceDuringRestore' });
    } else if (syncTarget.carrier === 'https') {
        const nextDescriptorGeneration = captureAcceptedHomeDescriptorSuccessor(snapshot, syncTarget.runtimeOrigin ?? syncTarget.serverUrl);
        // Join the single-flight authenticated features read started by sync.restore (no extra HTTP call)
        // so a newer descriptor revision arriving after restore still transitions to the updated generation.
        void refreshAuthenticatedServerFeaturesSnapshot({
            credentials: admission.readCredentials(),
            serverId: syncTarget.serverId,
            scopedTransport: {
                canonicalServerUrl: syncTarget.serverUrl,
                runtimeOrigin: syncTarget.runtimeOrigin ?? syncTarget.serverUrl,
                carrier: syncTarget.carrier,
                ...(syncTarget.homeCarrier ? { homeCarrier: syncTarget.homeCarrier } : {}),
                ...(syncTarget.certificateEndpoint ? { certificateEndpoint: syncTarget.certificateEndpoint } : {}),
                release: async () => {},
            },
        }).then(() => {
            const current = getActiveServerSnapshot();
            if (current.generation !== snapshot.generation && nextDescriptorGeneration(current)) {
                fireAndForget(switchConnectionToActiveServer(), { tag: 'connectionManager.descriptorAdvanceAfterRestore' });
            }
        }, () => undefined);
    }
}
