/**
 * Source-control status synchronization module.
 * Provides canonical repository status tracking using ScmRepositoryService.
 */

import { storage } from '@/sync/domains/state/storage';
import { MANAGED_POWER_REQUIRED } from '@happier-dev/protocol/machines/managed/managedRefusalCodeV1';
import type { ScmWorkingSnapshot } from '@/sync/domains/state/storageTypes';
import { InvalidateSync } from '@/utils/sessions/sync';
import { SCM_OPERATION_ERROR_CODES } from '@happier-dev/protocol/scm/operationError';
import { isRpcMethodNotFoundResult, RPC_ERROR_CODES, RPC_METHODS } from '@happier-dev/protocol/rpc';
import { resolveManagedMachinePendingPowerIntentV1 } from '@happier-dev/protocol/machines/managed/resolveMachineRetentionPolicyV1';
import { scmFallbackError } from '@/sync/ops/scm/scmRpcFailure';
import { readUiScmActionFailure } from '@/sync/ops/scm/scmActionInvocation';

import { scmRepositoryService, snapshotToScmStatus } from './scmRepositoryService';
import {
    buildSnapshotSignature,
    clearSearchCacheForProject,
    collectStaleProjectKeysAfterReassign,
    getRepoScopeSessionIds,
    moveProjectStateKey,
    readScmSessionContext,
    recordProjectInvalidationSource,
    type InvalidationSource,
    type ScmStatusSyncStateMaps,
} from './statusSync/projectState';
import { reportScmStatusSyncError } from './statusSync/errorReporting';
import { isSessionPathWithinRepoRoot } from './sync/paths';
import { areScmWorkingSnapshotsEquivalentIgnoringFetchedAt, isUnchangedCountsOfHeldList } from './sync/snapshotDiff';
import { projectManager, resolveProjectMachineScopeId, type ProjectScmSnapshotError } from '@/sync/runtime/orchestration/projectManager';
import { readSessionWorkspaceContext } from '@/sync/domains/session/readSessionWorkspaceContext';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { resolveWorkspaceTargetForSessionFromState } from '@/sync/domains/session/resolveWorkspaceTargetForSessionFromState';
import { tryBuildWorkspaceCacheKey, type WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';
import { watchMachineScmWorkspaceChanges } from '@/sync/ops/scm/machineScmWorkspaceWatch';
import type { PresentedAutoRefreshReadSource } from '@/utils/runtime/presentedAutoRefresh';
import { subscribeMachineRpcRecovery } from '@/sync/runtime/orchestration/serverScopedRpc/subscribeMachineRpcRecovery';
import { captureActiveServerAccountScopeLifetime, selectActiveServerAccountScopeForServer } from '@/sync/domains/scope/activeServerAccountScope';
import { readCurrentServerCredentialAccountScopeLifetime } from '@/sync/domains/scope/serverCredentialAccountScope';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { retainManagedMachineInventory, type ManagedMachineInventoryEntry } from '@/components/settings/machines/managed/useManagedMachineInventory';
import type { ScmWorkspaceWatchUnavailable, ScmStatusSnapshotRequest } from '@happier-dev/protocol/scm';
import { ScmAutoRefresh, type ScmAutoRefreshDemand, type ScmAutoRefreshWatchCallbacks } from './refresh/scmAutoRefresh';
import {
    hasScmEntriesDemand,
    isSameScmEntriesDemandSlot,
    retainScmEntriesDemand,
    subscribeScmEntriesDemandAdmissions,
    subscribeScmEntriesDemandReleases,
    notifyScmEntriesUnheld,
    retainScmEntriesHold,
    readScmSnapshotCounts,
    readScmEntriesPageSize,
    type ScmEntriesDemandSlot,
} from './refresh/scmEntriesDemand';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { areServerProfileIdentifiersEquivalent, getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { subscribeMachineUpdates } from '@/sync/store/domains/machines';
import { resolveSessionScmScopeFromState } from '@/sync/store/domains/managedSessionScmScope';
import { subscribeHomeCredentialChange } from '@/sync/runtime/orchestration/homeAccountChange';

export const SCM_SESSION_REFRESH_INTERVAL_MS = 300_000;
export const SCM_VISIBLE_FILES_REFRESH_INTERVAL_MS = 10_000;
export const SCM_VISIBLE_FILES_REFRESH_MAX_INTERVAL_MS = 60_000;

const DEFAULT_SCM_AUTO_REFRESH_PROJECT_MIN_INTERVAL_MS = 30_000;
const MAX_SCM_AUTO_REFRESH_PROJECT_MIN_INTERVAL_MS = 300_000;

function readScmAutoRefreshProjectMinIntervalMs(): number {
    const raw = String(process.env.EXPO_PUBLIC_HAPPIER_SCM_AUTO_REFRESH_PROJECT_MIN_INTERVAL_MS ?? '').trim();
    if (raw === '0') return 0;
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed) || parsed < 0) {
        return DEFAULT_SCM_AUTO_REFRESH_PROJECT_MIN_INTERVAL_MS;
    }
    return Math.min(MAX_SCM_AUTO_REFRESH_PROJECT_MIN_INTERVAL_MS, parsed);
}

