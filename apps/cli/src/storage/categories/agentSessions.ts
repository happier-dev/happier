import { createHash } from 'node:crypto';
import { lstat, mkdir, rmdir } from 'node:fs/promises';
import { z } from 'zod/mini';
import { areSameAgentRoutingIdentity } from '@happier-dev/agents/runtime/identity/routing';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { StorageItemRefV1 } from '@happier-dev/protocol/storage/storageV1';
import type { AgentSessionInventoryItem } from '../agentSessions/inventory';
import { agentSessionBulkRemove } from '../agentSessions/management';
import { physicalStoragePathWithoutFollowingLeaf, storagePathContains, storagePathDirname, storagePathJoin, storagePathsEqual, storagePathToFs } from '../storagePath';
import { createStorageFilesystemAdapter } from '../trash/filesystemAdapter';
import { assertStoragePathIdentity, readStoragePathIdentity, removeStoragePath, type StoragePathIdentity } from '../trash/removeStoragePath';
import { renameStoragePathNoReplace } from '../trash/renameStoragePath';
import { item } from './filesystem';
import { StorageCategoryAdapterError, type StorageCategoryAdapter, type StorageCategoryContext, type StorageCategoryDefinition, type StorageCategoryVerdict } from './types';

const CATEGORY = 'agentSessions';
const PRIMARY_PAYLOAD_LEAF = 'primary';
const pathMemberSchema = z.strictObject({ path: z.string().check(z.minLength(1)), identity: z.strictObject({
    dev: z.string(), ino: z.string(), kind: z.enum(['file', 'directory']),
}) });
const ownerDataSchema = createStoredReadSchema(z.strictObject({ members: z.array(pathMemberSchema).check(z.minLength(1)) }));

export function agentSessionStorageRef(primaryPath: string): StorageItemRefV1 {
    const { itemId, path } = item(CATEGORY, primaryPath, held('facts_unavailable'));
    return { itemId, path };
}

function held(code: 'in_use' | 'facts_unavailable' | 'always_kept'): StorageCategoryVerdict {
    return { verdict: 'forbidden', reason: { code }, collectable: false };
}

