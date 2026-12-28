import type { ProviderUsageReadAccount } from './useProviderUsageReadAccount';
import type { ServerAccountReadContext } from '@/sync/api/account/serverAccountReadContext';
import * as React from 'react';
import { resolveConnectedServiceQuotaFreshUntilMs } from '@happier-dev/protocol/connect/quotaObservationTime';
import { followSignal, useLayoutPresentationSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useShallow } from 'zustand/react/shallow';

import { getCurrentAuth, useAuth } from '@/auth/context/AuthContext';
import { isTokenOnlyAuthCredentials } from '@/auth/storage/tokenStorage';
import { resolveAuthCredentialsScopeKey } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import {
    getAddressedProviderAccountUsageRecord,
    openAddressedProviderAccountUsageRecord,
    resolveActiveProviderAccountUsageStorage,
    resolveAddressedProviderAccountUsageStorage,
} from '@/sync/api/account/apiProviderAccountUsage';
import {
    getProviderAccountUsageCacheState,
    retainProviderAccountUsageCacheEntries,
    subscribeProviderAccountUsageCache,
    updateProviderAccountUsageCacheEntries,
    type ProviderAccountUsageCacheEntry,
    type ProviderAccountUsageCacheState,
} from '@/sync/domains/connectedServices/accountUsage/providerAccountUsageCache';
import { observeUsageProjection } from '@/sync/api/account/usageQueryInvalidation';
import { buildProviderAccountUsageScopeKey } from '@/sync/domains/connectedServices/accountUsage/providerAccountUsageLoadRoute';
import {
    normalizeProviderAccountUsageRecordIds,
    resolveProviderAccountUsageReadState,
    type ProviderAccountUsageReadState,
} from '@/sync/domains/connectedServices/accountUsage/providerAccountUsageSelectors';
import type {
    ExpectedActiveServerFetchBasis,
} from '@/sync/http/client';
import { HappyError } from '@/utils/errors/errors';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';