export class ScmStatusSync {
    private autoRefresh = new ScmAutoRefresh((demand) => {
        if ('sessionId' in demand) this.getSync(demand.sessionId, demand.serverId);
        const state = storage.getState();
        const scope = 'scope' in demand ? demand.scope : resolveWorkspaceTargetForSessionFromState(state, demand.serverId
            ? { sessionId: demand.sessionId, serverId: demand.serverId } : demand.sessionId);
        const projectKey = 'scope' in demand ? this.workspaceProjectKey(demand.scope)
            : this.getProjectKeyForSession(demand.sessionId, demand.serverId);
        if (!projectKey) return null;
        const cachedWorkspace = 'scope' in demand ? state.getWorkspaceScmSnapshot(demand.scope) : null;
        const cachedRoot = cachedWorkspace?.repo.rootPath;
        const ownsCachedRoot = scope && cachedRoot && tryBuildWorkspaceCacheKey({ ...scope, rootPath: cachedRoot }) === projectKey;
        const snapshot = this.projectLastSnapshot.get(projectKey) ?? (ownsCachedRoot ? cachedWorkspace : null);
        const workspace = scope ? { ...scope, rootPath: snapshot?.repo.rootPath ?? scope.rootPath } : null;
        const managedWorkspace = workspace?.workspace;
        const publishObservation = () => {
            if (!workspace || !scope) return;
            projectManager.publishScmSnapshotChange(workspace);
            if (scope.rootPath !== workspace.rootPath) projectManager.publishScmSnapshotChange(scope);
        };
        const read = async (trigger?: PresentedAutoRefreshReadSource) => {
            const workspaceRecovered = managedWorkspace != null && (trigger === 'reconnected' || trigger === 'watch_ready');
            const source = workspaceRecovered ? 'workspace_recovery'
                : trigger === 'filesystem' || trigger === 'reconnected' ? 'filesystem' : undefined;
            if (workspaceRecovered || !this.projectAutoRefreshSuspended.has(projectKey)) {
                if (source) recordProjectInvalidationSource(this.projectLastInvalidationSource, projectKey, source);
                const sync = 'sessionId' in demand ? this.getSync(demand.sessionId, demand.serverId)
                    : this.getWorkspaceSync(demand.scope);
                sync.invalidateCoalesced({ rerunIfStarted: trigger !== undefined });
                await sync.awaitQueue();
            }
            return 'scope' in demand ? storage.getState().getWorkspaceScmSnapshot(demand.scope)
                : storage.getState().getSessionProjectScmSnapshot(demand.sessionId, demand.serverId);
        };
        return { key: projectKey, read, ...(workspace && managedWorkspace ? {
            onRecoveryWatchPending: (pending: boolean) => projectManager.setWorkspaceScmRecoveryInFlight(workspace, pending),
        } : {}), ...(workspace ? {
            subscribeRecovery: (recover: () => void) => {
                const active = captureActiveServerAccountScopeLifetime();
                const account = active && selectActiveServerAccountScopeForServer(active.scope, workspace.serverId)
                    ? active : readCurrentServerCredentialAccountScopeLifetime(workspace.serverId);
                const readRunningRuntime = () => {
                    const row = resolveServerScopedMachine(storage.getState(), workspace.serverId, workspace.machineId);
                    return row?.daemonState?.status === 'running'
                        && (!managedWorkspace || row.installationId === managedWorkspace.controller.installationId)
                        ? row.daemonState.runtimeId : undefined;
                };
                let runningRuntime = readRunningRuntime();
                const stopReconnect = subscribeMachineRpcRecovery({ machineId: workspace.machineId, serverId: workspace.serverId,
                    expectedAccountId: account?.scope.accountId }, recover);
                // Presence can reconnect before the replacement controller registers its RPCs.
                // Its ready daemon-state publication can resume a watch left pending or refused on that edge.
                const stopReady = subscribeMachineUpdates((serverId, machineIds) => {
                    if (!machineIds.includes(workspace.machineId) || !areServerProfileIdentifiersEquivalent(workspace.serverId, serverId)
                        || !account?.isCurrent()) return;
                    const nextRuntime = readRunningRuntime();
                    if (!nextRuntime || nextRuntime === runningRuntime) return;
                    runningRuntime = nextRuntime;
                    if (!this.autoRefresh.hasReadyWatch(projectKey)) recover();
                });
                const stopPower = managedWorkspace ? this.subscribeManagedPowerRecovery(workspace, projectKey, account, recover) : undefined;
                return () => { stopReconnect(); stopReady(); stopPower?.(); };
            },
        } : {}), ...(workspace && snapshot?.repo.isRepo && snapshot.repo.rootPath ? {
            watch: (callbacks: ScmAutoRefreshWatchCallbacks) => {
                const watch = watchMachineScmWorkspaceChanges(workspace.machineId, {
                    serverId: workspace.serverId, directory: workspace.workspace?.rootPath ?? workspace.rootPath,
                    workspace: workspace.workspace, ...callbacks,
                });
                return () => watch.dispose();
            },
            // Confirming evidence can change without replacing the snapshot other surfaces use.
            onWatchReadSettled: publishObservation,
            onWatchStopped: publishObservation,
            onUnavailable: (reason: ScmWorkspaceWatchUnavailable) => {
                // A lost carrier ends the parked read. Re-admit the presented source once to learn its state.
                if (managedWorkspace && reason.code === 'holder_disconnected') {
                    void read('reconnected').catch(() => undefined);
                    return;
                }
                this.publishWorkspaceWatchFailure(workspace, projectKey, reason);
            },
        } : {}) };
    });

    retainAutoRefresh(demand: ScmAutoRefreshDemand): () => void {
        const managed = 'scope' in demand && demand.scope.workspace;
        // Apply the incumbent repository work budget once, when visible polling demand is admitted.
        const intervalMs = managed ? 0 : demand.intervalMs > 0
            ? Math.max(demand.intervalMs, readScmAutoRefreshProjectMinIntervalMs()) : demand.intervalMs;
        const release = this.autoRefresh.retain({ ...demand, intervalMs });
        return () => {
            release();
            if ('scope' in demand) {
                const key = this.workspaceProjectKey(demand.scope);
                if (key && this.getProjectSessions(key).length === 0) this.cleanupProjectState(key);
            }
        };
    }

    private subscribeManagedPowerRecovery(
        scope: WorkspaceScopeBase,
        projectKey: string,
        account: ServerAccountScopeLifetime | null,
        recover: () => void,
    ): () => void {
        const workspace = scope.workspace;
        if (!workspace || !account || getServerProfileById(account.scope.serverId)?.serverIdentityId !== workspace.serverId) return () => {};
        let inventory: ReturnType<typeof retainManagedMachineInventory> | undefined;
        let previous: ManagedMachineInventoryEntry['machines'][number] | undefined;
        const observe = (entry: ManagedMachineInventoryEntry) => {
            const row = entry.machines[0];
            if (!account.isCurrent() || entry.status !== 'ready' || row?.controller?.machineId !== workspace.controller.machineId
                || row.controller.installationId !== workspace.controller.installationId) return;
            const resumed = row.observation?.power === 'running' && previous?.observation?.power !== 'running';
            const wake = previous && resolveManagedMachinePendingPowerIntentV1(previous);
            previous = row;
            const error = projectManager.getWorkspaceScmSnapshotError(scope);
            if (resumed && error && (error.nextAction?.kind === 'start_workspace' || wake === 'start' || wake === 'resume')) recover();
        };
        const reconcilePowerDemand = () => {
            const error = projectManager.getWorkspaceScmSnapshotError(scope);
            if (!error) {
                inventory?.dispose();
                inventory = undefined;
                previous = undefined;
                return;
            }
            if (inventory || !account.isCurrent()) return;
            // An open during a submitted wake may receive backend-unavailable before the guest can serve a read.
            if (error.nextAction?.kind !== 'start_workspace' && error.errorCode !== SCM_OPERATION_ERROR_CODES.BACKEND_UNAVAILABLE) return;
            inventory = retainManagedMachineInventory(account, observe, { managedId: workspace.managedId });
            observe(inventory.getSnapshot());
        };
        const stop = projectManager.subscribeScmSnapshots(reconcilePowerDemand, new Set([projectKey]));
        reconcilePowerDemand();
        return () => { stop(); inventory?.dispose(); };
    }

    // Map project keys to sync instances
    private projectSyncMap = new Map<string, InvalidateSync>();
    // Map session IDs to project keys for cleanup
    private sessionToProjectKey = new Map<string, string>();
    // Only a read at this folder establishes which checkout owns its refresh queue.
    private folderToProjectKey = new Map<string, string>();
    // Projects that should skip automatic refresh attempts until a user-initiated refresh occurs.
    private projectAutoRefreshSuspended = new Set<string>();
    // Last automatic refresh lease per project. Prevents multiple mounted views from hammering full snapshots.
    private projectLastAutoRefreshAt = new Map<string, number>();
    private accountDepartureSubscribed = false;

    private doesProjectKeyBelongToDepartedHome(projectKey: string, departedServerId: string): boolean {
        if (!departedServerId) return true;
        if (projectKey.startsWith('[')) {
            try {
                const parsed = JSON.parse(projectKey);
                if (Array.isArray(parsed) && parsed[0] === 'managed' && typeof parsed[1] === 'string') {
                    return areServerProfileIdentifiersEquivalent(parsed[1], departedServerId);
                }
            } catch {
                // Fall through conservatively for malformed keys.
            }
            return true;
        }
        const firstColon = projectKey.indexOf(':');
        if (firstColon <= 0) return true;
        if (areServerProfileIdentifiersEquivalent(projectKey.slice(0, firstColon), departedServerId)) {
            return true;
        }
        // Distinguish another Home's workspace cache key (`${otherServerId}:${machineId}:${rootPath}`)
        // from a bare non-server-prefixed legacy session key (`${machineId}:${rootPath}` or `${machineId}:C:/repo`).
        const rest = projectKey.slice(firstColon + 1);
        const secondColon = rest.indexOf(':');
        if (secondColon <= 0) return true;
        const afterSecondColon = rest.slice(secondColon + 1);
        if (
            secondColon === 1
            && /^[A-Za-z]$/.test(rest[0] ?? '')
            && (afterSecondColon.startsWith('/') || afterSecondColon.startsWith('\\'))
        ) {
            return true;
        }
        return false;
    }

