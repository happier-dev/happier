import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
const LOCALE_DATE_TIME_OPTIONS: Intl.DateTimeFormatOptions = Object.freeze({
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
});
import type {
    ProviderAccountUsageRecordId} from '@happier-dev/protocol/connect/account-usage-primitives';
import type {
    QualifiedConnectedAccountRef} from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import type {
    QualifiedConnectedAccountQuotaSnapshotV4,
} from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { t } from '@/text';
import { isProviderAccountUsageIdentityMatch, type ProviderAccountUsageOrganizationContext } from '@happier-dev/protocol/connect/accountUsage';
import { sameQualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import { readRegisteredStorageState, subscribeRegisteredStorageState } from '@/sync/domains/state/storageStateReaderBridge';
import { getConnectedServiceUsageIdentity } from './connectedServiceRegistry';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { parseToken } from '@/utils/auth/parseToken';
import { HappyError } from '@/utils/errors/errors';

import {
    readConnectedServiceSettingsErrorCode,
    resolveConnectedServiceSettingsErrorMessage,
} from '@/components/settings/connectedServices/connectedServiceSettingsErrors';
import { observeUsageProjection } from '@/sync/api/account/usageQueryInvalidation';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { canRetainUsageReadFailure } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import { readQuotaProfileChanges } from './quotaProfileChanges';
import { resolveAuthCredentialsScopeKey } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import { presentConnectedServiceQuotaFreshness, quotaPresentationDeadlineMs } from './presentConnectedServiceQuotaFreshness';
import { quotaResetOfferIsDefinitivelyAbsent } from './connectedServiceQuotaResetOffers';

import {
    readQualifiedConnectedAccountQuota,
    readQualifiedConnectedAccountQuotaCredentialContext,
    refreshQualifiedConnectedAccountQuota,
    type QualifiedConnectedAccountQuotaTransportContext,
} from '@/sync/api/account/qualifiedConnectedAccountQuotaTransport';

export type QualifiedQuotaSnapshotStoreContext =
    QualifiedConnectedAccountQuotaTransportContext & Readonly<{
        credentialScope: string;
    }>;

export type QualifiedQuotaSnapshotStoreEntry = Readonly<{
    snapshot: QualifiedConnectedAccountQuotaSnapshotV4 | null;
    usageRecordId: ProviderAccountUsageRecordId | null;
    supported: boolean | null;
    loading: boolean;
    refreshing: boolean;
    error: string | null;
    /** Active provider retry deadline from the retained observation. */
    backoffRetryAtMs: number | null;
    /** A read has completed (with or without a snapshot): "no snapshot" is then an answer, not a wait. */
    read: boolean;
}>;

type InternalEntry = {
    snapshot: QualifiedConnectedAccountQuotaSnapshotV4 | null;
    usageRecordId: ProviderAccountUsageRecordId | null;
    supported: boolean | null;
    loading: boolean;
    refreshing: boolean;
    error: string | null;
    /** Credential scope this entry was last retained for; drives eviction. */
    credentialScope: string | null;
    producerRefreshPending: boolean;
    loadAttempted: boolean;
    loadPromise: Promise<ProviderAccountUsageRecordId | null> | null;
    refreshPromise: Promise<void> | null;
    refreshSinceFetchedAt: number | null;
    nextFetchAtMs: number;
    retainCount: number;
    observation: ReturnType<typeof observeUsageProjection> | null;
    pollContext: QualifiedQuotaSnapshotStoreContext | null;
    view: QualifiedQuotaSnapshotStoreEntry;
    publishedAtMs: number;
};

const EMPTY_VIEW: QualifiedQuotaSnapshotStoreEntry = Object.freeze({
    snapshot: null,
    usageRecordId: null,
    supported: null,
    loading: false,
    refreshing: false,
    error: null,
    backoffRetryAtMs: null,
    read: false,
});

/** Reading usage changes nothing: an unexplained failure says usage couldn't refresh, never that a change failed. */
const USAGE_READ = { phase: 'usage' } as const;
const entries = new Map<string, InternalEntry>();
const listenersByKey = new Map<string, Set<() => void>>();
let detachProfileChanges: (() => void) | null = null;

function clearSnapshot(entry: InternalEntry): void {
    entry.snapshot = null;
    entry.usageRecordId = null;
}

function retirePendingReads(entry: InternalEntry): void {
    // The existing promise identity fences both old reads and refresh intents.
    entry.loadPromise = null;
    entry.refreshPromise = null;
    entry.loading = false;
    entry.refreshing = false;
    entry.producerRefreshPending = false;
    entry.refreshSinceFetchedAt = null;
}

function ensureProfileChanges(): void {
    if (detachProfileChanges) return;
    let previous = readRegisteredStorageState()?.profile;
    detachProfileChanges = subscribeRegisteredStorageState(state => {
        const next = state.profile;
        if (next === previous) return;
        const old = previous;
        previous = next;
        if (old?.connectedAccountsV4 === next.connectedAccountsV4) return;
        const readChange = readQuotaProfileChanges(old?.connectedAccountsV4 ?? [], next.connectedAccountsV4);
        for (const [key, entry] of entries) {
            const context = entry.pollContext;
            if (!context || state.profileScope?.serverId !== (context.accountRead?.accountLifetime.scope.serverId ?? context.serverBasis.serverId)
                || state.profileScope.accountId !== parseToken(context.credentials.token)) continue;
            const change = readChange(context.ref);
            if (!change) continue;
            const { before, after } = change;
            const requiresOrganization = getConnectedServiceUsageIdentity(context.ref.service)?.requiredContext === 'organization'
                || Boolean(entry.snapshot?.providerOrganizationId || before?.providerIdentity?.organizationId || after?.providerIdentity?.organizationId);
            const replacementIdentityUnknown = before?.credentialRevision !== after?.credentialRevision
                && (!after?.providerIdentity?.accountId || requiresOrganization && !after.providerIdentity.organizationId);
            if (before?.providerIdentity?.accountId === after?.providerIdentity?.accountId
                && (!requiresOrganization || before?.providerIdentity?.organizationId === after?.providerIdentity?.organizationId)
                && Boolean(before) === Boolean(after) && !replacementIdentityUnknown) continue;
            clearSnapshot(entry);
            retirePendingReads(entry);
            entry.loadAttempted = false;
            entry.error = null;
            publish(key, entry);
            entry.observation?.invalidate();
        }
    }, { profile: true });
}

export function buildQualifiedQuotaCredentialScope(
    credentials: QualifiedQuotaSnapshotStoreContext['credentials'],
    serverBasis: QualifiedQuotaSnapshotStoreContext['serverBasis'],
): string {
    return [serverBasis.serverId, String(serverBasis.generation), resolveAuthCredentialsScopeKey(credentials)].join('\u0000');
}

export function buildQualifiedQuotaSnapshotScopeKey(
    context: Pick<
        QualifiedQuotaSnapshotStoreContext,
        'credentialScope' | 'ref' | 'serverBasis' | 'accountRead'
    >,
): string {
    return JSON.stringify([
        context.credentialScope,
        ...(context.accountRead ? [] : [context.serverBasis.serverId, context.serverBasis.generation]),
        context.ref.service.pluginId,
        context.ref.service.localId,
        context.ref.accountId,
    ]);
}

function getOrCreateEntry(key: string): InternalEntry {
    const existing = entries.get(key);
    if (existing) return existing;
    const created: InternalEntry = {
        snapshot: null,
        usageRecordId: null,
        supported: null,
        loading: false,
        refreshing: false,
        error: null,
        credentialScope: null,
        producerRefreshPending: false,
        loadAttempted: false,
        loadPromise: null,
        refreshPromise: null,
        refreshSinceFetchedAt: null,
        nextFetchAtMs: 0,
        retainCount: 0,
        observation: null,
        pollContext: null,
        view: EMPTY_VIEW,
        publishedAtMs: Date.now(),
    };
    entries.set(key, created);
    ensureProfileChanges();
    return created;
}

/** The timestamp shown in provider retry notices. */
export function formatQualifiedQuotaRetryAtMs(timestampMs: number): string {
    return formatWithCachedDateTimeFormatter(timestampMs, undefined, LOCALE_DATE_TIME_OPTIONS);
}

function readProviderBackoffRetryAtMs(snapshot: QualifiedConnectedAccountQuotaSnapshotV4 | null): number | undefined {
    return snapshot?.diagnostics?.find(diagnostic => diagnostic.kind === 'provider_http'
        && diagnostic.code === 'provider_backoff' && diagnostic.retryAtMs !== undefined)?.retryAtMs;
}

function publish(key: string, entry: InternalEntry): void {
    const nowMs = Date.now();
    if (sameStrictJsonValue(entry.snapshot, entry.view.snapshot)) entry.snapshot = entry.view.snapshot;
    const retryAtMs = readProviderBackoffRetryAtMs(entry.snapshot);
    const backoffRetryAtMs = retryAtMs !== undefined && retryAtMs > nowMs ? retryAtMs : null;
    const next = {
        snapshot: entry.snapshot,
        usageRecordId: entry.usageRecordId,
        supported: entry.supported,
        loading: entry.loading,
        refreshing: entry.refreshing || entry.producerRefreshPending,
        error: backoffRetryAtMs === null ? entry.error : t('connectedServices.errors.quotaRefreshRetryAt', {
            error: t('connectedServices.errors.quotaRefreshRateLimited'),
            time: formatQualifiedQuotaRetryAtMs(backoffRetryAtMs),
        }),
        backoffRetryAtMs,
        read: entry.loadAttempted && !entry.loading,
    };
    // The observer also publishes the time-derived stale transition without a GET.
    const wasStale = presentConnectedServiceQuotaFreshness(entry.view.snapshot, entry.publishedAtMs).staleSince !== null;
    const isStale = presentConnectedServiceQuotaFreshness(entry.snapshot, nowMs).staleSince !== null;
    if (entry.view.snapshot === next.snapshot && sameStrictJsonValue(entry.view, next) && wasStale === isStale) return;
    entry.view = Object.freeze(next);
    entry.publishedAtMs = nowMs;
    const listeners = listenersByKey.get(key);
    if (!listeners) return;
    for (const listener of listeners) listener();
}

function hasPollingDemand(key: string, entry: InternalEntry): boolean {
    // Cached surfaces do not poll normally; an explicit refresh stays live while observed.
    return entry.retainCount > 0 || (entry.refreshing && (listenersByKey.get(key)?.size ?? 0) > 0);
}

function reconcilePolling(key: string, initialReadCompleted?: boolean): void {
    const entry = entries.get(key);
    if (!entry) return;
    const context = entry.pollContext;
    if (!hasPollingDemand(key, entry) || !context) {
        entry.observation?.dispose();
        entry.observation = null;
        return;
    }
    if (!entry.observation) entry.observation = observeUsageProjection({
        serverId: context.accountRead?.accountLifetime.scope.serverId ?? context.serverBasis.serverId,
        initialReadCompleted: initialReadCompleted ?? Boolean(entry.view.read && entry.snapshot
            && entry.error === null && !entry.producerRefreshPending
            && presentConnectedServiceQuotaFreshness(entry.snapshot, Date.now()).staleSince === null),
        readRecordId: () => entry.usageRecordId,
        read: recordId => {
            entry.loadAttempted = true;
            return runLoad(key, context, false, recordId);
        },
        busy: () => Boolean(entry.loadPromise || entry.refreshPromise),
        nextReadAtMs: () => entry.nextFetchAtMs,
        nextWake: () => {
            const now = Date.now();
            const staleAtMs = quotaPresentationDeadlineMs(entry.snapshot) ?? 0;
            const retryAtMs = entry.view.backoffRetryAtMs ?? 0;
            const presentationAtMs = Math.min(staleAtMs > now ? staleAtMs : Infinity, retryAtMs > now ? retryAtMs : Infinity);
            // A retained view can request the rollover through the same admission as Refresh.
            // Loading a cached or addressed read-only view does not request provider work.
            const refreshContext = entry.pollContext;
            if (refreshContext && !refreshContext.accountRead && entry.retainCount > 0 && !entry.refreshing && !entry.producerRefreshPending) {
                let nextResetAtMs = Infinity;
                for (const meter of entry.snapshot?.meters ?? []) {
                    const resetAtMs = meter.resetsAt;
                    if (meter.status !== 'ok' || resetAtMs === null || resetAtMs <= now || resetAtMs < retryAtMs) continue;
                    nextResetAtMs = Math.min(nextResetAtMs, resetAtMs);
                }
                if (Number.isFinite(nextResetAtMs) && nextResetAtMs <= presentationAtMs) {
                    return { atMs: nextResetAtMs, run: () => { void refreshQualifiedQuotaSnapshot(key, refreshContext, { automatic: true }); } };
                }
            }
            return { atMs: presentationAtMs, run: () => publish(key, entry) };
        },
    });
    entry.observation.reconcile();
}
/**
 * Drops cached entries that belong to a superseded credential scope.
 *
 * A retained entry is what preserves last-known-good across an unmount, so an
 * entry is never dropped while its scope is the one in use. Once a re-login,
 * server switch, or generation bump makes a different scope active, the old
 * scope's keys can never be read again, so its unretained entries are released
 * instead of being stranded for the session lifetime.
 */
function evictEntriesOutsideCredentialScope(
    activeCredentialScope: string,
): void {
    for (const [key, entry] of entries) {
        if (hasPollingDemand(key, entry)) continue;
        if (entry.credentialScope === activeCredentialScope) continue;
        entry.observation?.dispose();
        entries.delete(key);
    }
}

async function runLoad(
    key: string,
    context: QualifiedQuotaSnapshotStoreContext,
    credentialMutation = false,
    recordId?: ProviderAccountUsageRecordId,
): Promise<ProviderAccountUsageRecordId | null> {
    if (context.accountRead && !context.accountRead.accountLifetime.isCurrent()) return null;
    const entry = getOrCreateEntry(key);
    if (entry.loadPromise) return entry.loadPromise;
    entry.loading = !entry.view.read || entry.refreshing;
    // A background read has no new settled answer until its response arrives.
    if (entry.loading) entry.error = null;
    publish(key, entry);

    const promise = Promise.resolve().then(async () => {
        const isOwned = () => entries.get(key) === entry && entry.loadPromise === promise;
        const isCurrent = () => isOwned() && (context.accountRead?.accountLifetime.isCurrent() ?? true);
        let credentialReadCompleted = false;
        try {
            let currentIdentity: ProviderAccountUsageOrganizationContext | null = null;
            const usageIdentity = getConnectedServiceUsageIdentity(context.ref.service) ?? undefined;
            const requiresAccountAndOrganization = usageIdentity?.requiredContext === 'organization';
            const requiresOrganization = requiresAccountAndOrganization || Boolean(entry.snapshot?.providerOrganizationId);
            const quotaRead = credentialMutation ? undefined : readQualifiedConnectedAccountQuota(context, recordId);
            // The credential still decides whether the quota can be used. Observe the
            // network failure even when a missing or retired credential ends this load.
            void quotaRead?.catch(() => undefined);
            if (requiresOrganization || credentialMutation) {
                currentIdentity = await readQualifiedConnectedAccountQuotaCredentialContext(context);
                if (!isCurrent()) return null;
                credentialReadCompleted = true;
                // An opaque unknown-user observation may be valid generally; it
                // cannot establish continuity after a known credential replacement.
                if (entry.snapshot && (credentialMutation && !currentIdentity.providerAccountId
                    || !isProviderAccountUsageIdentityMatch(entry.snapshot, currentIdentity, usageIdentity))) {
                    clearSnapshot(entry);
                    publish(key, entry);
                }
            }
            if (credentialMutation) {
                // Authentication already succeeded. Only establish its identity here;
                // quota acquisition remains with the existing observed load lifecycle.
                entry.nextFetchAtMs = Number.POSITIVE_INFINITY;
                if (!entry.snapshot) {
                    entry.loadAttempted = false;
                    entry.observation?.invalidate();
                }
                return null;
            }
            const missingRequiredIdentity = requiresOrganization && (!currentIdentity?.providerOrganizationId
                || (requiresAccountAndOrganization && !currentIdentity.providerAccountId));
            const read = missingRequiredIdentity ? null : await quotaRead;
            if (!isCurrent()) return null;
            let snapshot = read?.snapshot ?? null;
            if (snapshot?.providerOrganizationId && !requiresOrganization) {
                currentIdentity = await readQualifiedConnectedAccountQuotaCredentialContext(context);
                if (!isCurrent()) return null;
                credentialReadCompleted = true;
                if (entry.snapshot && !isProviderAccountUsageIdentityMatch(entry.snapshot, currentIdentity, usageIdentity)) clearSnapshot(entry);
            }
            let admitted = true;
            if (snapshot && !isProviderAccountUsageIdentityMatch(snapshot, currentIdentity, usageIdentity)) {
                admitted = false;
                snapshot = null;
                clearSnapshot(entry);
            }
            entry.snapshot = snapshot ?? (entry.refreshing ? entry.snapshot : null);
            entry.usageRecordId = admitted ? read?.recordId ?? (entry.refreshing ? entry.usageRecordId : null) : null;
            const diagnostic = read?.diagnostics?.find((value) => value.kind === 'provider_http');
            // The producer removes this fact when acquisition settles, including
            // writes that preserve the snapshot's material and timestamp.
            entry.producerRefreshPending = read?.refreshRequestedAt !== undefined;
            // An absent producer observation says nothing about quota capability.
            // Manual refresh still goes through the canonical runtime admission.
            if (snapshot) entry.supported = true;
            entry.error = null;
            // Timed provider backoff is presented from the retained observation. Other failures answer
            // an explicit refresh or explain missing usage. Background failures otherwise keep the meters.
            // Pending reads still describe the preceding acquisition. Keep the
            // current intent until its producer settles and supplies its cause.
            if (read?.status === 'error' && !entry.producerRefreshPending && snapshot?.state !== 'not_loaded'
                && (entry.refreshSinceFetchedAt !== null || !snapshot?.meters.length)) {
                // Provider messages, headers and status codes stay diagnostic-only, never user-facing copy.
                const error = diagnostic?.code
                    ? resolveConnectedServiceSettingsErrorMessage({ code: diagnostic.code }, USAGE_READ)
                    : t('connectedServices.errors.quotaRefreshFailed');
                // A retry time already past is no guidance; the next read says what is true then.
                if (readProviderBackoffRetryAtMs(snapshot) !== undefined) {
                    // Without meters, the read remains unavailable even after the retry window ends.
                    entry.error = snapshot?.meters.length ? null : error;
                } else {
                    entry.error = typeof diagnostic?.retryAtMs === 'number' && diagnostic.retryAtMs > Date.now()
                        ? t('connectedServices.errors.quotaRefreshRetryAt', {
                            error,
                            time: formatQualifiedQuotaRetryAtMs(diagnostic.retryAtMs),
                        })
                        : error;
                }
            }
            entry.nextFetchAtMs = Number.POSITIVE_INFINITY;
            if (entry.refreshSinceFetchedAt !== null && read && !entry.producerRefreshPending) {
                entry.refreshing = false;
                entry.refreshSinceFetchedAt = null;
            }
            return admitted ? read?.recordId ?? null : null;
        } catch (error) {
            if (!isCurrent()) return null;
            // A connected receipt proves a new credential, but an unreadable replacement
            // context is unknown. Ordinary background read failures retain verified data.
            if (credentialMutation && !credentialReadCompleted) clearSnapshot(entry);
            if (error instanceof HappyError) {
                const accessRefused = error.status === 401 || error.status === 403;
                if (accessRefused) entry.supported = false;
                if (accessRefused || !canRetainUsageReadFailure(error.code)) clearSnapshot(entry);
            }
            entry.producerRefreshPending = false;
            entry.error = resolveConnectedServiceSettingsErrorMessage(error, USAGE_READ);
            entry.nextFetchAtMs = Number.POSITIVE_INFINITY;
            return null;
        } finally {
            if (isOwned()) {
                entry.loading = false;
                if (entry.refreshSinceFetchedAt !== null && entry.error) {
                    entry.refreshing = false;
                    entry.refreshSinceFetchedAt = null;
                }
                entry.loadPromise = null;
                publish(key, entry);
                entry.observation?.reconcile();
            }
        }
    });
    entry.loadPromise = promise;
    return promise;
}

export function getQualifiedQuotaSnapshotEntry(
    key: string | null,
): QualifiedQuotaSnapshotStoreEntry {
    if (!key) return EMPTY_VIEW;
    return entries.get(key)?.view ?? EMPTY_VIEW;
}

/** Consume the exact current qualified observation without acquiring quota or retaining a view. */
export function readUnavailableQualifiedQuotaResetObservation(
    key: string,
    now: number,
    providerCreditId?: string,
): number | null {
    const { snapshot, refreshing, error } = getQualifiedQuotaSnapshotEntry(key);
    if (!snapshot?.recoveryCredits || refreshing || error) return null;
    const { fetchedAt, staleSince } = presentConnectedServiceQuotaFreshness(snapshot, now);
    return fetchedAt !== null && staleSince === null
        && quotaResetOfferIsDefinitivelyAbsent(snapshot.recoveryCredits, now, providerCreditId) ? fetchedAt : null;
}

export function subscribeQualifiedQuotaSnapshotEntry(
    key: string | null,
    listener: () => void,
): () => void {
    if (!key) return () => {};
    let listeners = listenersByKey.get(key);
    if (!listeners) {
        listeners = new Set();
        listenersByKey.set(key, listeners);
    }
    listeners.add(listener);
    return () => {
        listeners?.delete(listener);
        if (listeners?.size === 0) listenersByKey.delete(key);
        const entry = entries.get(key);
        if (entry && !hasPollingDemand(key, entry)) {
            entry.refreshSinceFetchedAt = null;
            entry.refreshing = false;
            publish(key, entry);
            reconcilePolling(key);
        }
    };
}

/** Read an account's snapshot once per launch (if nothing was read yet) without polling. */
export function loadQualifiedQuotaSnapshotOnce(
    key: string,
    context: QualifiedQuotaSnapshotStoreContext,
): () => void {
    const entry = getOrCreateEntry(key);
    entry.pollContext = context;
    entry.credentialScope = context.credentialScope;
    evictEntriesOutsideCredentialScope(context.credentialScope);
    if (!entry.loadAttempted) {
        entry.loadAttempted = true;
        void runLoad(key, context);
    }
    return () => {};
}

/** Recovery already refreshed the provider and persisted its usage; only read that result. */
export async function reloadQualifiedQuotaSnapshotAfterRecovery(input: Readonly<{
    ref: QualifiedConnectedAccountRef;
    serverBasis: QualifiedQuotaSnapshotStoreContext['serverBasis'];
}>): Promise<void> {
    await Promise.all([...entries].flatMap(([key, entry]) => {
        const context = entry.pollContext;
        if (!context
            || (context.accountRead?.accountLifetime.scope.serverId ?? context.serverBasis.serverId) !== input.serverBasis.serverId
            || context.serverBasis.generation !== input.serverBasis.generation
            || context.accountRead && !areServerAccountScopesEqual(context.accountRead.accountLifetime.scope, getActiveServerAccountScope())
            || context.ref.service.pluginId !== input.ref.service.pluginId
            || context.ref.service.localId !== input.ref.service.localId
            || context.ref.accountId !== input.ref.accountId) return [];
        return [(async () => {
            await entry.loadPromise;
            await runLoad(key, context);
        })()];
    }));
}

/** A connected receipt proves replacement, but does not identify its new organization. */
export async function revalidateQualifiedQuotaSnapshotAfterCredentialChange(input: Readonly<{
    ref: QualifiedConnectedAccountRef;
    serverBasis: QualifiedQuotaSnapshotStoreContext['serverBasis'];
    accountId?: string;
}>): Promise<void> {
    await Promise.all([...entries].flatMap(([key, entry]) => {
        const context = entry.pollContext;
        if (!context || (context.accountRead?.accountLifetime.scope.serverId ?? context.serverBasis.serverId) !== input.serverBasis.serverId
            || context.serverBasis.generation !== input.serverBasis.generation
            || context.accountRead && !areServerAccountScopesEqual(context.accountRead.accountLifetime.scope, getActiveServerAccountScope())
            || input.accountId !== undefined && parseToken(context.credentials.token) !== input.accountId
            || !sameQualifiedConnectedAccountRef(context.ref, input.ref)) return [];
        retirePendingReads(entry);
        return [runLoad(key, context, true)];
    }));
}

export function retainQualifiedQuotaSnapshotPolling(
    key: string,
    context: QualifiedQuotaSnapshotStoreContext,
): () => void {
    const entry = getOrCreateEntry(key);
    entry.retainCount += 1;
    entry.pollContext = context;
    entry.credentialScope = context.credentialScope;
    evictEntriesOutsideCredentialScope(context.credentialScope);
    // The presentation timer was disposed while nobody was looking.
    if (entry.view.backoffRetryAtMs !== null) publish(key, entry);
    reconcilePolling(key);

    let released = false;
    return () => {
        if (released) return;
        released = true;
        if (entries.get(key) !== entry) return;
        entry.retainCount = Math.max(0, entry.retainCount - 1);
        if (!hasPollingDemand(key, entry)) {
            entry.refreshSinceFetchedAt = null;
            entry.refreshing = false;
            publish(key, entry);
            entry.observation?.dispose();
            entry.observation = null;
        }
    };
}

export async function refreshQualifiedQuotaSnapshot(
    key: string,
    context: QualifiedQuotaSnapshotStoreContext,
    /** Nobody asked for an automatic refresh: when it fails, the dated reading stays without an error. */
    options?: Readonly<{ automatic?: boolean }>,
): Promise<void> {
    if (context.accountRead) {
        await runLoad(key, context);
        return;
    }
    const entry = getOrCreateEntry(key);
    const previousRefresh = entry.refreshPromise;
    if (previousRefresh && entry.refreshing) return previousRefresh;
    if (entry.refreshing) return;
    entry.pollContext = context;
    entry.credentialScope = context.credentialScope;
    // The last-known-good snapshot stays visible for the whole refresh:
    // `refreshing` is the in-flight signal, and blanking here would flash an
    // empty gauge on every manual refresh.
    entry.refreshing = true;
    entry.error = null;
    publish(key, entry);

    const promise = Promise.resolve(previousRefresh).then(async () => {
        try {
            // Cancelled admission cannot complete a later explicit intent.
            if (entry.refreshPromise !== promise || !entry.refreshing) return;
            let acknowledgeWake: ((recordId: ProviderAccountUsageRecordId) => void) | undefined;
            await refreshQualifiedConnectedAccountQuota(context, () => {
                acknowledgeWake = entry.observation?.captureAddressedWake();
            });
            if (entry.refreshPromise !== promise || !entry.refreshing) return;
            // Only reads issued after the accepted request may settle it. An older GET
            // may still land its data first, but is no longer current once this read starts.
            entry.refreshSinceFetchedAt = entry.snapshot?.fetchedAt ?? 0;
            entry.loadPromise = null;
            const readRecordId = await runLoad(key, context);
            if (readRecordId && entry.refreshPromise === promise) acknowledgeWake?.(readRecordId);
        } catch (error) {
            if (entry.refreshPromise !== promise || !entry.refreshing) return;
            if (readConnectedServiceSettingsErrorCode(error) === 'connected_account_v4_operation_unsupported') {
                entry.supported = false;
            }
            entry.producerRefreshPending = false;
            if (!options?.automatic) entry.error = resolveConnectedServiceSettingsErrorMessage(error, USAGE_READ);
            entry.refreshSinceFetchedAt = null;
            entry.refreshing = false;
        } finally {
            if (entry.refreshPromise === promise) {
                entry.refreshPromise = null;
                if (!hasPollingDemand(key, entry)) {
                    entry.refreshSinceFetchedAt = null;
                    entry.refreshing = false;
                }
                publish(key, entry);
                reconcilePolling(key, entry.refreshSinceFetchedAt !== null && entry.error === null);
            }
        }
    });
    entry.refreshPromise = promise;
    return promise;
}

export function __resetQualifiedConnectedAccountQuotaSnapshotStore(): void {
    for (const entry of entries.values()) entry.observation?.dispose();
    entries.clear();
    listenersByKey.clear();
    detachProfileChanges?.();
    detachProfileChanges = null;
}
