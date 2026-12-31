import { mapAsyncCryptoBatchWithYield } from '@/sync/encryption/cryptoBatchYield';
import type { AccountEncryptionMigrateTodosDirective, AccountEncryptionMigrateTodosInventoryResponse } from '@happier-dev/protocol/account/encryptionMigrate';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { ENCRYPTED_DATA_KEY_V1_BYTES } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { createResourceRecipientVerificationPassV1, AccountRecipientKeyUnavailableError, sealResourceRecipientKeyEnvelopesV1, sealAccountRecipientDataKey,
    type AdmittedAccountSealRecipient, type VerifiedOtherResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import type { ResourceRecipientCensusRowV1 } from '@happier-dev/protocol/teams';
import { emptyItemSharesV1, HOME_READABLE_ITEM_RECIPIENTS_V1, setItemShareAudiencesV1, type ItemSharesV1 } from '@happier-dev/protocol/teams/itemShareRecordV1';
import { buildTaskAddressKeyV1, TaskResourceContentV1Schema, type TaskResourceV1 } from '@happier-dev/protocol/actions/internalTaskActions';
import { TASK_EXACT_READ_CONTENT_WITHHELD_REASON_V1 } from '@happier-dev/protocol/todos/taskResourceV1';
import { retainStoredFields } from '@happier-dev/protocol/json/retainStoredFields';
import { openTaskResourceContentV1, sealTaskResourceContentV1, TaskResourceClientErrorV1 } from '@happier-dev/protocol/todos/todoActionOperationsV1';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { resolvePortableServerIdentityForRoutingId } from '@/sync/domains/server/resolvePortableServerIdentityForRoutingId';
import { openTodoStoredContent, encodeTodoStoredContent, isAccountStoredContentFailure, isTodoStoredContentUnavailableError,
    TODO_INDEX_KEY, TODO_PREFIX } from '@/sync/domains/todos/todoStoredContent';
import { assertAccountEncryptionMigrationScopeCurrent, type AccountEncryptionMigrationScope } from '@/sync/domains/settings/scope/accountSettingsScope';
import { createUiTaskResourceCrypto } from '@/sync/encryption/taskResourceCrypto';
import type { Encryption } from '@/sync/encryption/encryption';
import type { RawAccountStorageEncryption } from '@/sync/encryption/accountStorageContext';
import { AccountEncryptionMigrationItemReadError } from './accountEncryptionMigrationItemReadError';

export type TaskDiscussionMigrationDataKeys = Readonly<{ source: Uint8Array | null; target: Uint8Array | null }>;

/** The first record of a Plain Account's shared Tasks, as they are shared now. Undefined when it shares none. */
export function readTaskSharesOfInventory(ownerAccountId: string, rows: readonly AccountEncryptionMigrateTodosInventoryResponse['items'][number][]): ItemSharesV1 | undefined {
    const changes = rows.flatMap(({ key, audience }) => audience
        ? [{ id: buildTaskAddressKeyV1({ ownerAccountId, taskId: key.slice('todo.'.length) }), audience }] : []);
    return changes.length ? setItemShareAudiencesV1(emptyItemSharesV1('task'), changes) : undefined;
}

/** Names a Task whose own content stays closed. A failed key request, and the list's order, keep their own error. */
function asUnreadableTask(key: string, error: unknown): unknown {
    const settled = isTodoStoredContentUnavailableError(error)
        ? error.reason === 'schema_invalid' || error.reason === 'account_mode_mismatch'
            || (error.reason === 'content_unreadable' && isAccountStoredContentFailure(error.cause))
        : isAccountStoredContentFailure(error) || (error instanceof TaskResourceClientErrorV1
            && ['task_content_invalid', 'task_encryption_mode_mismatch', TASK_EXACT_READ_CONTENT_WITHHELD_REASON_V1].includes(error.code));
    return settled && key.startsWith(TODO_PREFIX) && key !== TODO_INDEX_KEY
        ? new AccountEncryptionMigrationItemReadError({ kind: 'task' }, error) : error;
}

/** The Account transition retains the Todo census and consumes the task owner's codec. */
export async function buildAccountEncryptionTodosDirective(input: Readonly<{
    fromMode: 'plain' | 'e2ee';
    toMode: 'plain' | 'e2ee';
    rows: readonly AccountEncryptionMigrateTodosInventoryResponse['items'][number][];
    sourceEncryption: Encryption | null;
    targetEncryption: Encryption | null;
    sourceRawEncryption: Pick<RawAccountStorageEncryption, 'decryptRaw'> | null;
    targetRawEncryption: RawAccountStorageEncryption | null;
    targetAccountRecipient?: VerifiedOtherResourceRecipientV1;
    scope: AccountEncryptionMigrationScope;
    reportSharedRecipients?: (recipients: readonly ResourceRecipientCensusRowV1[]) => void;
    withTaskDataKeys?: (key: string, keys: TaskDiscussionMigrationDataKeys) => void;
}>): Promise<AccountEncryptionMigrateTodosDirective> {
    if (input.rows.length === 0) return { action: 'assert_empty' };
    type Item = Extract<AccountEncryptionMigrateTodosDirective, { action: 'migrate' }>['items'][number];
    const requireCurrent = () => assertAccountEncryptionMigrationScopeCurrent(input.scope);
    const sourceCrypto = createUiTaskResourceCrypto(input.sourceEncryption, input.scope.scope);
    const sourceRawEncryption = input.sourceRawEncryption;
    const targetCrypto = createUiTaskResourceCrypto(input.targetEncryption, input.scope.scope);
    const verifyRecipient = createResourceRecipientVerificationPassV1();
    const items = await mapAsyncCryptoBatchWithYield(input.rows, async (row): Promise<Item> => {
        requireCurrent();
        if (!row.resource) {
            const { storedValue } = await openTodoStoredContent({ key: row.key, encoded: row.value,
                expectedMode: input.fromMode, encryption: input.sourceRawEncryption })
                .catch((error: unknown) => { throw asUnreadableTask(row.key, error); });
            return { key: row.key, expectedVersion: row.version,
                value: await encodeTodoStoredContent({ key: row.key, mode: input.toMode,
                    value: storedValue, encryption: input.targetRawEncryption, retainExtensions: true }) };
        }
        if (row.key === 'todo.index' || !row.key.startsWith('todo.')
            || row.resource.ownerAccountId !== input.scope.scope.accountId || row.resource.access !== 'owner'
            || row.resource.encryptionMode !== input.fromMode) throw new Error('Task migration source authority changed');
        const resource: TaskResourceV1 = { ownerAccountId: row.resource.ownerAccountId, taskId: row.key.slice('todo.'.length),
            version: row.version, access: 'owner', encryptionMode: input.fromMode,
            content: TaskResourceContentV1Schema.parse(JSON.parse(new TextDecoder().decode(decodeBase64(row.value, 'base64')))),
            encryptedDataKey: row.resource.callerDataEncryptionKey };
        const opened = await openTaskResourceContentV1(resource, { accountId: input.scope.scope.accountId, requireCurrent,
            crypto: sourceRawEncryption ? { ...sourceCrypto, openAccount: async ciphertext => ({
                value: await sourceRawEncryption.decryptRaw(ciphertext),
            }) } : sourceCrypto }).catch((error: unknown) => { throw asUnreadableTask(row.key, error); });
        let targetDataKey: Uint8Array | null = null;
        try {
            const recipientKeyEnvelopes: NonNullable<Item['recipientKeyEnvelopes']> = [];
            if (input.toMode === 'e2ee') {
                let recipient: AdmittedAccountSealRecipient;
                {
                    const target = input.targetAccountRecipient;
                    if (target?.recipientAccountId !== resource.ownerAccountId) {
                        throw new AccountRecipientKeyUnavailableError('update_required');
                    }
                    recipient = { kind: 'other', recipient: target };
                }
                const recipients = row.resource.recipients.filter(item => item.recipientAccountId !== resource.ownerAccountId);
                targetDataKey = getRandomBytes(ENCRYPTED_DATA_KEY_V1_BYTES);
                recipientKeyEnvelopes.push(await sealAccountRecipientDataKey({ recipient, purpose: 'task',
                    dataKey: targetDataKey, randomBytes: getRandomBytes }));
                recipientKeyEnvelopes.push(...await sealResourceRecipientKeyEnvelopesV1({ verifyRecipient, purpose: 'task', dataKey: targetDataKey,
                    recipients, randomBytes: getRandomBytes, replaceExisting: true, admits: HOME_READABLE_ITEM_RECIPIENTS_V1,
                    actor: { accountId: input.scope.scope.accountId },
                    homeId: resolvePortableServerIdentityForRoutingId(input.scope.scope.serverId) ?? undefined }));
                input.reportSharedRecipients?.(recipients);
            }
            const content = await sealTaskResourceContentV1({ resource: { ...resource, encryptionMode: input.toMode,
                encryptedDataKey: recipientKeyEnvelopes[0]?.encryptedDataKey ?? null }, dataKey: targetDataKey },
                retainStoredFields(opened.storedTodo, opened.todo, opened.todo), targetCrypto);
            requireCurrent();
            const item = { key: row.key, expectedVersion: row.version,
                value: encodeBase64(new TextEncoder().encode(JSON.stringify(content)), 'base64'), recipientKeyEnvelopes };
            input.withTaskDataKeys?.(row.key, { source: opened.dataKey, target: targetDataKey });
            return item;
        } finally {
            opened.dataKey?.fill(0);
            targetDataKey?.fill(0);
        }
    }, { isCurrent: () => input.scope.isCurrent(), sequential: true });
    requireCurrent();
    return { action: 'migrate', items };
}