    private ensureAccountDepartureCleanup(): void {
        if (this.accountDepartureSubscribed) return;
        this.accountDepartureSubscribed = true;
        subscribeHomeCredentialChange((event, { accountLeft }) => {
            if (!accountLeft) return;
            const departedServerId = event.serverId?.trim() ?? '';
            const pruneMap = (map: Map<string, unknown>) => {
                for (const key of [...map.keys()]) {
                    if (this.doesProjectKeyBelongToDepartedHome(key, departedServerId)) {
                        map.delete(key);
                    }
                }
            };
            pruneMap(this.projectLastAutoRefreshAt);
            pruneMap(this.projectLastSnapshot);
            for (const [folderKey, projectKey] of this.folderToProjectKey) {
                if (!this.projectLastSnapshot.has(projectKey)) this.folderToProjectKey.delete(folderKey);
            }
            pruneMap(this.projectSnapshotSignature);
            pruneMap(this.projectLastInvalidationSource);
        });
    }
    // Snapshot signatures per project to detect file tree changes
    private projectSnapshotSignature = new Map<string, string>();
    // Last snapshot per project to compute changed path attribution
    private projectLastSnapshot = new Map<string, ScmWorkingSnapshot | null>();
    // Source of the most recent project invalidation (a mutation refreshes even while suspended)
    private projectLastInvalidationSource = new Map<string, InvalidationSource>();
    // Page requests join the repository's existing refresh queue, including native invalidations.
    private projectEntriesRequests = new Map<string, {
        request: NonNullable<ScmStatusSnapshotRequest['entriesPage']>;
        answered: boolean;
    }>();

    /** Give passive consumers the forge observation of an already-watched checkout. */
    readObservedWorkspacePullRequest(scope: WorkspaceScopeBase) {
        const key = this.workspaceProjectKey(scope);
        if (!key || !this.autoRefresh.hasConfirmedWatch(key) || projectManager.getWorkspaceScmSnapshotError(scope)) return null;
        const status = projectManager.getWorkspaceScmSnapshot(scope)?.pullRequestStatus;
        // A producer can retain a last-known PR after its forge observation goes stale.
        if (status?.authState !== 'authenticated' || (status.cacheTtlMs ?? 0) <= 0) return null;
        return status.openPullRequest;
    }

    async loadWorkspaceEntries(scope: WorkspaceScopeBase, limit: number, path?: string): Promise<boolean> {
        const projectKey = this.workspaceProjectKey(scope);
        const snapshot = storage.getState().getWorkspaceScmSnapshot(scope);
        if (!projectKey || !snapshot || snapshot.detail) return false;
        if (path && snapshot.entries.some(entry => entry.path === path)) return true;
        if (!snapshot.entriesPage || snapshot.entriesPage.nextCursor === null && !path) return true;
        const sync = this.getWorkspaceSync(scope);
        const pending = this.projectEntriesRequests.get(projectKey);
        // Share the queued answer when another consumer requested the same page.
        if (pending) {
            await sync.awaitQueue();
            if (pending.request.path === path) return pending.answered;
            return path ? await this.loadWorkspaceEntries(scope, limit, path) : false;
        }
        const entries = { request: { limit, ...(path ? { path } : { cursor: snapshot.entriesPage.nextCursor! }) }, answered: false };
        this.projectEntriesRequests.set(projectKey, entries);
        sync.invalidateCoalesced({ rerunIfStarted: true });
        await sync.awaitQueue();
        if (this.projectEntriesRequests.get(projectKey) === entries) this.projectEntriesRequests.delete(projectKey);
        return entries.answered;
    }

    private projectEntriesPageSize(scope: WorkspaceScopeBase, projectKey: string): number | undefined {
        const slots: ScmEntriesDemandSlot[] = [{ kind: 'workspace', scope },
            ...this.getProjectSessions(projectKey).map(ref => this.readEntriesDemandSlot(ref.sessionId, ref.serverId))];
        let pageSize: number | undefined;
        for (const slot of slots) {
            if (!hasScmEntriesDemand(slot)) continue;
            const size = readScmEntriesPageSize(slot);
            if (size === undefined) return undefined;
            pageSize = Math.max(pageSize ?? 0, size);
        }
        return pageSize;
    }


    private get stateMaps(): ScmStatusSyncStateMaps {
        return {
            projectSyncMap: this.projectSyncMap,
            projectPollingSuspended: this.projectAutoRefreshSuspended,
            projectSnapshotSignature: this.projectSnapshotSignature,
            projectLastSnapshot: this.projectLastSnapshot,
            projectLastInvalidationSource: this.projectLastInvalidationSource,
        };
    }

    private getProjectKeyForSync(sync: InvalidateSync): string | null {
        for (const [projectKey, candidate] of this.projectSyncMap.entries()) {
            if (candidate === sync) return projectKey;
        }
        return null;
    }

    private shouldSkipAutoRefreshForProject(projectKey: string): boolean {
        if (this.autoRefresh.hasReadyWatch(projectKey)) return true;
        const minIntervalMs = readScmAutoRefreshProjectMinIntervalMs();
        if (minIntervalMs <= 0) return false;
        const lastAutoRefreshAt = this.projectLastAutoRefreshAt.get(projectKey);
        if (typeof lastAutoRefreshAt !== 'number') return false;
        return Date.now() - lastAutoRefreshAt < minIntervalMs;
    }

    private markAutoRefreshForProject(projectKey: string): void {
        this.projectLastAutoRefreshAt.set(projectKey, Date.now());
    }

    private resolveObservedProjectKey(folderKey: string): string {
        const projectKey = this.folderToProjectKey.get(folderKey);
        return projectKey && this.projectLastSnapshot.has(projectKey) ? projectKey : folderKey;
    }

    private workspaceProjectKey(scope: WorkspaceScopeBase): string | null {
        const folderKey = tryBuildWorkspaceCacheKey(scope);
        return folderKey ? this.resolveObservedProjectKey(folderKey) : null;
    }

    private moveObservedProjectKey(fromKey: string, toKey: string): void {
        moveProjectStateKey({ fromKey, toKey, stateMaps: this.stateMaps });
        this.folderToProjectKey.set(fromKey, toKey);
        const lastAutoRefreshAt = this.projectLastAutoRefreshAt.get(fromKey);
        if (lastAutoRefreshAt !== undefined && !this.projectLastAutoRefreshAt.has(toKey)) {
            this.projectLastAutoRefreshAt.set(toKey, lastAutoRefreshAt);
        }
        this.projectLastAutoRefreshAt.delete(fromKey);
    }

    private publishWorkspaceWatchFailure(scope: WorkspaceScopeBase, projectKey: string, reason: ScmWorkspaceWatchUnavailable): void {
        // An older daemon lacks observation, not SCM reads. Keep its ordinary Git refresh path.
        if (isRpcMethodNotFoundResult({ errorCode: reason.code })) return;
        this.publishWorkspaceFailure(scope, projectKey, reason);
    }

    private readWorkspaceWatchFailure(scope: WorkspaceScopeBase, projectKey: string): ProjectScmSnapshotError | null {
        const reason = this.autoRefresh.getUnavailable(projectKey);
        if (!reason || isRpcMethodNotFoundResult({ errorCode: reason.code })) return null;
        return this.projectWorkspaceFailure(scope, reason);
    }

