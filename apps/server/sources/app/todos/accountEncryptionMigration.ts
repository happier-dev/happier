import type { VerifiedOtherResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { pqcWriterActivationEnabled } from '@happier-dev/protocol/crypto/pqcWriterActivation';
import { ENCRYPTED_DATA_KEY_OTHER_TAG } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import * as privacyKit from 'privacy-kit';
import type { AccountEncryptionMigrateTodosInventoryResponse } from '@happier-dev/protocol/account/encryptionMigrate';
import type { ResourceRecipientKeyEnvelopeInputV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import {
    projectResourceRecipientCensus,
    projectResourceRecipientCensusRow,
    projectResourceRecipientEnvelope,
    resolveResourceGrantAudienceFromFacts,
    validateResourceAccountEncryptionMigrationKeysInTx,
} from '@/app/teams/resourceGrantAccess';
import { classifyAccountJsonKvStoredContent } from '@/app/kv/accountJsonKvStoredContent';
import { TASK_DISCUSSION_ID_PREFIX, taskRowIdForDiscussion } from '@/app/discussions/taskDiscussionIdentity';
import { readCurrentAccountResourceRecipientsInTx } from '@/app/encryption/accountContentKeyAdmission';
import { deriveAccountRecipientEnvelopeReadinessFromRow } from '@/app/encryption/accountRecipientEnvelopeReadiness';
import { RECIPIENT_READINESS_SELECT, type RecipientReadinessRow } from '@/app/session/encryption/sessionDataKeyRecipientProjection';
import { backgroundDeliveryAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { readTaskRecipientCensusInTx } from './taskAccessService';
import { publishTaskChangedInTx } from './taskChanges';
import {
    resolveTaskGrantAdmissionsForRowsInTx,
    taskCredentialFactsSelect,
    taskGrantFacts,
    taskRowsWhere,
} from './taskGrantStorageAdapter';
import { projectTaskContent } from './taskResourceService';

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

/** Complete owner census includes the private index, legacy bytes and malformed rows. */
export async function readTaskAccountEncryptionMigrationRowsInTx(tx: Tx, accountId: string): Promise<readonly TaskAccountEncryptionMigrationRow[]> {
    const rows = await tx.userKVStore.findMany({ where: { accountId, key: { startsWith: 'todo.' }, value: { not: null } },
        orderBy: { key: 'asc' }, select: { id: true, key: true, value: true, version: true,
            _count: { select: { grants: true, keyEnvelopes: true } } } });
    const discussions = rows.some(row => row.key !== 'todo.index') ? await tx.discussion.findMany({
        where: { ownerAccountId: accountId, id: { startsWith: TASK_DISCUSSION_ID_PREFIX } }, select: { id: true },
    }) : [];
    const tasksWithDiscussion = new Set(discussions.map(row => taskRowIdForDiscussion(row.id)));
    return rows.flatMap(row => {
        if (row.value === null) return [];
        const classification = classifyAccountJsonKvStoredContent({ key: row.key, value: row.value });
        if (classification.domain !== 'todo') return [];
        const hasDiscussion = tasksWithDiscussion.has(row.id);
        return [{ id: row.id, key: row.key, value: row.value, version: row.version, hasDiscussion,
            managed: classification.representation === 'current_resource_encrypted'
                || row._count.grants + row._count.keyEnvelopes > 0 || hasDiscussion }];
    });
}

/** This authenticated transition inventory does not widen ordinary KV admission. */
export async function readTaskAccountEncryptionInventoryInTx(tx: Tx, accountId: string): Promise<AccountEncryptionMigrateTodosInventoryResponse> {
    const migrationRows = await readTaskAccountEncryptionMigrationRowsInTx(tx, accountId);
    const managedRows = migrationRows.filter(row => row.managed);
    const resourceByRowId = new Map<string, NonNullable<AccountEncryptionMigrateTodosInventoryResponse['items'][number]['resource']>>();

    if (managedRows.length > 0) {
        const managedIds = managedRows.map(row => row.id);
        const select = { ...taskCredentialFactsSelect(), key: true, value: true } as const;
        type ManagedGrantRow = Awaited<ReturnType<typeof tx.userKVStore.findMany<{ select: typeof select }>>>[number];
        const grantRows: ManagedGrantRow[] = [];
        for (const ids of portableQueryChunks({ values: managedIds, bindingsPerValue: 1, fixedBindings: 3 })) {
            grantRows.push(...await tx.userKVStore.findMany({
                where: { accountId, id: { in: [...ids] }, ...taskRowsWhere },
                select,
            }));
        }
        const grantRowById = new Map(grantRows.map(row => [row.id, row]));
        const admissions = await resolveTaskGrantAdmissionsForRowsInTx(tx, grantRows, {
            actorAccountId: accountId,
            authentication: backgroundDeliveryAuthentication(),
        });

        const prepared: Array<{
            rowId: string;
            access: Extract<NonNullable<ReturnType<typeof admissions.get>>, { ok: true }>['value'];
            classification: NonNullable<ReturnType<typeof projectTaskContent>>['classification'];
            audience: readonly string[];
        }> = [];
        const audienceIdSet = new Set<string>();

        for (const row of managedRows) {
            const grantRow = grantRowById.get(row.id);
            if (!grantRow) throw new Error('task_not_found');
            const admitted = admissions.get(row.id);
            if (!admitted) throw new Error('task_not_found');
            if (!admitted.ok) throw new Error(admitted.error);
            const access = admitted.value;
            const projection = projectTaskContent({ row: grantRow, access });
            if (!access.encryptionMode || !projection) throw new Error('task_content_unavailable');
            const audience = resolveResourceGrantAudienceFromFacts(taskGrantFacts(grantRow));
            prepared.push({ rowId: row.id, access, classification: projection.classification, audience });
            for (const recipientId of audience) audienceIdSet.add(recipientId);
        }

        const allAudienceIds = [...audienceIdSet];
        const [accounts, allEnvelopes] = await Promise.all([
            (async () => {
                const fetched: RecipientReadinessRow[] = [];
                const chunks = portableQueryChunks({ values: allAudienceIds, bindingsPerValue: 1, fixedBindings: 2 });
                for (const ids of chunks) {
                    fetched.push(...await tx.account.findMany({
                        where: { id: { in: [...ids] } },
                        select: RECIPIENT_READINESS_SELECT,
                        orderBy: { id: 'asc' },
                    }));
                }
                if (chunks.length > 1) {
                    fetched.sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
                }
                return fetched;
            })(),
            (async () => {
                const fetched: Array<{
                    taskId: string;
                    recipientAccountId: string;
                    encryptedDataKey: Uint8Array;
                    recipientContentPublicKeyFingerprint: string;
                }> = [];
                for (const ids of portableQueryChunks({ values: managedIds, bindingsPerValue: 1, fixedBindings: 1 })) {
                    fetched.push(...await tx.taskKeyEnvelope.findMany({
                        where: { taskId: { in: [...ids] } },
                        select: {
                            taskId: true,
                            recipientAccountId: true,
                            encryptedDataKey: true,
                            recipientContentPublicKeyFingerprint: true,
                        },
                    }));
                }
                return fetched;
            })(),
        ]);

        const currentEnvelopeAccounts = new Set(
            allEnvelopes
                .filter(envelope => envelope.encryptedDataKey[0] === ENCRYPTED_DATA_KEY_OTHER_TAG)
                .map(envelope => envelope.recipientAccountId),
        );
        const currentRecipientIds = accounts
            .filter(account => pqcWriterActivationEnabled || currentEnvelopeAccounts.has(account.id))
            .map(account => account.id);
        const currentRecipients = currentRecipientIds.length
            ? await readCurrentAccountResourceRecipientsInTx(tx, currentRecipientIds)
            : undefined;
        const projectedAccountsById = new Map(accounts.map(account => [account.id, {
            account,
            readiness: deriveAccountRecipientEnvelopeReadinessFromRow(account),
            currentRecipient: currentRecipients?.get(account.id),
        }]));
        const envelopesByTaskId = new Map<string, typeof allEnvelopes>();
        for (const envelope of allEnvelopes) {
            const list = envelopesByTaskId.get(envelope.taskId);
            if (list) list.push(envelope);
            else envelopesByTaskId.set(envelope.taskId, [envelope]);
        }

        for (const { rowId, access, classification, audience } of prepared) {
            const projectedAccounts = audience
                .map(recipientId => projectedAccountsById.get(recipientId))
                .filter((item): item is NonNullable<typeof item> => item !== undefined);
            const envelopes = envelopesByTaskId.get(rowId) ?? [];
            const ownerEnvelope = envelopes.find(envelope => envelope.recipientAccountId === access.ownerAccountId);
            const ownerKey = ownerEnvelope?.encryptedDataKey ?? new Uint8Array();
            const caller = projectedAccounts.find(item => item.account.id === accountId);
            const callerEnvelope = envelopes.find(envelope => envelope.recipientAccountId === accountId);
            const callerKey = caller && callerEnvelope
                ? projectResourceRecipientEnvelope(caller.account, callerEnvelope, caller.readiness, caller.currentRecipient)
                : null;
            if (access.encryptionMode === 'e2ee' && classification.domain !== 'generic'
                && classification.representation !== 'current_resource_encrypted' && access.level === 'owner') {
                resourceByRowId.set(rowId, {
                    ownerAccountId: access.ownerAccountId,
                    access: access.level,
                    encryptionMode: access.encryptionMode,
                    dataEncryptionKey: null,
                    callerDataEncryptionKey: null,
                    recipients: projectedAccounts.map(({ account, readiness, currentRecipient }) =>
                        projectResourceRecipientCensusRow({ access, ownerDataEncryptionKey: ownerKey, account, readiness, currentRecipient })),
                });
                continue;
            }
            if (access.encryptionMode === 'e2ee' && (!ownerEnvelope || !callerKey)) {
                throw new Error('task_content_unavailable');
            }
            const census = projectResourceRecipientCensus({
                access,
                ownerDataEncryptionKey: ownerKey,
                callerDataEncryptionKey: callerKey,
                accounts: projectedAccounts,
                envelopes,
            });
            if (!census.ok) throw new Error('task_content_unavailable');
            resourceByRowId.set(rowId, census.value);
        }
    }

    return {
        items: migrationRows.map(row => {
            const item = { key: row.key, value: privacyKit.encodeBase64(new Uint8Array(row.value)), version: row.version };
            if (!row.managed) return item;
            return { ...item, resource: resourceByRowId.get(row.id)! };
        }),
    };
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
