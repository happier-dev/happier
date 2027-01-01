import { realpath } from 'node:fs/promises';
import type { StorageItemV1 } from '@happier-dev/protocol/storage/storageV1';
import { projectMachineRequesterDisplayIdentities } from '../api/machine/machineRequesterDisplayIdentities';
import type { SizedStorageCategoryItem } from './categories/types';
import type { StorageOperationActor, StorageServiceDeps } from './storageService';

export type FormerAccessSources = Readonly<{
    readMemberWorkspaces(): Promise<ReadonlyArray<Readonly<{ workspaceRoot: string; agentUid: number; accountId: string }>>>;
    readMachineAccess(signal: AbortSignal | undefined, requesterAccountIds: readonly string[]): Promise<unknown>;
}>;

export function createFormerAccessProjection({ formerAccess, machineId, custodianAccountId }: StorageServiceDeps) {
    return async (rows: readonly StorageItemV1[], candidates: readonly SizedStorageCategoryItem[],
        actor?: StorageOperationActor, signal?: AbortSignal): Promise<ReadonlySet<string>> => {
        const retained = new Set<string>();
        if (!formerAccess || !actor || actor.sessionIds !== undefined || !machineId || !custodianAccountId) return retained;
        const paths = new Map(rows.filter(row => row.categoryId === 'sessionFolders').map(row => [row.itemId, row.path]));
        if (!paths.size) return retained;
        const allocated = candidates.filter(item => item.allocationPlacement && paths.get(item.itemId) === item.path);
        if (!allocated.length) return retained;

        const members = new Map((await formerAccess.readMemberWorkspaces()).map(member => [member.workspaceRoot, member]));
        const attributed = new Map<string, string>();
        for (const item of allocated) {
            const placement = item.allocationPlacement!;
            const member = members.get(placement.root);
            if (!member || member.agentUid !== placement.agentUid || member.accountId === custodianAccountId) continue;
            // A symlink replacement of the allocation or an ancestor cannot
            // supply physical evidence for this protected allocation record.
            if (await realpath(item.path).catch(() => undefined) !== item.path) continue;
            attributed.set(item.itemId, member.accountId);
        }
        signal?.throwIfAborted();
        if (!attributed.size) return retained;

        // Home includes effective roles with pending key setup. An unavailable
        // projection leaves the status of these allocations unknown.
        const requesterAccountIds = [...new Set(attributed.values())];
        const raw = await formerAccess.readMachineAccess(signal, requesterAccountIds).catch(() => undefined);
        signal?.throwIfAborted();
        const current = projectMachineRequesterDisplayIdentities(raw, { machineId, custodianAccountId }, requesterAccountIds)?.identities;
        if (!current) return retained;
        for (const [itemId, accountId] of attributed) if (!current.has(accountId)) retained.add(itemId);
        return retained;
    };
}

const formerAccessField = { retainedFor: 'former_access' } as const;

export function formerAccessProjectionBytes(item: SizedStorageCategoryItem): number {
    // Count the field and its comma without the surrounding braces when adding the field to a row.
    return item.allocationPlacement ? Buffer.byteLength(JSON.stringify(formerAccessField)) - 1 : 0;
}

export function withFormerAccess(rows: StorageItemV1[], retained: ReadonlySet<string>): StorageItemV1[] {
    return retained.size ? rows.map(item => retained.has(item.itemId) ? { ...item, ...formerAccessField } : item) : rows;
}