    private projectWorkspaceFailure(scope: WorkspaceScopeBase | undefined, reason: ScmWorkspaceWatchUnavailable,
        actionErrorCode = reason.code): ProjectScmSnapshotError {
        const stopped = scope?.workspace !== undefined && actionErrorCode === MANAGED_POWER_REQUIRED;
        const controllerUnavailable = scope?.workspace !== undefined && actionErrorCode === RPC_ERROR_CODES.METHOD_NOT_AVAILABLE;
        const failure = reason.failureCause !== undefined || reason.requestId !== undefined || reason.effectAttempted !== undefined
            ? readUiScmActionFailure({ ...reason, errorCode: actionErrorCode, error: reason.message }) : null;
        return {
            message: reason.message, at: Date.now(),
            errorCode: stopped || controllerUnavailable ? actionErrorCode : reason.code,
            ...(failure ? { failure } : {}),
            ...(stopped ? { nextAction: { kind: 'start_workspace' } } : {}),
        };
    }

    private publishWorkspaceFailure(scope: WorkspaceScopeBase, projectKey: string, reason: ScmWorkspaceWatchUnavailable,
        actionErrorCode?: string): void {
        const state = storage.getState();
        const error = this.projectWorkspaceFailure(scope, reason, actionErrorCode);
        state.publishSessionProjectScmSnapshots(
            this.getProjectSessions(projectKey).map(ref => ({ ...ref, error })),
            [{ scope, error }],
        );
    }

    /** Session and Project refreshes join this same workspace queue. */
    getWorkspaceSync(scope: WorkspaceScopeBase): InvalidateSync {
        const projectKey = this.workspaceProjectKey(scope);
        if (!projectKey) return new InvalidateSync(async () => {});
        return this.getWorkspaceSyncForProject(scope, projectKey);
    }

    private getWorkspaceSyncForProject(scope: WorkspaceScopeBase, projectKey: string): InvalidateSync {
        let sync = this.projectSyncMap.get(projectKey);
        if (!sync) {
            let created!: InvalidateSync;
            created = new InvalidateSync(() => {
                const key = this.getProjectKeyForSync(created) ?? projectKey;
                return this.refreshWorkspace(scope, this.projectLastInvalidationSource.get(key) ?? 'unknown', key);
            });
            sync = created;
            this.projectSyncMap.set(projectKey, sync);
        }
        return sync;
    }

    private async refreshWorkspace(scope: WorkspaceScopeBase, source: InvalidationSource, projectKey: string): Promise<void> {
        this.projectLastInvalidationSource.delete(projectKey);
        const state = storage.getState();
        if (source === 'unknown' && this.projectAutoRefreshSuspended.has(projectKey)) return;
        let activeKey = projectKey;
        // A covering checkout can paint this folder before its own queue has observed it.
        const observed = this.projectLastSnapshot.get(projectKey);
        const demandScope = { ...scope, rootPath: observed?.repo.rootPath ?? scope.rootPath };
        const requestedList = hasScmEntriesDemand({ kind: 'workspace', scope: demandScope }) || this.projectNeedsEntries(projectKey);
        const pageSize = this.projectEntriesPageSize(demandScope, projectKey);
        const previousPage = observed ? state.getWorkspaceScmSnapshot(scope) : null;
        const pending = this.projectEntriesRequests.get(projectKey);
        const pendingPage = pending?.request;
        const requestedPage: ScmStatusSnapshotRequest['entriesPage'] = requestedList && pageSize !== undefined
            ? source === 'unknown' && pendingPage && previousPage?.entriesPage && (pendingPage.path || pendingPage.cursor === previousPage.entriesPage.nextCursor)
                ? pendingPage : { limit: Math.max(pageSize, previousPage?.entriesPage
                    ? previousPage.entriesPage.nextCursor ?? previousPage.entriesPage.totalFiles : 0) }
            : undefined;
        const requestOptions = {
            ...(requestedList ? { entriesPage: requestedPage } : { detail: 'summary' as const }),
            probePath: !observed,
        };
        const recovering = source === 'workspace_recovery';
        if (recovering) projectManager.setWorkspaceScmRecoveryInFlight(scope, true);
        try {
            if (recovering && !scope.workspace) await clearSearchCacheForProject(this.getProjectSessions(projectKey), scope, 'recovery');
            // Legacy unscoped Sessions retain their existing Session/Machine routing and branch observation.
            // Exact-Home Sessions and Project use the incumbent addressed Machine read.
            const legacy = this.getProjectSessions(projectKey).find(ref => ref.serverId === null);
            const response = legacy
                ? await scmRepositoryService.fetchSnapshotForSession(legacy.sessionId, requestOptions)
                : await scmRepositoryService.fetchSnapshotForMachinePath({
                    serverId: scope.serverId, machineId: scope.machineId, path: scope.rootPath,
                    ...(scope.workspace ? { workspace: scope.workspace } : {}),
                    ...requestOptions,
                });
            const append = requestedPage && (requestedPage.path || requestedPage.cursor !== undefined);
            const snapshot = response?.entriesPage && append && previousPage?.entriesPage
                ? { ...response, entries: [...new Map([...previousPage.entries, ...response.entries].map(entry => [entry.path, entry])).values()],
                    entriesPage: { ...response.entriesPage, nextCursor: requestedPage.path
                        ? previousPage.entriesPage.nextCursor : response.entriesPage.nextCursor } }
                : response;
            const canonicalScope = snapshot?.repo.isRepo && snapshot.repo.rootPath
                ? { ...scope, rootPath: snapshot.repo.rootPath } : scope;
            activeKey = tryBuildWorkspaceCacheKey(canonicalScope) ?? projectKey;
            if (activeKey !== projectKey) {
                this.moveObservedProjectKey(projectKey, activeKey);
                for (const [sessionKey, key] of this.sessionToProjectKey) {
                    if (key === projectKey) this.sessionToProjectKey.set(sessionKey, activeKey);
                }
            }
            if (!snapshot) {
                state.updateWorkspaceScmStatus(scope, null);
                state.updateWorkspaceScmSnapshot(scope, null);
                state.pruneWorkspaceScmCommitSelectionPaths(scope, new Set());
                return;
            }
            const previousSnapshot = this.projectLastSnapshot.get(activeKey) ?? state.getWorkspaceScmSnapshot(scope);
            const watchError = this.readWorkspaceWatchFailure(scope, activeKey);
            const replaceWatch = recovering && scope.workspace && (watchError?.errorCode === 'project_account_rows_changed'
                || watchError?.errorCode === 'project_account_rows_unavailable' || watchError?.errorCode === 'admission_unavailable'
                || watchError?.errorCode === 'holder_disconnected');
            // The admitted replacement read is current even while its replacement watch is attaching.
            const settledError = replaceWatch ? null : watchError;
            const recovered = recovering && settledError === null;
            const publication = recovering || source === 'filesystem' ? { contentChanged: true, recovered } : undefined;
            const unchangedHeldList = isUnchangedCountsOfHeldList(previousSnapshot, snapshot);
            const snapshotChanged = publication !== undefined || !unchangedHeldList
                && !areScmWorkingSnapshotsEquivalentIgnoringFetchedAt(previousSnapshot, snapshot);
            if (snapshotChanged) this.projectLastSnapshot.set(activeKey, snapshot);
            else if (!this.projectLastSnapshot.has(activeKey)) this.projectLastSnapshot.set(activeKey, previousSnapshot ?? snapshot);
            const refs = new Map(this.getProjectSessions(activeKey).map(ref => [this.getSessionSyncKey(ref.sessionId, ref.serverId), ref]));
            if (snapshot.repo.isRepo && snapshot.repo.rootPath) {
                const sessionIdsByHome = new Map<string | null, string[]>();
                for (const { sessionId, serverId } of refs.values()) {
                    const ids = sessionIdsByHome.get(serverId);
                    if (ids) ids.push(sessionId);
                    else sessionIdsByHome.set(serverId, [sessionId]);
                }
                const nestedRoots = this.getObservedNestedRepoRoots(snapshot.repo.rootPath,
                    rootPath => tryBuildWorkspaceCacheKey({ ...scope, rootPath }));
                for (const [serverId, referenceIds] of sessionIdsByHome) {
                    for (const sessionId of getRepoScopeSessionIds(referenceIds, snapshot.repo.rootPath, serverId, nestedRoots)) {
                        const key = this.getSessionSyncKey(sessionId, serverId);
                        refs.set(key, { sessionId, serverId });
                    }
                }
            }
            // A successful read settles the error to the watch's unavailability, if any, in one publication.
            const status = snapshot.repo.isRepo ? snapshotToScmStatus(snapshot) : null;
            const update = { snapshot, status, options: publication, onlyIfMissing: !snapshotChanged, error: settledError };
            const workspaces = canonicalScope.rootPath === scope.rootPath ? [scope] : [scope, canonicalScope];
            state.publishSessionProjectScmSnapshots(
                [...refs.values()].map(ref => ({ ...ref, ...update, onlyIfMissing: update.onlyIfMissing
                    && state.getSessionProjectScmSnapshot(ref.sessionId, ref.serverId)?.repo.rootPath === snapshot.repo.rootPath })),
                workspaces.map(scope => ({ scope, ...update, onlyIfMissing: update.onlyIfMissing
                    && state.getWorkspaceScmSnapshot(scope)?.repo.rootPath === snapshot.repo.rootPath })),
            );
            if (pending && requestedPage === pendingPage && !snapshot.detail && this.projectEntriesRequests.get(projectKey) === pending) {
                pending.answered = true;
            }
            const previousSignature = this.projectSnapshotSignature.get(activeKey)
                ?? (previousSnapshot ? buildSnapshotSignature(previousSnapshot) : undefined);
            const signature = unchangedHeldList && previousSignature !== undefined
                ? previousSignature : buildSnapshotSignature(snapshot);
            // The first observed checkout is a baseline; only a changed checkout invalidates its file listing.
            const signatureChanged = previousSignature !== undefined && signature !== previousSignature;
            this.projectSnapshotSignature.set(activeKey, signature);
            this.ensureAccountDepartureCleanup();
            this.markAutoRefreshForProject(activeKey);
            if (requestedList) {
                notifyScmEntriesUnheld({ kind: 'workspace', scope });
                for (const ref of refs.values()) notifyScmEntriesUnheld(this.readEntriesDemandSlot(ref.sessionId, ref.serverId));
                const currentPageSize = this.projectEntriesPageSize(canonicalScope, activeKey);
                if (snapshot.entriesPage?.nextCursor != null && (currentPageSize === undefined
                    || snapshot.entries.length < currentPageSize)) {
                    // A full or larger reader can arrive while this page is in flight.
                    this.getWorkspaceSync(canonicalScope).invalidateCoalesced({ rerunIfStarted: true });
                }
            } else if (hasScmEntriesDemand({ kind: 'workspace', scope: canonicalScope }) || this.projectNeedsEntries(activeKey)) {
                // A list can mount while this summary is in flight, before admission
                // has a published snapshot to upgrade. Finish through the same queue.
                this.getWorkspaceSync(canonicalScope).invalidateCoalesced({ rerunIfStarted: true });
            }
            if (recovered && scope.workspace) {
                // Files and same-HEAD Code history resume once the shared recovery read succeeds.
                await clearSearchCacheForProject([...refs.values()], canonicalScope, 'recovery');
            } else if ((source === 'filesystem' || signatureChanged) && !recovering) {
                // A filesystem change can alter Files while the SCM summary stays the same.
                await clearSearchCacheForProject([...refs.values()], canonicalScope);
            }
            if (replaceWatch) this.autoRefresh.reconcile(activeKey, { reattachUnavailable: true });
        } catch (error) {
            const failure = scmFallbackError(error, { method: RPC_METHODS.SCM_STATUS_SNAPSHOT, request: {} });
            this.publishWorkspaceFailure(scope, activeKey, { ...failure, code: failure.errorCode, message: failure.error }, failure.actionErrorCode);
            if (failure.errorCode === SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED) this.projectAutoRefreshSuspended.add(activeKey);
            reportScmStatusSyncError({ serverId: scope.serverId, error });
        } finally {
            if (recovering) projectManager.setWorkspaceScmRecoveryInFlight(scope, false);
            if (pending && this.projectEntriesRequests.get(projectKey) === pending) this.projectEntriesRequests.delete(projectKey);
            this.autoRefresh.reconcile(projectKey);
            if (activeKey !== projectKey) this.autoRefresh.reconcile(activeKey);
        }
    }

