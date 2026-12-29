import type { FilesystemDirectoryContinuation } from '@happier-dev/protocol/actions/filesystemActionFamily';

import { workspaceListDirectory } from '@/sync/ops/workspaceFileSystem/directoryBrowsing';
import { workspaceFileSystemTargetFromScope } from '@/sync/ops/workspaceFileSystem/workspaceTarget';
import { readHomeAccountDepartures, subscribeHomeCredentialChange } from '@/sync/runtime/orchestration/homeAccountChange';
import {
    sortRepositoryDirectoryEntries,
    type ListRepositoryDirectoryEntriesResult,
    type RepositoryDirectoryEntry,
} from '@/sync/domains/input/repositoryDirectoryEntries';
import { warmInFlight, type WarmInFlightRequest } from '@/sync/domains/input/warmInFlight';
import { tryBuildWorkspaceCacheKey, type WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';
import { markWorkspaceRepositoryDirectoryChanged } from './workspaceRepositoryDirectoryRevision';
import {
    clearWorkspaceRepositoryDirectoryCacheEntries,
    getCachedWorkspaceRepositoryDirectoryEntries,
    getCachedWorkspaceRepositoryDirectoryMetadata,
    getCachedWorkspaceRepositoryGitIgnoreAvailable,
    setCachedWorkspaceRepositoryDirectoryEntries,
} from './workspaceRepositoryDirectoryCache';
export {
    getCachedWorkspaceRepositoryDirectoryEntries,
    getCachedWorkspaceRepositoryDirectoryMetadata,
    getCachedWorkspaceRepositoryGitIgnoreAvailable,
    setCachedWorkspaceRepositoryDirectoryEntries,
} from './workspaceRepositoryDirectoryCache';

function getCacheKey(workspaceCacheKey: string, directoryPath: string): string {
    return `${workspaceCacheKey}:${directoryPath}`;
}

const workspaceRepositoryDirectoryWarmInFlight = new Map<string, WarmInFlightRequest<ListRepositoryDirectoryEntriesResult>>();

let accountRetirementSubscribed = false;
function captureDirectoryReadDepartures(serverId: string | null | undefined): number {
    if (!accountRetirementSubscribed) {
        accountRetirementSubscribed = true;
        subscribeHomeCredentialChange((_event, { accountLeft }) => {
            if (accountLeft) workspaceRepositoryDirectoryWarmInFlight.clear();
        });
    }
    return readHomeAccountDepartures(serverId);
}

export function clearCachedWorkspaceRepositoryDirectoryEntries(input: Readonly<{
    workspaceCacheKey: string;
    directoryPath?: string | null;
    reason?: 'recovery';
}>): void {
    const workspacePrefix = `${input.workspaceCacheKey}:`;
    const directoryPath = typeof input.directoryPath === 'string' ? input.directoryPath : null;
    clearWorkspaceRepositoryDirectoryCacheEntries(input);
    if (directoryPath != null) {
        const key = getCacheKey(input.workspaceCacheKey, directoryPath);
        workspaceRepositoryDirectoryWarmInFlight.delete(key);
        markWorkspaceRepositoryDirectoryChanged(input.workspaceCacheKey, { directoryPath });
        return;
    }

    for (const key of workspaceRepositoryDirectoryWarmInFlight.keys()) {
        if (key.startsWith(workspacePrefix)) {
            workspaceRepositoryDirectoryWarmInFlight.delete(key);
        }
    }
    markWorkspaceRepositoryDirectoryChanged(input.workspaceCacheKey, { reason: input.reason });
}

/**
 * The two functions below both **key** a cache entry and **route** an RPC. They therefore take
 * the workspace as ONE `scope` and derive the key from it here, rather than accepting a
 * `workspaceCacheKey` alongside a separate `machineId`/`rootPath`/`serverId` address: with two
 * independent arguments a caller can file the entry under one workspace while reading through
 * another, which is exactly the defect this module's sibling file-search owner shipped.
 *
 * The purely key-addressed functions above (`get`/`set`/`clearCached…`) keep taking a
 * `workspaceCacheKey`. They issue no RPC, so they name only one identity and cannot disagree
 * with anything.
 */
export async function warmWorkspaceRepositoryDirectoryCache(input: Readonly<{
    scope: WorkspaceScopeBase;
    directoryPath: string;
    signal?: AbortSignal;
}>): Promise<ListRepositoryDirectoryEntriesResult> {
    const workspaceCacheKey = tryBuildWorkspaceCacheKey(input.scope);
    if (!workspaceCacheKey) return { ok: false, error: 'unknown_error' };

    const cached = getCachedWorkspaceRepositoryDirectoryEntries({
        workspaceCacheKey,
        directoryPath: input.directoryPath,
    });
    if (cached) {
        return { ok: true, entries: cached,
            ...getCachedWorkspaceRepositoryDirectoryMetadata({ workspaceCacheKey, directoryPath: input.directoryPath }),
            gitIgnoreAvailable: getCachedWorkspaceRepositoryGitIgnoreAvailable({ workspaceCacheKey, directoryPath: input.directoryPath }) };
    }

    const key = getCacheKey(workspaceCacheKey, input.directoryPath);
    return await warmInFlight(workspaceRepositoryDirectoryWarmInFlight, key, signal => (
        fetchWorkspaceRepositoryDirectoryEntries({ ...input, workspaceCacheKey, signal })
    ), input.signal);
}

export async function listWorkspaceRepositoryDirectoryEntries(input: Readonly<{
    scope: WorkspaceScopeBase;
    directoryPath: string;
    signal?: AbortSignal;
    continuation?: FilesystemDirectoryContinuation;
}>): Promise<ListRepositoryDirectoryEntriesResult> {
    const workspaceCacheKey = tryBuildWorkspaceCacheKey(input.scope);
    if (!workspaceCacheKey) return { ok: false, error: 'unknown_error' };
    if (input.continuation) return fetchWorkspaceRepositoryDirectoryEntries({ ...input, workspaceCacheKey });
    const key = getCacheKey(workspaceCacheKey, input.directoryPath);
    return await warmInFlight(workspaceRepositoryDirectoryWarmInFlight, key, signal => (
        fetchWorkspaceRepositoryDirectoryEntries({ ...input, workspaceCacheKey, signal })
    ), input.signal);
}

async function fetchWorkspaceRepositoryDirectoryEntries(input: Readonly<{
    scope: WorkspaceScopeBase;
    workspaceCacheKey: string;
    directoryPath: string;
    signal?: AbortSignal;
    continuation?: FilesystemDirectoryContinuation;
}>): Promise<ListRepositoryDirectoryEntriesResult> {
    const { workspaceCacheKey } = input;

    const departures = captureDirectoryReadDepartures(input.scope.serverId);
    const response = await workspaceListDirectory(workspaceFileSystemTargetFromScope(input.scope), input.directoryPath,
        { signal: input.signal, includeGitIgnore: true, continuation: input.continuation ?? null });
    input.signal?.throwIfAborted();
    if (departures !== readHomeAccountDepartures(input.scope.serverId)) return { ok: false, error: 'unknown_error' };
    if (!response.success) {
        const directoryMissing = response.errorCode === 'ENOENT' || response.errorCode === 'ENOTDIR';
        if (directoryMissing) {
            clearWorkspaceRepositoryDirectoryCacheEntries({ workspaceCacheKey, directoryPath: input.directoryPath });
        }
        return {
            ok: false, error: response.error || 'unknown_error',
            ...(response.errorCode ? { errorCode: response.errorCode } : {}),
            ...(directoryMissing ? { directoryMissing: true } : {}),
        };
    }

    const entries: RepositoryDirectoryEntry[] = [];
    for (const entry of response.entries) {
        if (!entry || typeof entry.name !== 'string') continue;
        const name = entry.name;
        if (!name) continue;
        if (entry.type !== 'file' && entry.type !== 'directory') continue;
        const sizeBytes = typeof entry.size === 'number' && Number.isFinite(entry.size) && entry.size >= 0
            ? Math.floor(entry.size)
            : undefined;
        const modifiedMs = typeof entry.modified === 'number' && Number.isFinite(entry.modified)
            ? Math.floor(entry.modified)
            : undefined;
        entries.push({ name, type: entry.type, sizeBytes, modifiedMs,
            ...(response.gitIgnoreAvailable === true && typeof entry.gitIgnored === 'boolean' ? { gitIgnored: entry.gitIgnored } : {}),
        });
    }

    const cacheAddress = { workspaceCacheKey, directoryPath: input.directoryPath };
    let listing = response.nextContinuation ? entries : sortRepositoryDirectoryEntries(entries);
    if (input.continuation) {
        const previous = getCachedWorkspaceRepositoryDirectoryMetadata(cacheAddress)?.nextContinuation;
        if (previous?.type !== input.continuation.type || previous.name !== input.continuation.name) {
            // A refresh in another view may have replaced the listing during this read.
            return { ok: false, error: 'The directory listing changed. Refresh Files to continue.' };
        }
        const accumulated = getCachedWorkspaceRepositoryDirectoryEntries(cacheAddress) ?? [];
        const seen = new Set(accumulated.map(entry => entry.name));
        listing = [...accumulated, ...entries.filter(entry => !seen.has(entry.name))];
    }
    const result = { ok: true as const, entries: listing, gitIgnoreAvailable: response.gitIgnoreAvailable === true,
        truncated: response.truncated, nextContinuation: response.nextContinuation };
    setCachedWorkspaceRepositoryDirectoryEntries({ ...cacheAddress, ...result });
    return result;
}
