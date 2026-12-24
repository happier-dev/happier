import type { VerifiedOtherResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import * as privacyKit from 'privacy-kit';
import type { AccountEncryptionMigrateTodosInventoryResponse } from '@happier-dev/protocol/account/encryptionMigrate';
import type { ResourceRecipientKeyEnvelopeInputV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import type { ItemShareAudienceV1 } from '@happier-dev/protocol/teams/itemShareRecordV1';
import { validateResourceAccountEncryptionMigrationKeysInTx } from '@/app/teams/resourceGrantAccess';
import { accountJsonKvModeKeysWhere, classifyAccountJsonKvStoredContent } from '@/app/kv/accountJsonKvStoredContent';
import { TASK_DISCUSSION_ID_PREFIX, taskRowIdForDiscussion } from '@/app/discussions/taskDiscussionIdentity';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { readTaskRecipientCensusesByRowIdsInTx, readTaskRecipientCensusInTx } from './taskAccessService';
import { publishTaskChangedInTx } from './taskChanges';
import { taskRowsWhere } from './taskGrantStorageAdapter';

export interface TaskAccountEncryptionMigrationRow {
    id: string;
    key: string;
    value: Uint8Array;
    version: number;
    managed: boolean;
    hasDiscussion: boolean;
}

/** Only live Task rows of this Account can bind a retained Discussion inventory entry. */
export async function readOwnedTaskMigrationKeysInTx(tx: Tx, accountId: string, taskRowIds: readonly string[]): Promise<ReadonlyMap<string, string>> {
    const keys = new Map<string, string>();
    for (const ids of portableQueryChunks({ values: [...new Set(taskRowIds)], bindingsPerValue: 1, fixedBindings: 3 })) {
        const rows = await tx.userKVStore.findMany({ where: { accountId, id: { in: [...ids] }, ...taskRowsWhere },
            select: { id: true, key: true } });
        for (const row of rows) keys.set(row.id, row.key);
    }
    return keys;
}

/** Complete owner census includes private Todo index/palette, legacy bytes and malformed rows. */
export async function readTaskAccountEncryptionMigrationRowsInTx(tx: Tx, accountId: string): Promise<readonly TaskAccountEncryptionMigrationRow[]> {
    const rows = await tx.userKVStore.findMany({ where: { accountId, ...accountJsonKvModeKeysWhere('todo'), value: { not: null } },
        orderBy: { key: 'asc' }, select: { id: true, key: true, value: true, version: true,
            _count: { select: { grants: true, keyEnvelopes: true } } } });
    const candidates = rows.flatMap(row => {
        if (row.value === null) return [];
        const classification = classifyAccountJsonKvStoredContent({ key: row.key, value: row.value });
        return classification.domain === 'todo' ? [{ row, value: row.value, classification }] : [];
    });
    const discussions = candidates.some(({ classification }) => classification.keyKind === 'item') ? await tx.discussion.findMany({
        where: { ownerAccountId: accountId, id: { startsWith: TASK_DISCUSSION_ID_PREFIX } }, select: { id: true },
    }) : [];
    const tasksWithDiscussion = new Set(discussions.map(row => taskRowIdForDiscussion(row.id)));
    return candidates.map(({ row, value, classification }) => {
        const hasDiscussion = classification.keyKind === 'item' && tasksWithDiscussion.has(row.id);
        return { id: row.id, key: row.key, value, version: row.version, hasDiscussion,
            managed: classification.keyKind === 'item' && (classification.representation === 'current_resource_encrypted'
                || row._count.grants + row._count.keyEnvelopes > 0 || hasDiscussion) };
    });
}

/** Whom the owner shares each Task with, in the form their own record keeps. */
async function readTaskShareAudiencesInTx(tx: Tx, taskRowIds: readonly string[]): Promise<ReadonlyMap<string, ItemShareAudienceV1>> {
    const audiences = new Map<string, ItemShareAudienceV1>();
    for (const ids of portableQueryChunks({ values: taskRowIds, bindingsPerValue: 1, fixedBindings: 0 })) {
        for (const { taskId, accountId, teamId, teamGroupId } of await tx.taskGrant.findMany({ where: { taskId: { in: [...ids] } },
            select: { taskId: true, accountId: true, teamId: true, teamGroupId: true } })) {
            const { accountIds, teamIds, groupIds } = audiences.get(taskId) ?? { accountIds: [], teamIds: [], groupIds: [] };
            audiences.set(taskId, { accountIds: accountId ? [...accountIds, accountId] : accountIds,
                teamIds: teamId ? [...teamIds, teamId] : teamIds, groupIds: teamGroupId ? [...groupIds, teamGroupId] : groupIds });
        }
    }
    return audiences;
}

/** This authenticated transition inventory does not widen ordinary KV admission. */
export async function readTaskAccountEncryptionInventoryInTx(tx: Tx, accountId: string): Promise<AccountEncryptionMigrateTodosInventoryResponse> {
    const migrationRows = await readTaskAccountEncryptionMigrationRowsInTx(tx, accountId);
    const managedRows = migrationRows.filter(row => row.managed);
    const censusesByRowId = managedRows.length > 0
        ? await readTaskRecipientCensusesByRowIdsInTx(tx, {
            actorAccountId: accountId,
            ownerAccountId: accountId,
            taskRowIds: managedRows.map(row => row.id),
        })
        : new Map();
    // An encrypted Account keeps a record of its own.
    const audiences = await readTaskShareAudiencesInTx(tx, managedRows.flatMap(({ id }) => {
        const census = censusesByRowId.get(id);
        return census?.ok && census.value.encryptionMode === 'plain' ? [id] : [];
    }));

    const items: AccountEncryptionMigrateTodosInventoryResponse['items'] = [];
    for (const row of migrationRows) {
        const item = { key: row.key, value: privacyKit.encodeBase64(new Uint8Array(row.value)), version: row.version };
        if (!row.managed) {
            items.push(item);
            continue;
        }
        const census = censusesByRowId.get(row.id);
        if (!census) throw new Error('task_not_found');
        if (!census.ok) throw new Error(census.error);
        const { taskId: _taskId, ...resource } = census.value;
        const audience = audiences.get(row.id);
        items.push({ ...item, resource, ...(audience ? { audience } : {}) });
    }
    return { items };
}

/** The shared census decides live audience/readiness; first-key proof supplies the target owner's binding. */
export async function validateTaskAccountEncryptionMigrationKeysInTx(tx: Tx, input: Readonly<{
    accountId: string;
    row: TaskAccountEncryptionMigrationRow;
    toMode: 'plain' | 'e2ee';
    ownerContentPublicKeyFingerprint?: string | null;
    targetRecipient?: VerifiedOtherResourceRecipientV1;
    recipientKeyEnvelopes?: readonly ResourceRecipientKeyEnvelopeInputV1[];
}>): Promise<boolean> {
    const envelopes = input.recipientKeyEnvelopes;
    if (!envelopes) return false;
    const census = await readTaskRecipientCensusInTx(tx, { actorAccountId: input.accountId,
        ownerAccountId: input.accountId, taskId: input.row.key.slice('todo.'.length) });
    if (!census.ok) return false;
    return validateResourceAccountEncryptionMigrationKeysInTx(tx, { ownerAccountId: input.accountId, toMode: input.toMode,
        ownerContentPublicKeyFingerprint: input.ownerContentPublicKeyFingerprint, recipients: census.value.recipients,
        targetRecipient: input.targetRecipient, recipientKeyEnvelopes: envelopes });
}

/** The Account transaction replaces only key tuples after the incumbent row CAS. Grants and identities stay in place. */
export async function applyTaskAccountEncryptionMigrationKeysInTx(tx: Tx, row: TaskAccountEncryptionMigrationRow,
    envelopes: readonly ResourceRecipientKeyEnvelopeInputV1[]): Promise<void> {
    await tx.taskKeyEnvelope.deleteMany({ where: { taskId: row.id } });
    for (const chunk of portableQueryChunks({ values: envelopes, bindingsPerValue: 4 })) {
        await tx.taskKeyEnvelope.createMany({
            data: chunk.map(envelope => ({
                taskId: row.id,
                recipientAccountId: envelope.recipientAccountId,
                encryptedDataKey: privacyKit.decodeBase64(envelope.encryptedDataKey),
                recipientContentPublicKeyFingerprint: envelope.recipientContentPublicKeyFingerprint,
            })),
        });
    }
    await publishTaskChangedInTx(tx, row.id);
}

/** Exact replay checks the complete committed key set without repairing it. */
export async function matchTaskAccountEncryptionMigrationKeysInTx(tx: Tx, row: TaskAccountEncryptionMigrationRow,
    envelopes: readonly ResourceRecipientKeyEnvelopeInputV1[]): Promise<boolean> {
    const current = await tx.taskKeyEnvelope.findMany({
        where: { taskId: row.id },
        select: { recipientAccountId: true, encryptedDataKey: true, recipientContentPublicKeyFingerprint: true },
    });
    const expected = new Map(envelopes.map(envelope => [envelope.recipientAccountId, envelope]));
    return expected.size === envelopes.length && current.length === expected.size && current.every(envelope => {
        const target = expected.get(envelope.recipientAccountId);
        return target?.encryptedDataKey === privacyKit.encodeBase64(envelope.encryptedDataKey)
            && target.recipientContentPublicKeyFingerprint === envelope.recipientContentPublicKeyFingerprint;
    });
}
