import * as React from 'react';
import type { FilesystemDirectoryContinuation } from '@happier-dev/protocol/actions/filesystemActionFamily';

import { workspaceGetDirectoryTree } from '@/sync/ops/workspaceFileSystem/directoryBrowsing';
import { workspaceFileSystemTargetFromScope } from '@/sync/ops/workspaceFileSystem/workspaceTarget';
import { useLazyDirectoryTree } from '@/hooks/ui/filesystem/useLazyDirectoryTree';
import type { LazyDirectoryTreeEntry, LazyDirectoryTreeLoadResult } from '@/hooks/ui/filesystem/lazyDirectoryTreeTypes';
import type { ListRepositoryDirectoryEntriesResult, RepositoryDirectoryEntry } from '@/sync/domains/input/repositoryDirectory';
import {
    getCachedWorkspaceRepositoryDirectoryEntries,
    getCachedWorkspaceRepositoryDirectoryMetadata,
    listWorkspaceRepositoryDirectoryEntries,
    warmWorkspaceRepositoryDirectoryCache,
} from '@/sync/domains/workspaces/files/workspaceRepositoryDirectory';
import {
    getWorkspaceRepositoryDirectoryRevision,
    isWorkspaceRepositoryDirectoryRecovery,
} from '@/sync/domains/workspaces/files/workspaceRepositoryDirectoryRevision';
import { tryBuildWorkspaceCacheKey, type WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';
import { useWorkspaceRepositoryDirectoryRevision } from './useWorkspaceRepositoryDirectoryRevision';

import { readRepositoryTreeClassification } from '@/hooks/workspaces/files/repositoryTreeClassification';
import { projectRepositoryTreeNodes } from '@/hooks/workspaces/files/repositoryTreeVisibility';
import { retainShallow } from '@/sync/domains/state/structuralSharing';
import { useWorkspaceEntryHistory } from './useWorkspaceEntryHistory';
import { useWorkspaceFileWriteSettlements } from '@/sync/domains/session/changes/hooks/useWorkspaceFileWriteSettlements';
import { useWorkspaceLiveFileWrites } from '@/sync/domains/session/changes/hooks/useWorkspaceLiveFileWrites';
import { useWorkspaceScmRecoveryInFlight } from '@/sync/store/scmHooks';

const NO_PRESERVED_PATHS: readonly string[] = [];

function joinPath(parent: string, name: string): string {
    const trimmedParent = parent.replace(/\/+$/g, '');
    const trimmedName = name.replace(/^\/+/g, '');
    if (!trimmedParent) return trimmedName;
    if (!trimmedName) return trimmedParent;
    return `${trimmedParent}/${trimmedName}`;
}

function toLazyEntries(directoryPath: string, entries: readonly RepositoryDirectoryEntry[]): LazyDirectoryTreeEntry[] {
    return entries.map((entry) => ({
        name: entry.name,
        path: joinPath(directoryPath, entry.name),
        type: entry.type,
        sizeBytes: entry.sizeBytes,
        modifiedMs: entry.modifiedMs,
        gitIgnored: entry.gitIgnored,
    }));
}

function toLazyLoadResult(directoryPath: string, result: ListRepositoryDirectoryEntriesResult): LazyDirectoryTreeLoadResult {
    if (!result.ok) {
        // The computer's typed cause names the state (a stopped workspace with Start, no access); its message carries raw paths.
        // The checkout's own folder missing is not the same as a folder inside it.
        const rootMissing = directoryPath === '' && result.directoryMissing;
        return { ...result, error: rootMissing ? 'root_not_found' : result.errorCode ?? result.error };
    }
    return {
        ok: true,
        entries: toLazyEntries(directoryPath, result.entries),
        gitIgnoreAvailable: result.gitIgnoreAvailable,
        truncated: result.truncated,
        nextContinuation: result.nextContinuation,
        loadedThrough: result.loadedThrough,
    };
}

/**
 * Takes the workspace as ONE `scope`. The tree reads cached entries under a key and loads
 * missing ones over RPC, so a `workspaceCacheKey` prop next to a separate machine/root/server
 * address would let the cache it reads and the server it reads from name different
 * workspaces — silently, since the rows look identical either way.
 */
export function useWorkspaceRepositoryTreeBrowser(input: Readonly<{
    scope: WorkspaceScopeBase;
    enabled: boolean;
    expandedPaths?: readonly string[];
    onExpandedPathsChange?: (paths: string[]) => void;
    reloadToken?: number;
    visibilityMode?: 'project' | 'all';
    preservedPaths?: readonly string[];
    /** The folder the tree starts at (a Code folder page); the repository root by default. */
    rootDirectoryPath?: string;
    historyEnabled?: boolean;
    headOid?: string | null;
    repoRootPath?: string | null;
    reconciliationPaused?: boolean;
    /** Reuses the Files listing and exposes one explicit wider read at its cap. */
    gallery?: boolean;
}>) {
    const scope = React.useMemo(() => input.scope, [input.scope.serverId, input.scope.machineId, input.scope.rootPath, input.scope.workspace]);
    const workspaceCacheKey = React.useMemo(() => tryBuildWorkspaceCacheKey(scope) ?? '', [scope]);
    const directoryRevision = useWorkspaceRepositoryDirectoryRevision(workspaceCacheKey);
    const rootDirectoryPath = input.rootDirectoryPath ?? '';
    const treeKey = JSON.stringify([workspaceCacheKey, rootDirectoryPath]);
    const lastRootRead = React.useRef({ treeKey, revision: directoryRevision });
    const [expandedListing, setExpandedListing] = React.useState<{ treeKey: string; token: string } | null>(null);
    const [recoveryRead, setRecoveryRead] = React.useState<{ treeKey: string } | null>(null);
    const sourceRecovering = useWorkspaceScmRecoveryInFlight(input.enabled && scope.workspace ? scope : null);

    const effectiveReloadToken = React.useMemo(() => (
        `${input.reloadToken ?? ''}:${directoryRevision}`
    ), [directoryRevision, input.reloadToken]);

    const explicitReloadTokenRef = React.useRef(input.reloadToken);
    explicitReloadTokenRef.current = input.reloadToken;

    const getCachedEntries = React.useCallback((directoryPath: string) => {
        const cached = getCachedWorkspaceRepositoryDirectoryEntries({
            workspaceCacheKey,
            directoryPath,
        });
        return cached ? toLazyEntries(directoryPath, cached) : null;
    }, [workspaceCacheKey]);

    const loadDirectoryEntries = React.useCallback(async (directoryPath: string, signal: AbortSignal, context?: 'expand-gallery', continuation?: FilesystemDirectoryContinuation, loadedThrough?: FilesystemDirectoryContinuation) => {
        if (context === 'expand-gallery') {
            // Gallery keeps the budget of its explicit depth-one walk.
            const galleryToken = `${explicitReloadTokenRef.current ?? ''}:${getWorkspaceRepositoryDirectoryRevision(workspaceCacheKey)}`;
            const result = await workspaceGetDirectoryTree(workspaceFileSystemTargetFromScope(scope), directoryPath, 1, { signal });
            if (!result.success) return { ok: false as const, error: result.error, errorCode: result.errorCode };
            if (!signal.aborted) setExpandedListing({ treeKey, token: galleryToken });
            return { ok: true as const, truncated: result.truncated, entries: toLazyEntries(directoryPath,
                (result.tree.children ?? []).map(child => ({ name: child.name, type: child.type, sizeBytes: child.size, modifiedMs: child.modified }))) };
        }
        const revision = getWorkspaceRepositoryDirectoryRevision(workspaceCacheKey);
        const previousRead = lastRootRead.current;
        const isRoot = directoryPath === rootDirectoryPath;
        const recovering = isRoot && previousRead.treeKey === treeKey && previousRead.revision !== revision
            && isWorkspaceRepositoryDirectoryRecovery(workspaceCacheKey, revision);
        if (isRoot) {
            lastRootRead.current = { treeKey, revision };
            if (input.gallery) setExpandedListing(null);
        }
        const read = recovering ? { treeKey } : null;
        if (read) setRecoveryRead(read);
        try {
            const result = await listWorkspaceRepositoryDirectoryEntries({ scope, directoryPath, signal,
                continuation, loadedThrough: input.gallery ? undefined : loadedThrough });
            return toLazyLoadResult(directoryPath, input.gallery && result.ok
                ? { ...result, nextContinuation: undefined, loadedThrough: undefined }
                : result);
        } finally {
            if (read) setRecoveryRead(current => current === read ? null : current);
        }
    }, [scope, treeKey, rootDirectoryPath, workspaceCacheKey, input.gallery]);

    const getCachedDirectoryMetadata = React.useCallback((directoryPath: string) => {
        const metadata = getCachedWorkspaceRepositoryDirectoryMetadata({ workspaceCacheKey, directoryPath });
        return input.gallery && metadata ? { truncated: metadata.truncated, gitIgnoreAvailable: metadata.gitIgnoreAvailable } : metadata;
    }, [workspaceCacheKey, input.gallery]);

    const warmDirectoryEntries = React.useCallback(async (directoryPath: string, signal: AbortSignal) => {
        const result = await warmWorkspaceRepositoryDirectoryCache({ scope, directoryPath, signal });
        return toLazyLoadResult(directoryPath, result);
    }, [scope]);

    const tree = useLazyDirectoryTree({
        scopeKey: treeKey,
        enabled: input.enabled,
        retainNodesWhenDisabled: true,
        revalidateCachedRootOnEntry: true,
        rootDirectoryPath,
        expandedPaths: input.expandedPaths,
        onExpandedPathsChange: input.onExpandedPathsChange,
        reloadToken: effectiveReloadToken,
        keepInFlightOnReload: true,
        getCachedEntries,
        getCachedDirectoryMetadata,
        loadDirectoryEntries,
        ...(scope.workspace || input.gallery ? {} : { warmDirectoryEntries, warmChildDirectoriesLimit: 2 }),
        reconciliationPaused: input.reconciliationPaused,
    });
    const fileWriteScope = input.enabled ? scope : null;
    const liveFileWrites = useWorkspaceLiveFileWrites(fileWriteScope);
    useWorkspaceFileWriteSettlements(fileWriteScope, tree.reconcilePaths);
    const classification = React.useMemo(() => readRepositoryTreeClassification(tree.nodes, (directoryPath) => ({
        available: tree.rootLoaded ? tree.directoryMetadataByPath.get(directoryPath)?.gitIgnoreAvailable : undefined,
        entries: tree.directoryEntriesByPath.get(directoryPath),
    }), rootDirectoryPath), [tree.nodes, tree.rootLoaded, tree.directoryEntriesByPath, tree.directoryMetadataByPath, rootDirectoryPath]);
    const gitIgnoreAvailable = classification.available;
    const preservedPaths = input.preservedPaths ?? NO_PRESERVED_PATHS;
    // Revealing an opened file extends `preservedPaths` on every open; the rows it yields are usually the
    // same rows, and the virtualized list redraws every mounted row when this array changes.
    const projectedNodesRef = React.useRef<typeof tree.nodes | undefined>(undefined);
    const nodes = React.useMemo(() => {
        const next = input.visibilityMode === 'project' && gitIgnoreAvailable === true
            ? projectRepositoryTreeNodes(tree.nodes, classification.ignoredPaths, preservedPaths)
            : tree.nodes;
        return projectedNodesRef.current = retainShallow(projectedNodesRef.current, next);
    }, [tree.nodes, input.visibilityMode, gitIgnoreAvailable, classification.ignoredPaths, preservedPaths]);
    const demandedPaths = React.useMemo(() => nodes.filter(node => node.type === 'file' || node.type === 'directory').map(node => node.path), [nodes]);
    const history = useWorkspaceEntryHistory({ scope, folder: input.rootDirectoryPath ?? '', paths: demandedPaths,
        headOid: input.headOid, repoRootPath: input.repoRootPath, enabled: input.enabled && input.historyEnabled === true, reloadToken: input.reloadToken });
    const expandedRootListing = expandedListing?.treeKey === treeKey && expandedListing.token === effectiveReloadToken;
    const loadMoreRoot = React.useCallback(() => tree.retryRoot('expand-gallery'), [tree.retryRoot]);
    return { ...tree, nodes, gitIgnoreAvailable, history, liveFileWrites, expandedRootListing, loadMoreRoot,
        recoveryInFlight: sourceRecovering || (input.enabled && recoveryRead?.treeKey === treeKey) };
}