    private getObservedNestedRepoRoots(repoRoot: string, keyForRoot: (rootPath: string) => string | null): string[] {
        const nestedRoots: string[] = [];
        for (const [key, snapshot] of this.projectLastSnapshot) {
            const root = snapshot?.repo.isRepo ? snapshot.repo.rootPath : null;
            if (!root || key !== keyForRoot(root)) continue;
            if (isSessionPathWithinRepoRoot(root, repoRoot) && !isSessionPathWithinRepoRoot(repoRoot, root)) {
                nestedRoots.push(root);
            }
        }
        return nestedRoots;
    }

    private getCoveringProjectForSession(
        sessionId: string,
        serverId: string | null | undefined,
        scope: WorkspaceScopeBase | null,
    ): { key: string; snapshot: ScmWorkingSnapshot } | null {
        const { workspacePath, machineId, homeDir } = readScmSessionContext(sessionId, serverId);
        if (!workspacePath || !machineId || machineId === 'unknown') return null;

        let best: { key: string; snapshot: ScmWorkingSnapshot } | null = null;
        for (const [key, snapshot] of this.projectLastSnapshot) {
            if (!snapshot?.repo.isRepo || !snapshot.repo.rootPath) continue;
            const root = snapshot.repo.rootPath;
            const expected = scope ? tryBuildWorkspaceCacheKey({ ...scope, rootPath: root }) : `${machineId}:${root}`;
            if (key !== expected || !isSessionPathWithinRepoRoot(workspacePath, root, homeDir)) continue;
            const bestRoot = best?.snapshot.repo.rootPath;
            if (!bestRoot || isSessionPathWithinRepoRoot(root, bestRoot, homeDir)) best = { key, snapshot };
        }
        return best;
    }

    private publishSnapshotToSession(
        state: ReturnType<typeof storage.getState>,
        sessionId: string,
        snapshot: ScmWorkingSnapshot,
        serverId?: string | null,
    ): void {
        this.publishSnapshotToSessions(state, [sessionId], snapshot, serverId);
    }

    private publishSnapshotToSessions(
        state: ReturnType<typeof storage.getState>,
        sessionIds: readonly string[],
        snapshot: ScmWorkingSnapshot,
        serverId?: string | null,
    ): void {
        if (sessionIds.length === 0) return;
        const status = snapshot.repo.isRepo ? snapshotToScmStatus(snapshot) : null;
        state.publishSessionProjectScmSnapshots(sessionIds.map((sessionId) => ({
            sessionId,
            ...(serverId ? { serverId } : {}),
            snapshot,
            status,
        })));
    }

    private hydrateSessionFromCachedProjectSnapshot(
        sessionId: string,
        snapshot: ScmWorkingSnapshot,
        serverId?: string | null,
    ): void {
        const state = storage.getState();
        if (state.getSessionProjectScmSnapshot(sessionId, serverId)) return;
        this.publishSnapshotToSession(state, sessionId, snapshot, serverId);
    }

    /**
     * Get project key string for a session
     */
    private getSessionSyncKey(sessionId: string, serverId?: string | null): string {
        const exactServerId = serverId?.trim();
        return exactServerId ? `${exactServerId}\u0000${sessionId}` : sessionId;
    }

