import { holdsAccountE2eeMaterial, readAccountE2eeCustody, TokenStorage, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { decodeBase64 } from '@/encryption/base64';
import { parseToken } from '@/utils/auth/parseToken';
import { resolveAuthCredentialsScopeKey } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { canonicalizeServerUrl } from '@/sync/domains/server/url/serverUrlCanonical';
import { resolvePortableServerIdentityForRoutingId } from '@/sync/domains/server/resolvePortableServerIdentityForRoutingId';
import { backoff, backoffForever } from '@/utils/timing/time';
import type { ApiChangeEntry } from '@/sync/api/types/apiTypes';
import { createServerFetchForActiveServer, serverFetch, type ServerFetch, type ServerFetchOptions } from '@/sync/http/client';
import { sync } from '@/sync/sync';
import { bufferResponse } from '@/sync/http/bufferResponse';
import { readAccountEncryptionObservationBinding, recordAccountEncryptionCurrentnessRefusal, recordAccountEncryptionCurrentnessObservation, type AccountEncryptionObservationBinding } from '@/sync/http/accountEncryptionObservationBinding';
import type { CapturedServerReadTransport } from '@/sync/runtime/orchestration/serverScopedRpc/capturedServerReadTransport';
import { createScopedResolutionSingleFlight } from '@/sync/runtime/orchestration/serverScopedRpc/scopedResolutionSingleFlight';
import { admitReportedAccountMode, createAccountEncryptionCurrentnessObservation, isAccountModeDowngradeUnverifiedError, projectAccountEncryptionIdentity, type AccountEncryptionIdentity } from '@happier-dev/sync-client';
import {
    getActiveServerSnapshot,
    getActiveServerHomeCarrier,
    type ActiveServerSnapshot,
} from '@/sync/domains/server/serverRuntime';
import { HappyError } from '@/utils/errors/errors';
import { throwIfAborted } from '@/utils/runtime/abortSignals';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { readAccountEncryptionOffAtMsV1 } from '@happier-dev/protocol/account/encryptionOffStatementV1';
import { resolveAccountScopedCryptoMaterialFromCredentials } from '@/sync/domains/connectedServices/resolveAccountScopedCryptoMaterialFromCredentials';
import {
    ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1,
    AccountEncryptionModeResponseSchema,
    AccountEncryptionCurrentnessResponseSchema,
    AccountEncryptionCurrentnessErrorResponseSchema,
    type AccountEncryptionCurrentnessResponse,
    type AccountEncryptionModeResponse,
} from '@happier-dev/protocol/account/encryptionMode';
import {
    buildHttpConditionalCacheKey,
    deleteConditionalHttpCacheEntry,
    lendHttpConditionalTransportScope,
    readConditionalHttpCache,
    readHttpConditionalTransportScope,
    resolveHttpConditionalScope,
    writeConditionalHttpCache,
} from '@/sync/api/httpConditionalCache';
import { AccountEncryptionCurrentnessReadinessError } from './accountEncryptionCurrentnessReadinessError';
import { attachHomeAdmissionExplicitRefusal, readHomeAdmissionExplicitRefusal } from '@/sync/runtime/connectivity/homeAdmissionReadiness';

const ACCOUNT_ENCRYPTION_CURRENTNESS_CACHE_NAMESPACE = 'account-encryption-currentness';

function tryReadAccountIdFromToken(token: string): string | undefined {
    try {
        return parseToken(token);
    } catch {
        return undefined;
    }
}

function cloneAccountEncryptionCurrentnessResponse(
    value: AccountEncryptionCurrentnessResponse,
): AccountEncryptionCurrentnessResponse {
    return typeof structuredClone === 'function'
        ? structuredClone(value)
        : JSON.parse(JSON.stringify(value)) as AccountEncryptionCurrentnessResponse;
}

export { AccountEncryptionCurrentnessReadinessError };

type AccountEncryptionMode = AccountEncryptionModeResponse['mode'];
type AccountEncryptionModeResult = Readonly<{
    mode: AccountEncryptionMode; updatedAt: number; pqEnrollmentAvailable?: true; identity?: AccountEncryptionIdentity;
}>;

export type AccountEncryptionReadUsage = 'identity' | 'fresh-authority';

const accountEncryptionModeReads = createScopedResolutionSingleFlight<AccountEncryptionModeResult>();
// Failure presentation belongs to the same pending read, including late
// borrowers. Entries disappear at settlement and retain no Account mode.
const accountEncryptionModeReadFailures = new Map<string, {
    state?: AccountEncryptionModeReadinessUnavailable;
    listeners: Set<(state: AccountEncryptionModeReadinessUnavailable) => void>;
}>();
const accountEncryptionIdentityReads = createScopedResolutionSingleFlight<AccountEncryptionCurrentnessResponse>();
type AccountEncryptionInvalidation = Readonly<{ reason?: 'scope-reset' | 'transport-withdrawal'; serverId?: string | null }>;
type AccountEncryptionHomeBinding = Readonly<{ profileId: string; portableIdentity: string | null }>;
type AccountEncryptionInvalidationEvent = AccountEncryptionInvalidation & Readonly<{
    home: AccountEncryptionHomeBinding | null;
    source?: object;
    observation?: AccountEncryptionObservationBinding;
}>;
const accountEncryptionModeCacheInvalidationListeners = new Set<(invalidation: AccountEncryptionInvalidationEvent) => void>();
let accountEncryptionModeCacheRevision = 0;
let accountEncryptionRealInvalidationRevision = 0;
// Only revision projections for observed Homes: no mode, credential or authority
// is retained here. Publication scopes these alongside the existing listeners.
const accountEncryptionModeHomeRevisions = new Map<string, {
    home: AccountEncryptionHomeBinding;
    revision: number;
}>();

function readAccountEncryptionHomeBinding(serverId?: string | null): AccountEncryptionHomeBinding | null {
    const profile = getServerProfileById(serverId ?? '');
    if (!profile) return null;
    return { profileId: profile.id, portableIdentity: resolvePortableServerIdentityForRoutingId(serverId) };
}

function accountEncryptionInvalidationAffectsHome(
    home: AccountEncryptionHomeBinding | null,
    eventHome: AccountEncryptionHomeBinding | null,
): boolean {
    if (!home || !eventHome || home.profileId === eventHome.profileId) return true;
    if (home.portableIdentity && eventHome.portableIdentity) return home.portableIdentity === eventHome.portableIdentity;
    // Established legacy profile ids distinguish Homes without portable ids;
    // a partially learned identity remains incomparable and fails closed.
    return Boolean(home.portableIdentity || eventHome.portableIdentity);
}

function normalizeAccountEncryptionMode(raw: unknown): AccountEncryptionMode {
    const value = String(raw ?? '').trim();
    // Fail closed to E2EE for unknown/legacy values.
    if (value === 'plain') return 'plain';
    if (value === 'e2ee') return 'e2ee';
    return 'e2ee';
}

function normalizeUpdatedAt(raw: unknown): number {
    return typeof raw === 'number' && Number.isFinite(raw) ? raw : 0;
}

/** The canonical server-and-credential identity for this Account mode read. */
export function getAccountEncryptionModeScopeKey(
    credentials: AuthCredentials,
    snapshot: Pick<
        ActiveServerSnapshot,
        'serverId' | 'serverUrl' | 'generation'
    > = getActiveServerSnapshot(),
): string {
    return [
        snapshot.serverId,
        snapshot.serverUrl,
        String(snapshot.generation),
        resolveAuthCredentialsScopeKey(credentials),
    ].join('\u0000');
}

export function invalidateAccountEncryptionModeCache(options: AccountEncryptionInvalidation = {}): void {
    publishAccountEncryptionInvalidation(options);
}

function publishAccountEncryptionInvalidation(options: AccountEncryptionInvalidation, source?: object,
    observation?: AccountEncryptionObservationBinding): void {
    accountEncryptionModeCacheRevision += 1;
    const event: AccountEncryptionInvalidationEvent = { ...options, home: readAccountEncryptionHomeBinding(options.serverId), source,
        ...(observation ? { observation } : {}) };
    if (event.reason === undefined || (event.reason === 'scope-reset' && event.home !== null)) {
        accountEncryptionRealInvalidationRevision += 1;
    }
    if (event.home) {
        accountEncryptionModeReads.invalidate(event.home.profileId);
        accountEncryptionIdentityReads.invalidate(event.home.profileId);
        if (event.reason !== 'transport-withdrawal') {
            for (const [key, entry] of preSocketBootWitnesses) {
                if (entry.scope === event.home.profileId || (event.home.portableIdentity && entry.scope === event.home.portableIdentity)) {
                    preSocketBootWitnesses.delete(key);
                }
            }
        }
        if (event.home.portableIdentity) {
            accountEncryptionModeReads.invalidate(event.home.portableIdentity);
            accountEncryptionIdentityReads.invalidate(event.home.portableIdentity);
        }
    } else {
        accountEncryptionModeReads.reset();
        accountEncryptionIdentityReads.reset();
        if (event.reason !== 'transport-withdrawal' && event.reason !== 'scope-reset') preSocketBootWitnesses.clear();
    }
    for (const projection of accountEncryptionModeHomeRevisions.values()) {
        if (accountEncryptionInvalidationAffectsHome(projection.home, event.home)) {
            projection.revision = accountEncryptionModeCacheRevision;
        }
    }
    if (!event.home) {
        // An unscoped reset already withdraws every projection; discard retired
        // profile ids along with it rather than retaining their history.
        accountEncryptionModeHomeRevisions.clear();
    }
    for (const listener of [...accountEncryptionModeCacheInvalidationListeners]) {
        try {
            listener(event);
        } catch {
            // One observer cannot block the incumbent cache owner from
            // withdrawing a stale Account disclosure for every other mount.
        }
    }
}

function shouldFallbackFromObservationReadError(error: unknown): boolean {
    if (error instanceof HappyError && error.code === 'account-encryption-currentness-unavailable' && error.status === undefined) {
        return true;
    }
    return Boolean(error && typeof error === 'object' && 'name' in error && error.name === 'StaleServerGenerationError');
}

// Boot handoffs carry the admitted HTTP or socket witness for the same credential
// scope, which includes custody. Only a new Home answer needs admission.
type SocketBootWitnessController = Readonly<{
    isBootPhase: () => boolean;
    peekBootWitness: () => AccountEncryptionCurrentnessResponse | null;
    readSettledWitness: (signal?: AbortSignal) => Promise<AccountEncryptionCurrentnessResponse | null>;
    recordBootWitness: (witness: AccountEncryptionCurrentnessResponse) => void;
}>;
const socketBootWitnessControllers = new WeakMap<AccountEncryptionObservationBinding, SocketBootWitnessController>();
const canonicalRequestServerIds = new WeakMap<object, string>();
const preSocketBootWitnesses = new Map<string, Readonly<{ scope: string; witness: AccountEncryptionCurrentnessResponse }>>();
const connectingSocketBootControllers = new Map<string, SocketBootWitnessController>();

function createHomeBootReadKey(homeScopeId: string, canonicalEndpoint: string, credentialScopeKey: string): string {
    return JSON.stringify(['home-boot-v1', homeScopeId, canonicalEndpoint, credentialScopeKey]);
}

function resolveSocketBootWitnessController(
    binding: AccountEncryptionObservationBinding,
    credentials: AuthCredentials,
): SocketBootWitnessController | null {
    const direct = socketBootWitnessControllers.get(binding);
    if (direct) return direct;
    const published = sync?.getAccountEncryptionObservationBinding(credentials, binding.serverId) ?? null;
    if (
        !published
        || published.credentialScopeKey !== binding.credentialScopeKey
        || published.endpointUrl !== binding.endpointUrl
        || published.runtimeOrigin !== binding.runtimeOrigin
        || published.homeCarrierEndpointId !== binding.homeCarrierEndpointId
    ) {
        return null;
    }
    return socketBootWitnessControllers.get(published) ?? null;
}

/** Thin transport adapter; the shared observation is the sole settled identity owner. */
export function createSocketAccountEncryptionObservation(options: Readonly<{
    credentials: AuthCredentials;
    serverId?: string | null;
    endpointUrl: string;
    runtimeOrigin: string;
    homeCarrierEndpointId: string | null;
    request: ServerFetch;
    isCurrent: () => boolean;
    staged?: true;
}>) {
    let published = options.staged !== true;
    let bootEligible = true;
    let bootWitness: AccountEncryptionCurrentnessResponse | null = null;
    let initialConnectBootWitness: AccountEncryptionCurrentnessResponse | null = null;
    let connectingBootKey: string | null = null;
    const detachConnectingBoot = () => {
        if (connectingBootKey !== null) {
            if (connectingSocketBootControllers.get(connectingBootKey) === bootController) {
                connectingSocketBootControllers.delete(connectingBootKey);
            }
            connectingBootKey = null;
        }
    };
    const clearBootWitness = () => {
        bootEligible = false;
        bootWitness = null;
        initialConnectBootWitness = null;
        detachConnectingBoot();
    };
    const unavailable = (step: 'socket_observation' | 'socket_binding_before_read' | 'socket_binding_after_read' = 'socket_observation') => {
        recordAccountEncryptionCurrentnessObservation({ event: 'observation_refused', ...observation.getDiagnosticState() });
        recordAccountEncryptionCurrentnessRefusal(step);
        return new HappyError('Account encryption observation unavailable', false, {
            kind: 'config', code: 'account-encryption-currentness-unavailable',
        });
    };
    const sameCanonicalEndpoint = options.homeCarrierEndpointId === null
        && canonicalizeServerUrl(options.runtimeOrigin) === canonicalizeServerUrl(options.endpointUrl);
    const canonicalServerId = sameCanonicalEndpoint ? (options.serverId ?? undefined) : undefined;
    if (canonicalServerId) canonicalRequestServerIds.set(options.request, canonicalServerId);
    const bootCanonicalEndpoint = sameCanonicalEndpoint
        ? canonicalizeServerUrl(
            (canonicalServerId ? (getServerProfileById(canonicalServerId)?.canonicalServerUrl ?? getServerProfileById(canonicalServerId)?.serverUrl) : null)
            ?? options.endpointUrl,
        )
        : '';
    const bootHome = readAccountEncryptionHomeBinding(canonicalServerId);
    const bootHomeScopeId = bootHome?.portableIdentity ?? bootHome?.profileId ?? canonicalServerId;
    const bootLookupKey = bootCanonicalEndpoint && bootHomeScopeId
        ? createHomeBootReadKey(bootHomeScopeId, bootCanonicalEndpoint, resolveAuthCredentialsScopeKey(options.credentials))
        : null;
    if (bootLookupKey) {
        const preEntry = preSocketBootWitnesses.get(bootLookupKey);
        if (preEntry) {
            preSocketBootWitnesses.delete(bootLookupKey);
            bootWitness = preEntry.witness;
        }
    }
    const observation = createAccountEncryptionCurrentnessObservation({
        accountId: parseToken(options.credentials.token),
        accountE2eeCustody: () => readAccountE2eeCustody(options.credentials),
        readFresh: async signal => {
            if (initialConnectBootWitness && options.isCurrent()) {
                const seeded = initialConnectBootWitness;
                initialConnectBootWitness = null;
                return seeded;
            }
            return await readPendingAccountEncryptionCurrentness(options.credentials, {
                request: options.request,
                signal,
                canonicalServerId,
            });
        },
        unavailable,
    });
    const home = readAccountEncryptionHomeBinding(options.serverId);
    const invalidate = (event: AccountEncryptionInvalidationEvent) => {
        if (event.source === observation || event.reason === 'scope-reset') return;
        if (!accountEncryptionInvalidationAffectsHome(home, event.home)) return;
        if (event.reason !== 'transport-withdrawal') clearBootWitness();
        observation.invalidate();
    };
    accountEncryptionModeCacheInvalidationListeners.add(invalidate);
    const notify = (reason?: AccountEncryptionInvalidation['reason']) => {
        if (published) publishAccountEncryptionInvalidation({ serverId: options.serverId, reason }, observation, binding);
    };
    const binding: AccountEncryptionObservationBinding = {
        credentials: options.credentials,
        credentialScopeKey: resolveAuthCredentialsScopeKey(options.credentials),
        serverId: options.serverId ?? '',
        endpointUrl: options.endpointUrl,
        runtimeOrigin: options.runtimeOrigin,
        homeCarrierEndpointId: options.homeCarrierEndpointId,
        isCurrent: options.isCurrent,
        read: async signal => {
            if (!options.isCurrent()) throw unavailable('socket_binding_before_read');
            const identity = await observation.read(signal);
            if (!options.isCurrent()) throw unavailable('socket_binding_after_read');
            return identity;
        },
        readWitness: async signal => {
            if (!options.isCurrent()) throw unavailable('socket_binding_before_read');
            const witness = await observation.readWitness(signal);
            if (!options.isCurrent()) throw unavailable('socket_binding_after_read');
            return witness;
        },
        peek: () => options.isCurrent() ? observation.peek() : null,
    };
    const bootController: SocketBootWitnessController = {
        isBootPhase: () => bootEligible && options.isCurrent(),
        peekBootWitness: () => (options.isCurrent() ? (bootWitness ?? initialConnectBootWitness) : null),
        readSettledWitness: async signal => {
            if (!options.isCurrent() || observation.peek() === null) return null;
            return await observation.readWitness(signal).catch(error => {
                throwIfAborted(signal);
                if (!shouldFallbackFromObservationReadError(error)) throw error;
                return null;
            });
        },
        recordBootWitness: witness => {
            if (!bootEligible || !options.isCurrent() || observation.peek() !== null) return;
            bootWitness = witness;
        },
    };
    const reportKeylessEncryptedAccount = () => {
        if (!published || binding.peek()?.mode !== 'e2ee') return;
        for (const listener of [...keylessEncryptedAccountListeners]) listener(binding);
    };
    const unsubscribeKeyless = readAccountE2eeCustody(options.credentials) === 'absent'
        ? observation.subscribeWitness(reportKeylessEncryptedAccount) : undefined;
    socketBootWitnessControllers.set(binding, bootController);
    if (bootLookupKey) {
        connectingBootKey = bootLookupKey;
        connectingSocketBootControllers.set(connectingBootKey, bootController);
    }
    return {
        binding,
        publish: () => {
            if (published || !options.isCurrent() || !observation.peek()) return;
            published = true;
            detachConnectingBoot();
            notify('transport-withdrawal');
            if (unsubscribeKeyless) reportKeylessEncryptedAccount();
        },
        connected: () => {
            if (options.isCurrent()) {
                const seeded = bootEligible ? bootWitness : null;
                bootEligible = false;
                bootWitness = null;
                if (published) detachConnectingBoot();
                initialConnectBootWitness = seeded;
                observation.connected({ refresh: false });
                if (seeded) {
                    void observation.readWitness().catch(() => {});
                }
                notify('transport-withdrawal');
            }
        },
        disconnected: () => { clearBootWitness(); observation.disconnected(); notify('transport-withdrawal'); },
        update: (raw: unknown) => {
            const hadWitness = observation.peek() !== null;
            if (options.isCurrent() && observation.update(raw)) {
                clearBootWitness();
                recordAccountEncryptionCurrentnessObservation({ event: 'observation_changed', ...observation.getDiagnosticState() });
                // A transport's first snapshot revalidates finite work through
                // its existing withdrawal boundary. Later changes retire it.
                notify(hadWitness ? undefined : 'transport-withdrawal');
            }
        },
        /** `retainAdmitted`: an intentional visibility pause keeps the admitted mode for the next transport to revalidate. */
        dispose: (reason?: AccountEncryptionInvalidation['reason'], options?: Readonly<{ retainAdmitted?: boolean }>) => {
            clearBootWitness();
            if (bootLookupKey) preSocketBootWitnesses.delete(bootLookupKey);
            accountEncryptionModeCacheInvalidationListeners.delete(invalidate);
            unsubscribeKeyless?.();
            observation.dispose();
            if (!options?.retainAdmitted) notify(reason);
        },
    };
}

/** Presentation, settings and linked-service writes do not change persisted Account mode. */
export function invalidateAccountEncryptionModeCacheForChanges(
    changes: readonly Pick<ApiChangeEntry, 'kind' | 'entityId' | 'hint'>[],
    target?: Readonly<{ serverId?: string | null }>,
): void {
    const requiresModeRead = changes.some(change => {
        if (change.kind !== 'account' || change.entityId !== 'self') return false;
        const hint = change.hint;
        if (!hint || typeof hint !== 'object' || Array.isArray(hint)) return true;
        const entries: [string, unknown][] = Object.entries(hint);
        // Unknown/combined hints (including encryption transitions) still
        // withdraw disclosure. Only these exact known unrelated writes retain it.
        return entries.length === 0 || !entries.every(([key, value]) => (
            key === 'connectedServices' && value === true
            || key === 'linkedProviders' && value === true
            || key === 'name' && value === true
            || key === 'username' && (typeof value === 'string' || value === null)
            || key === 'pqEnrollmentAvailable' && value === true
            || key === 'settingsVersion' && typeof value === 'number'
                && Number.isSafeInteger(value) && value >= 0
        ));
    });
    if (requiresModeRead) invalidateAccountEncryptionModeCache(target);
}

/** Exact-Home disclosures observe only their own withdrawals; omitted scope observes all Homes. */
export function getAccountEncryptionModeCacheRevision(serverId?: string | null): number {
    if (serverId == null) return accountEncryptionModeCacheRevision;
    const home = readAccountEncryptionHomeBinding(serverId);
    if (!home) return accountEncryptionModeCacheRevision;
    const previous = accountEncryptionModeHomeRevisions.get(home.profileId);
    if (previous && previous.home.portableIdentity === home.portableIdentity) return previous.revision;
    // A first reader or a learned/replaced Home identity starts at the current
    // producer revision. Subsequent equal reads are constant-time and stable.
    accountEncryptionModeHomeRevisions.set(home.profileId, { home, revision: accountEncryptionModeCacheRevision });
    return accountEncryptionModeCacheRevision;
}

/** A finite observation belongs to its captured Home, not the ambient focus. */
export function captureAccountEncryptionCurrentness(serverId?: string | null, onTransportWithdrawal?: () => void): Readonly<{
    isCurrent: () => boolean;
    dispose: () => void;
}> {
    const home = readAccountEncryptionHomeBinding(serverId);
    let current = true;
    const invalidate = (event: AccountEncryptionInvalidationEvent): void => {
        if (!accountEncryptionInvalidationAffectsHome(home, event.home)) return;
        if (event.reason === 'transport-withdrawal') {
            onTransportWithdrawal?.();
            return;
        }
        // Unknown or incomparable bindings remain conservative, including a
        // legacy Home learning its portable identity during this operation.
        current = false;
        accountEncryptionModeCacheInvalidationListeners.delete(invalidate);
    };
    accountEncryptionModeCacheInvalidationListeners.add(invalidate);
    return {
        isCurrent: () => current,
        dispose: () => {
            current = false;
            accountEncryptionModeCacheInvalidationListeners.delete(invalidate);
        },
    };
}

/**
 * Observe disclosure withdrawal. Callers re-read through the canonical identity
 * owner instead of retaining another settled value channel.
 */
const keylessEncryptedAccountListeners = new Set<(binding: AccountEncryptionObservationBinding) => void>();

/** The live observation of a sign-in that holds no Account key reports an encrypted Account. Reads stay admitted. */
export function subscribeKeylessEncryptedAccount(listener: (binding: AccountEncryptionObservationBinding) => void): () => void {
    keylessEncryptedAccountListeners.add(listener);
    return () => { keylessEncryptedAccountListeners.delete(listener); };
}

export function subscribeAccountEncryptionModeCacheInvalidation(
    listener: (invalidation: AccountEncryptionInvalidationEvent) => void,
    serverId?: string | null,
): () => void {
    const scopedListener = serverId == null ? listener : (event: AccountEncryptionInvalidationEvent) => {
        if (accountEncryptionInvalidationAffectsHome(readAccountEncryptionHomeBinding(serverId), event.home)) listener(event);
    };
    accountEncryptionModeCacheInvalidationListeners.add(scopedListener);
    return () => {
        accountEncryptionModeCacheInvalidationListeners.delete(scopedListener);
    };
}

type AccountEncryptionCurrentnessReadOptions = Readonly<{
    request?: (path: string, init: RequestInit, options?: ServerFetchOptions) => Promise<Response>;
    signal?: AbortSignal;
}>;

export async function fetchAccountEncryptionCurrentness(
    credentials: AuthCredentials,
    options: AccountEncryptionCurrentnessReadOptions = {},
): Promise<AccountEncryptionCurrentnessResponse> {
    throwIfAborted(options.signal);
    // Exact witnesses have a fresh server observation point per invocation.
    // They cannot join an identity bootstrap begun before a committed change.
    return await readAccountEncryptionCurrentness(credentials, options, 'fresh-authority');
}

type AccountEncryptionIdentityReadOptions = AccountEncryptionCurrentnessReadOptions & Readonly<{
    /** Captured physical reader with its own carrier and signal, independent of the borrower. */
    readTransport?: CapturedServerReadTransport;
    /** Internal canonical Home scope for socket observation reads sharing the same endpoint. */
    canonicalServerId?: string;
    /** Internal opt-in for socket-boot admission handoff (resolveScopedAccountEncryption -> apiSocket.initialize). */
    seedSocketBootWitness?: true;
}>;

async function readPendingAccountEncryptionCurrentness(
    credentials: AuthCredentials,
    { request, readTransport, canonicalServerId, seedSocketBootWitness, signal }: AccountEncryptionIdentityReadOptions,
): Promise<AccountEncryptionCurrentnessResponse> {
    const credScopeKey = resolveAuthCredentialsScopeKey(credentials);
    if (!readTransport && !request) {
        const target = getActiveServerSnapshot();
        const revision = getAccountEncryptionModeCacheRevision(target.serverId);
        const home = readAccountEncryptionHomeBinding(target.serverId);
        const homeScopeId = home?.portableIdentity ?? home?.profileId ?? target.serverId;
        const profile = getServerProfileById(target.serverId);
        const canonicalEndpoint = canonicalizeServerUrl(profile?.canonicalServerUrl ?? profile?.serverUrl ?? target.serverUrl);
        const ambientPreSocketKey = canonicalEndpoint
            ? createHomeBootReadKey(homeScopeId, canonicalEndpoint, credScopeKey)
            : null;
        if (ambientPreSocketKey) {
            const connectingCtrl = connectingSocketBootControllers.get(ambientPreSocketKey);
            const connectingWitness = connectingCtrl?.peekBootWitness()
                ?? (connectingCtrl ? await connectingCtrl.readSettledWitness(signal) : null);
            if (connectingWitness) {
                return connectingWitness;
            }
        }
        return await accountEncryptionIdentityReads.run(
            JSON.stringify(['home-identity-v1', homeScopeId, canonicalEndpoint, credScopeKey, revision]),
            physicalSignal => readAccountEncryptionCurrentness(credentials, { signal: physicalSignal }, 'identity'),
            { scope: homeScopeId, signal },
        );
    }
    // The physical binding distinguishes Homes, endpoints and any invocation-local
    // preparation. When a captured read transport (or canonical socket observation)
    // targets the exact canonical endpoint of a known Home, share one in-flight
    // identity currentness read across ambient, prepared, profile and socket callers.
    const transportKey = readTransport?.key;
    const resolvedCanonicalServerId = canonicalServerId ?? (request ? canonicalRequestServerIds.get(request) : undefined);
    const effectiveServerId = readTransport?.serverId ?? resolvedCanonicalServerId;
    const revision = getAccountEncryptionModeCacheRevision(effectiveServerId);
    const transportHome = effectiveServerId ? readAccountEncryptionHomeBinding(effectiveServerId) : null;
    const transportProfile = effectiveServerId ? getServerProfileById(effectiveServerId) : null;
    const canonicalEndpoint = transportProfile
        ? canonicalizeServerUrl(transportProfile.canonicalServerUrl ?? transportProfile.serverUrl)
        : '';
    const transportScope = readTransport ? readHttpConditionalTransportScope(readTransport) : null;
    const sharesCanonicalHomeRead = Boolean(
        transportHome
        && canonicalEndpoint
        && (
            (
                readTransport
                && transportScope?.credentialScopeKey === credScopeKey
                && canonicalizeServerUrl(transportScope.endpointUrl ?? '') === canonicalEndpoint
                && (!transportScope.runtimeOrigin || canonicalizeServerUrl(transportScope.runtimeOrigin) === canonicalEndpoint)
                && (transportScope.homeCarrierEndpointId ?? null) === null
            )
            || (!readTransport && resolvedCanonicalServerId)
        ),
    );
    const homeScopeId = transportHome?.portableIdentity ?? transportHome?.profileId ?? effectiveServerId ?? '';
    const physicalRequest: AccountEncryptionCurrentnessReadOptions['request'] = readTransport
        ? lendHttpConditionalTransportScope(
            (path, init, options) => readTransport.read(path, init, { ...options, recoveryRead: false }, bufferResponse),
            readTransport,
        )
        : request;
    const canonicalIdentityKey = sharesCanonicalHomeRead
        ? JSON.stringify(['home-identity-v1', homeScopeId, canonicalEndpoint, credScopeKey, revision])
        : null;
    const preSocketKey = sharesCanonicalHomeRead
        ? createHomeBootReadKey(homeScopeId, canonicalEndpoint, credScopeKey)
        : null;
    const realInvalidationAtStart = accountEncryptionRealInvalidationRevision;
    if (sharesCanonicalHomeRead && effectiveServerId && !canonicalServerId) {
        const connectingCtrl = preSocketKey ? connectingSocketBootControllers.get(preSocketKey) : undefined;
        const connectingWitness = connectingCtrl?.peekBootWitness()
            ?? (connectingCtrl ? await connectingCtrl.readSettledWitness(signal) : null);
        if (connectingWitness) {
            return connectingWitness;
        }
        const existingBinding = sync?.getAccountEncryptionObservationBinding(credentials, effectiveServerId) ?? null;
        if (
            existingBinding
            && existingBinding.isCurrent()
            && existingBinding.credentialScopeKey === credScopeKey
            && canonicalizeServerUrl(existingBinding.endpointUrl) === canonicalEndpoint
            && canonicalizeServerUrl(existingBinding.runtimeOrigin) === canonicalEndpoint
            && existingBinding.homeCarrierEndpointId === null
        ) {
            const bootWitness = resolveSocketBootWitnessController(existingBinding, credentials)?.peekBootWitness();
            if (bootWitness) {
                return bootWitness;
            }
            const settledWitness = await existingBinding.readWitness(signal).catch(error => {
                throwIfAborted(signal);
                if (!shouldFallbackFromObservationReadError(error)) throw error;
                return null;
            });
            if (settledWitness) return settledWitness;
        }
    }
    const result = await accountEncryptionIdentityReads.run(
        canonicalIdentityKey ?? JSON.stringify([transportKey, credScopeKey, revision]),
        physicalSignal => readAccountEncryptionCurrentness(credentials, { request: physicalRequest, signal: physicalSignal }, 'identity'),
        { scope: sharesCanonicalHomeRead ? homeScopeId : (readTransport?.scope ?? transportKey ?? request), signal },
    );
    if (
        preSocketKey
        && effectiveServerId
        && accountEncryptionRealInvalidationRevision === realInvalidationAtStart
    ) {
        const connectingCtrl = connectingSocketBootControllers.get(preSocketKey);
        const existingBinding = sync?.getAccountEncryptionObservationBinding(credentials, effectiveServerId) ?? null;
        if (connectingCtrl) {
            connectingCtrl.recordBootWitness(result);
        } else if (existingBinding) {
            resolveSocketBootWitnessController(existingBinding, credentials)?.recordBootWitness(result);
        } else if (seedSocketBootWitness) {
            preSocketBootWitnesses.set(preSocketKey, { scope: homeScopeId, witness: result });
        }
    }
    return result;
}

export async function fetchAccountEncryptionIdentity(
    credentials: AuthCredentials,
    options: AccountEncryptionIdentityReadOptions & Readonly<{
        usage: AccountEncryptionReadUsage;
        /** The containing finite operation already owns this identity admission. */
        readIdentity?: () => Promise<AccountEncryptionIdentity>;
    }>,
): Promise<AccountEncryptionIdentity> {
    throwIfAborted(options.signal);
    if (options.usage === 'identity' && options.readIdentity) return await options.readIdentity();
    const binding = options.usage === 'identity' ? options.request
        ? readAccountEncryptionObservationBinding(options.request, credentials)
        : sync?.getAccountEncryptionObservationBinding(credentials) ?? null : null;
    if (binding) {
        const bootCtrl = resolveSocketBootWitnessController(binding, credentials);
        const bootWitness = bootCtrl?.peekBootWitness();
        if (bootWitness) {
            return projectAccountEncryptionIdentity(bootWitness);
        }
        return await binding.read(options.signal);
    }
    return projectAccountEncryptionIdentity(options.usage === 'identity'
        ? await readPendingAccountEncryptionCurrentness(credentials, options)
        : await fetchAccountEncryptionCurrentness(credentials, options));
}

/**
 * A finite Session read borrows the settled socket identity. The Home reports both
 * facts and enforces persisted mode on each read and write CAS, so a fresh GET adds
 * no boundary here; the local downgrade admission stays. An unsettled observation
 * shares its one pending read, so a reconnect costs one read however many operations
 * arrive during it. A withdrawn observation or a failed read re-admits over the
 * operation's own HTTP request and credential.
 */
export async function fetchOperationAccountEncryptionIdentity(
    credentials: AuthCredentials,
    options: AccountEncryptionIdentityReadOptions,
): Promise<AccountEncryptionIdentity> {
    throwIfAborted(options.signal);
    const binding = options.request ? readAccountEncryptionObservationBinding(options.request, credentials)
        : sync?.getAccountEncryptionObservationBinding(credentials) ?? null;
    if (binding) {
        const peeked = binding.peek();
        if (peeked) {
            return peeked;
        }
        const bootCtrl = resolveSocketBootWitnessController(binding, credentials);
        if (bootCtrl?.isBootPhase()) {
            const bootWitness = bootCtrl.peekBootWitness();
            if (bootWitness) {
                return projectAccountEncryptionIdentity(bootWitness);
            }
            const witness = await readPendingAccountEncryptionCurrentness(credentials, options);
            bootCtrl.recordBootWitness(witness);
            return projectAccountEncryptionIdentity(witness);
        }
    }
    const settled = binding && await binding.read(options.signal).catch(error => {
        throwIfAborted(options.signal);
        if (!shouldFallbackFromObservationReadError(error)) throw error;
        return null;
    });
    if (!settled) return projectAccountEncryptionIdentity(await readPendingAccountEncryptionCurrentness(credentials, options));
    return settled;
}

/**
 * A read projection (opening already-stored content for display) borrows the
 * held Account observation's retained witness: mode and key changes arrive by
 * push and the Home refuses mismatched writes. Without a held observation, or
 * when it cannot settle, the operation reads once over its own request.
 */
export async function fetchBorrowedAccountEncryptionCurrentness(
    credentials: AuthCredentials,
    options: AccountEncryptionIdentityReadOptions = {},
): Promise<AccountEncryptionCurrentnessResponse> {
    throwIfAborted(options.signal);
    const binding = options.request ? readAccountEncryptionObservationBinding(options.request, credentials)
        : sync?.getAccountEncryptionObservationBinding(credentials) ?? null;
    if (binding) {
        const bootCtrl = resolveSocketBootWitnessController(binding, credentials);
        if (bootCtrl?.isBootPhase()) {
            const bootWitness = bootCtrl.peekBootWitness();
            if (bootWitness) {
                return bootWitness;
            }
            const witness = await readPendingAccountEncryptionCurrentness(credentials, options);
            bootCtrl.recordBootWitness(witness);
            return witness;
        }
    }
    const held = binding && await binding.readWitness(options.signal).catch(error => {
        throwIfAborted(options.signal);
        if (!shouldFallbackFromObservationReadError(error)) throw error;
        return null;
    });
    if (!held) return await readPendingAccountEncryptionCurrentness(credentials, options);
    return held;
}

async function readAccountEncryptionCurrentness(
    credentials: AuthCredentials,
    options: AccountEncryptionCurrentnessReadOptions,
    usage: AccountEncryptionReadUsage,
): Promise<AccountEncryptionCurrentnessResponse> {
    const currentness = await readReportedAccountEncryptionCurrentness(credentials, options, usage);
    const custody = readAccountE2eeCustody(credentials);
    if (currentness.encryptionOffStatement && custody !== 'absent') {
        fireAndForget(followEncryptionOffStatement(credentials, options, currentness.encryptionOffStatement),
            { tag: 'apiAccountEncryptionMode.followEncryptionOffStatement' });
    }
    admitReportedAccountMode({ reported: currentness.mode, custody });
    return currentness;
}

/** Another device turned encryption off. Its statement lets this one go on; the Home's report alone never does. */
async function followEncryptionOffStatement(
    credentials: AuthCredentials, options: AccountEncryptionCurrentnessReadOptions, ciphertext: string,
): Promise<void> {
    const serverId = options.request ? readHttpConditionalTransportScope(options.request)?.serverId : getActiveServerSnapshot().serverId;
    const profile = serverId ? getServerProfileById(serverId) : null;
    const accountId = tryReadAccountIdFromToken(credentials.token);
    if (!serverId || !profile?.serverIdentityId || !accountId || !holdsAccountE2eeMaterial(credentials)) return;
    const encryptionOffAtMs = readAccountEncryptionOffAtMsV1({ ciphertext, accountId, homeId: profile.serverIdentityId,
        material: resolveAccountScopedCryptoMaterialFromCredentials(credentials, true, true) });
    if (encryptionOffAtMs === null || encryptionOffAtMs <= (credentials.encryptionOffAtMs ?? -1)) return;
    const { followAccountEncryptionChange } = await import('@/sync/ops/account/accountE2eeMaterialCustody');
    await followAccountEncryptionChange({ credentials, target: { serverUrl: profile.serverUrl, serverId }, custody: 'historical', encryptionOffAtMs });
}

/**
 * The Home a captured request is bound to. A Home reached through a carrier or a client certificate is left out:
 * the request keeps only that route's id, and a Home upgraded from 0.2 is saved as a plain address.
 */
function readCapturedRepairHome(request: object) {
    const { serverId, endpointUrl, runtimeOrigin, homeCarrierEndpointId } = readHttpConditionalTransportScope(request) ?? {};
    if (!serverId || !endpointUrl || homeCarrierEndpointId) return null;
    return { serverId, serverUrl: endpointUrl, runtimeOrigin, generation: undefined, homeCarrier: null,
        serverIdentityId: getServerProfileById(serverId)?.serverIdentityId ?? null };
}

function readActiveRepairHome() {
    const active = getActiveServerSnapshot();
    return { ...active, homeCarrier: getActiveServerHomeCarrier(),
        serverIdentityId: getServerProfileById(active.serverId)?.serverIdentityId ?? null };
}

async function readReportedAccountEncryptionCurrentness(
    credentials: AuthCredentials,
    options: AccountEncryptionCurrentnessReadOptions,
    usage: AccountEncryptionReadUsage,
): Promise<AccountEncryptionCurrentnessResponse> {
    const request = options.request ?? serverFetch;
    const scope = resolveHttpConditionalScope({
        namespace: ACCOUNT_ENCRYPTION_CURRENTNESS_CACHE_NAMESPACE,
        credentials,
        accountId: tryReadAccountIdFromToken(credentials.token),
        request: options.request,
    });
    const cacheKey = buildHttpConditionalCacheKey(scope, ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1);
    const cached = readConditionalHttpCache<AccountEncryptionCurrentnessResponse>(cacheKey);
    const readCurrentness = async (ifNoneMatch?: string) => {
        let response: Response;
        try {
            response = await request(ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, {
                method: 'GET',
                headers: {
                    Authorization: `Bearer ${credentials.token}`,
                    'Content-Type': 'application/json',
                    ...(ifNoneMatch ? { 'If-None-Match': ifNoneMatch } : {}),
                },
                signal: options.signal,
            }, {
                includeAuth: false,
                retry: 'none',
                requestOrigin: {
                    owner: 'account-encryption',
                    purpose: usage === 'identity' ? 'read-identity' : 'fresh-authority',
                    callSite: 'sync/api/account/apiAccountEncryptionMode.ts#readReportedAccountEncryptionCurrentness',
                },
            });
        } catch (error) {
            const name = error && typeof error === 'object' && 'name' in error ? error.name : null;
            recordAccountEncryptionCurrentnessObservation({ event: 'http_rejected',
                errorClass: name === 'Error' || name === 'TypeError' || name === 'AbortError' ? name : 'unknown' });
            throw error;
        }
        if (!response.ok && response.status !== 304) recordAccountEncryptionCurrentnessObservation({ event: 'http_response', status: response.status });
        return response;
    };
    let response = await readCurrentness(cached?.etag);
    if (response.status === 304) {
        if (cached && readConditionalHttpCache<AccountEncryptionCurrentnessResponse>(cacheKey)?.etag === cached.etag) {
            const refreshedEtag = response.headers?.get?.('etag')?.trim();
            if (refreshedEtag && refreshedEtag !== cached.etag) {
                writeConditionalHttpCache(scope, cacheKey, { etag: refreshedEtag, value: cached.value });
            }
            return cloneAccountEncryptionCurrentnessResponse(cached.value);
        }
        if (cached) {
            deleteConditionalHttpCacheEntry(cacheKey);
            response = await readCurrentness(undefined);
        }
    }
    if (response.status === 304) {
        recordAccountEncryptionCurrentnessObservation({ event: 'http_response', status: response.status });
    }
    if (!response.ok) {
        if (response.status === 400 || response.status === 401 || response.status === 403 || response.status === 404) {
            deleteConditionalHttpCacheEntry(cacheKey);
        }
        if (response.status === 408 || response.status === 429 || response.status >= 500) {
            recordAccountEncryptionCurrentnessRefusal('http_response');
            throw new HappyError('Account encryption currentness is temporarily unavailable', true, {
                status: response.status, kind: 'server', code: 'account-encryption-currentness-unavailable',
            });
        }
        if (response.status === 400) {
            const recovery = AccountEncryptionCurrentnessErrorResponseSchema.safeParse(
                await response.clone().json().catch(() => null),
            );
            if (recovery.success) {
                // The repair answers only the Home this read asked. A captured request names its own Home and
                // never recovers through the independently selected one; without that address there is no repair.
                const target = recovery.data.recipientEnvelopeReadiness.reason === 'encryption_setup_required'
                    ? options.request ? readCapturedRepairHome(options.request) : readActiveRepairHome()
                    : null;
                if (target && 'secret' in credentials) {
                    const stored = target.serverUrl
                        ? await TokenStorage.getCredentialsForServerUrl(target.serverUrl, { serverId: target.serverId }).catch(() => null)
                        : null;
                    let secret: Uint8Array | null = null;
                    let expectedAccountId: string | null = null;
                    try {
                        secret = stored?.token === credentials.token && 'secret' in stored && stored.secret === credentials.secret
                            ? decodeBase64(credentials.secret, 'base64url')
                            : null;
                        expectedAccountId = parseToken(credentials.token);
                    } catch {
                        // Malformed retained material never becomes a recovery proof.
                    }
                    if (secret?.length === 32 && expectedAccountId && target.serverUrl) {
                        try {
                            const { authGetTokenAtEndpoint } = await import('@/auth/flows/getToken');
                            const { homeCarrier } = target;
                            // The missing-binding repair uses requireExistingAccount;
                            // compare the issued Account with the stored bearer below.
                            const repaired = await authGetTokenAtEndpoint({
                                endpointUrl: target.serverUrl,
                                ...(target.runtimeOrigin ? { runtimeOrigin: target.runtimeOrigin } : {}),
                                ...(homeCarrier ? { homeCarrier } : {}),
                                serverId: target.serverId,
                                ...(target.serverIdentityId ? { serverIdentityId: target.serverIdentityId } : {}),
                                addressAnchorUrl: target.serverUrl,
                                secret,
                                requireExistingAccount: true,
                                proofSuite: 'ed25519',
                                ...(options.signal ? { signal: options.signal } : {}),
                            });
                            const current = getActiveServerSnapshot();
                            if (
                                parseToken(repaired.token) === expectedAccountId
                                && (options.request || current.serverId === target.serverId
                                    && current.serverUrl === target.serverUrl
                                    && current.generation === target.generation)
                            ) {
                                response = await readCurrentness(undefined);
                            }
                        } catch {
                            throwIfAborted(options.signal);
                            // Keep the original typed recovery result when proof fails.
                        } finally {
                            secret.fill(0);
                        }
                    }
                }
                if (response.ok) {
                    const repaired = AccountEncryptionCurrentnessResponseSchema.safeParse(
                        await response.json().catch(() => null),
                    );
                    if (repaired.success) {
                        const repairedEtag = response.headers?.get?.('etag')?.trim();
                        writeConditionalHttpCache(
                            scope,
                            cacheKey,
                            repairedEtag
                                ? { etag: repairedEtag, value: cloneAccountEncryptionCurrentnessResponse(repaired.data) }
                                : null,
                        );
                        return repaired.data;
                    }
                }
                recordAccountEncryptionCurrentnessObservation({ event: 'http_readiness', code: recovery.data.recipientEnvelopeReadiness.reason });
                recordAccountEncryptionCurrentnessRefusal('readiness_response');
                throw new AccountEncryptionCurrentnessReadinessError(recovery.data.recipientEnvelopeReadiness);
            }
        }
        const explicitRefusal = await readHomeAdmissionExplicitRefusal(response).catch(() => null);
        recordAccountEncryptionCurrentnessRefusal('http_response');
        // An authentication refusal keeps its typed cause, as the mode route does.
        if (response.status === 401 || response.status === 403) {
            throw attachHomeAdmissionExplicitRefusal(new HappyError('Failed to load encryption setting', false, {
                status: response.status, kind: 'server', code: response.status === 401 ? 'unauthorized' : 'forbidden',
            }), explicitRefusal);
        }
        throw attachHomeAdmissionExplicitRefusal(new HappyError(
            'This server must be upgraded before changing account encryption',
            false,
            {
                status: response.status,
                kind: 'config',
                code: 'account-encryption-currentness-unavailable',
            },
        ), explicitRefusal);
    }
    const parsed =
        AccountEncryptionCurrentnessResponseSchema.safeParse(
            await response.json().catch(() => null),
        );
    if (!parsed.success) {
        deleteConditionalHttpCacheEntry(cacheKey);
        recordAccountEncryptionCurrentnessObservation({ event: 'http_response', status: response.status });
        recordAccountEncryptionCurrentnessRefusal('invalid_response');
        throw new HappyError(
            'This server returned incomplete account encryption currentness',
            false,
            {
                status: response.status,
                kind: 'server',
                code: 'account-encryption-currentness-unavailable',
            },
        );
    }
    const etag = response.headers?.get?.('etag')?.trim();
    writeConditionalHttpCache(
        scope,
        cacheKey,
        etag ? { etag, value: cloneAccountEncryptionCurrentnessResponse(parsed.data) } : null,
    );
    return parsed.data;
}

export async function fetchAccountEncryptionMode(
    credentials: AuthCredentials,
    opts: Readonly<{
        retry?: 'default' | 'none';
        onUnavailable?: (state: AccountEncryptionModeReadinessUnavailable) => void;
        /** Preserve the captured request's observation binding while cancelling this reader. */
        signal?: AbortSignal;
        /**
         * Explicit Home-targeted request transport. Reads never consult ambient
         * focus; identity usage may borrow only this request's admitted socket
         * observation, while authority usage makes one direct fresh attempt.
         */
        request?: (path: string, init?: RequestInit) => Promise<Response>;
        /** The captured Home carrier can share a finite identity read before socket admission. */
        readTransport?: CapturedServerReadTransport;
        /** Final disclosure/sealing checks retain a fresh HTTP authority point. */
        usage?: AccountEncryptionReadUsage;
        includeIdentity?: true;
    }> = {},
): Promise<AccountEncryptionModeResult> {
    throwIfAborted(opts.signal);
    const project = (identity: AccountEncryptionIdentity | AccountEncryptionCurrentnessResponse): AccountEncryptionModeResult => ({
        mode: identity.mode,
        updatedAt: identity.updatedAt,
        ...(opts.includeIdentity ? { identity: 'version' in identity ? projectAccountEncryptionIdentity(identity) : identity } : {}),
        ...(identity.pqEnrollmentAvailable ? { pqEnrollmentAvailable: true as const } : {}),
    });
    const binding = opts.usage !== 'fresh-authority' && (opts.usage === 'identity' || (!opts.request && opts.retry !== 'none'))
        ? opts.request ? readAccountEncryptionObservationBinding(opts.request, credentials)
            : sync?.getAccountEncryptionObservationBinding(credentials) ?? null
        : null;
    const capturedIdentity = opts.usage === 'identity' && opts.request !== undefined && opts.readTransport !== undefined;
    const freshIdentity = opts.usage === 'fresh-authority' && opts.includeIdentity === true;
    if (binding || capturedIdentity || freshIdentity) {
        const read = async () => {
            if (binding) {
                const bootWitness = resolveSocketBootWitnessController(binding, credentials)?.peekBootWitness();
                if (bootWitness) {
                    return project(bootWitness);
                }
                return project(await binding.read(opts.signal));
            }
            return project(freshIdentity
                ? await fetchAccountEncryptionCurrentness(credentials, opts)
                : await readPendingAccountEncryptionCurrentness(credentials, opts));
        };
        try {
            return !freshIdentity && !opts.request && !opts.signal && opts.retry !== 'none'
                ? await readSharedAccountEncryptionMode(credentials, read, project, opts.onUnavailable, opts.includeIdentity)
                : await read();
        } catch (error) {
            throwIfAborted(opts.signal);
            // 0.2 has the mode endpoint but no currentness push/read contract.
            // Preserve its direct mode admission; never downgrade an actual
            // unavailable, denied or malformed currentness observation.
            if (!(error instanceof HappyError && error.status === 404
                && error.code === 'account-encryption-currentness-unavailable')) throw error;
        }
    }
    const request = opts.request ?? (() => {
        const focusedRequest = createServerFetchForActiveServer();
        return (path: string, init?: RequestInit) => focusedRequest(path, init, { includeAuth: false });
    })();
    const run = async (): Promise<AccountEncryptionModeResponse> => {
        const response = await request(
            '/v1/account/encryption',
            {
                method: 'GET',
                signal: opts.signal,
                headers: {
                    Authorization: `Bearer ${credentials.token}`,
                    'Content-Type': 'application/json',
                },
            },
        );
        // Back-compat: older servers may not implement this endpoint. Fail closed to E2EE.
        if (response.status === 404) {
            return { mode: 'e2ee', updatedAt: 0 };
        }

        if (!response.ok) {
            if (response.status === 401) {
                const refusal = await readHomeAdmissionExplicitRefusal(response);
                throw attachHomeAdmissionExplicitRefusal(new HappyError('Failed to load encryption setting', false, {
                    status: response.status, kind: 'server', code: 'unauthorized',
                }), refusal);
            }
            const errorBody: unknown = await response.json().catch(() => null);
            if (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429) {
                throw new HappyError('Failed to load encryption setting', false, {
                    status: response.status,
                    kind: 'server',
                    code: response.status === 403 ? 'forbidden' : response.status === 400
                        && typeof errorBody === 'object'
                        && errorBody !== null
                        && 'error' in errorBody
                        && errorBody.error === 'account-encryption-recovery-required'
                        ? 'account-encryption-recovery-required'
                        : undefined,
                });
            }
            throw new HappyError(`Failed to load account encryption mode: ${response.status}`, true, {
                status: response.status, kind: 'server', code: 'account-encryption-mode-unavailable',
            });
        }

        const data: unknown = await response.json().catch(() => null);
        const parsed = AccountEncryptionModeResponseSchema.safeParse(data);
        if (!parsed.success) {
            throw new HappyError('Failed to parse account encryption mode response', false, {
                status: response.status, kind: 'server', code: 'account-encryption-mode-unavailable',
            });
        }
        return {
            mode: admitReportedAccountMode({
                reported: normalizeAccountEncryptionMode(parsed.data.mode),
                custody: readAccountE2eeCustody(credentials),
            }),
            updatedAt: normalizeUpdatedAt(parsed.data.updatedAt),
        };
    };

    if (opts.request && opts.usage === 'identity') {
        const scopeKey = `${resolveAuthCredentialsScopeKey(credentials)}\u0000${accountEncryptionModeCacheRevision}`;
        // Unbranded ordinary reads retain their exact callable lifetime at S2's
        // pending owner. Final authority and cursor witnesses never join them.
        return await accountEncryptionModeReads.run(scopeKey, run, { scope: opts.request });
    }
    if (opts.retry === 'none' || opts.request || opts.signal || opts.usage === 'fresh-authority') {
        return await run();
    }

    return await readSharedAccountEncryptionMode(credentials, run, project, opts.onUnavailable, opts.includeIdentity);
}

export type AccountEncryptionModeReadinessUnavailable = Readonly<{
    status: 'unavailable';
    reason: unknown;
    retrying: true;
}>;

/** One readiness retry owner for focused and exact-Home mounted Account reads. */
export async function readAccountEncryptionModeReadiness<T extends AccountEncryptionMode | AccountEncryptionModeResult>(
    run: () => Promise<T>,
    isCurrent: () => boolean,
    onUnavailable?: (state: AccountEncryptionModeReadinessUnavailable) => void,
): Promise<T> {
    const assertCurrent = () => {
        if (!isCurrent()) {
            throw new HappyError('Account encryption mode read retired', false, {
                kind: 'config', code: 'account-encryption-mode-read-retired',
            });
        }
    };
    let failureReported = false;
    const value = await backoffForever(async () => {
        assertCurrent();
        try {
            return await run();
        } catch (error) {
            assertCurrent();
            // A retry is ongoing work, not an unanswered initial read. Publish
            // the first failure once; retries keep that settled presentation.
            if (!failureReported) {
                failureReported = true;
                onUnavailable?.({ status: 'unavailable', reason: error, retrying: true });
            }
            throw error;
        }
    });
    assertCurrent();
    return value;
}

/** Preserve the incumbent mounted-readiness retry owner for fresh and observed reads alike. */
async function readSharedAccountEncryptionMode(
    credentials: AuthCredentials,
    run: () => Promise<AccountEncryptionModeResult>,
    project: (identity: AccountEncryptionIdentity) => AccountEncryptionModeResult,
    onUnavailable?: (state: AccountEncryptionModeReadinessUnavailable) => void,
    includeIdentity?: true,
): Promise<AccountEncryptionModeResult> {
    const target = getActiveServerSnapshot();
    const cacheKey = getAccountEncryptionModeScopeKey(credentials, target);
    const revision = getAccountEncryptionModeCacheRevision(target.serverId);
    const home = readAccountEncryptionHomeBinding(target.serverId);
    // A shared mode read is readiness, not a finite user operation. Transient
    // outages must recover without another mount/event; retirement stops retry
    // before it can send captured credentials to a successor Home or Account.
    const isScopeCurrent = () => cacheKey === getAccountEncryptionModeScopeKey(credentials);
    const isCurrent = () => isScopeCurrent() && revision === getAccountEncryptionModeCacheRevision(target.serverId);
    const key = `${cacheKey}\u0000${revision}${includeIdentity ? '\u0000identity' : ''}`;
    let failures = accountEncryptionModeReadFailures.get(key);
    if (!failures) {
        failures = { listeners: new Set() };
        accountEncryptionModeReadFailures.set(key, failures);
    }
    const publication = failures;
    if (onUnavailable) {
        publication.listeners.add(onUnavailable);
        if (publication.state) onUnavailable(publication.state);
    }
    try {
        return await accountEncryptionModeReads.run(key, async () => {
            const currentness = captureAccountEncryptionCurrentness(target.serverId);
            const publishUnavailable = (state: AccountEncryptionModeReadinessUnavailable) => {
                publication.state = state;
                for (const listener of publication.listeners) listener(state);
            };
            const isSameAccount = () => isScopeCurrent() && currentness.isCurrent();
            try {
                return await readAccountEncryptionModeReadiness(run, isCurrent, publishUnavailable);
            } catch (error) {
                if (!(error instanceof HappyError && error.code === 'account-encryption-mode-read-retired')
                    || !isSameAccount()) throw error;
                // A Sync socket can take over while the focused HTTP read is in flight.
                // Its observation owns the replacement witness for this same Account.
                const successor = sync?.getAccountEncryptionObservationBinding(credentials, target.serverId);
                if (!successor || !successor.isCurrent()) throw error;
                let identity: AccountEncryptionIdentity;
                try {
                    identity = await successor.read();
                } catch (successorError) {
                    if (isAccountModeDowngradeUnverifiedError(successorError)) throw successorError;
                    throw error;
                }
                if (!isSameAccount() || !successor.isCurrent()) throw error;
                return project(identity);
            } finally {
                currentness.dispose();
            }
        }, { scope: home?.profileId ?? target.serverId });
    } finally {
        if (onUnavailable) publication.listeners.delete(onUnavailable);
        if (accountEncryptionModeReadFailures.get(key) === publication) accountEncryptionModeReadFailures.delete(key);
    }
}

/**
 * The live admitted Account socket's identity, without issuing a request.
 */
export function getCachedAccountEncryptionMode(credentials: AuthCredentials, serverId?: string): AccountEncryptionMode | null {
    return sync?.getAccountEncryptionObservationBinding(credentials, serverId)?.peek()?.mode ?? null;
}

export async function updateAccountEncryptionMode(
    credentials: AuthCredentials,
    mode: AccountEncryptionMode,
    opts: Readonly<{ retry?: 'default' | 'none' }> = {},
): Promise<AccountEncryptionModeResult> {
    const target = getActiveServerSnapshot();
    const request = createServerFetchForActiveServer();
    const run = async (): Promise<AccountEncryptionModeResponse> => {
        const response = await request(
            '/v1/account/encryption',
            {
                method: 'PATCH',
                headers: {
                    Authorization: `Bearer ${credentials.token}`,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({ mode }),
            },
            { includeAuth: false },
        );

        if (!response.ok) {
            if (response.status === 404) {
                throw new HappyError('Encryption opt-out is not enabled on this server', false, { status: response.status, kind: 'config' });
            }
            if (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429) {
                throw new HappyError('Failed to update encryption setting', false, { status: response.status, kind: 'server' });
            }
            throw new Error(`Failed to update account encryption mode: ${response.status}`);
        }

        const data: unknown = await response.json();
        const parsed = AccountEncryptionModeResponseSchema.safeParse(data);
        if (!parsed.success) {
            throw new Error('Failed to parse account encryption mode response');
        }
        return {
            mode: normalizeAccountEncryptionMode(parsed.data.mode),
            updatedAt: normalizeUpdatedAt(parsed.data.updatedAt),
        };
    };

    if (opts.retry === 'none') {
        const result = await run();
        invalidateAccountEncryptionModeCache({ serverId: target.serverId });
        return result;
    }

    const result = await backoff(run);
    invalidateAccountEncryptionModeCache({ serverId: target.serverId });
    return result;
}
