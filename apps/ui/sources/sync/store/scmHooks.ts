import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';

import { getStorage, useStorage } from '@/sync/domains/state/storageStore';
import { subscribeStoragePaths } from '@/sync/domains/state/storageSubscriptions';
import {
    captureServerProfileScopeResolver,
    getServerProfileLegacyServerIds,
} from '@/sync/domains/server/serverProfiles';
import { useServerProfilesGeneration } from '@/hooks/server/useServerProfilesGeneration';
import { projectManager } from '@/sync/runtime/orchestration/projectManager';
import { tryBuildWorkspaceCacheKey, type WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';
import { resolveSessionScmScopeFromState } from './domains/managedSessionScmScope';
import type { StorageState } from './types';
import { readScmSnapshotCounts, retainScmEntriesDemand, type ScmEntriesDemandSlot } from '@/scm/refresh/scmEntriesDemand';
import { scmStatusSync } from '@/scm/scmStatusSync';
import { selectScmChangedPaths } from '@/scm/scmStatusFiles';
import type { ScmWorkingSnapshot } from '@/sync/domains/state/storageTypes';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { ALWAYS_ACTIVE, useActiveGatedExternalStore, type ActiveSignal } from '@/utils/react/activeGatedExternalStore';

/** SCM facts are owned and published by ProjectManager, independently of Zustand state. */
function useScmValue<T>(scope: WorkspaceScopeBase | null, read: (state: StorageState) => T, gate = ALWAYS_ACTIVE): T {
    const store = getStorage();
    const key = scope ? tryBuildWorkspaceCacheKey(scope) : null;
    const subscribe = React.useCallback((listener: () => void) => key
        ? projectManager.subscribeScmSnapshots(listener, new Set([key]))
        : () => {}, [key]);
    const select = useShallow(read);
    const getSnapshot = () => select(store.getState());
    return useActiveGatedExternalStore(gate, subscribe, getSnapshot);
}

function buildSessionScmScopeSubscriptionPaths(
    sessionId: string | null,
    serverId: string | null | undefined,
    resolveScopeId: ReturnType<typeof captureServerProfileScopeResolver>,
): readonly (readonly PropertyKey[])[] {
    if (!sessionId) return [];
    const normalizedServerId = typeof serverId === 'string' ? serverId.trim() : '';
    if (!normalizedServerId) {
        return [
            ['state', 'sessions', sessionId],
            ['state', 'sessionListRowsByServerId'],
            ['state', 'sessionListViewDataByServerId'],
            ['state', 'machines'],
            ['state', 'machineListByServerId'],
        ];
    }
    const homeKeys = [...new Set([
        normalizedServerId,
        resolveScopeId(normalizedServerId),
        ...getServerProfileLegacyServerIds(normalizedServerId),
    ])];
    const paths: (readonly PropertyKey[])[] = [
        ['state', 'sessions', sessionId],
        ['state', 'machines'],
    ];
    for (const homeKey of homeKeys) {
        paths.push(['state', 'sessionListRowsByServerId', homeKey, sessionId]);
        paths.push(['state', 'machineListByServerId', homeKey]);
    }
    return paths;
}

function useSessionScmValue<T>(sessionId: string | null, serverId: string | null | undefined,
    read: (state: StorageState) => T, gate = ALWAYS_ACTIVE): T {
    const store = getStorage();
    // A row with no Session reads nothing, so it keeps no Home-profile reader attached.
    const profileGeneration = useServerProfilesGeneration(sessionId !== null);
    const resolveScopeId = React.useMemo(() => captureServerProfileScopeResolver(), [profileGeneration]);
    const scopePaths = React.useMemo(
        () => buildSessionScmScopeSubscriptionPaths(sessionId, serverId, resolveScopeId),
        [sessionId, serverId, resolveScopeId],
    );
    const subscribeScope = React.useCallback((listener: () => void) => (
        scopePaths.length === 0
            ? () => {}
            : subscribeStoragePaths(scopePaths, event => {
                if (event.kind === 'state') listener();
            })
    ), [scopePaths]);
    const selectScope = useShallow((state: StorageState) => {
        if (!sessionId) return null;
        return resolveSessionScmScopeFromState(state, sessionId, serverId)
            ?? (serverId == null ? state.getProjectForSession(sessionId)?.key ?? null : null);
    });
    const getScopeSnapshot = () => selectScope(store.getState());
    const scope = useActiveGatedExternalStore(gate, subscribeScope, getScopeSnapshot);
    return useScmValue(scope, read, gate);
}

function useProjectScmValue<T>(projectId: string | null, read: (state: StorageState) => T): T {
    const scope = useStorage(useShallow(state => projectId ? state.getProject(projectId)?.key ?? null : null));
    return useScmValue(scope, read);
}

export function useProjectScmStatus(projectId: string | null) {
    return useProjectScmValue(projectId, state => projectId ? state.getProjectScmStatus(projectId) : null);
}

export function useProjectScmSnapshot(projectId: string | null) {
    return useProjectScmValue(projectId, state => projectId ? state.getProjectScmSnapshot(projectId) : null);
}

export function useSessionProjectScmStatus(sessionId: string | null, serverId?: string | null) {
    return useSessionScmValue(sessionId, serverId, state => sessionId ? state.getSessionProjectScmStatus(sessionId, serverId) : null);
}

/**
 * The Session's working snapshot with its changed-file list. Presenting this is list demand: the
 * repository refreshes with entries while presented. Mounted keeps the rows, also hidden; closing
 * releases them. A summary delivery reads as the rows this consumer last had or, with none, as not
 * yet loaded (null), never as a clean working copy. Readers of counts, branch or root use the
 * summary hooks.
 */
export function useSessionProjectScmSnapshot(sessionId: string | null, serverId?: string | null) {
    useScmEntriesDemand(sessionId ? readSessionEntriesDemandSlot(sessionId, serverId) : null, useLayoutPresentationActive());
    const snapshot = useSessionScmValue(sessionId, serverId, state => sessionId ? state.getSessionProjectScmSnapshot(sessionId, serverId) : null);
    return useHeldScmList(sessionId ? `${serverId ?? ''}:${sessionId}` : null, snapshot);
}

/** Counts, branch and repository facts (composer instrument, badges, summaries): no list demand. */
export function useSessionProjectScmSummarySnapshot(sessionId: string | null, serverId?: string | null) {
    return useSessionProjectScmSummarySelection(sessionId, serverId, snapshot => snapshot);
}

/** Observe held summary fields through the checkout key without acquiring SCM demand. */
export function useSessionProjectScmSummarySelection<T>(
    sessionId: string | null,
    serverId: string | null | undefined,
    select: (snapshot: ScmWorkingSnapshot | null) => T,
    gate?: ActiveSignal,
): T {
    return useSessionScmValue(sessionId, serverId, state => {
        const snapshot = sessionId ? state.getSessionProjectScmSnapshot(sessionId, serverId) : null;
        return select(snapshot ? readScmSnapshotCounts(snapshot) : null);
    }, gate);
}

function readSessionEntriesDemandSlot(sessionId: string, serverId: string | null | undefined): ScmEntriesDemandSlot {
    const scope = resolveSessionScmScopeFromState(getStorage().getState(), sessionId, serverId);
    return scope ? { kind: 'workspace', scope } : { kind: 'session', sessionId };
}

function useScmEntriesDemand(slot: ScmEntriesDemandSlot | null, presented: boolean, entriesPageSize?: number): void {
    const key = slot ? (slot.kind === 'session' ? `session:${slot.sessionId}` : tryBuildWorkspaceCacheKey(slot.scope)) : null;
    const slotRef = React.useRef(slot);
    slotRef.current = slot;
    React.useEffect(() => {
        const current = slotRef.current;
        return key && current ? scmStatusSync.retainEntriesHold(current) : undefined;
    }, [key]);
    React.useEffect(() => {
        const current = slotRef.current;
        return key && presented && current ? retainScmEntriesDemand(current, entriesPageSize) : undefined;
    }, [key, presented, entriesPageSize]);
}

function hasScmList(snapshot: ScmWorkingSnapshot | null | undefined, entriesPageSize?: number): snapshot is ScmWorkingSnapshot {
    return Boolean(snapshot && !snapshot.detail && (entriesPageSize !== undefined || snapshot.entriesPage?.nextCursor == null));
}

/** The rows this consumer last had, for a slot that now holds only counts; a different slot starts empty. */
function useHeldScmList(slotKey: string | null, snapshot: ScmWorkingSnapshot | null | undefined, entriesPageSize?: number): ScmWorkingSnapshot | null {
    const held = React.useRef<Readonly<{ slotKey: string | null; list: ScmWorkingSnapshot | null }>>({ slotKey, list: null });
    if (held.current.slotKey !== slotKey || !snapshot || (held.current.list && !hasScmList(held.current.list, entriesPageSize))) held.current = { slotKey, list: null };
    if (hasScmList(snapshot, entriesPageSize)) held.current = { slotKey, list: snapshot };
    return held.current.list;
}

/** File bases observe the repository root without subscribing to every file delta. */
export function useSessionProjectScmRootPath(sessionId: string | null, serverId?: string | null): string | undefined {
    return useSessionScmValue(sessionId, serverId, state => sessionId ? state.getSessionProjectScmSnapshot(sessionId, serverId)?.repo.rootPath ?? undefined : undefined);
}

/** Repository admission is a scalar subscription even while the full snapshot changes. */
export function useSessionProjectScmIsRepo(sessionId: string | null, serverId?: string | null): boolean | null {
    return useSessionScmValue(sessionId, serverId, state => {
        const snapshot = sessionId ? state.getSessionProjectScmSnapshot(sessionId, serverId) : null;
        return snapshot ? snapshot.repo.isRepo === true : null;
    });
}

export function useSessionProjectScmSnapshotError(sessionId: string | null, serverId?: string | null) {
    return useSessionScmValue(sessionId, serverId, state => sessionId ? state.getSessionProjectScmSnapshotError(sessionId, serverId) : null);
}

export function useWorkspaceScmStatus(scope: WorkspaceScopeBase | null) {
    return useScmValue(scope, state => scope ? state.getWorkspaceScmStatus(scope) : null);
}

/** The workspace snapshot with its changed-file list; presenting it is list demand (see the Session hook). */
export function useWorkspaceScmSnapshot(scope: WorkspaceScopeBase | null, entriesPageSize?: number) {
    return useWorkspaceScmList(scope, useLayoutPresentationActive(), entriesPageSize).list;
}

function useWorkspaceScmList(scope: WorkspaceScopeBase | null, presented: boolean, entriesPageSize?: number) {
    useScmEntriesDemand(scope ? { kind: 'workspace', scope } : null, presented, entriesPageSize);
    const snapshot = useScmValue(scope, state => scope ? state.getWorkspaceScmSnapshot(scope) : null);
    const workspaceKey = scope ? tryBuildWorkspaceCacheKey(scope) : null;
    const list = useHeldScmList(workspaceKey, snapshot, entriesPageSize);
    return { snapshot, list, workspaceKey };
}

/** One row's page: the file view reads its own change, so it never widens a shared list's page. */
const FILE_ROW_ENTRIES_PAGE_SIZE = 1;

/**
 * One file's change row with the workspace's repository facts (the File page). Its demand is a page,
 * never the whole list, so a checkout with tens of thousands of changes does not ship them to open a
 * file, nor override a co-present Changes list's viewport page. When the held rows end before the
 * file, its row is read by path. `entryKnown` is false until that answer lands: a missing row is
 * "not loaded yet", not "no changes". A row a later refresh drops is asked for again; an absent
 * (unchanged) row is asked for once per change in the checkout's counts.
 */
export function useWorkspaceScmFileSnapshot(scope: WorkspaceScopeBase | null, path: string, active = true, machineReachable = true) {
    const presented = useLayoutPresentationActive();
    const observesWorkspace = active && presented;
    const acquiresRows = observesWorkspace && machineReachable;
    const { snapshot: latest, list: snapshot, workspaceKey } = useWorkspaceScmList(scope, acquiresRows, FILE_ROW_ENTRIES_PAGE_SIZE);
    const entry = React.useMemo(() => snapshot?.entries.find(row => row.path === path) ?? null, [path, snapshot]);
    const complete = Boolean(snapshot && !snapshot.detail && snapshot.entriesPage?.nextCursor == null);
    const countsKey = snapshot ? JSON.stringify(snapshot.totals) : '';
    const requestKey = workspaceKey && snapshot && !complete ? `${workspaceKey}\n${path}\n${countsKey}` : null;
    const [answered, setAnswered] = React.useState<Readonly<{ key: string; absent: boolean }> | null>(null);
    const knownAbsent = requestKey !== null && answered?.key === requestKey && answered.absent;
    const needsRow = requestKey !== null && entry === null && !knownAbsent;
    const latestTarget = React.useRef({ scope, machineReachable });
    latestTarget.current = { scope, machineReachable };
    React.useEffect(() => {
        const { scope: current, machineReachable: watchOnRetain } = latestTarget.current;
        if (!workspaceKey || !observesWorkspace || !current) return;
        // Hold recovery demand through a disconnect. A cold offline page cannot start a watch.
        return scmStatusSync.retainAutoRefresh({
            scope: current, intervalMs: 0, refreshOnRetain: false, watchOnRetain,
        });
    }, [observesWorkspace, workspaceKey]);
    React.useEffect(() => {
        const current = latestTarget.current.scope;
        if (!workspaceKey || !acquiresRows || !current) return;
        void scmStatusSync.ensureWorkspaceFreshForMountAndAwait(current, { entriesPageSize: FILE_ROW_ENTRIES_PAGE_SIZE });
    }, [acquiresRows, workspaceKey]);
    React.useEffect(() => {
        const current = latestTarget.current.scope;
        if (!needsRow || !acquiresRows || !requestKey || !current) return;
        let live = true;
        void scmStatusSync.loadWorkspaceEntries(current, FILE_ROW_ENTRIES_PAGE_SIZE, path).then(confirmed => {
            if (!live || !confirmed) return;
            const rows = getStorage().getState().getWorkspaceScmSnapshot(current)?.entries;
            setAnswered({ key: requestKey, absent: !rows?.some(row => row.path === path) });
        });
        return () => { live = false; };
    }, [needsRow, acquiresRows, requestKey, path]);
    const loadNextChangedPath = React.useCallback(async () => {
        const current = latestTarget.current.scope;
        if (!current) return null;
        const read = () => getStorage().getState().getWorkspaceScmSnapshot(current);
        const initial = read();
        if (!initial || initial.detail) return null;
        const held = new Set(selectScmChangedPaths(initial));
        let cursor = initial.entriesPage?.nextCursor;
        while (cursor != null && await scmStatusSync.loadWorkspaceEntries(current, FILE_ROW_ENTRIES_PAGE_SIZE)) {
            const next = read();
            if (!next || next.detail) return null;
            const path = selectScmChangedPaths(next).find(candidate => !held.has(candidate));
            if (path) return path;
            // A direct lookup can already hold a row that belongs to this page.
            const nextCursor = next.entriesPage?.nextCursor;
            if (nextCursor === cursor) break;
            cursor = nextCursor;
        }
        return null;
    }, []);
    // A summary can report a newer content revision while the list still supplies the file row.
    return { snapshot, fetchedAt: latest?.fetchedAt, entry, entryKnown: entry !== null || complete || knownAbsent,
        loadNextChangedPath: acquiresRows && snapshot?.entriesPage?.nextCursor != null ? loadNextChangedPath : undefined };
}

/** Counts, branch and repository facts of a workspace (headers, Checkouts): no list demand. */
export function useWorkspaceScmSummarySnapshot(scope: WorkspaceScopeBase | null) {
    return useScmValue(scope, state => {
        const snapshot = scope ? state.getWorkspaceScmSnapshot(scope) : null;
        return snapshot ? readScmSnapshotCounts(snapshot) : null;
    });
}

/** This workspace's slot holds counts where a presented list consumer needs its rows. */
export function useWorkspaceScmSlotLacksList(scope: WorkspaceScopeBase | null, entriesPageSize?: number): boolean {
    return useScmValue(scope, state => {
        const snapshot = scope ? state.getWorkspaceScmSnapshot(scope) : null;
        return Boolean(snapshot && !hasScmList(snapshot, entriesPageSize));
    });
}

export function useWorkspaceScmRecoveryRevision(scope: WorkspaceScopeBase | null) {
    return useScmValue(scope, () => scope ? projectManager.getWorkspaceScmRecoveryRevision(scope) : 0);
}

export function useWorkspaceScmRecoveryInFlight(scope: WorkspaceScopeBase | null): boolean {
    return useScmValue(scope, () => scope !== null && projectManager.getWorkspaceScmRecoveryInFlight(scope));
}

export function useWorkspaceScmSnapshotError(scope: WorkspaceScopeBase | null) {
    return useScmValue(scope, state => scope ? state.getWorkspaceScmSnapshotError(scope) : null);
}

export function useWorkspaceScmCommitSelectionPaths(scope: WorkspaceScopeBase | null) {
    return useScmValue(scope, state => scope ? state.getWorkspaceScmCommitSelectionPaths(scope) : []);
}

export function useWorkspaceScmCommitSelectionPatches(scope: WorkspaceScopeBase | null) {
    return useScmValue(scope, state => scope ? state.getWorkspaceScmCommitSelectionPatches(scope) : []);
}

export function useWorkspaceScmOperationLog(scope: WorkspaceScopeBase | null) {
    return useScmValue(scope, state => scope ? state.getWorkspaceScmOperationLog(scope) : []);
}

export function useWorkspaceScmInFlightOperation(scope: WorkspaceScopeBase | null) {
    return useScmValue(scope, state => scope ? state.getWorkspaceScmInFlightOperation(scope) : null);
}

export function useSessionProjectScmCommitSelectionPaths(sessionId: string | null, serverId?: string | null) {
    return useSessionScmValue(sessionId, serverId, state => sessionId ? state.getSessionProjectScmCommitSelectionPaths(sessionId, serverId) : []);
}

export function useSessionProjectScmCommitSelectionPatches(sessionId: string | null, serverId?: string | null) {
    return useSessionScmValue(sessionId, serverId, state => sessionId ? state.getSessionProjectScmCommitSelectionPatches(sessionId, serverId) : []);
}

export function useSessionProjectScmOperationLog(sessionId: string | null, serverId?: string | null) {
    return useSessionScmValue(sessionId, serverId, state => sessionId ? state.getSessionProjectScmOperationLog(sessionId, serverId) : []);
}

export function useSessionProjectScmInFlightOperation(sessionId: string | null, serverId?: string | null) {
    return useSessionScmValue(sessionId, serverId, state => sessionId ? state.getSessionProjectScmInFlightOperation(sessionId, serverId) : null);
}
