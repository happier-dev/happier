import {
    machineFilesystemListDirectory,
    machineFilesystemListRoots,
} from '@/sync/ops/machineFileBrowser';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import type { ManagedWorkspaceLocatorV2 } from '@happier-dev/protocol/workspaces/workspaceRefV1';

import { readHomeAccountDepartures, subscribeHomeCredentialChange } from '@/sync/runtime/orchestration/homeAccountChange';

import { sortDirectoryEntries } from './sortDirectoryEntries';
import { warmInFlight, type WarmInFlightRequest } from './warmInFlight';

export type MachineFileBrowserRoot = Readonly<{
    id: string;
    label: string;
    path: string;
}>;

export type MachineFileBrowserEntry = Readonly<{
    name: string;
    path: string;
    type: 'file' | 'directory';
    sizeBytes?: number;
    modifiedMs?: number;
}>;

type ListMachineFileBrowserRootsResult =
    | { ok: true; roots: MachineFileBrowserRoot[] }
    | { ok: false; error: string; errorCode?: string };

type ListMachineFileBrowserDirectoryEntriesResult =
    | { ok: true; entries: MachineFileBrowserEntry[]; truncated: boolean }
    | { ok: false; error: string; errorCode?: string };

type CachedDirectoryEntries = Readonly<{
    entries: MachineFileBrowserEntry[];
    truncated: boolean;
    machineId: string;
    serverId: string;
    directoryPath: string;
    workspaceScopeKey?: string;
}>;

const rootsCache = new Map<string, MachineFileBrowserRoot[]>();
const directoryEntriesCache = new Map<string, CachedDirectoryEntries>();
const rootsWarmInFlight = new Map<string, WarmInFlightRequest<ListMachineFileBrowserRootsResult>>();
const directoryWarmInFlight = new Map<string, WarmInFlightRequest<ListMachineFileBrowserDirectoryEntriesResult>>();

/** These keys name no Account: what a listing read belongs to the Account that read it. */
let accountRetirementSubscribed = false;
function captureListingDepartures(serverId: string | null | undefined): number {
    if (!accountRetirementSubscribed) {
        accountRetirementSubscribed = true;
        subscribeHomeCredentialChange((_event, { accountLeft }) => {
            if (!accountLeft) return;
            rootsCache.clear();
            directoryEntriesCache.clear();
            rootsWarmInFlight.clear();
            directoryWarmInFlight.clear();
        });
    }
    return readHomeAccountDepartures(serverId);
}

function getRootsCacheKey(machineId: string, serverId?: string | null): string {
    return `${serverId ?? ''}:${machineId}`;
}

function getManagedWorkspaceScopeKey(workspace: ManagedWorkspaceLocatorV2): string {
    return JSON.stringify([
        'managed',
        workspace.serverId,
        workspace.managedId,
        workspace.controller.machineId,
        workspace.controller.installationId,
        workspace.rootPath,
    ]);
}

function getDirectoryCacheKey(
    machineId: string,
    directoryPath: string,
    includeFiles: boolean,
    serverId?: string | null,
    workspace?: ManagedWorkspaceLocatorV2,
): string {
    if (workspace) {
        return `managed:${getManagedWorkspaceScopeKey(workspace)}:${includeFiles ? 'all' : 'dirs'}:${directoryPath}`;
    }
    return `${serverId ?? ''}:${machineId}:${includeFiles ? 'all' : 'dirs'}:${directoryPath}`;
}

function readMachineIdFromRootsCacheKey(key: string): string {
    return key.split(':', 2)[1] ?? '';
}

function readMachineIdFromDirectoryCacheKey(key: string): string {
    return key.split(':', 3)[1] ?? '';
}

export function getCachedMachineFileBrowserRoots(input: { machineId: string; serverId?: string | null }): MachineFileBrowserRoot[] | null {
    const cached = rootsCache.get(getRootsCacheKey(input.machineId, input.serverId));
    return cached ? cached.slice() : null;
}

export function clearCachedMachineFileBrowserRoots(input: { machineId: string; serverId?: string | null }): void {
    if (typeof input.serverId === 'string' || input.serverId === null) {
        const key = getRootsCacheKey(input.machineId, input.serverId);
        rootsCache.delete(key);
        rootsWarmInFlight.delete(key);
        return;
    }
    for (const key of rootsCache.keys()) {
        if (readMachineIdFromRootsCacheKey(key) === input.machineId) {
            rootsCache.delete(key);
        }
    }
    for (const key of rootsWarmInFlight.keys()) {
        if (readMachineIdFromRootsCacheKey(key) === input.machineId) {
            rootsWarmInFlight.delete(key);
        }
    }
}

export function getCachedMachineFileBrowserEntries(input: {
    machineId: string;
    workspace?: ManagedWorkspaceLocatorV2;
    directoryPath: string;
    includeFiles?: boolean;
    serverId?: string | null;
}): MachineFileBrowserEntry[] | null {
    const serverId = input.workspace?.serverId ?? input.serverId;
    const key = getDirectoryCacheKey(input.machineId, input.directoryPath, input.includeFiles !== false, serverId, input.workspace);
    const cached = directoryEntriesCache.get(key);
    return cached ? cached.entries.slice() : null;
}

