import { createHash } from 'node:crypto';
import { basename, dirname, join, sep } from 'node:path';
import { z } from 'zod/mini';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { DEFAULT_SESSION_MEDIA_TRANSFER_CONFIG } from '@/transfers/targets/resolveSessionMediaTransferTarget';
import { canonicalAbsolutePathsEqual, resolveCanonicalAbsolutePath } from '@/utils/path/expandHomeDirPath';
import { check, directoriesAtDepth, entries, exists, inUse, item, listedEntryStat, mapBounded, STORAGE_FS_WALK_CONCURRENCY, unavailableDirectory, opaqueItemTitle, isCategoryPathInScope } from './filesystem';
import { StorageCategoryAdapterError } from './types';
import type { StorageCategoryContext, StorageCategoryDefinition, StorageCategoryVerdict, StorageCategoryAdapter, StorageCategoryCatalogDeps } from './types';
import { bindFilesystemItem, filesystemAdapterForEntry } from './filesystemAdapters';
import { readStoragePathIdentity, removeStoragePath } from '../trash/removeStoragePath';
import { storagePathsEqual } from '../storagePath';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { MachineStoragePolicyV1Schema } from '@happier-dev/protocol/storage/storageV1';

const AllocationOwnerDataSchema = z.strictObject({ kind: z.literal('allocation'), allocationId: z.string().check(z.regex(/^[a-f0-9]{64}$/u)) });
const StoredAllocationOwnerDataSchema = createStoredReadSchema(AllocationOwnerDataSchema);
async function allocationAdapter(data: JsonValue, deps: StorageCategoryCatalogDeps): Promise<StorageCategoryAdapter> {
    const parsed = StoredAllocationOwnerDataSchema.safeParse(data);
    if (!parsed.success) throw new StorageCategoryAdapterError('owner_data_invalid');
    const owner = deps.managedSessionDirectories;
    if (!owner?.retireToTrash || !owner.reinstateFromTrash || !owner.discardFromTrash || !owner.removeAllocation) {
        throw new StorageCategoryAdapterError('owner_unavailable');
    }
    const { allocationId } = parsed.data;
    const record = (await owner.listRecords({ includeTrashed: true })).find(record => record.allocationId === allocationId);
    const hasRecord = owner.hasRecord;
    return { ownerData: parsed.data, restorable: Boolean(record),
        ...(hasRecord ? { hasOwnerRecord: () => hasRecord(allocationId) } : {}),
        ...(record?.sessionId ? { sessionId: record.sessionId } : {}),
        retire: async input => {
            if (!record) throw new StorageCategoryAdapterError('owner_unavailable');
            return owner.retireToTrash!({ allocationId, ...input });
        },
        reinstate: async input => {
            if (!record) throw new StorageCategoryAdapterError('owner_unavailable');
            return owner.reinstateFromTrash!({ allocationId, ...input });
        },
        discard: async ({ payloadPath, beforeEffect, removalContext }) => {
            if (payloadPath) await owner.discardFromTrash!({ allocationId, payloadPath, beforeEffect, removePayload: async () => {
                const expectedIdentity = await readStoragePathIdentity(payloadPath);
                await removeStoragePath(payloadPath, { allowedRoot: dirname(payloadPath), expectedIdentity });
            } });
            else {
                if (!record) throw new StorageCategoryAdapterError('owner_unavailable');
                const directory = record.directory;
                await owner.removeAllocation!(allocationId, { throwOnFailure: true, beforeEffect, removalContext, removeDirectory: async () => {
                    const expectedIdentity = await readStoragePathIdentity(directory);
                    await removeStoragePath(directory, { allowedRoot: dirname(directory), expectedIdentity });
                } });
            }
        },
    };
}

/**
 * Every file the folder holds, so a file saved after the review is noticed before anything goes.
 * Items listed on their own are left out: their review covers them, and they go before their folder.
 */
