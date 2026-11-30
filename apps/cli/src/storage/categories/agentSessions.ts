import { createHash } from 'node:crypto';
import { lstat, mkdir, rmdir } from 'node:fs/promises';
import { z } from 'zod/mini';
import { areSameAgentRoutingIdentity } from '@happier-dev/agents';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { StorageItemRefV1 } from '@happier-dev/protocol/storage/storageV1';
import type { AgentSessionInventoryItem } from '../agentSessions/inventory';
import { physicalStoragePathWithoutFollowingLeaf, storagePathContains, storagePathDirname, storagePathJoin, storagePathsEqual, storagePathToFs } from '../storagePath';
import { createStorageFilesystemAdapter } from '../trash/filesystemAdapter';
import { assertStoragePathIdentity, readStoragePathIdentity, removeStoragePath, type StoragePathIdentity } from '../trash/removeStoragePath';
import { renameStoragePathNoReplace } from '../trash/renameStoragePath';
import { item } from './filesystem';
import { StorageCategoryAdapterError, type StorageCategoryAdapter, type StorageCategoryContext, type StorageCategoryDefinition, type StorageCategoryVerdict } from './types';

const CATEGORY = 'agentSessions';
const PRIMARY_PAYLOAD_LEAF = 'primary';
const irreversible = { code: 'not_rebuildable' } as const;
const caution: StorageCategoryVerdict = { verdict: 'caution', reason: irreversible, loses: [irreversible], collectable: true };
const pathMemberSchema = z.strictObject({ path: z.string().check(z.minLength(1)), identity: z.strictObject({
    dev: z.string(), ino: z.string(), kind: z.enum(['file', 'directory']),
}) });
const ownerDataSchema = createStoredReadSchema(z.strictObject({ members: z.array(pathMemberSchema).check(z.minLength(1)) }));

export function agentSessionStorageRef(primaryPath: string): StorageItemRefV1 {
    const { itemId, path } = item(CATEGORY, primaryPath, caution);
    return { itemId, path };
}

function held(code: 'in_use' | 'facts_unavailable'): StorageCategoryVerdict {
    return { verdict: 'forbidden', reason: { code }, collectable: false };
}

function sessionVerdict(row: AgentSessionInventoryItem, paths: readonly string[], context: Pick<StorageCategoryContext, 'inUse' | 'pathComparator' | 'sessions'>): StorageCategoryVerdict {
    if (context.sessions.some(session => session.running && session.agentId
        && areSameAgentRoutingIdentity(session.agentId, row.agentId) && session.nativeSessionId === row.remoteSessionId)
        || paths.some(path => context.inUse.paths.some(live => context.pathComparator.contains(path, live) || context.pathComparator.contains(live, path)))) return held('in_use');
    if (!context.inUse.reliable || row.annotation === 'unknown') return held('facts_unavailable');
    const reason = row.keptAtMs !== null ? { code: 'always_kept' as const }
        : row.annotation === 'linked_without_transcript' ? { code: 'not_rebuildable' as const, detail: { cause: 'linked_without_transcript' } } : null;
    return reason ? { verdict: 'keep', reason, loses: [reason], collectable: true } : caution;
}

async function inspect(path: string) {
    try {
        const physical = await physicalStoragePathWithoutFollowingLeaf(path);
        if (!storagePathsEqual(physical, path)) return null;
        const stat = await lstat(storagePathToFs(path), { bigint: true });
        const kind = stat.isFile() ? 'file' : stat.isDirectory() ? 'directory' : null;
        if (!kind) return null;
        return { path, identity: { dev: String(stat.dev), ino: String(stat.ino), kind }, modified: String(stat.mtimeNs), size: String(stat.size) };
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
    }
}

export async function projectAgentSessionCategoryItem(row: AgentSessionInventoryItem,
    context: Pick<StorageCategoryContext, 'inUse' | 'pathComparator' | 'sessions'>) {
    if (!row.paths?.[0]) return null;
    const paths = row.paths;
    const [primary, ...associated] = await Promise.all(paths.map(inspect));
    if (!primary || primary.identity.kind !== 'file') return null;
    const members = [primary, ...associated.filter(member => member !== null)];
    // One existing Trash volume owns the whole group; no member is an
    // ancestor of another because both must keep their original identity.
    const ready = members.length === paths.length && members.every(member => member.identity.dev === primary.identity.dev)
        && paths.every((path, index) => !paths.some((other, otherIndex) => index !== otherIndex && storagePathContains(path, other)));
    const verdict = ready ? sessionVerdict(row, paths, context) : held('facts_unavailable');
    return {
        ...item(CATEGORY, primary.path, verdict, { title: row.title || row.remoteSessionId, lastChangedAt: row.updatedAtMs }),
        additionalPaths: paths.slice(1),
        fingerprint: createHash('sha256').update(JSON.stringify([row.updatedAtMs, members])).digest('hex'),
        referenceOwnerData: { members: members.map(member => ({ path: member.path, identity: member.identity })) },
    };
}