export function getCachedMachineFileBrowserDirectoryMetadata(input: {
    machineId: string;
    workspace?: ManagedWorkspaceLocatorV2;
    directoryPath: string;
    includeFiles?: boolean;
    serverId?: string | null;
}): Readonly<{ truncated: boolean }> | null {
    const serverId = input.workspace?.serverId ?? input.serverId;
    const key = getDirectoryCacheKey(input.machineId, input.directoryPath, input.includeFiles !== false, serverId, input.workspace);
    const cached = directoryEntriesCache.get(key);
    return cached ? { truncated: cached.truncated } : null;
}

export function clearCachedMachineFileBrowserEntries(input: {
    machineId: string;
    workspace?: ManagedWorkspaceLocatorV2;
    directoryPath?: string | null;
    serverId?: string | null;
}): void {
    const directoryPath = typeof input.directoryPath === 'string' ? input.directoryPath : null;
    if (input.workspace) {
        const workspacePrefix = `managed:${getManagedWorkspaceScopeKey(input.workspace)}:`;
        for (const key of [...directoryEntriesCache.keys()]) {
            if (key.startsWith(workspacePrefix) && (directoryPath == null || key.endsWith(`:${directoryPath}`))) {
                directoryEntriesCache.delete(key);
            }
        }
        for (const key of [...directoryWarmInFlight.keys()]) {
            if (key.startsWith(workspacePrefix) && (directoryPath == null || key.endsWith(`:${directoryPath}`))) {
                directoryWarmInFlight.delete(key);
            }
        }
        return;
    }

    const hasServerScope = typeof input.serverId === 'string' || input.serverId === null;
    const expectedServerId = input.serverId ?? '';
    const serverPrefix = hasServerScope ? `${expectedServerId}:${input.machineId}:` : null;
    const matchesManagedKey = (key: string): boolean => {
        if (!key.startsWith('managed:')) return false;
        const entry = directoryEntriesCache.get(key);
        if (entry) {
            return entry.machineId === input.machineId && (!hasServerScope || entry.serverId === expectedServerId);
        }
        return key.includes(JSON.stringify(input.machineId)) && (!hasServerScope || key.includes(JSON.stringify(expectedServerId)));
    };
    const matchesScope = (key: string): boolean => (
        (serverPrefix ? key.startsWith(serverPrefix) : readMachineIdFromDirectoryCacheKey(key) === input.machineId)
        || matchesManagedKey(key)
    );

    if (directoryPath != null) {
        for (const key of [...directoryEntriesCache.keys()]) {
            if (matchesScope(key) && key.endsWith(`:${directoryPath}`)) {
                directoryEntriesCache.delete(key);
                directoryWarmInFlight.delete(key);
            }
        }
        return;
    }

    for (const key of [...directoryEntriesCache.keys()]) {
        if (matchesScope(key)) {
            directoryEntriesCache.delete(key);
        }
    }
    for (const key of [...directoryWarmInFlight.keys()]) {
        if (matchesScope(key)) {
            directoryWarmInFlight.delete(key);
        }
    }
}

function setCachedMachineFileBrowserRoots(input: {
    machineId: string;
    serverId?: string | null;
    roots: MachineFileBrowserRoot[];
}): void {
    rootsCache.set(getRootsCacheKey(input.machineId, input.serverId), input.roots.slice());
}

function setCachedMachineFileBrowserEntries(input: {
    machineId: string;
    workspace?: ManagedWorkspaceLocatorV2;
    directoryPath: string;
    includeFiles: boolean;
    serverId?: string | null;
    entries: MachineFileBrowserEntry[];
    truncated: boolean;
}): void {
    const serverId = input.workspace?.serverId ?? input.serverId;
    directoryEntriesCache.set(
        getDirectoryCacheKey(input.machineId, input.directoryPath, input.includeFiles, serverId, input.workspace),
        {
            entries: input.entries.slice(),
            truncated: input.truncated,
            machineId: input.workspace?.controller.machineId ?? input.machineId,
            serverId: serverId ?? '',
            directoryPath: input.directoryPath,
            ...(input.workspace ? { workspaceScopeKey: getManagedWorkspaceScopeKey(input.workspace) } : {}),
        },
    );
}

