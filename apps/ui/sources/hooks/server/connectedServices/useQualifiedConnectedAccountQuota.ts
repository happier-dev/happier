import * as React from 'react';
import { followSignal, useLayoutPresentationSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';

import { useOptionalAuth } from '@/auth/context/AuthContext';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import type { ProviderAccountUsageRecordId } from '@happier-dev/protocol/connect/account-usage-primitives';
import {
    type QualifiedConnectedAccountQuotaSnapshotV4} from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import {
    type QualifiedConnectedAccountRef,
} from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import {
    buildQualifiedQuotaCredentialScope,
    buildQualifiedQuotaSnapshotScopeKey,
    getQualifiedQuotaSnapshotEntry,
    loadQualifiedQuotaSnapshotOnce,
    refreshQualifiedQuotaSnapshot,
    retainQualifiedQuotaSnapshotPolling,
    subscribeQualifiedQuotaSnapshotEntry,
    type QualifiedQuotaSnapshotStoreContext,
} from '@/sync/domains/connectedServices/qualifiedConnectedAccountQuotaSnapshotStore';
import { offersQualifiedAccountQuotaRefresh } from '@/sync/api/account/qualifiedConnectedAccountQuotaTransport';
import { usePluginAccountAvailabilityReader } from '@/sync/domains/plugins/availability/projection';
import { MACHINE_ADMINISTRATION_SELECTION_KEYS_V1 } from '@/sync/domains/machines/administration/selectionPreferences';
import { useMachineAdministrationSelectedTarget } from '@/sync/domains/machines/administration/useTargetSelection';
import type { ConnectedServiceQuotaSnapshotsFetchPolicy } from './useConnectedServiceQuotaSnapshots';

export type UseQualifiedConnectedAccountQuotaResult = Readonly<{
    supported: boolean | null;
    canRefresh: boolean;
    snapshot: QualifiedConnectedAccountQuotaSnapshotV4 | null;
    /** The provider usage record the server read this quota from (its subscription lives there). */
    usageRecordId: ProviderAccountUsageRecordId | null;
    loading: boolean;
    refreshing: boolean;
    error: string | null;
    refresh(): Promise<void>;
}>;

export function useQualifiedConnectedAccountQuota(
    ref: QualifiedConnectedAccountRef,
    options: Readonly<{ refreshMachineId?: string | null; fetchPolicy?: ConnectedServiceQuotaSnapshotsFetchPolicy }> = {},
): UseQualifiedConnectedAccountQuotaResult {
    const presentation = useLayoutPresentationSignal();
    const { credentials, credentialScope, activeServer } = useQuotaStoreBasis();
    const refreshMachineId = options.refreshMachineId;
    // Without a named Machine a refresh runs on the chosen one.
    const selectedMachine = useMachineAdministrationSelectedTarget(MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.connectedAccounts);
    const hasRefreshMachine = refreshMachineId === undefined ? selectedMachine !== null : refreshMachineId !== null;
    const availability = usePluginAccountAvailabilityReader(undefined, ref.service.pluginId, { observeOnly: true });
    const fetchPolicy = options.fetchPolicy ?? 'poll';
    const servicePluginId = ref.service.pluginId;
    const serviceLocalId = ref.service.localId;
    const accountId = ref.accountId;

    const exactRef = React.useMemo<QualifiedConnectedAccountRef>(() => ({
        service: {
            pluginId: servicePluginId,
            localId: serviceLocalId,
        },
        accountId,
    }), [accountId, serviceLocalId, servicePluginId]);
    const context =
        React.useMemo<QualifiedQuotaSnapshotStoreContext | null>(() => {
            if (!credentials || !activeServer.serverId) return null;
            return {
                credentials,
                credentialScope,
                ref: exactRef,
                serverBasis: {
                    serverId: activeServer.serverId,
                    generation: activeServer.generation,
                },
                refreshMachineId,
            };
        }, [
            activeServer.generation,
            activeServer.serverId,
            refreshMachineId,
            credentialScope,
            credentials,
            exactRef,
        ]);
    const key = React.useMemo(
        () => context
            ? buildQualifiedQuotaSnapshotScopeKey(context)
            : null,
        [context],
    );
    const subscribe = React.useCallback(
        (onChange: () => void) => subscribeEntriesWhilePresented(presentation, key ? [key] : [], onChange),
        [key, presentation],
    );
    const getEntry = React.useCallback(
        () => getQualifiedQuotaSnapshotEntry(key),
        [key],
    );
    const entry = React.useSyncExternalStore(
        subscribe,
        getEntry,
        getEntry,
    );

    React.useEffect(() => {
        if (!key || !context || fetchPolicy === 'cache_only') return;
        return followSignal(presentation, (presented) => {
            if (!presented) return;
            return fetchPolicy === 'once'
                ? loadQualifiedQuotaSnapshotOnce(key, context)
                : retainQualifiedQuotaSnapshotPolling(key, context);
        });
    }, [context, fetchPolicy, key, presentation]);

    const refresh = React.useCallback(async () => {
        if (!key || !context || entry.supported === false) return;
        await refreshQualifiedQuotaSnapshot(key, context);
    }, [
        context,
        entry.supported,
        key,
    ]);

    return {
        supported: key ? entry.supported : null,
        canRefresh: entry.supported !== false && (hasRefreshMachine || offersQualifiedAccountQuotaRefresh(availability, ref.service)),
        snapshot: key ? entry.snapshot : null,
        usageRecordId: key ? entry.usageRecordId : null,
        loading: key
            ? entry.loading
                || (
                    fetchPolicy !== 'cache_only' && !entry.read
                    && entry.error === null
                )
            : false,
        refreshing: entry.refreshing,
        error: key ? entry.error : null,
        refresh,
    };
}

const NO_QUOTA_SNAPSHOTS: ReadonlyArray<QualifiedConnectedAccountQuotaSnapshotV4 | null> = Object.freeze([]);

/**
 * The quota snapshots of several connected accounts, each read once while shown (no polling), for a surface that names
 * many accounts at rest, such as Deploy an app's Where rows ("fathom · Hobby"). Same store and keys as
 * `useQualifiedConnectedAccountQuota`, so a row and an open account read one entry.
 */
export function useQualifiedConnectedAccountQuotaSnapshots(
    refs: readonly QualifiedConnectedAccountRef[],
): ReadonlyArray<QualifiedConnectedAccountQuotaSnapshotV4 | null> {
    const presentation = useLayoutPresentationSignal();
    const { credentials, credentialScope, activeServer } = useQuotaStoreBasis();
    // Callers build their ref list each render; the accounts it names decide the reads.
    const refsId = refs.map((ref) => `${ref.service.pluginId}/${ref.service.localId}#${ref.accountId}`).join('\n');
    const contexts = React.useMemo<QualifiedQuotaSnapshotStoreContext[]>(() => {
        if (!credentials || !activeServer.serverId) return [];
        return refs.map((ref) => ({
            credentials,
            credentialScope,
            ref: { service: { pluginId: ref.service.pluginId, localId: ref.service.localId }, accountId: ref.accountId },
            serverBasis: { serverId: activeServer.serverId, generation: activeServer.generation },
        }));
        // eslint-disable-next-line react-hooks/exhaustive-deps -- `refsId` names `refs`.
    }, [refsId, credentials, credentialScope, activeServer.serverId, activeServer.generation]);
    const keys = React.useMemo(() => contexts.map((context) => buildQualifiedQuotaSnapshotScopeKey(context)), [contexts]);
    const subscribe = React.useCallback(
        (onChange: () => void) => subscribeEntriesWhilePresented(presentation, keys, onChange),
        [keys, presentation],
    );
    const last = React.useRef<Readonly<{ entries: readonly unknown[]; snapshots: ReadonlyArray<QualifiedConnectedAccountQuotaSnapshotV4 | null> }> | null>(null);
    const read = React.useCallback(() => {
        if (keys.length === 0) return NO_QUOTA_SNAPSHOTS;
        const entries = keys.map((key) => getQualifiedQuotaSnapshotEntry(key));
        const previous = last.current;
        if (previous && previous.entries.length === entries.length && previous.entries.every((entry, index) => entry === entries[index])) {
            return previous.snapshots;
        }
        const snapshots = entries.map((entry) => entry.snapshot);
        last.current = { entries, snapshots };
        return snapshots;
    }, [keys]);
    const snapshots = React.useSyncExternalStore(subscribe, read, read);
    React.useEffect(() => {
        if (contexts.length === 0) return;
        return followSignal(presentation, (presented) => {
            if (!presented) return;
            const releases = contexts.map((context, index) => loadQualifiedQuotaSnapshotOnce(keys[index]!, context));
            return () => { for (const release of releases) release(); };
        });
    }, [contexts, keys, presentation]);
    return snapshots;
}

/**
 * The signed-in credentials and active Home every quota store key and read is scoped by. Without an auth owner above
 * (a surface mounted outside the signed-in app) there are no credentials, so nothing is read.
 */
function useQuotaStoreBasis() {
    const credentials = useOptionalAuth()?.credentials ?? null;
    const activeServer = useActiveServerSnapshot();
    const credentialScope = credentials && activeServer.serverId
        ? buildQualifiedQuotaCredentialScope(credentials, activeServer) : '';
    return { credentials, credentialScope, activeServer };
}

/** Store changes reach the surface while it is shown; a change while hidden is delivered once it shows again. */
function subscribeEntriesWhilePresented(
    presentation: ReturnType<typeof useLayoutPresentationSignal>,
    keys: readonly string[],
    onChange: () => void,
): () => void {
    if (keys.length === 0) return () => {};
    let changedWhileHidden = false;
    const unsubscribes = keys.map((key) => subscribeQualifiedQuotaSnapshotEntry(key, () => {
        if (presentation.get()) onChange();
        else changedWhileHidden = true;
    }));
    const unfollow = followSignal(presentation, (presented) => {
        if (!presented || !changedWhileHidden) return;
        changedWhileHidden = false;
        onChange();
    });
    return () => {
        unfollow();
        for (const unsubscribe of unsubscribes) unsubscribe();
    };
}
