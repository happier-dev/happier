import { isDemoRuntimeInstalled } from '@/sync/domains/state/demoRuntimeInstallation';
import { TokenStorage, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { resolveAuthCredentialsScopeKey } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import { isEmbedWindowContext } from '@/embed/isEmbedWindowContext';
import { getSyncSingleton } from '@/sync/runtime/getSyncSingleton';
import { admitHomeCredential, captureHomeCredentialReadSuccessor, subscribeHomeCredentialChange } from '@/sync/runtime/orchestration/homeAccountChange';
import {
    getServerProfileById,
    areServerProfileIdentifiersEquivalent,
    resolveServerProfileScopeIdForIdentifier,
    subscribeServerProfiles,
} from '@/sync/domains/server/serverProfiles';
import { parseToken } from '@/utils/auth/parseToken';
import { DEMO_UNAVAILABLE } from '@/sync/runtime/demoUnavailable';
import { captureExceptionIfEnabled } from '@/utils/system/sentry';
import { areServerAccountScopesEqual, createServerAccountScope, type ServerAccountScope, type ServerAccountScopeLifetime } from './serverAccountScope';

export type ServerCredentialAccountScopeResolution =
    | Readonly<{ kind: 'resolving' }>
    | Readonly<{ kind: 'unknown_home' }>
    /** `reason` names why no Account scope can ever bind here; absent means a device read failure worth retrying. */
    | Readonly<{ kind: 'unavailable'; reason?: typeof DEMO_UNAVAILABLE }>
    | Readonly<{ kind: 'signed_out' }>
    | Readonly<{ kind: 'bound'; scope: ServerAccountScope; credentialKey?: string; lifetime?: ServerAccountScopeLifetime & Readonly<{ revision: number }> }>;

type RetryListener = (serverId: string) => void;
const retryListeners = new Set<RetryListener>();

type BoundServerCredentialAccountScopeResolution = Extract<ServerCredentialAccountScopeResolution, { kind: 'bound' }>;

const accountLifetimes = new Map<string, {
    credentialKey: string | undefined;
    /** The credential read this lifetime was last confirmed by; absent once that credential is renewed. */
    resolution: BoundServerCredentialAccountScopeResolution | undefined;
    readonly lifetime: ServerAccountScopeLifetime;
    readonly retire: () => void;
}>();

let demoScope: Extract<ServerCredentialAccountScopeResolution, { kind: 'bound' }> | null = null;

export function registerDemoServerCredentialAccountScope(lifetime: ServerAccountScopeLifetime, revision: number): void {
    demoScope = { kind: 'bound', scope: lifetime.scope, lifetime: { ...lifetime, revision } };
}

const DEMO_SCOPE_UNAVAILABLE = Object.freeze({ kind: 'unavailable', reason: DEMO_UNAVAILABLE } as const);

export function readDemoServerCredentialAccountScope(serverId: string) {
    if (!isDemoRuntimeInstalled()) return null;
    return demoScope && areServerProfileIdentifiersEquivalent(demoScope.scope.serverId, serverId) && demoScope.lifetime?.isCurrent()
        ? demoScope : DEMO_SCOPE_UNAVAILABLE;
}

/** The last resolved credential still owns its display projections while a reader binds. */
export function readCurrentServerCredentialAccountScopeLifetime(serverId: string): ServerAccountScopeLifetime | null {
    const local = readDemoServerCredentialAccountScope(serverId);
    if (local) return local.kind === 'bound' ? local.lifetime ?? null : null;
    if (isEmbedWindowContext()) return null;
    const lifetime = accountLifetimes.get(resolveServerProfileScopeIdForIdentifier(serverId))?.lifetime;
    return lifetime?.isCurrent() ? lifetime : null;
}

/**
 * The settled credential read a new reader of this Home starts from while its own read confirms it.
 * It ends with the Account, the credential or the Home target, exactly like the lifetime that holds it.
 */
export function readCurrentServerCredentialAccountScopeResolution(
    serverId: string,
): BoundServerCredentialAccountScopeResolution | null {
    if (isDemoRuntimeInstalled() || isEmbedWindowContext()) return null;
    const known = accountLifetimes.get(resolveServerProfileScopeIdForIdentifier(serverId));
    return known?.resolution && known.lifetime.isCurrent() ? known.resolution : null;
}

/** Presentation can outlive a disconnected reader, for example inside a hidden Activity. */
export function readServerCredentialPresentationAccountId(
    serverId: string,
    reader: Readonly<{ accountId: string; isCurrent(): boolean }> | undefined,
): string | undefined {
    return reader?.isCurrent() ? reader.accountId : readCurrentServerCredentialAccountScopeLifetime(serverId)?.scope.accountId;
}

/** A resolved credential owns retained projections until its material or Home target changes. */
export function captureServerCredentialAccountScopeLifetime(
    resolution: Extract<ServerCredentialAccountScopeResolution, { kind: 'bound' }>,
): ServerAccountScopeLifetime {
    if (resolution.lifetime) return resolution.lifetime;
    const { scope } = resolution;
    const credentials = readBoundServerCredentials(resolution);
    if (!credentials && boundCredentialEvidence.has(resolution)) {
        return {
            scope,
            isCurrent: () => false,
            onRetire(cancel) { cancel(); return { dispose() {} }; },
        };
    }
    const credentialKey = credentials ? resolveAuthCredentialsScopeKey(credentials) : resolution.credentialKey;
    // Only a read of this device's own credential, not a caller's key, can start another reader.
    const confirmed = credentials && credentialKey === resolution.credentialKey ? resolution : undefined;
    const previous = accountLifetimes.get(scope.serverId);
    // A caller that brings only a key may still hold the sign-in this Account just exchanged; the credential
    // subscription below already decided whether the Account stayed.
    if (previous?.lifetime.isCurrent() && (previous.credentialKey === credentialKey
        || (!credentials && areServerAccountScopesEqual(previous.lifetime.scope, scope)))) {
        if (confirmed) previous.resolution = confirmed;
        return previous.lifetime;
    }
    previous?.retire();
    const serverUrl = getServerProfileById(scope.serverId)?.serverUrl;
    const callbacks = new Set<() => void>();
    let retired = false;
    function retire() {
        if (retired) return;
        retired = true;
        stopCredentials(); stopProfiles();
        if (accountLifetimes.get(scope.serverId)?.lifetime === lifetime) accountLifetimes.delete(scope.serverId);
        for (const callback of [...callbacks]) {
            try { callback(); } catch { /* One projection cannot prevent sibling retirement. */ }
        }
        callbacks.clear();
    }
    const lifetime: ServerAccountScopeLifetime = Object.freeze({
        scope,
        isCurrent: () => !retired,
        onRetire(callback: () => void) {
            if (retired) { callback(); return { dispose() {} }; }
            callbacks.add(callback);
            return { dispose() { callbacks.delete(callback); } };
        },
    });
    const entry = { credentialKey, resolution: confirmed, lifetime, retire };
    const stopCredentials = subscribeHomeCredentialChange((event, { accountLeft }) => {
        if (!areServerProfileIdentifiersEquivalent(event.serverId, scope.serverId)) return;
        if (accountLeft || !event.credentials) {
            retire();
            return;
        }
        // A proven key exchange keeps this Account but may give its sign-in a new scope key.
        entry.credentialKey = resolveAuthCredentialsScopeKey(event.credentials);
        entry.resolution = undefined;
    });
    const stopProfiles = subscribeServerProfiles(() => {
        if (getServerProfileById(scope.serverId)?.serverUrl !== serverUrl) retire();
    });
    accountLifetimes.set(scope.serverId, entry);
    return lifetime;
}

/**
 * Asks every live consumer of this Home's credential identity to read it again.
 * Only an `unavailable` (unreadable secure storage) resolution has anything to
 * gain from a re-read; the shared scope hook ignores the request otherwise.
 */
export function retryServerCredentialAccountScope(serverId: string): void {
    const canonicalServerId = resolveServerProfileScopeIdForIdentifier(serverId);
    if (!canonicalServerId) return;
    // A retry exists to read storage again; it must not join the read it is retrying.
    inFlightCredentialReads.delete(canonicalServerId);
    for (const listener of [...retryListeners]) {
        try {
            listener(canonicalServerId);
        } catch {
            // One consumer cannot prevent its siblings from re-reading.
        }
    }
}

export function subscribeServerCredentialAccountScopeRetry(listener: RetryListener): () => void {
    retryListeners.add(listener);
    return () => {
        retryListeners.delete(listener);
    };
}

/**
 * Every consumer hook and every profile refresh resolves again, so a persistent
 * storage failure is reported once per Home and error class until a read of
 * that Home succeeds.
 */
const reportedReadFailures = new Map<string, Set<string>>();

function reportReadFailureOnce(serverId: string, error: unknown): void {
    const errorClass = error instanceof Error ? error.name : typeof error;
    const reported = reportedReadFailures.get(serverId) ?? new Set<string>();
    if (reported.has(errorClass)) return;
    reported.add(errorClass);
    reportedReadFailures.set(serverId, reported);
    captureExceptionIfEnabled(error, {
        tags: { operation: 'resolve_server_credential_account_scope' },
        extra: { serverId },
    });
}


/**
 * A creation-only embed has no Session, so Sync holds no request context for it. Its host binding
 * admitted the requester (Home, Account and credential); the embed runtime publishes that
 * admission here, and it ends with the admitted credential's own lifetime.
 */
type AdmittedEmbedCreationRequester = Readonly<{
    serverId: string;
    accountId: string;
    credentials: AuthCredentials;
    revision: number;
    isCurrent(): boolean;
    onRetire: ServerAccountScopeLifetime['onRetire'];
}>;
let admittedEmbedCreationRequester: AdmittedEmbedCreationRequester | null = null;
let embedCreationRequesterRevision = 0;

export function admitEmbedCreationRequester(requester: Omit<AdmittedEmbedCreationRequester, 'revision'>): void {
    admittedEmbedCreationRequester = { ...requester, revision: ++embedCreationRequesterRevision };
}

function readAdmittedEmbedRequester() {
    const session = getSyncSingleton().getEmbedSessionRequestContext();
    if (session) return session;
    const creation = admittedEmbedCreationRequester;
    return creation?.isCurrent() ? creation : null;
}

/** Rebinds readers whenever the admitted requester is replaced; a Session and a creation admission never compare equal. */
export function readAdmittedEmbedRequesterRevision(): string | undefined {
    const session = getSyncSingleton().getEmbedSessionRequestContext();
    if (session) return `session:${session.revision}`;
    return admittedEmbedCreationRequester?.isCurrent() ? `creation:${admittedEmbedCreationRequester.revision}` : undefined;
}

/** The credential-backed identity shared by routed projections and React readers. */
export function resolveAdmittedEmbedServerCredentialAccountScope(
    serverId: string,
): Exclude<ServerCredentialAccountScopeResolution, Readonly<{ kind: 'resolving' }>> {
    const admitted = readAdmittedEmbedRequester();
    if (!admitted || admitted.serverId !== serverId || !admitted.isCurrent()) return { kind: 'unavailable' };
    const scope = createServerAccountScope(admitted.serverId, admitted.accountId);
    return scope ? { kind: 'bound', scope, credentialKey: resolveAuthCredentialsScopeKey(admitted.credentials), lifetime: {
        scope, revision: admitted.revision, isCurrent: admitted.isCurrent, onRetire: admitted.onRetire,
    } } : { kind: 'unavailable' };
}

type SettledServerCredentialAccountScopeResolution = Exclude<ServerCredentialAccountScopeResolution, Readonly<{ kind: 'resolving' }>>;

/**
 * Every reader of one Home waits on the same storage read while it is in flight. A settings screen
 * mounts one credential reader per setting; each paying its own read settled the screen's bindings
 * one per macrotask, so the whole screen rendered once per reader. A reader joins only an unsettled
 * read for this Home while its credential observation still holds. Retry starts a fresh vault read.
 */
const inFlightCredentialReads = new Map<string, Readonly<{
    serverUrl: string;
    result: Promise<SettledServerCredentialAccountScopeResolution>;
    readSuccessor: ReturnType<typeof captureHomeCredentialReadSuccessor>;
}>>();
/** Per-resolution credential binding (no cross-open TTL cache; GC'd with the resolution). */
const boundCredentialEvidence = new WeakMap<
    Extract<ServerCredentialAccountScopeResolution, { kind: 'bound' }>,
    Readonly<{
        credentials: AuthCredentials;
        serverUrl: string;
        readSuccessor: ReturnType<typeof captureHomeCredentialReadSuccessor>;
    }>
>();

export function readBoundServerCredentials(
    resolution: Extract<ServerCredentialAccountScopeResolution, { kind: 'bound' }>,
): AuthCredentials | undefined {
    const bound = boundCredentialEvidence.get(resolution);
    if (!bound || getServerProfileById(resolution.scope.serverId)?.serverUrl !== bound.serverUrl) return;
    const successor = bound.readSuccessor();
    if (!successor) return bound.credentials;
    if (!successor.accountLeft) return successor.credentials ?? undefined;
}

export function resolveServerCredentialAccountScope(
    serverId: string,
): Promise<SettledServerCredentialAccountScopeResolution> {
    const local = readDemoServerCredentialAccountScope(serverId);
    if (local) return Promise.resolve(local);
    if (isEmbedWindowContext()) {
        return Promise.resolve(resolveAdmittedEmbedServerCredentialAccountScope(serverId));
    }
    const canonicalServerId = resolveServerProfileScopeIdForIdentifier(serverId);
    const profile = getServerProfileById(canonicalServerId);
    if (!profile?.serverUrl?.trim()) return Promise.resolve({ kind: 'unknown_home' });
    const { serverUrl } = profile;
    const inFlight = inFlightCredentialReads.get(canonicalServerId);
    if (inFlight?.serverUrl === serverUrl) {
        // A newly arriving reader accepts the Home's current observation, including during its notification.
        const successor = inFlight.readSuccessor();
        return successor
            ? Promise.resolve(projectServerCredentialAccountScope(canonicalServerId, serverUrl, successor.credentials))
            : inFlight.result;
    }
    const readSuccessor = captureHomeCredentialReadSuccessor(canonicalServerId);
    const result = readHomeVault(canonicalServerId, serverUrl).then<SettledServerCredentialAccountScopeResolution>(credentials => {
        if (getServerProfileById(canonicalServerId)?.serverUrl !== serverUrl) return { kind: 'unknown_home' };
        const successor = readSuccessor();
        if (successor) {
            if (successor.accountLeft && successor.credentials) return { kind: 'unavailable' };
            return projectServerCredentialAccountScope(canonicalServerId, serverUrl, successor.credentials);
        }
        if (inFlightCredentialReads.get(canonicalServerId)?.result !== result || credentials === undefined) {
            return { kind: 'unavailable' };
        }
        return projectServerCredentialAccountScope(canonicalServerId, serverUrl, credentials, true);
    }).finally(() => {
        if (inFlightCredentialReads.get(canonicalServerId)?.result === result) inFlightCredentialReads.delete(canonicalServerId);
    });
    inFlightCredentialReads.set(canonicalServerId, { serverUrl, result, readSuccessor });
    return result;
}

async function readHomeVault(canonicalServerId: string, serverUrl: string): Promise<AuthCredentials | null | undefined> {
    try {
        const credentials = await TokenStorage.getCredentialsForServerUrl(serverUrl, {
            serverId: canonicalServerId,
            storageReadFailure: 'surface',
            requireConfirmedAbsence: true,
        });
        reportedReadFailures.delete(canonicalServerId);
        return credentials;
    } catch (error) {
        // An unreadable credential says nothing about whether an Account left.
        reportReadFailureOnce(canonicalServerId, error);
        return undefined;
    }
}

function projectServerCredentialAccountScope(
    canonicalServerId: string,
    serverUrl: string,
    credentials: AuthCredentials | null,
    observeVaultResult = false,
): SettledServerCredentialAccountScopeResolution {
    if (!credentials) {
        if (observeVaultResult) admitHomeCredential(canonicalServerId, null);
        return { kind: 'signed_out' };
    }
    try {
        const scope = createServerAccountScope(canonicalServerId, parseToken(credentials.token));
        if (!scope) return { kind: 'signed_out' };
        const bound = { kind: 'bound', scope, credentialKey: resolveAuthCredentialsScopeKey(credentials) } as const;
        // Publish an unseen change while this read can still serve its rebinding readers.
        if (observeVaultResult) admitHomeCredential(canonicalServerId, credentials);
        // A caller can capture this result after the Account that produced it has left.
        boundCredentialEvidence.set(bound, { credentials, serverUrl, readSuccessor: captureHomeCredentialReadSuccessor(canonicalServerId) });
        return bound;
    } catch {
        // A malformed credential cannot establish an Account binding.
        return { kind: 'signed_out' };
    }
}

// Process-global credential lifetimes: the test setup wipes persistent profile and
// credential backing before each test without emitting profile/credential mutations,
// so retire held lifetimes here to cascade teardown through their canonical onRetire owners.
(globalThis as unknown as { [key: symbol]: Map<string, () => void> | undefined })[Symbol.for('happier.vitest.testResets')]
    ?.set('serverCredentialAccountScope.accountLifetimes', () => {
        for (const entry of [...accountLifetimes.values()]) entry.retire();
        inFlightCredentialReads.clear();
        reportedReadFailures.clear();
    });
