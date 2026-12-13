import { isDemoRuntimeInstalled } from '@/sync/domains/state/demoRuntimeInstallation';
import { TokenStorage, subscribeHomeCredentialMutations, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { resolveAuthCredentialsScopeKey } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import { isEmbedWindowContext } from '@/embed/isEmbedWindowContext';
import { getSyncSingleton } from '@/sync/runtime/getSyncSingleton';
import {
    getServerProfileById,
    areServerProfileIdentifiersEquivalent,
    resolveServerProfileScopeIdForIdentifier,
    subscribeServerProfiles,
} from '@/sync/domains/server/serverProfiles';
import { parseToken } from '@/utils/auth/parseToken';
import { DEMO_UNAVAILABLE } from '@/sync/runtime/demoUnavailable';
import { captureExceptionIfEnabled } from '@/utils/system/sentry';
import { createServerAccountScope, type ServerAccountScope, type ServerAccountScopeLifetime } from './serverAccountScope';

export type ServerCredentialAccountScopeResolution =
    | Readonly<{ kind: 'resolving' }>
    | Readonly<{ kind: 'unknown_home' }>
    /** `reason` names why no Account scope can ever bind here; absent means a device read failure worth retrying. */
    | Readonly<{ kind: 'unavailable'; reason?: typeof DEMO_UNAVAILABLE }>
    | Readonly<{ kind: 'signed_out' }>
    | Readonly<{ kind: 'bound'; scope: ServerAccountScope; credentialKey?: string; lifetime?: ServerAccountScopeLifetime & Readonly<{ revision: number }> }>;

type RetryListener = (serverId: string) => void;
const retryListeners = new Set<RetryListener>();

const accountLifetimes = new Map<string, Readonly<{
    credentialKey: string | undefined;
    lifetime: ServerAccountScopeLifetime;
    retire(): void;
}>>();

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
    const { scope, credentialKey } = resolution;
    const previous = accountLifetimes.get(scope.serverId);
    if (previous && previous.credentialKey === credentialKey && previous.lifetime.isCurrent()) return previous.lifetime;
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
    const stopCredentials = subscribeHomeCredentialMutations(event => {
        if (!areServerProfileIdentifiersEquivalent(event.serverId, scope.serverId)) return;
        if (event.kind === 'credentials_removed' || !event.credentials
            || resolveAuthCredentialsScopeKey(event.credentials) !== credentialKey) retire();
    });
    const stopProfiles = subscribeServerProfiles(() => {
        if (getServerProfileById(scope.serverId)?.serverUrl !== serverUrl) retire();
    });
    accountLifetimes.set(scope.serverId, { credentialKey, lifetime, retire });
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
    inFlightCredentialReads.clear();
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
 * one per macrotask, so the whole screen rendered once per reader. Only an unsettled read is shared
 * (storage reads settle, so joining one cannot strand a later reader), and a credential change or a
 * retry forgets it, so a read begun before the change is never handed to a reader after it.
 */
const inFlightCredentialReads = new Map<string, Promise<SettledServerCredentialAccountScopeResolution>>();
/** Per-resolution credential binding (no cross-open TTL cache; GC'd with the resolution). */
const boundResolutionCredentials = new WeakMap<
    Extract<ServerCredentialAccountScopeResolution, { kind: 'bound' }>,
    AuthCredentials
>();

export function readBoundServerCredentials(
    resolution: Extract<ServerCredentialAccountScopeResolution, { kind: 'bound' }>,
): AuthCredentials | undefined {
    return boundResolutionCredentials.get(resolution);
}

subscribeHomeCredentialMutations(() => inFlightCredentialReads.clear());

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
    const readKey = JSON.stringify([canonicalServerId, profile.serverUrl]);
    const inFlight = inFlightCredentialReads.get(readKey);
    if (inFlight) return inFlight;
    const read: Promise<SettledServerCredentialAccountScopeResolution> =
        readServerCredentialAccountScope(canonicalServerId, profile.serverUrl).finally(() => {
            if (inFlightCredentialReads.get(readKey) === read) inFlightCredentialReads.delete(readKey);
        });
    inFlightCredentialReads.set(readKey, read);
    return read;
}

async function readServerCredentialAccountScope(
    canonicalServerId: string,
    serverUrl: string,
): Promise<SettledServerCredentialAccountScopeResolution> {
    let credentials: Awaited<ReturnType<typeof TokenStorage.getCredentialsForServerUrl>>;
    try {
        credentials = await TokenStorage.getCredentialsForServerUrl(serverUrl, {
            serverId: canonicalServerId,
            storageReadFailure: 'surface',
        });
    } catch (error) {
        // A secure-storage failure says nothing about whether a credential is
        // present. Keep it distinct from a confirmed absent credential so a
        // caller never turns a device read failure into a sign-out claim.
        reportReadFailureOnce(canonicalServerId, error);
        return { kind: 'unavailable' };
    }
    reportedReadFailures.delete(canonicalServerId);
    try {
        const scope = createServerAccountScope(
            canonicalServerId,
            credentials ? parseToken(credentials.token) : null,
        );
        if (scope && credentials) {
            const bound: Extract<ServerCredentialAccountScopeResolution, { kind: 'bound' }> = {
                kind: 'bound',
                scope,
                credentialKey: resolveAuthCredentialsScopeKey(credentials),
            };
            boundResolutionCredentials.set(bound, credentials);
            return bound;
        }
        return { kind: 'signed_out' };
    } catch {
        // A malformed credential cannot establish an Account binding.
        return { kind: 'signed_out' };
    }
}
