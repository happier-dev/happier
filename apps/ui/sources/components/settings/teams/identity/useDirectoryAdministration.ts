import * as React from 'react';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import {
    serverAccountScopedTeamResourceKey,
    type TeamAddress,
} from '@/sync/domains/teams/teamAddress';
import { isAuthoritativeScopedSnapshotRefusalKind } from '@/sync/domains/scope/scopedSnapshotFacts';
import { createLiveIdentityList } from './useIdentityAdministration';
import { loadTeamPageRange } from '@/sync/engine/teams/loadTeamPageRange';
import { managedIdentityQueryKey } from '@/sync/store/home/governance/homeGovernanceSnapshots';
import { teamDirectorySourcePages } from '@/sync/store/teams/teamsSnapshots';
import type {
    TeamDirectoryActionIdV1,
    TeamDirectorySourcePageV1,
    TeamDirectorySourceRemovalPreflightV1,
    TeamDirectorySourceRemoveResultV1,
    TeamDirectorySourceSummaryV1,
    TeamDirectorySourceSyncResultV1,
} from '@happier-dev/protocol/teams';
import type { IdentityAdministrationActionResult } from './identityAdministrationClient';
import { isTeamHomeAccountChange, subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import type { ActionApprovalRegistration } from '@/components/approvals/actionApprovalContinuation';

import {
    beginDirectoryAdministrationContinuation,
    beginDirectoryAdministrationRefresh,
    beginDirectorySourceAdministrationRefresh,
    INITIAL_DIRECTORY_ADMINISTRATION_STATE,
    INITIAL_DIRECTORY_SOURCE_ADMINISTRATION_STATE,
    settleDirectoryAdministrationContinuation,
    settleDirectoryAdministrationRefresh,
    settleDirectorySourceAdministrationRefresh,
    type DirectoryAdministrationState,
    type DirectorySourceAdministrationState,
} from './directoryAdministrationState';
import { createIdentityAdministrationClient, executeIdentityAdministrationRead } from './identityAdministrationClient';

type BoundState<Value> = Readonly<{
    bindingKey: string;
    value: Value;
}>;

function seedDirectoryState(value: ReturnType<typeof teamDirectorySourcePages.get>): DirectoryAdministrationState {
    return value === undefined ? INITIAL_DIRECTORY_ADMINISTRATION_STATE : beginDirectoryAdministrationRefresh(
        settleDirectoryAdministrationRefresh(INITIAL_DIRECTORY_ADMINISTRATION_STATE, {
            ok: true, items: value.items, nextCursor: value.nextCursor,
        }),
    );
}

const readDirectoryPage = (
    client: ReturnType<typeof createIdentityAdministrationClient>,
    teamId: string,
    cursor: string | null,
    signal: AbortSignal,
) => executeIdentityAdministrationRead<TeamDirectorySourcePageV1>(
    (options) => client.executeDirectory('teams.directory.sources.list', { v: 1, teamId, ...(cursor === null ? {} : { cursor }) }, options),
    signal,
);

const useDirectorySources = createLiveIdentityList<DirectoryAdministrationState>({
    initial: INITIAL_DIRECTORY_ADMINISTRATION_STATE,
    seed: (key) => seedDirectoryState(teamDirectorySourcePages.get(key)),
    begin: (state) => state.kind === 'ready' && state.refreshing ? state : beginDirectoryAdministrationRefresh(state),
    load: async (key, teamId, list, { signal, isCurrent }) => {
        if (teamId === null) return;
        const state = list.get();
        const isCancelled = () => !isCurrent() || !list.current();
        const result = await loadTeamPageRange({
            loadedRowCount: state.kind === 'ready' ? state.items.length : 0,
            isCancelled,
            loadPage: async (cursor) => {
                const result = await readDirectoryPage(list.client, teamId, cursor, signal);
                return result.ok ? { kind: 'succeeded', value: result.value } : { kind: 'failed', failure: result.failure };
            },
        });
        if (result === null || isCancelled()) return;
        const withdrawn = result.kind === 'failed' && result.failure.domainFailure !== undefined
            && isAuthoritativeScopedSnapshotRefusalKind(result.failure.domainFailure.kind);
        if (list.binding && withdrawn) teamDirectorySourcePages.apply(key, list.binding, null);
        if (list.binding && result.kind === 'succeeded') teamDirectorySourcePages.apply(key, list.binding, result.value);
        list.publish(settleDirectoryAdministrationRefresh(
            withdrawn ? INITIAL_DIRECTORY_ADMINISTRATION_STATE : list.get(),
            result.kind === 'succeeded' ? { ok: true, ...result.value } : { ok: false, failure: result.failure },
        ));
    },
});

export function useDirectoryAdministration(
    scope: ServerAccountScope,
    teamId: string,
    enabled = true,
    onApprovalPending?: (registration: ActionApprovalRegistration) => void,
): Readonly<{
    state: DirectoryAdministrationState;
    refresh: () => void;
    loadMore: () => Promise<void>;
}> {
    const { state, refresh, observation } = useDirectorySources(scope, teamId, enabled, onApprovalPending);
    const loadMore = React.useCallback(async () => {
        const list = observation.current;
        const page = list?.get();
        if (!list || page?.kind !== 'ready' || page.refreshing || page.loadingMore || page.stale || page.nextCursor === null) return;
        const cursor = page.nextCursor;
        await list.continue(async (signal) => {
            list.publish(beginDirectoryAdministrationContinuation(page));
            const result = await readDirectoryPage(list.client, teamId, cursor, signal);
            if (signal.aborted || !list.current()) return;
            const key = managedIdentityQueryKey(scope, teamId);
            if (!result.ok && result.failure.domainFailure !== undefined
                && isAuthoritativeScopedSnapshotRefusalKind(result.failure.domainFailure.kind)) {
                if (list.binding) teamDirectorySourcePages.apply(key, list.binding, null);
                list.publish({ kind: 'unavailable', failure: result.failure });
                return;
            }
            const settled = settleDirectoryAdministrationContinuation(list.get(),
                result.ok ? { ok: true, ...result.value } : { ok: false, failure: result.failure });
            if (list.binding && result.ok && settled.kind === 'ready') {
                teamDirectorySourcePages.apply(key, list.binding, { items: settled.items, nextCursor: settled.nextCursor });
            }
            list.publish(settled);
        });
    }, [observation, scope.serverId, scope.accountId, teamId]);
    return React.useMemo(() => ({ state, refresh, loadMore }), [loadMore, refresh, state]);
}

type DirectorySourceActionOutput =
    | TeamDirectorySourceSyncResultV1
    | TeamDirectorySourceSummaryV1
    | TeamDirectorySourceRemoveResultV1;

type DirectorySourceActionOptions = Readonly<{
    onSyncAccepted?: (status: TeamDirectorySourceSyncResultV1['status']) => void;
    onApprovalFailed?: (code: string) => void;
}>;

export function useDirectorySourceAdministration(
    scope: ServerAccountScope,
    teamId: string,
    sourceId: string,
    onApprovalPending?: (registration: ActionApprovalRegistration) => void,
): Readonly<{
    state: DirectorySourceAdministrationState;
    refresh: () => void;
    pendingAction: TeamDirectoryActionIdV1 | 'removal-impact' | null;
    runAction: (
        actionId: Extract<TeamDirectoryActionIdV1,
            | 'teams.directory.sources.sync'
            | 'teams.directory.sources.pause'
            | 'teams.directory.sources.resume'
            | 'teams.directory.sources.remove'>,
        options?: DirectorySourceActionOptions,
    ) => Promise<IdentityAdministrationActionResult<DirectorySourceActionOutput>>;
    readRemovalImpact: () => Promise<IdentityAdministrationActionResult<TeamDirectorySourceRemovalPreflightV1>>;
    removeSource: (options?: Readonly<{
        onApprovalSucceeded?: (value: TeamDirectorySourceRemoveResultV1) => void | Promise<void>;
        onApprovalFailed?: (code: string) => void;
    }>) => Promise<IdentityAdministrationActionResult<TeamDirectorySourceRemoveResultV1>>;
}> {
    const address: TeamAddress = { serverId: scope.serverId, teamId };
    const bindingKey = serverAccountScopedTeamResourceKey(scope, address, 'directory-source', sourceId);
    const [boundState, setBoundState] = React.useState<BoundState<DirectorySourceAdministrationState>>(() => ({
        bindingKey,
        value: INITIAL_DIRECTORY_SOURCE_ADMINISTRATION_STATE,
    }));
    const [refreshGeneration, setRefreshGeneration] = React.useState(0);
    const [boundPendingAction, setBoundPendingAction] = React.useState<BoundState<TeamDirectoryActionIdV1 | 'removal-impact' | null>>(() => ({
        bindingKey,
        value: null,
    }));
    const client = React.useMemo(
        () => createIdentityAdministrationClient(scope, { onApprovalPending }),
        [onApprovalPending, scope.serverId, scope.accountId],
    );
    const state = boundState.bindingKey === bindingKey
        ? boundState.value
        : INITIAL_DIRECTORY_SOURCE_ADMINISTRATION_STATE;
    const pendingAction = boundPendingAction.bindingKey === bindingKey
        ? boundPendingAction.value
        : null;
    const removalPreviewControllerRef = React.useRef<AbortController | null>(null);
    React.useEffect(() => () => removalPreviewControllerRef.current?.abort(), [bindingKey]);

    React.useEffect(() => {
        const controller = new AbortController();
        setBoundState((current) => ({
            bindingKey,
            value: current.bindingKey === bindingKey
                ? beginDirectorySourceAdministrationRefresh(current.value)
                : INITIAL_DIRECTORY_SOURCE_ADMINISTRATION_STATE,
        }));
        void executeIdentityAdministrationRead<TeamDirectorySourceSummaryV1>(
            (options) => client.executeDirectory('teams.directory.sources.get', { v: 1, teamId, sourceId }, options),
            controller.signal,
        ).then((result) => {
            if (controller.signal.aborted) return;
            setBoundState((current) => current.bindingKey !== bindingKey
                ? current
                : {
                    bindingKey,
                    value: settleDirectorySourceAdministrationRefresh(
                        current.value,
                        result.ok
                            ? { ok: true, item: result.value }
                            : { ok: false, failure: result.failure },
                    ),
                });
        });
        return () => controller.abort();
    }, [bindingKey, client, sourceId, teamId, refreshGeneration]);

    const refresh = React.useCallback(() => setRefreshGeneration((value) => value + 1), []);
    React.useEffect(() => subscribeHomeAccountChange((event) => {
        if (event.serverId !== scope.serverId) return;
        if (!isTeamHomeAccountChange(event, teamId)) return;
        refresh();
    }, { reconnect: 'refresh' }), [refresh, scope.serverId, teamId]);
    const runAction = React.useCallback(async (
        actionId: Extract<TeamDirectoryActionIdV1,
            | 'teams.directory.sources.sync'
            | 'teams.directory.sources.pause'
            | 'teams.directory.sources.resume'
            | 'teams.directory.sources.remove'>,
        options?: DirectorySourceActionOptions,
    ): Promise<IdentityAdministrationActionResult<DirectorySourceActionOutput>> => {
        setBoundPendingAction({ bindingKey, value: actionId });
        const settleSuccess = (value: DirectorySourceActionOutput) => {
            if ('source' in value) options?.onSyncAccepted?.(value.status);
            if (actionId !== 'teams.directory.sources.remove') refresh();
        };
        try {
            const result = await client.executeDirectory(actionId, { v: 1, teamId, sourceId }, {
                onApprovalSucceeded: settleSuccess,
                ...(options?.onApprovalFailed ? { onApprovalFailed: options.onApprovalFailed } : {}),
            });
            if (result.ok) settleSuccess(result.value);
            return result;
        } finally {
            setBoundPendingAction((current) => current.bindingKey === bindingKey
                ? { bindingKey, value: null }
                : current);
        }
    }, [bindingKey, client, refresh, sourceId, teamId]);
    const readRemovalImpact = React.useCallback(async () => {
        removalPreviewControllerRef.current?.abort();
        const controller = new AbortController();
        removalPreviewControllerRef.current = controller;
        setBoundPendingAction({ bindingKey, value: 'removal-impact' });
        try {
            return await executeIdentityAdministrationRead<TeamDirectorySourceRemovalPreflightV1>(
                (options) => client.executeDirectory('teams.directory.sources.remove.preview', { v: 1, teamId, sourceId }, options),
                controller.signal,
            );
        } finally {
            if (removalPreviewControllerRef.current === controller) {
                removalPreviewControllerRef.current = null;
                setBoundPendingAction((current) => current.bindingKey === bindingKey
                    ? { bindingKey, value: null }
                    : current);
            }
        }
    }, [bindingKey, client, sourceId, teamId]);
    const removeSource = React.useCallback(async (options?: Readonly<{
        onApprovalSucceeded?: (value: TeamDirectorySourceRemoveResultV1) => void | Promise<void>;
        onApprovalFailed?: (code: string) => void;
    }>) => {
        setBoundPendingAction({ bindingKey, value: 'teams.directory.sources.remove' });
        try {
            return await client.executeDirectory(
                'teams.directory.sources.remove',
                { v: 1, teamId, sourceId },
                options,
            );
        } finally {
            setBoundPendingAction((current) => current.bindingKey === bindingKey
                ? { bindingKey, value: null }
                : current);
        }
    }, [bindingKey, client, sourceId, teamId]);
    return React.useMemo(
        () => ({ state, refresh, pendingAction, runAction, readRemovalImpact, removeSource }),
        [pendingAction, readRemovalImpact, refresh, removeSource, runAction, state],
    );
}