export async function readSessionFolderFingerprint(folder: string, listedItems: readonly string[]): Promise<string> {
    const unreadable: string[] = [];
    const onDenied = (path: string) => { unreadable.push(path); };
    const files = async (path: string): Promise<readonly string[]> => {
        const stat = await listedEntryStat(path, onDenied);
        if (!stat) return [];
        if (!stat.isDirectory()) return [JSON.stringify([path, stat.ino, stat.size, stat.mtimeMs])];
        if (path !== folder && listedItems.some(listed => storagePathsEqual(listed, path))) return [];
        // Listed as bytes: a name that isn't UTF-8 would otherwise look already gone.
        const listing = process.platform === 'win32' || path.startsWith('bytes:') ? path : `bytes:${Buffer.from(path).toString('base64')}`;
        return (await mapBounded(await entries(listing, onDenied), STORAGE_FS_WALK_CONCURRENCY, files)).flat();
    };
    return createHash('sha256').update(JSON.stringify([await files(folder), unreadable.sort()])).digest('hex');
}

function sessionFolderCanGoForSession(
    session: StorageCategoryContext['sessions'][number] | undefined,
    context: StorageCategoryContext,
): StorageCategoryVerdict {
    if (!session) return check;
    if (session.running) return { ...inUse, loses: [{ code: 'in_use' }, { code: 'recent' }], categoryGroup: { id: 'recent' } };
    if (session.stoppedAt === undefined) return check;
    if (session.stoppedAt > context.unusedBefore) return { verdict: 'keep', reason: { code: 'recent' }, collectable: true, categoryGroup: { id: 'recent' } };
    return { verdict: 'caution', reason: { code: 'attachments_go' }, collectable: true, loses: [{ code: 'attachments_go' }],
        categoryGroup: { id: 'stopped', olderThanDays: context.deps.readPolicy?.().suggestUnusedAfterDays
            ?? MachineStoragePolicyV1Schema.parse({}).suggestUnusedAfterDays } };
}