function sessionVerdict(row: AgentSessionInventoryItem, paths: readonly string[], context: Pick<StorageCategoryContext, 'inUseIndex' | 'sessions'>): StorageCategoryVerdict {
    if (context.sessions.some(session => session.running && session.agentId
        && areSameAgentRoutingIdentity(session.agentId, row.agentId) && session.nativeSessionId === row.remoteSessionId)
        || paths.some(path => context.inUseIndex.paths.overlaps(path))) return held('in_use');
    const bulkRemove = agentSessionBulkRemove(row.agentId, row.storage ?? 'files');
    if (!bulkRemove.allowed) return { ...held('always_kept'), reason: { code: 'always_kept', detail: { cause: bulkRemove.reason } } };
    if (row.keptAtMs !== null) return held('always_kept');
    // Keep linkage private in Storage, including for a delegate with Machine Manage.
    if (row.annotation !== 'clear') return held('facts_unavailable');
    return { verdict: 'caution', reason: { code: 'not_rebuildable' }, collectable: true };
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
    context: Pick<StorageCategoryContext, 'inUseIndex' | 'sessions'>) {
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
        ...(row.sizeBytes === null ? {} : { indexedSize: { allocatedBytes: row.sizeBytes, freesBytes: row.sizeBytes,
            sharedBytes: 0, sharedExtentsUnmeasured: true, atLeast: false } }),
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
    const payloadMember = (payloadPath: string, index: number) => associated.length
        ? storagePathJoin(payloadPath, index === associated.length ? PRIMARY_PAYLOAD_LEAF : String(index))
        : payloadPath;
    const refuseRetirement = async () => {
        throw Object.assign(new Error('Agent session cleanup is unavailable'), { code: 'local_history_cleanup_safety_unavailable' });
    };
    const filesystem = createStorageFilesystemAdapter({
        sourcePath: primary.path, allowedRoot: storagePathDirname(primary.path), ownerData: parsed.data,
    });
    const recovery: Pick<StorageCategoryAdapter, 'rollbackPrepared'> = {
        async rollbackPrepared({ payloadPath, beforeEffect, assertRestorePath }) {
            // Recover only members already inside our Trash. Anything still in
            // the native store may be in use or may have changed since the crash.
            for (const [index, member] of [...associated, primary].entries()) {
                const retired = payloadMember(payloadPath, index);
                if (!await exists(retired)) continue;
                await assertRestorePath(member.path);
                await beforeEffect();
                await renameStoragePathNoReplace(retired, member.path, undefined, member.identity);
            }
        },
    };
    if (!associated.length) return {
        ...filesystem, ...recovery,
        async retire({ payloadPath, beforeEffect }) {
            await beforeEffect?.();
            await renameStoragePathNoReplace(primary.path, payloadPath, undefined, primary.identity);
        },
        async discard(input) {
            if (!input.payloadPath) return refuseRetirement();
            await filesystem.discard(input);
        },
    };
    return {
        ...recovery, ownerData: parsed.data, restorable: true, payloadIdentityLeaf: PRIMARY_PAYLOAD_LEAF,
        async retire({ payloadPath, beforeEffect }) {
            await beforeEffect?.();
            await mkdir(payloadPath, { mode: 0o700 });
            // The primary inode is the Trash transaction's recovery witness.
            await renameStoragePathNoReplace(primary.path, payloadMember(payloadPath, associated.length), undefined, primary.identity);
            for (const [index, member] of associated.entries()) {
                await renameStoragePathNoReplace(member.path, payloadMember(payloadPath, index), undefined, member.identity);
            }
        },
        async reinstate({ payloadPath, restorePath, beforeEffect, assertRestorePath }) {
            if (!storagePathsEqual(primary.path, restorePath)) throw new StorageCategoryAdapterError('restore_path_unsupported');
            await beforeEffect?.();
            if (!await exists(payloadPath)) return;
            for (const [index, member] of associated.entries()) {
                await assertRestorePath?.(member.path);
                await resumeRename(payloadMember(payloadPath, index), member.path, member.identity);
            }
            await resumeRename(payloadMember(payloadPath, associated.length), primary.path, primary.identity);
            await rmdir(payloadPath);
        },
        async discard({ payloadPath, beforeEffect }) {
            if (!payloadPath) return refuseRetirement();
            if (!await exists(payloadPath)) return;
            await removeStoragePath(payloadPath, { allowedRoot: storagePathDirname(payloadPath), expectedIdentity: await readStoragePathIdentity(payloadPath), beforeEffect });
        },
    };
}

function withInventoryInvalidation(owner: StorageCategoryAdapter, invalidate?: () => void): StorageCategoryAdapter {
    if (!invalidate) return owner;
    const rollback = owner.rollbackPrepared;
    return { ...owner,
        async retire(input) { await owner.retire(input); invalidate(); },
        ...(rollback && {
            async rollbackPrepared(input) { await rollback(input); invalidate(); },
        }),
        async reinstate(input) { await owner.reinstate(input); invalidate(); },
    };
}

export const agentSessions: StorageCategoryDefinition = {
    id: CATEGORY, descendantCleanup: 'whole-item-only',
    roots: context => context.agentSessionRoots ?? [],
    async items(context) {
        const scope = context.discoveryPaths ?? context.requestedPaths;
        if (!scope?.length) return [];
        if (!context.findAgentSessions) {
            const roots = context.agentSessionRoots ?? await context.deps.agentSessions?.roots() ?? [];
            if (!scope.some(path => roots.some(root => storagePathContains(path, root) || storagePathContains(root, path)))) return [];
        }
        const find = context.findAgentSessions ?? context.deps.agentSessions?.find;
        const rows = await find?.(scope) ?? [];
        return (await Promise.all(rows.map(row => projectAgentSessionCategoryItem(row, context)))).filter(item => item !== null);
    },
    async adapterForEntry(data, deps) { return withInventoryInvalidation(adapter(data), deps.agentSessions?.invalidate); },
};