    /** Every mapped Session, decoded from its sync key (see getSessionSyncKey). */
    private getMappedSessions(): Array<{ sessionId: string; serverId: string | null }> {
        return Array.from(this.sessionToProjectKey.keys(), (sessionSyncKey) => {
            const separator = sessionSyncKey.indexOf('\u0000');
            return separator < 0
                ? { sessionId: sessionSyncKey, serverId: null }
                : { sessionId: sessionSyncKey.slice(separator + 1), serverId: sessionSyncKey.slice(0, separator) };
        });
    }

    /** The Sessions mapped to a project, decoded from their sync keys (see getSessionSyncKey). */
    private getProjectSessions(projectKey: string): Array<{ sessionId: string; serverId: string | null }> {
        const sessions: Array<{ sessionId: string; serverId: string | null }> = [];
        for (const [sessionSyncKey, key] of this.sessionToProjectKey.entries()) {
            if (key !== projectKey) continue;
            const separator = sessionSyncKey.indexOf('\u0000');
            sessions.push(separator < 0
                ? { sessionId: sessionSyncKey, serverId: null }
                : { sessionId: sessionSyncKey.slice(separator + 1), serverId: sessionSyncKey.slice(0, separator) });
        }
        return sessions;
    }

    private getProjectKeyForSession(sessionId: string, serverId?: string | null): string | null {
        const sessionSyncKey = this.getSessionSyncKey(sessionId, serverId);
        const mapped = this.sessionToProjectKey.get(sessionSyncKey);
        if (mapped && this.projectLastSnapshot.has(mapped)) return mapped;
        const state = storage.getState();
        const exactServerId = serverId?.trim();
        const scope = resolveWorkspaceTargetForSessionFromState(state, exactServerId ? { sessionId, serverId: exactServerId } : sessionId);
        if (scope) return this.workspaceProjectKey(scope);
        if (exactServerId) return null;
        const session = state.sessions[sessionId];
        if (!session) {
            return null;
        }
        const workspaceContext = readSessionWorkspaceContext(state, sessionId);
        if (!workspaceContext.workspacePath) {
            return null;
        }
        const machineScopeId = workspaceContext.projectMachineId
            ?? resolveProjectMachineScopeId(readSessionOwnerMetadataView(session) ?? {});
        return this.resolveObservedProjectKey(`${machineScopeId}:${workspaceContext.workspacePath}`);
    }

    /**
     * Get or create source-control status sync for a session (creates project-based sync)
     */
    getSync(sessionId: string, serverId?: string | null): InvalidateSync {
        const exactServerId = serverId?.trim();
        const sessionSyncKey = this.getSessionSyncKey(sessionId, exactServerId);
        const projectKey = this.getProjectKeyForSession(sessionId, exactServerId);
        if (!projectKey) {
            // Return a no-op sync if no valid project
            return new InvalidateSync(async () => {});
        }

        const scope = resolveWorkspaceTargetForSessionFromState(storage.getState(), exactServerId ? { sessionId, serverId: exactServerId } : sessionId);
        // A covering cached snapshot can paint the Session immediately. Only an observed
        // checkout can move its status queue away from the original directory.
        const previousProjectKey = this.sessionToProjectKey.get(sessionSyncKey);
        if (previousProjectKey !== projectKey) {
            const cached = this.projectLastSnapshot.get(projectKey)
                ?? this.getCoveringProjectForSession(sessionId, scope?.serverId ?? exactServerId, scope)?.snapshot;
            this.sessionToProjectKey.set(sessionSyncKey, projectKey);
            if (previousProjectKey && this.getProjectSessions(previousProjectKey).length === 0) this.cleanupProjectState(previousProjectKey);
            if (cached) this.hydrateSessionFromCachedProjectSnapshot(sessionId, cached, exactServerId);
        }

        if (scope) return this.getWorkspaceSyncForProject({
            ...scope, rootPath: this.projectLastSnapshot.get(projectKey)?.repo.rootPath ?? scope.rootPath,
        }, projectKey);

        let sync = this.projectSyncMap.get(projectKey);
        if (!sync) {
            let createdSync!: InvalidateSync;
            createdSync = new InvalidateSync(() => {
                const currentProjectKey = this.getProjectKeyForSync(createdSync) ?? projectKey;
                return this.fetchScmStatusForProject(currentProjectKey);
            });
            sync = createdSync;
            this.projectSyncMap.set(projectKey, sync);
        }

        return sync;
    }

    /**
     * A mounted list consumer (Git/Review pane, file lists) of this Session's repository. While any
     * is held the repository refreshes with its changed-file list; otherwise with the shared counts.
     * A summary already published is upgraded once, at admission.
     */
    retainEntriesDemand(sessionId: string, serverId?: string | null): () => void {
        return retainScmEntriesDemand(this.readEntriesDemandSlot(sessionId, serverId?.trim() || null));
    }

    /**
     * A mounted list consumer holds its slot through this owner, so the owner's admission and release
     * listeners exist before the consumer needs them, even where nothing else has loaded this module.
     */
    retainEntriesHold(slot: ScmEntriesDemandSlot): () => void {
        return retainScmEntriesHold(slot);
    }

    /** The store slot a Session's snapshot lives in: its workspace scope, or the legacy Session slot. */
    private readEntriesDemandSlot(sessionId: string, serverId: string | null): ScmEntriesDemandSlot {
        const scope = resolveSessionScmScopeFromState(storage.getState(), sessionId, serverId);
        return scope ? { kind: 'workspace', scope } : { kind: 'session', sessionId };
    }

    /**
     * A slot's first list consumer upgrades the summary already published there, once. The returned
     * unsubscribe ends this owner's listening (the app singleton never does; isolated test owners may).
     */
    readonly stopEntriesDemandAdmissions = subscribeScmEntriesDemandAdmissions((slot) => {
        if (slot.kind === 'workspace') {
            const snapshot = storage.getState().getWorkspaceScmSnapshot(slot.scope);
            const pageSize = readScmEntriesPageSize(slot);
            const projectKey = this.workspaceProjectKey(slot.scope);
            if (projectKey && this.projectLastInvalidationSource.get(projectKey) === 'mutation'
                || snapshot?.detail || snapshot?.entriesPage?.nextCursor != null
                && (pageSize === undefined || snapshot.entries.length < pageSize)) this.getWorkspaceSync(slot.scope).invalidateCoalesced();
            return;
        }
        for (const { sessionId, serverId } of this.getMappedSessions()) {
            if (!isSameScmEntriesDemandSlot(slot, this.readEntriesDemandSlot(sessionId, serverId))) continue;
            const projectKey = this.getProjectKeyForSession(sessionId, serverId);
            if (!storage.getState().getSessionProjectScmSnapshot(sessionId, serverId)?.detail
                && !(projectKey && this.projectLastInvalidationSource.get(projectKey) === 'mutation')) return;
            // Coalesces with a refresh the consumer's own mount already queued.
            this.getSync(sessionId, serverId).invalidateCoalesced();
            return;
        }
    });

    /**
     * The last consumer of a slot closed: the slot keeps its counts and drops its rows until a
     * consumer mounts again (the admission above, or the workspace controller, re-reads).
     */
    readonly stopEntriesDemandReleases = subscribeScmEntriesDemandReleases((slot) => {
        const state = storage.getState();
        const snapshot = slot.kind === 'workspace' ? state.getWorkspaceScmSnapshot(slot.scope)
            : state.getSessionProjectScmSnapshot(slot.sessionId);
        if (!snapshot) return;
        scmRepositoryService.releaseProjectEntries(snapshot.projectKey);
        for (const [projectKey, last] of this.projectLastSnapshot) {
            if (last?.projectKey === snapshot.projectKey && !last.detail) this.projectLastSnapshot.set(projectKey, readScmSnapshotCounts(last));
        }
        if (snapshot.detail || snapshot.entries.length === 0) return;
        const released = readScmSnapshotCounts(snapshot);
        if (slot.kind === 'workspace') state.updateWorkspaceScmSnapshot(slot.scope, released);
        else state.updateSessionProjectScmSnapshot(slot.sessionId, released);
    });