export function sessionFolderCanGo(sessionId: string | null, context: StorageCategoryContext): StorageCategoryVerdict {
    const session = sessionId === null ? undefined : context.sessions.find(session => session.sessionId === sessionId);
    return sessionFolderCanGoForSession(session, context);
}
function uploadRoots(context: StorageCategoryContext) {
    const relativeDir = DEFAULT_SESSION_MEDIA_TRANSFER_CONFIG.workspaceRelativeDir;
    const workspaceRoots = [...context.sessions.map(session => session.cwd), ...context.projects.map(project => project.repositoryRoot),
        ...context.worktrees.flatMap(worktree => [worktree.path, worktree.repositoryRoot])];
    const knownRoots = new Map(workspaceRoots.map(root => [join(root, relativeDir), context.discoveryPaths]));
    const encounteredRoots = new Map<string, string[]>();
    for (const path of context.discoveryPaths ?? context.requestedPaths ?? []) {
        for (let ancestor = path; dirname(ancestor) !== ancestor; ancestor = dirname(ancestor)) {
            if (resolveCanonicalAbsolutePath(ancestor)?.comparisonKey.endsWith(`${sep}${join(relativeDir)}`)) {
                const paths = encounteredRoots.get(ancestor) ?? [];
                paths.push(path);
                encounteredRoots.set(ancestor, paths);
                break;
            }
        }
    }
    return new Map([...encounteredRoots, ...knownRoots]);
}
export const sessionFolders: StorageCategoryDefinition = {
    id: 'sessionFolders',
    descendantCleanup: 'whole-item-only',
    roots: context => [join(context.deps.activeServerDir, 'session-directories'), ...uploadRoots(context).keys()],
    async bindAdapter(item, context) {
        const record = context.allocations.find(record => record.directory === item.path && !record.inTrash);
        if (record) return allocationAdapter({ kind: 'allocation', allocationId: record.allocationId }, context.deps);
        if (item.sessionId && item.evidence.includes('session_workspace_upload')) return bindFilesystemItem(item);
        throw new StorageCategoryAdapterError('owner_unavailable');
    },
    async adapterForEntry(data, deps) {
        return StoredAllocationOwnerDataSchema.safeParse(data).success ? allocationAdapter(data, deps) : filesystemAdapterForEntry(data);
    },
    async items(context) {
        const allocationItems = new Map<string, StorageCategoryContext['allocations'][number] | undefined>();
        const seenPaths = new Set<string>();
        const sessionById = new Map<string, StorageCategoryContext['sessions'][number] | undefined>(
            context.sessions.map(session => [session.sessionId, session]));
        const loadStopped = async (ids: Iterable<string | null | undefined>) => {
            const read = context.deps.readStoppedSessions;
            if (!read) return;
            const missing = [...new Set(ids)].filter((id): id is string => typeof id === 'string' && !sessionById.has(id));
            if (!missing.length) return;
            const stopped = await read(missing);
            for (const id of missing) sessionById.set(id, stopped.get(id));
        };
        const managedRoot = join(context.deps.activeServerDir, 'session-directories');
        const byPath = new Map(context.allocations.map(entry => [entry.directory, entry]));
        const onDenied = unavailableDirectory(context, 'sessionFolders');
        for (const path of await directoriesAtDepth(managedRoot, 1, onDenied, context.discoveryPaths)) {
            if (basename(path) === '.owners') continue;
            const record = byPath.get(path);
            if (record?.inTrash) continue;
            seenPaths.add(path);
            allocationItems.set(path, record);
        }
        // The ownership record may name an allocation omitted by a transient directory relist.
        // Deduplicate against seenPaths before calling realpath (isCategoryPathInScope) or lstat (exists).
        const missingAllocations = [];
        for (const record of context.allocations) {
            if (record.inTrash || seenPaths.has(record.directory)) continue;
            seenPaths.add(record.directory);
            missingAllocations.push(record);
        }
        const checkedAllocations = await mapBounded(missingAllocations, STORAGE_FS_WALK_CONCURRENCY, async (record) => (
            await isCategoryPathInScope(record.directory, context.discoveryPaths)
            && await exists(record.directory, onDenied)
                ? record
                : null
        ));
        for (const record of checkedAllocations) {
            if (record) allocationItems.set(record.directory, record);
        }
        await loadStopped([...allocationItems.values()].map(record => record?.sessionId));
        const roots = uploadRoots({ ...context, sessions: [...sessionById.values()].filter(session => session !== undefined) });
        const uploadItemsByRoot = await mapBounded([...roots], STORAGE_FS_WALK_CONCURRENCY, async ([root, scope]) => {
            const categories = await entries(root, onDenied, scope);
            const nested = await mapBounded(categories, STORAGE_FS_WALK_CONCURRENCY, async (category) =>
                await directoriesAtDepth(category, 1, onDenied, scope));
            return nested.flat();
        });
        const uploadItems = uploadItemsByRoot.flat();
        await loadStopped(uploadItems.map(path => basename(path)));
        const result = [...allocationItems].map(([path, record]) => ({
            ...item('sessionFolders', path, sessionFolderCanGoForSession(record?.sessionId ? sessionById.get(record.sessionId) : undefined, context),
                { title: opaqueItemTitle(path, 'Session folder'), evidence: record ? ['managed_session_directory_record'] : ['managed_session_directory_record_unavailable'] }),
            ...(record?.sessionId ? { sessionId: record.sessionId, allocationPlacement: record.payloadPlacement } : {}),
        }));
        for (const path of uploadItems) {
            const id = basename(path);
            const candidate = sessionById.get(id);
            const session = candidate && canonicalAbsolutePathsEqual(
                join(candidate.cwd, DEFAULT_SESSION_MEDIA_TRANSFER_CONFIG.workspaceRelativeDir), dirname(dirname(path))) ? candidate : undefined;
            const sessionId = session?.sessionId;
            result.push({ ...item('sessionFolders', path, sessionFolderCanGoForSession(session, context),
                { title: opaqueItemTitle(path, 'Session attachments'), evidence: ['session_workspace_upload'] }),
                ...(sessionId ? { sessionId } : {}) });
        }
        return result;
    },
};