async function exists(path: string): Promise<boolean> {
    try { await readStoragePathIdentity(path); return true; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
}
async function resumeRename(source: string, destination: string, expected: StoragePathIdentity) {
    if (await exists(source)) await renameStoragePathNoReplace(source, destination, undefined, expected);
    else await assertStoragePathIdentity(destination, expected);
}

function adapter(data: JsonValue): StorageCategoryAdapter {
    const parsed = ownerDataSchema.safeParse(data);
    if (!parsed.success) throw new StorageCategoryAdapterError('owner_data_invalid');
    const [primary, ...associated] = parsed.data.members;
    if (!primary || primary.identity.kind !== 'file') throw new StorageCategoryAdapterError('owner_data_invalid');
    if (!associated.length) return createStorageFilesystemAdapter({
        sourcePath: primary.path, allowedRoot: storagePathDirname(primary.path), ownerData: parsed.data,
    });
    const retiredPath = (payloadPath: string, index: number) => storagePathJoin(payloadPath, index < 0 ? PRIMARY_PAYLOAD_LEAF : String(index));
    return {
        ownerData: parsed.data, restorable: true, payloadIdentityLeaf: PRIMARY_PAYLOAD_LEAF,
        async retire({ payloadPath, beforeEffect }) {
            await beforeEffect?.();
            if (!await exists(payloadPath)) await mkdir(payloadPath, { mode: 0o700 });
            // The original primary inode is the existing Trash transaction's
            // recovery witness. While it is still at source no sidecar has moved.
            await resumeRename(primary.path, retiredPath(payloadPath, -1), primary.identity);
            for (const [index, member] of associated.entries()) {
                await resumeRename(member.path, retiredPath(payloadPath, index), member.identity);
            }
        },
        async reinstate({ payloadPath, restorePath, beforeEffect, assertRestorePath }) {
            if (!storagePathsEqual(primary.path, restorePath)) throw new StorageCategoryAdapterError('restore_path_unsupported');
            await beforeEffect?.();
            if (!await exists(payloadPath)) return;
            for (const [index, member] of associated.entries()) {
                await assertRestorePath?.(member.path);
                await resumeRename(retiredPath(payloadPath, index), member.path, member.identity);
            }
            await resumeRename(retiredPath(payloadPath, -1), primary.path, primary.identity);
            await rmdir(payloadPath);
        },
        async discard({ payloadPath, beforeEffect }) {
            if (payloadPath) {
                if (!await exists(payloadPath)) return;
                await removeStoragePath(payloadPath, { allowedRoot: storagePathDirname(payloadPath), expectedIdentity: await readStoragePathIdentity(payloadPath), beforeEffect });
                return;
            }
            await beforeEffect?.();
            for (const member of [...associated, primary]) {
                await removeStoragePath(member.path, { allowedRoot: storagePathDirname(member.path), expectedIdentity: member.identity });
            }
        },
    };
}

function withInventoryInvalidation(owner: StorageCategoryAdapter, invalidate?: () => void): StorageCategoryAdapter {
    if (!invalidate) return owner;
    return { ...owner,
        async retire(input) { await owner.retire(input); invalidate(); },
        async reinstate(input) { await owner.reinstate(input); invalidate(); },
        async discard(input) { await owner.discard(input); if (!input.payloadPath) invalidate(); },
    };
}

export const agentSessions: StorageCategoryDefinition = {
    id: CATEGORY, descendantCleanup: 'whole-item-only',
    roots: context => context.agentSessionRoots ?? [],
    async items(context) {
        const scope = context.discoveryPaths ?? context.requestedPaths;
        if (!scope?.length) return [];
        const roots = context.findAgentSessions ? scope : context.agentSessionRoots ?? await context.deps.agentSessions?.roots() ?? [];
        if (!scope.some(path => roots.some(root => storagePathContains(path, root) || storagePathContains(root, path)))) return [];
        const find = context.findAgentSessions ?? context.deps.agentSessions?.find;
        const rows = await find?.(scope) ?? [];
        return (await Promise.all(rows.map(row => projectAgentSessionCategoryItem(row, context)))).filter(item => item !== null);
    },
    async adapterForEntry(data, deps) { return withInventoryInvalidation(adapter(data), deps.agentSessions?.invalidate); },
};