    /** The project's snapshot slot has a presented list consumer (see `scmEntriesDemand`). */
    private projectNeedsEntries(projectKey: string): boolean {
        return this.getProjectSessions(projectKey).some(({ sessionId, serverId }) =>
            hasScmEntriesDemand(this.readEntriesDemandSlot(sessionId, serverId)));
    }

    /**
     * Invalidate source-control status for a session (triggers refresh for the entire project)
     */
    invalidate(sessionId: string): void {
        this.invalidateFromAutoRefresh(sessionId);
    }

    invalidateFromAutoRefresh(sessionId: string, serverId?: string | null): void {
        const exactServerId = serverId?.trim();
        if (exactServerId) {
            const projectKey = this.getProjectKeyForSession(sessionId, exactServerId);
            if (!projectKey || this.projectAutoRefreshSuspended.has(projectKey)) return;
            if (this.shouldSkipAutoRefreshForProject(projectKey)) return;
            this.markAutoRefreshForProject(projectKey);
            this.getSync(sessionId, exactServerId).invalidate();
            return;
        }
        const projectKey = this.getProjectKeyForSession(sessionId);
        if (!projectKey) return;
        if (this.projectAutoRefreshSuspended.has(projectKey)) {
            return;
        }
        if (this.shouldSkipAutoRefreshForProject(projectKey)) {
            return;
        }
        this.markAutoRefreshForProject(projectKey);
        this.invalidateWithSource(sessionId, 'unknown');
    }

    async invalidateFromAutoRefreshAndAwait(sessionId: string, serverId?: string | null): Promise<void> {
        const exactServerId = serverId?.trim();
        if (exactServerId) {
            const projectKey = this.getProjectKeyForSession(sessionId, exactServerId);
            if (!projectKey || this.projectAutoRefreshSuspended.has(projectKey)) return;
            if (this.shouldSkipAutoRefreshForProject(projectKey)) return;
            this.markAutoRefreshForProject(projectKey);
            return await this.getSync(sessionId, exactServerId).invalidateAndAwait();
        }
        const projectKey = this.getProjectKeyForSession(sessionId);
        if (!projectKey) return;
        if (this.projectAutoRefreshSuspended.has(projectKey)) {
            return;
        }
        if (this.shouldSkipAutoRefreshForProject(projectKey)) {
            return;
        }
        this.markAutoRefreshForProject(projectKey);
        const sync = this.getSync(sessionId);
        await sync.invalidateAndAwait();
    }

    invalidateFromUser(sessionId: string, serverId?: string | null): void {
        const exactServerId = serverId?.trim();
        if (exactServerId) {
            const projectKey = this.getProjectKeyForSession(sessionId, exactServerId);
            if (!projectKey) return;
            this.projectAutoRefreshSuspended.delete(projectKey);
            this.getSync(sessionId, exactServerId).invalidate();
            return;
        }
        const projectKey = this.getProjectKeyForSession(sessionId);
        if (!projectKey) return;
        this.projectAutoRefreshSuspended.delete(projectKey);
        this.invalidateWithSource(sessionId, 'unknown');
    }

    async invalidateFromUserAndAwait(target: string | WorkspaceScopeBase, serverId?: string | null): Promise<void> {
        const projectKey = typeof target === 'string' ? this.getProjectKeyForSession(target, serverId) : this.workspaceProjectKey(target);
        if (!projectKey) return;
        this.projectAutoRefreshSuspended.delete(projectKey);
        const sync = typeof target === 'string' ? this.getSync(target, serverId) : this.getWorkspaceSync(target);
        if (typeof target === 'string') await sync.invalidateAndAwait();
        else {
            sync.invalidateCoalesced();
            await sync.awaitQueue();
        }
    }

    /**
     * Returns true when this workspace already holds a current, error-free snapshot satisfying
     * the caller's requested detail level under an active watch or canonical freshness lease.
     */
    isWorkspaceSnapshotFreshForMount(
        scope: WorkspaceScopeBase,
        options?: Readonly<{ detail?: 'summary'; entriesPageSize?: number }>,
    ): boolean {
        this.ensureAccountDepartureCleanup();
        const projectKey = this.workspaceProjectKey(scope);
        if (!projectKey) return false;
        if (this.projectLastInvalidationSource.get(projectKey) === 'mutation') return false;
        const state = storage.getState();
        if (state.getWorkspaceScmSnapshotError(scope)) return false;
        const snapshot = state.getWorkspaceScmSnapshot(scope);
        if (!snapshot) return false;
        if (options?.detail !== 'summary') {
            if (snapshot.detail) return false;
            if (
                typeof options?.entriesPageSize === 'number'
                && snapshot.entriesPage?.nextCursor != null
                && snapshot.entries.length < options.entriesPageSize
            ) {
                return false;
            }
        }
        return this.shouldSkipAutoRefreshForProject(projectKey);
    }

    /**
     * Mount-coalesced workspace refresh: reuses an already-fresh snapshot or joins an in-flight
     * workspace snapshot queue instead of forcing a duplicate `scm.status.snapshot` RPC on sibling
     * component mounts (Project Header + Overview widgets + Code tab).
     */
    async ensureWorkspaceFreshForMountAndAwait(
        scope: WorkspaceScopeBase,
        options?: Readonly<{ detail?: 'summary'; entriesPageSize?: number }>,
    ): Promise<void> {
        if (this.isWorkspaceSnapshotFreshForMount(scope, options)) return;
        const projectKey = this.workspaceProjectKey(scope);
        if (!projectKey) return;
        this.projectAutoRefreshSuspended.delete(projectKey);
        const sync = this.getWorkspaceSync(scope);
        sync.invalidateCoalesced();
        await sync.awaitQueue();
    }

    private mutationSync(sessionId: string, serverId?: string | null): InvalidateSync | null {
        const exactServerId = serverId?.trim();
        const sessionProjectKey = this.getProjectKeyForSession(sessionId, exactServerId);
        if (!sessionProjectKey) return null;
        const scope = resolveWorkspaceTargetForSessionFromState(storage.getState(), exactServerId ? { sessionId, serverId: exactServerId } : sessionId);
        const covering = !this.projectLastSnapshot.has(sessionProjectKey)
            ? this.getCoveringProjectForSession(sessionId, scope?.serverId ?? exactServerId, scope) : null;
        const projectKey = covering?.key ?? sessionProjectKey;
        if (this.projectAutoRefreshSuspended.has(projectKey)) return null;
        // The existing source marker makes hidden data stale; its next presented admission consumes it.
        recordProjectInvalidationSource(this.projectLastInvalidationSource, projectKey, 'mutation');
        if (!this.autoRefresh.hasDemand(projectKey) && !this.projectNeedsEntries(projectKey)) return null;
        return covering ? this.projectSyncMap.get(projectKey) ?? null : this.getSync(sessionId, exactServerId);
    }

    invalidateFromMutation(sessionId: string, serverId?: string | null): void {
        this.mutationSync(sessionId, serverId)?.invalidate();
    }

    async invalidateFromMutationAndAwait(target: string | WorkspaceScopeBase, serverId?: string | null): Promise<void> {
        if (typeof target === 'string') {
            await this.mutationSync(target, serverId)?.invalidateAndAwait();
            return;
        }
        const projectKey = this.workspaceProjectKey(target);
        if (!projectKey) return;
        recordProjectInvalidationSource(this.projectLastInvalidationSource, projectKey, 'mutation');
        await this.getWorkspaceSync(target).invalidateAndAwait();
    }

