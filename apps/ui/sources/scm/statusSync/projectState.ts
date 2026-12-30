import type { InvalidateSync } from '@/utils/sessions/sync';
import { storage } from '@/sync/domains/state/storage';
import type { ScmWorkingSnapshot } from '@/sync/domains/state/storageTypes';
import { resolveProjectMachineScopeId } from '@/sync/runtime/orchestration/projectManager';
import { readSessionWorkspaceContext } from '@/sync/domains/session/readSessionWorkspaceContext';
import { clearSuggestionFileSearchCache } from '@/sync/domains/input/suggestionFileCacheInvalidation';
import { clearCachedRepositoryDirectoryEntries } from '@/sync/domains/input/repositoryDirectory';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { resolveWorkspaceTargetForSessionFromState } from '@/sync/domains/session/resolveWorkspaceTargetForSessionFromState';
import { readSessionListRowsForServerId } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { clearCachedWorkspaceRepositoryDirectoryEntries } from '@/sync/domains/workspaces/files/workspaceRepositoryDirectory';
import { tryBuildWorkspaceCacheKey, type WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';

import { isSessionPathWithinRepoRoot } from '../sync/paths';

export type InvalidationSource = 'unknown' | 'mutation' | 'filesystem' | 'workspace_recovery';

/** A pending content-change fact survives other invalidations until its refresh starts. */
export function recordProjectInvalidationSource(sources: Map<string, InvalidationSource>, key: string, source: InvalidationSource): void {
    const pending = sources.get(key);
    if (pending === 'workspace_recovery' || pending === 'filesystem' && source !== 'workspace_recovery') return;
    sources.set(key, source);
}

export type ScmStatusSyncStateMaps = {
    projectSyncMap: Map<string, InvalidateSync>;
    projectPollingSuspended: Set<string>;
    projectSnapshotSignature: Map<string, string>;
    projectLastSnapshot: Map<string, ScmWorkingSnapshot | null>;
    projectLastInvalidationSource: Map<string, InvalidationSource>;
};

/** Order-sensitive 64-bit digest (two FNV-1a lanes) of status rows: an equality token, not a security hash. */
function createRowDigest(): Readonly<{
    addString: (value: string) => void;
    addChar: (code: number) => void;
    addBoolean: (value: boolean) => void;
    addNumber: (value: number) => void;
    endRow: () => void;
    digest: () => string;
}> {
    let low = 0x811c9dc5;
    let high = 0x01000193 ^ 0x9e3779b9;
    let rows = 0;
    const digitStack = new Int32Array(24);
    const mix = (code: number) => {
        low = Math.imul(low ^ code, 0x01000193);
        high = Math.imul(high ^ code, 0x5bd1e995);
        high ^= high >>> 15;
    };
    const addString = (value: string) => {
        for (let index = 0; index < value.length; index += 1) mix(value.charCodeAt(index));
    };
    const addBoolean = (value: boolean) => {
        if (value) {
            mix(0x74); mix(0x72); mix(0x75); mix(0x65); // "true"
        } else {
            mix(0x66); mix(0x61); mix(0x6c); mix(0x73); mix(0x65); // "false"
        }
    };
    const addNumber = (value: number) => {
        if (Number.isSafeInteger(value)) {
            if (value === 0) {
                mix(0x30);
                return;
            }
            let n = value;
            if (n < 0) {
                mix(0x2d);
                n = -n;
            }
            let len = 0;
            while (n > 0) {
                const next = Math.floor(n / 10);
                digitStack[len] = 0x30 + (n - next * 10);
                len += 1;
                n = next;
            }
            for (let i = len - 1; i >= 0; i -= 1) mix(digitStack[i]!);
            return;
        }
        addString(String(value));
    };
    return {
        addString,
        addChar: mix,
        addBoolean,
        addNumber,
        endRow() {
            mix(0x0a);
            rows += 1;
        },
        digest: () => `${rows}:${(high >>> 0).toString(36)}.${(low >>> 0).toString(36)}`,
    };
}

export function buildSnapshotSignature(snapshot: ScmWorkingSnapshot): string {
    if (!snapshot.repo.isRepo) {
        return 'not-scm-repo';
    }

    // The row list is digested directly without per-row array/string allocations: the diff cache and status
    // sync keep this string after the review closes, and joined rows are megabytes on large repositories.
    const files = createRowDigest();
    const entries = snapshot.entries;
    for (let i = 0; i < entries.length; i += 1) {
        const entry = entries[i]!;
        const stats = entry.stats;
        files.addString(entry.path);
        files.addChar(0x7c);
        if (entry.previousPath) files.addString(entry.previousPath);
        files.addChar(0x7c);
        files.addString(entry.includeStatus);
        files.addChar(0x7c);
        files.addString(entry.pendingStatus);
        files.addChar(0x7c);
        files.addBoolean(entry.hasIncludedDelta);
        files.addChar(0x7c);
        files.addBoolean(entry.hasPendingDelta);
        files.addChar(0x7c);
        files.addNumber(stats.includedAdded);
        files.addChar(0x7c);
        files.addNumber(stats.includedRemoved);
        files.addChar(0x7c);
        files.addNumber(stats.pendingAdded);
        files.addChar(0x7c);
        files.addNumber(stats.pendingRemoved);
        files.addChar(0x7c);
        files.addBoolean(stats.isBinary);
        files.endRow();
    }
    const filesSig = files.digest();
    // A poorer delivery has no rows: its level and shared counts stand in for them.
    const deliverySig = snapshot.detail ? `${snapshot.detail}|${JSON.stringify(snapshot.summary ?? null)}|${JSON.stringify(snapshot.totals)}` : '';
    const remotesSig = [...(snapshot.repo.remotes ?? [])]
        .map((remote) => [
            remote.name,
            remote.fetchUrl ?? '',
            remote.pushUrl ?? '',
        ].join('|'))
        .sort()
        .join('\n');

    return [
        snapshot.repo.rootPath ?? '',
        snapshot.repo.defaultBranch ?? '',
        snapshot.repo.defaultRef ?? '',
        remotesSig,
        snapshot.branch.head ?? '',
        snapshot.branch.headOid ?? '',
        snapshot.branch.upstream ?? '',
        snapshot.branch.upstreamOid ?? '',
        snapshot.branch.upstreamTarget?.remote ?? '',
        String(snapshot.branch.ahead),
        String(snapshot.branch.behind),
        String(snapshot.branch.detached),
        String(snapshot.stashCount ?? 0),
        String(snapshot.hasConflicts),
        snapshot.operationState?.kind ?? '',
        snapshot.operationState?.sourceRef ?? '',
        String(snapshot.operationState?.canContinue === true),
        String(snapshot.operationState?.canAbort === true),
        filesSig,
        deliverySig,
    ].join('\n');
}

/** Clears the file-search caches of a project's Sessions; an exact-Home Session clears its workspace cache. */
export async function clearSearchCacheForProject(
    sessions: ReadonlyArray<Readonly<{ sessionId: string; serverId: string | null }>>,
    workspace?: WorkspaceScopeBase,
    reason?: 'recovery',
): Promise<void> {
    const workspaceKeys = new Set<string>();
    const workspaceKey = workspace ? tryBuildWorkspaceCacheKey(workspace) : null;
    if (workspaceKey) workspaceKeys.add(workspaceKey);
    for (const { sessionId, serverId } of sessions) {
        if (serverId) {
            const target = resolveWorkspaceTargetForSessionFromState(storage.getState(), { sessionId, serverId });
            if (target) workspaceKeys.add(target.workspaceCacheKey);
        } else {
            clearSuggestionFileSearchCache(sessionId);
            clearCachedRepositoryDirectoryEntries({ sessionId });
        }
    }
    for (const workspaceCacheKey of workspaceKeys) clearCachedWorkspaceRepositoryDirectoryEntries({ workspaceCacheKey, reason });
}

function readScmSessionContextFromState(
    state: ReturnType<typeof storage.getState>,
    sessionId: string,
    serverId: string | null | undefined,
    serverRows?: ReturnType<typeof readSessionListRowsForServerId>,
    machineHomeDirById?: ReadonlyMap<string, string | undefined>,
) {
    if (serverId) {
        const target = resolveWorkspaceTargetForSessionFromState(state, { sessionId, serverId });
        const row = (serverRows ?? readSessionListRowsForServerId(state.sessionListRowsByServerId, serverId))?.[sessionId];
        const directSession = state.sessions[sessionId];
        const metadata = row?.metadata ?? (directSession?.serverId === serverId ? readSessionOwnerMetadataView(directSession) : null);
        let homeDir: string | undefined = metadata?.homeDir ?? undefined;
        if (homeDir === undefined && target?.machineId) {
            if (machineHomeDirById) {
                homeDir = machineHomeDirById.get(target.machineId) ?? undefined;
            } else {
                const recordMachine = state.machineRecordsByServerId?.[serverId]?.[target.machineId];
                homeDir = (recordMachine
                    ? recordMachine.metadata?.homeDir
                    : state.machineListByServerId?.[serverId]?.find((candidate) => candidate.id === target.machineId)?.metadata?.homeDir) ?? undefined;
            }
        }
        return {
            workspacePath: target?.rootPath ?? null,
            machineId: target?.machineId ?? null,
            homeDir,
        };
    }
    const context = readSessionWorkspaceContext(state, sessionId);
    const session = state.sessions[sessionId];
    const metadata = session ? readSessionOwnerMetadataView(session) : null;
    const machineId = context.projectMachineId ?? resolveProjectMachineScopeId(metadata ?? {});
    return {
        workspacePath: context.workspacePath,
        machineId,
        homeDir: metadata?.homeDir ?? state.machines?.[machineId]?.metadata?.homeDir,
    };
}

export function readScmSessionContext(sessionId: string, serverId?: string | null) {
    return readScmSessionContextFromState(storage.getState(), sessionId, serverId);
}

export function getRepoScopeSessionIds(
    referenceSessionIds: readonly string[],
    repoRoot: string,
    serverId?: string | null,
    nestedRepoRoots: readonly string[] = [],
): string[] {
    const state = storage.getState();
    const serverRows = serverId ? readSessionListRowsForServerId(state.sessionListRowsByServerId, serverId) : undefined;
    let machineHomeDirById: Map<string, string | undefined> | undefined;
    if (serverId) {
        machineHomeDirById = new Map();
        const records = state.machineRecordsByServerId?.[serverId];
        if (records) {
            for (const machineId in records) {
                machineHomeDirById.set(machineId, records[machineId]?.metadata?.homeDir);
            }
        } else {
            const list = state.machineListByServerId?.[serverId];
            if (list) {
                for (let i = 0; i < list.length; i += 1) {
                    const candidate = list[i]!;
                    if (!machineHomeDirById.has(candidate.id)) {
                        machineHomeDirById.set(candidate.id, candidate.metadata?.homeDir);
                    }
                }
            }
        }
    }
    const machineIds = new Set<string>();
    for (const id of referenceSessionIds) {
        const { machineId } = readScmSessionContextFromState(state, id, serverId, serverRows, machineHomeDirById);
        if (machineId && machineId !== 'unknown') machineIds.add(machineId);
    }
    if (machineIds.size === 0) return [...referenceSessionIds];
    const sessionIds = new Set<string>();
    if (serverId) {
        if (serverRows) {
            for (const id in serverRows) sessionIds.add(id);
        }
        for (const id in state.sessions) {
            const session = state.sessions[id];
            if (session && session.serverId === serverId) sessionIds.add(session.id);
        }
    } else {
        for (const id in state.sessions) sessionIds.add(id);
    }
    const inScope = new Set<string>();
    for (const sessionId of sessionIds) {
        const context = readScmSessionContextFromState(state, sessionId, serverId, serverRows, machineHomeDirById);
        const { workspacePath, machineId, homeDir } = context;
        if (!workspacePath || !machineId || !machineIds.has(machineId)) continue;
        if (!isSessionPathWithinRepoRoot(workspacePath, repoRoot, homeDir)) continue;
        if (nestedRepoRoots.some(root => isSessionPathWithinRepoRoot(workspacePath, root, homeDir))) continue;
        inScope.add(sessionId);
    }
    for (const id of referenceSessionIds) inScope.add(id);
    return Array.from(inScope);
}

export function moveProjectStateKey(input: {
    fromKey: string;
    toKey: string;
    stateMaps: ScmStatusSyncStateMaps;
}): void {
    const { fromKey, toKey, stateMaps } = input;
    if (fromKey === toKey) return;

    const fromSync = stateMaps.projectSyncMap.get(fromKey);
    if (fromSync && !stateMaps.projectSyncMap.has(toKey)) {
        stateMaps.projectSyncMap.set(toKey, fromSync);
    }
    stateMaps.projectSyncMap.delete(fromKey);

    if (stateMaps.projectPollingSuspended.has(fromKey) && !stateMaps.projectPollingSuspended.has(toKey)) {
        stateMaps.projectPollingSuspended.add(toKey);
    }
    stateMaps.projectPollingSuspended.delete(fromKey);

    const signature = stateMaps.projectSnapshotSignature.get(fromKey);
    if (signature && !stateMaps.projectSnapshotSignature.has(toKey)) {
        stateMaps.projectSnapshotSignature.set(toKey, signature);
    }
    stateMaps.projectSnapshotSignature.delete(fromKey);

    const snapshot = stateMaps.projectLastSnapshot.get(fromKey);
    if (snapshot && !stateMaps.projectLastSnapshot.has(toKey)) {
        stateMaps.projectLastSnapshot.set(toKey, snapshot);
    }
    stateMaps.projectLastSnapshot.delete(fromKey);

    const actorSource = stateMaps.projectLastInvalidationSource.get(fromKey);
    if (actorSource) recordProjectInvalidationSource(stateMaps.projectLastInvalidationSource, toKey, actorSource);
    stateMaps.projectLastInvalidationSource.delete(fromKey);
}

export function collectStaleProjectKeysAfterReassign(input: {
    sessionIds: string[];
    targetProjectKey: string;
    sessionToProjectKey: Map<string, string>;
}): string[] {
    const candidateStaleKeys = new Set<string>();
    for (let i = 0; i < input.sessionIds.length; i += 1) {
        const sessionId = input.sessionIds[i]!;
        const previousKey = input.sessionToProjectKey.get(sessionId);
        input.sessionToProjectKey.set(sessionId, input.targetProjectKey);
        if (previousKey && previousKey !== input.targetProjectKey) {
            candidateStaleKeys.add(previousKey);
        }
    }
    if (candidateStaleKeys.size === 0) return [];
    for (const activeKey of input.sessionToProjectKey.values()) {
        if (candidateStaleKeys.delete(activeKey) && candidateStaleKeys.size === 0) {
            return [];
        }
    }
    return Array.from(candidateStaleKeys);
}