export async function listMachineFileBrowserRoots(input: {
    machineId: string;
    serverId?: string | null;
    signal?: AbortSignal;
    callerContext?: ActionExecutorContext;
}): Promise<ListMachineFileBrowserRootsResult> {
    const departures = captureListingDepartures(input.serverId);
    const response = await machineFilesystemListRoots(input.machineId, { serverId: input.serverId, signal: input.signal, callerContext: input.callerContext });
    input.signal?.throwIfAborted();
    if (departures !== readHomeAccountDepartures(input.serverId)) return { ok: false, error: 'unknown_error' };
    if (!response.ok) {
        const error = typeof response.error === 'string' ? response.error.trim() : '';
        return {
            ok: false,
            error: error || 'unknown_error',
            ...(typeof response.errorCode === 'string' && response.errorCode.trim().length > 0 ? { errorCode: response.errorCode.trim() } : {}),
        };
    }

    const roots = response.roots
        .filter((root): root is MachineFileBrowserRoot => {
            return !!root
                && typeof root.id === 'string'
                && typeof root.label === 'string'
                && typeof root.path === 'string'
                && root.id.trim().length > 0
                && root.label.trim().length > 0
                && root.path.trim().length > 0;
        })
        .map((root) => ({
            id: root.id.trim(),
            label: root.label.trim(),
            path: root.path.trim(),
        }));

    setCachedMachineFileBrowserRoots({ machineId: input.machineId, serverId: input.serverId, roots });
    return { ok: true, roots };
}

export async function warmMachineFileBrowserRoots(input: {
    machineId: string;
    serverId?: string | null;
    signal?: AbortSignal;
    callerContext?: ActionExecutorContext;
}): Promise<ListMachineFileBrowserRootsResult> {
    const cached = getCachedMachineFileBrowserRoots(input);
    if (cached) return { ok: true, roots: cached };

    const key = getRootsCacheKey(input.machineId, input.serverId);
    return await warmInFlight(rootsWarmInFlight, key, signal => listMachineFileBrowserRoots({ ...input, signal }), input.signal);
}

export async function listMachineFileBrowserDirectoryEntries(input: {
        machineId: string;
        workspace?: ManagedWorkspaceLocatorV2;
        directoryPath: string;
        includeFiles: boolean;
        serverId?: string | null;
        signal?: AbortSignal;
        callerContext?: ActionExecutorContext;
}): Promise<ListMachineFileBrowserDirectoryEntriesResult> {
    const serverId = input.workspace?.serverId ?? input.serverId;
    const departures = captureListingDepartures(serverId);
    const response = await machineFilesystemListDirectory(input.machineId, {
        path: input.workspace ? { workspace: input.workspace, directory: input.directoryPath } : input.directoryPath,
        includeFiles: input.includeFiles,
    }, { serverId, signal: input.signal, callerContext: input.callerContext });
    input.signal?.throwIfAborted();
    if (departures !== readHomeAccountDepartures(serverId)) return { ok: false, error: 'unknown_error' };

    if (!response.ok) {
        const error = typeof response.error === 'string' ? response.error.trim() : '';
        return {
            ok: false,
            error: error || 'unknown_error',
            ...(typeof response.errorCode === 'string' && response.errorCode.trim().length > 0 ? { errorCode: response.errorCode.trim() } : {}),
        };
    }

    const entries = sortDirectoryEntries(response.entries.flatMap((entry) => {
        if (!entry || typeof entry.name !== 'string' || typeof entry.path !== 'string') return [];
        const rawName = entry.name.trim();
        const rawPath = entry.path.trim();
        if (!rawName || !rawPath) return [];
        if (entry.type !== 'file' && entry.type !== 'directory') return [];
        return [{
            name: rawName,
            path: rawPath,
            type: entry.type,
            sizeBytes: typeof entry.size === 'number' && Number.isFinite(entry.size) && entry.size >= 0 ? Math.floor(entry.size) : undefined,
            modifiedMs: typeof entry.modified === 'number' && Number.isFinite(entry.modified) && entry.modified >= 0 ? Math.floor(entry.modified) : undefined,
        } satisfies MachineFileBrowserEntry];
    }));

    setCachedMachineFileBrowserEntries({
        machineId: input.machineId,
        workspace: input.workspace,
        serverId,
        directoryPath: input.directoryPath,
        includeFiles: input.includeFiles,
        entries,
        truncated: response.truncated === true,
    });
    return { ok: true, entries, truncated: response.truncated === true };
}

export async function warmMachineFileBrowserDirectoryCache(input: {
    machineId: string;
    workspace?: ManagedWorkspaceLocatorV2;
    directoryPath: string;
    includeFiles: boolean;
    serverId?: string | null;
    signal?: AbortSignal;
    callerContext?: ActionExecutorContext;
}): Promise<ListMachineFileBrowserDirectoryEntriesResult> {
    const serverId = input.workspace?.serverId ?? input.serverId;
    const cachedEntries = getCachedMachineFileBrowserEntries(input);
    const cachedMetadata = getCachedMachineFileBrowserDirectoryMetadata(input);
    if (cachedEntries) {
        return { ok: true, entries: cachedEntries, truncated: cachedMetadata?.truncated === true };
    }

    const key = getDirectoryCacheKey(input.machineId, input.directoryPath, input.includeFiles, serverId, input.workspace);
    return await warmInFlight(directoryWarmInFlight, key, signal => listMachineFileBrowserDirectoryEntries({ ...input, signal }), input.signal);
}