import type { ProviderAccountUsageSnapshotV1 } from '@happier-dev/protocol/connect/account-usage-primitives';
import type { QualifiedConnectedServiceUsageSourceV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { useCredentialScopedAccountModeResolver, type CredentialScopedAccountMode } from './useCredentialScopedAccountModeResolver';

export type ProviderAccountUsageSnapshotsFetchPolicy = 'poll' | 'cache_only';


export type ProviderAccountUsageSnapshotsResult = Readonly<{
    snapshotsByRecordId: Readonly<Record<string, ProviderAccountUsageSnapshotV1 | null>>;
    sourcesByRecordId: Readonly<Record<string, readonly QualifiedConnectedServiceUsageSourceV4[]>>;
    loadingByRecordId: Readonly<Record<string, boolean>>;
    stateByRecordId: Readonly<Record<string, ProviderAccountUsageReadState>>;
}>;

function buildRecordIdsSignature(recordIds: ReadonlyArray<string>): string {
    return normalizeProviderAccountUsageRecordIds(recordIds).join('\u0001');
}

/** The existing cache retain owner shares one acquisition per credential-scoped record. */
function createUsageRowObserver(input: Readonly<{
    credentials: NonNullable<ReturnType<typeof useAuth>['credentials']>;
    credentialScope: string;
    serverBasis: ExpectedActiveServerFetchBasis;
    accountRead?: ServerAccountReadContext;
    resolveAccountMode(): Promise<CredentialScopedAccountMode>;
    isCurrent(): boolean;
}>) {
    type Outcome = Readonly<{
        recordId: string;
        entry: ProviderAccountUsageCacheEntry;
        current(): boolean;
    }>;
    let outcomes: Outcome[] = [];
    let publicationScheduled = false;
    const publish = () => {
        publicationScheduled = false;
        const currentOutcomes = outcomes.filter(outcome => outcome.current());
        outcomes = [];
        if (currentOutcomes.length === 0) return;
        updateProviderAccountUsageCacheEntries(input.credentialScope, entries => {
            const next = { ...entries };
            for (const outcome of currentOutcomes) next[outcome.recordId] = outcome.entry;
            return next;
        });
    };
    const enqueue = (outcome: Outcome) => {
        outcomes.push(outcome);
        if (!publicationScheduled) { publicationScheduled = true; queueMicrotask(publish); }
    };
    return (recordId: string): (() => void) => {
        let disposed = false;
        let controller: AbortController | null = null;
        let reading: Promise<void> | null = null;
        const readEntry = () => getProviderAccountUsageCacheState().entriesByCredentialScope[input.credentialScope]?.[recordId];
        const current = () => !disposed && input.isCurrent();
        const presentationDeadline = (snapshot: ProviderAccountUsageSnapshotV1 | null | undefined) =>
            resolveConnectedServiceQuotaFreshUntilMs(snapshot?.observedAtMs, snapshot?.staleAfterMs) ?? undefined;
        const retained = readEntry();
        const nowMs = Date.now();
        const retainedState = retained && resolveProviderAccountUsageReadState({ ...retained, nowMs });
        const observation = observeUsageProjection({
            serverId: input.accountRead?.accountLifetime.scope.serverId ?? input.serverBasis.serverId,
            initialReadCompleted: retained !== undefined && !retained.loading
                && (retainedState === 'loaded_data' || retainedState === 'loaded_empty')
                && retained.nextFetchAtMs > nowMs && (presentationDeadline(retained.snapshot) ?? 0) > nowMs,
            readRecordId: () => recordId,
            busy: () => reading !== null || !current(),
            nextReadAtMs: () => readEntry()?.nextFetchAtMs ?? Number.POSITIVE_INFINITY,
            nextWake: () => {
                const atMs = presentationDeadline(readEntry()?.snapshot);
                if (atMs === undefined || atMs <= Date.now()) return;
                return { atMs, run: () => {
                    if (current()) updateProviderAccountUsageCacheEntries(input.credentialScope, entries => entries);
                } };
            },
            read(addressedRecordId) {
                if (reading) return reading;
                if (!current()) return Promise.resolve();
                const previous = readEntry();
                if (!previous?.snapshot) {
                    enqueue({ recordId, current, entry: { snapshot: null,
                        sources: previous?.sources,
                        nextFetchAtMs: 0,
                        loading: true, hadError: previous?.hadError ?? false, emptyRead: previous?.emptyRead } });
                }
                const requestController = new AbortController();
                controller = requestController;
                reading = (async () => {
                    let entry: Outcome['entry'];
                    try {
                        const readRecord = () => getAddressedProviderAccountUsageRecord(input.credentials, recordId, {
                            signal: requestController.signal,
                            ...(input.accountRead ? { readTransport: input.accountRead.readTransport } : { expectedActiveServer: input.serverBasis }),
                        });
                        // Acquire the raw record and its Account admission together.
                        const [record, storage] = await Promise.all([readRecord(), isTokenOnlyAuthCredentials(input.credentials)
                            ? input.resolveAccountMode()
                            : input.accountRead
                                ? resolveAddressedProviderAccountUsageStorage(input.accountRead, requestController.signal)
                                : resolveActiveProviderAccountUsageStorage(input.credentials, input.serverBasis, requestController.signal)]);
                        if (!current()) return;
                        const opened = record ? await openAddressedProviderAccountUsageRecord(recordId, record, storage) : null;
                        entry = { snapshot: opened, sources: record?.sources, nextFetchAtMs: Number.POSITIVE_INFINITY,
                            loading: false, hadError: false, emptyRead: opened ? undefined : 'missing' };
                    } catch (error) {
                        if (!current()) return;
                        const denied = error instanceof HappyError && (error.status === 401 || error.status === 403);
                        entry = { snapshot: denied ? null : previous?.snapshot ?? null,
                            sources: denied ? undefined : previous?.sources,
                            nextFetchAtMs: Number.POSITIVE_INFINITY,
                            loading: false, hadError: !denied, emptyRead: denied ? 'denied' : undefined };
                    } finally {
                        reading = null;
                        controller = null;
                    }
                    if (!current()) return;
                    if (addressedRecordId) {
                        updateProviderAccountUsageCacheEntries(input.credentialScope,
                            entries => ({ ...entries, [recordId]: entry }), 'account-observation');
                    } else enqueue({ recordId, entry, current });
                })();
                return reading;
            },
        });
        return () => {
            disposed = true;
            observation.dispose();
            controller?.abort();
        };
    };
}

export function useProviderAccountUsageSnapshots(
    recordIds: ReadonlyArray<string>,
    options: Readonly<{
        fetchPolicy?: ProviderAccountUsageSnapshotsFetchPolicy;
        account?: ProviderUsageReadAccount | null;
        /** Sessions with a connected binding select by the sources admitted with each reading. */
        includeSources?: boolean;
        /**
         * Whether this reader presents an in-flight load before a snapshot is available (`loadingByRecordId`).
         * Other readers render only for a usage, error or row change.
         */
        loading?: boolean;
    }> = {},
): ProviderAccountUsageSnapshotsResult {
    // Presentation starts and stops this reader's cache subscription and its fetch observer by
    // subscription: a retained host hidden and shown again does not render for it.
    const presentation = useLayoutPresentationSignal();
    const auth = useAuth();
    const { account } = options;
    const usesFocusedAccount = account === undefined;
    const accountRead = account?.read;
    const credentials = usesFocusedAccount ? auth.credentials : accountRead?.credentials;
    const focusedQuotasEnabled = useFeatureEnabled(usesFocusedAccount ? 'connectedServices.quotas' : null);
    const quotasEnabled = account?.quotasEnabled ?? (usesFocusedAccount && focusedQuotasEnabled);
    const activeServer = useActiveServerSnapshot();
    const credentialScope =
        quotasEnabled && credentials
            ? account?.scopeKey ?? buildProviderAccountUsageScopeKey({
                serverId: activeServer.serverId,
                generation: activeServer.generation,
                credentialScope:
                    resolveAuthCredentialsScopeKey(credentials),
            })
            : '';
    const fetchPolicy = options.fetchPolicy ?? 'poll';
    const activeCredentialScopeRef = React.useRef(credentialScope);
    activeCredentialScopeRef.current = credentialScope;
    const recordIdsSignature = React.useMemo(() => buildRecordIdsSignature(recordIds), [recordIds]);
    const normalizedRecordIds = React.useMemo(() => normalizeProviderAccountUsageRecordIds(recordIds), [recordIdsSignature]);
    const presentsLoading = options.loading === true;
    const includeSources = options.includeSources === true;
    // Select presentation facts, not cache rows: a row object also changes for scheduling
    // (`nextFetchAtMs`) and in-flight activity that this reader may not present.
    const selectEntries = useShallow((state: ProviderAccountUsageCacheState) => {
        const entries = state.entriesByCredentialScope[credentialScope];
        const selected: Record<string, unknown> = {};
        // Equal data ages into a different presentation at its deadline; the owner publishes then.
        const nowMs = Date.now();
        for (const recordId of normalizedRecordIds) {
            const entry = entries?.[recordId];
            selected[`${recordId}\u0000snapshot`] = entry?.snapshot ?? null;
            if (includeSources) selected[`${recordId}\u0000sources`] = entry?.sources;
            selected[`${recordId}\u0000state`] = resolveProviderAccountUsageReadState({
                snapshot: entry?.snapshot ?? null, loading: entry?.loading ?? false, hadError: entry?.hadError ?? false,
                emptyRead: entry?.emptyRead, nowMs,
            });
            if (presentsLoading) selected[`${recordId}\u0000loading`] = entry?.loading ?? false;
        }
        return selected;
    });
    const readSelectedEntries = () => selectEntries(getProviderAccountUsageCacheState());
    const hasRecords = normalizedRecordIds.length > 0;
    const subscribeWhilePresented = React.useCallback((listener: () => void) => {
        if (!hasRecords) return () => {};
        return followSignal(presentation, (presented) => {
            if (!presented) return;
            // Catch up with what changed while hidden, then follow the cache.
            listener();
            return subscribeProviderAccountUsageCache(listener);
        });
    }, [presentation, hasRecords]);
    const cacheByRecordId = React.useSyncExternalStore(
        subscribeWhilePresented,
        readSelectedEntries,
        readSelectedEntries,
    );
    const resolveAccountMode = useCredentialScopedAccountModeResolver({ credentials, credentialScope, request: accountRead?.request });

    // Presentation retention survives changing acquisition policy or its observer.
    React.useEffect(() => retainProviderAccountUsageCacheEntries(
        credentialScope, normalizedRecordIds,
    ), [credentialScope, normalizedRecordIds]);

    React.useEffect(() => followSignal(presentation, (presented) => retainProviderAccountUsageCacheEntries(
        credentialScope,
        normalizedRecordIds,
        presented && fetchPolicy !== 'cache_only' && quotasEnabled && credentials && (accountRead || activeServer.serverId)
            ? createUsageRowObserver({ credentials, credentialScope, resolveAccountMode, accountRead,
                isCurrent: () => {
                    if (activeCredentialScopeRef.current !== credentialScope) return false;
                    if (accountRead) return accountRead.accountLifetime.isCurrent();
                    const currentServer = getActiveServerSnapshot();
                    const currentCredentials = getCurrentAuth()?.credentials;
                    return currentServer.generation === activeServer.generation
                        && areServerProfileIdentifiersEquivalent(currentServer.serverId, activeServer.serverId)
                        && Boolean(currentCredentials && resolveAuthCredentialsScopeKey(currentCredentials)
                            === resolveAuthCredentialsScopeKey(credentials));
                },
                serverBasis: { serverId: activeServer.serverId, generation: activeServer.generation } })
            : undefined,
    )), [credentialScope, normalizedRecordIds, fetchPolicy, quotasEnabled, credentials, presentation,
        accountRead, activeServer.serverId, activeServer.generation, resolveAccountMode]);

    return React.useMemo(() => {
        if (!quotasEnabled) {
            return {
                snapshotsByRecordId: {},
                sourcesByRecordId: {},
                loadingByRecordId: {},
                stateByRecordId: {},
            } satisfies ProviderAccountUsageSnapshotsResult;
        }

        const snapshotsByRecordId: Record<string, ProviderAccountUsageSnapshotV1 | null> = {};
        const sourcesByRecordId: Record<string, readonly QualifiedConnectedServiceUsageSourceV4[]> = {};
        const loadingByRecordId: Record<string, boolean> = {};
        const stateByRecordId: Record<string, ProviderAccountUsageReadState> = {};
        for (const recordId of normalizedRecordIds) {
            const snapshot = (cacheByRecordId[`${recordId}\u0000snapshot`] ?? null) as ProviderAccountUsageSnapshotV1 | null;
            const loading = cacheByRecordId[`${recordId}\u0000loading`] === true;
            snapshotsByRecordId[recordId] = snapshot;
            const sources = cacheByRecordId[`${recordId}\u0000sources`] as readonly QualifiedConnectedServiceUsageSourceV4[] | undefined;
            if (sources) sourcesByRecordId[recordId] = sources;
            loadingByRecordId[recordId] = loading;
            stateByRecordId[recordId] = cacheByRecordId[`${recordId}\u0000state`] as ProviderAccountUsageReadState;
        }

        return {
            snapshotsByRecordId,
            sourcesByRecordId,
            loadingByRecordId,
            stateByRecordId,
        } satisfies ProviderAccountUsageSnapshotsResult;
    }, [cacheByRecordId, normalizedRecordIds, quotasEnabled]);
}