    /**
     * Stop source-control status sync for a session
     */
    stop(sessionId: string, serverId?: string | null): void {
        const sessionSyncKey = this.getSessionSyncKey(sessionId, serverId);
        const projectKey = this.sessionToProjectKey.get(sessionSyncKey);
        if (!projectKey) return;

        this.sessionToProjectKey.delete(sessionSyncKey);

        // Only stop the project sync if no other sessions are using it.
        const hasOtherSessions = Array.from(this.sessionToProjectKey.values()).includes(projectKey);
        if (hasOtherSessions) return;

        this.cleanupProjectState(projectKey);
    }

    /**
     * Clear source-control status for a session when it's deleted.
     * Similar to stop() but also clears any stored repository status.
     *
     * `serverId` is the deleted carrier's Home. Live registrations are mixed: most
     * callers pass the exact Home (`serverId\u0000sessionId`), a few still register
     * bare, so both keys are stopped. Omitting it clears only the bare key, which is
     * correct only when the caller genuinely has no Home in hand.
     */
    clearForSession(sessionId: string, serverId?: string | null): void {
        const state = storage.getState();
        const exactServerId = serverId?.trim();
        if (exactServerId) this.stop(sessionId, exactServerId);
        this.stop(sessionId);
        state.applyScmStatus(sessionId, null);
        state.updateSessionProjectScmSnapshot(sessionId, null);
        state.updateSessionProjectScmSnapshotError(sessionId, null);
    }

    private cleanupProjectState(projectKey: string): void {
        if (this.autoRefresh.hasDemand(projectKey)) return;
        const sync = this.projectSyncMap.get(projectKey);
        if (sync) {
            sync.stop();
            this.projectSyncMap.delete(projectKey);
        }

        this.projectAutoRefreshSuspended.delete(projectKey);
        this.projectLastAutoRefreshAt.delete(projectKey);
        this.projectSnapshotSignature.delete(projectKey);
        this.projectLastSnapshot.delete(projectKey);
        for (const [folderKey, key] of this.folderToProjectKey) {
            if (key === projectKey) this.folderToProjectKey.delete(folderKey);
        }
        this.projectLastInvalidationSource.delete(projectKey);
        this.projectEntriesRequests.delete(projectKey);
    }

    private getAnySessionForProject(projectKey: string, serverId?: string): string | null {
        for (const { sessionId, serverId: home } of this.getProjectSessions(projectKey)) {
            if ((home ?? undefined) !== serverId) continue;
            if (readScmSessionContext(sessionId, serverId).workspacePath) {
                return sessionId;
            }
        }
        return null;
    }

    /**
     * Fetch source-control status for a project using any session in that project.
     */
    private async fetchScmStatusForProject(projectKey: string): Promise<void> {
        const sessionId = this.getAnySessionForProject(projectKey);
        if (!sessionId) return;

        let scheduledProjectKey = projectKey;
        try {
            const state = storage.getState();
            const requestedList = this.projectNeedsEntries(projectKey);
            const snapshot = await scmRepositoryService.fetchSnapshotForSession(sessionId, {
                ...(!requestedList ? { detail: 'summary' } : {}),
                probePath: !this.projectLastSnapshot.has(projectKey),
            });
            let activeProjectKey = projectKey;
            let scopeSessionIds = [sessionId];

            if (!snapshot) {
                state.applyScmStatus(sessionId, null);
                state.updateSessionProjectScmSnapshot(sessionId, null);
                state.pruneSessionProjectScmCommitSelectionPaths(sessionId, new Set());
                return;
            }

            const sessionWorkspaceContext = readSessionWorkspaceContext(state, sessionId);
            const session = state.sessions[sessionId];
            const scopeId =
                sessionWorkspaceContext.projectMachineId
                ?? resolveProjectMachineScopeId(
                    session ? readSessionOwnerMetadataView(session) ?? {} : {},
                );
            const repoRoot = snapshot.repo.rootPath;
            if (snapshot.repo.isRepo && scopeId !== 'unknown' && repoRoot) {
                activeProjectKey = `${scopeId}:${repoRoot}`;
                const nestedRoots = this.getObservedNestedRepoRoots(repoRoot, root => `${scopeId}:${root}`);
                scopeSessionIds = getRepoScopeSessionIds([sessionId], repoRoot, null, nestedRoots);
                if (activeProjectKey !== projectKey) {
                    this.moveObservedProjectKey(projectKey, activeProjectKey);
                    const staleProjectKeys = collectStaleProjectKeysAfterReassign({
                        sessionIds: this.getProjectSessions(projectKey).map(ref => this.getSessionSyncKey(ref.sessionId, ref.serverId)),
                        targetProjectKey: activeProjectKey,
                        sessionToProjectKey: this.sessionToProjectKey,
                    });
                    for (const staleKey of staleProjectKeys) this.cleanupProjectState(staleKey);
                }
            }
            scheduledProjectKey = activeProjectKey;

            const previousSnapshot = this.projectLastSnapshot.get(activeProjectKey) ?? null;
            this.projectLastInvalidationSource.delete(activeProjectKey);
            this.projectLastInvalidationSource.delete(projectKey);

            const signature = buildSnapshotSignature(snapshot);
            const previousSignature = this.projectSnapshotSignature.get(activeProjectKey);
            const signatureChanged = signature !== previousSignature;
            const snapshotChanged = !isUnchangedCountsOfHeldList(previousSnapshot, snapshot)
                && !areScmWorkingSnapshotsEquivalentIgnoringFetchedAt(previousSnapshot, snapshot);
            const scopedSessionIdsMissingSnapshot = snapshotChanged
                ? []
                : scopeSessionIds.filter((scopedSessionId) => state.getSessionProjectScmSnapshot(scopedSessionId) == null);
            const publishSessionIds = snapshotChanged ? scopeSessionIds : scopedSessionIdsMissingSnapshot;

            if (signatureChanged) {
                this.projectSnapshotSignature.set(activeProjectKey, signature);
            }

            if (publishSessionIds.length > 0) {
                this.publishSnapshotToSessions(state, publishSessionIds, snapshot);
            } else {
                // No observable SCM changes; avoid churn. Still clear a previous error if present.
                state.publishSessionProjectScmSnapshots(scopeSessionIds.map(sessionId => ({ sessionId, error: null })));
            }

            if (snapshotChanged) this.projectLastSnapshot.set(activeProjectKey, snapshot);
            if (requestedList) notifyScmEntriesUnheld(this.readEntriesDemandSlot(sessionId, null));
            else if (this.projectNeedsEntries(activeProjectKey)) {
                this.getSync(sessionId).invalidateCoalesced({ rerunIfStarted: true });
            }
            if (signatureChanged) {
                await clearSearchCacheForProject(this.getProjectSessions(activeProjectKey));
            }
        } catch (error) {
            const failure = scmFallbackError(error, { method: RPC_METHODS.SCM_STATUS_SNAPSHOT, request: {} });
            storage.getState().updateSessionProjectScmSnapshotError(sessionId,
                this.projectWorkspaceFailure(undefined, { ...failure, code: failure.errorCode, message: failure.error }, failure.actionErrorCode));
            if (failure.errorCode === SCM_OPERATION_ERROR_CODES.FEATURE_UNSUPPORTED) {
                this.projectAutoRefreshSuspended.add(scheduledProjectKey);
            }
            reportScmStatusSyncError({ error });
        }
    }

    private invalidateWithSource(sessionId: string, source: InvalidationSource): void {
        const projectKey = this.getProjectKeyForSession(sessionId);
        if (!projectKey) return;

        recordProjectInvalidationSource(this.projectLastInvalidationSource, projectKey, source);
        this.getSync(sessionId).invalidate();
    }
}

// Global singleton instance
export const scmStatusSync = new ScmStatusSync();
