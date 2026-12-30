import type {
    AccountEncryptionMigrateCollectionRowInventoryItem,
    AccountEncryptionMigrateCollectionRowReplacement,
    AccountEncryptionMigratePluginRecords,
} from '@happier-dev/protocol/account/encryptionMigrate';
import {
    AccountScopedContentRootRequiredError,
    convertPluginCollectionIdentityTagV1,
    createAccountScopedBlobHistoryReader,
    isPluginCollectionIdentityTagV1,
    sealAccountScopedBlobCiphertext,
    useAccountScopedPredecessorHistory,
} from '@happier-dev/protocol/crypto/accountScopedCipher';
import { ENCRYPTED_DATA_KEY_V1_BYTES, sealOwnResourceDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import type { PluginJsonValueV2 } from '@happier-dev/protocol/plugins/contributions/publicTypes';
import {
    assertPluginAccountStorageEnvelopeForModeV1,
    openPluginAccountStoragePrivatePayloadWithHistoryV1,
    sealPluginAccountStoragePrivatePayloadV1,
} from '@happier-dev/protocol/plugins/data/accountKvV1';
import {
    assertPluginCollectionContentEnvelopeForModeV1,
    createPluginCollectionPrivatePayloadReaderV1,
    openPluginCollectionResourcePayloadForRowV1,
    sealPluginCollectionPrivatePayloadV1,
    type PluginCollectionPrivatePayloadV1,
} from '@happier-dev/protocol/plugins/data/collectionsV1';
import {
    assertPluginAccountSettingsContentForModeV1,
    PLUGIN_ACCOUNT_SETTINGS_ACCOUNT_SCOPED_BLOB_KIND_V1,
    PluginAccountSettingsValuesV1StoredSchema,
} from '@happier-dev/protocol/plugins/settings/accountSettingsV1';
import { HOME_READABLE_ITEM_RECIPIENTS_V1 } from '@happier-dev/protocol/teams/itemShareRecordV1';
import { admitsPluginCollectionRowResourceKeyV1 } from '@happier-dev/protocol/plugins/data/collectionSharingClientV1';
import { encodeBase64 } from '@/encryption/base64';
import { isResourceDataKeyAuthoredByAccount } from '@/sync/encryption/resourceDataKey';
import { createResourceRecipientVerificationPassV1, AccountRecipientKeyUnavailableError, prepareOwnResourceRecipientEnvelopeV1, sealResourceRecipientKeyEnvelopesV1,
    type VerifiedOtherResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import type { ResourceRecipientCensusRowV1 } from '@happier-dev/protocol/teams';
import type { AccountScopedStorageContext } from '@/sync/encryption/accountStorageContext';

type PluginDataMigrationInput = Readonly<{
    source: AccountScopedStorageContext;
    target: AccountScopedStorageContext;
    pluginRecords: AccountEncryptionMigratePluginRecords;
    collections: readonly AccountEncryptionMigrateCollectionRowInventoryItem[];
    accountId: string;
    assertCurrent: () => void;
    randomBytes: (length: number) => Uint8Array;
    openResourceKeys?: (envelopes: readonly string[]) => Promise<Array<Uint8Array | null>>;
    targetAccountRecipient?: VerifiedOtherResourceRecipientV1;
    targetRecipientHomeId?: string;
    reportSharedRecipients?: (recipients: readonly ResourceRecipientCensusRowV1[]) => void;
}>;

async function buildPluginRecordReplacements({ source, target, pluginRecords, assertCurrent, randomBytes }: PluginDataMigrationInput) {
    const settings: AccountEncryptionMigratePluginRecords['settings'] = [];
    const storage: AccountEncryptionMigratePluginRecords['storage'] = [];
    const reader = createAccountScopedBlobHistoryReader(source.readPredecessorHistory);
    try {
        for (const record of pluginRecords.settings) {
            assertCurrent();
            const envelope = assertPluginAccountSettingsContentForModeV1(record.envelope, source.mode);
            const payload = envelope.t === 'plain' ? envelope.v : PluginAccountSettingsValuesV1StoredSchema.parse(
                (await reader.open({
                    kind: PLUGIN_ACCOUNT_SETTINGS_ACCOUNT_SCOPED_BLOB_KIND_V1,
                    material: source.material!, ciphertext: envelope.c,
                }))?.value,
            );
            settings.push({ ...record, envelope: target.mode === 'plain' ? { t: 'plain', v: payload } : {
                t: 'encrypted',
                c: sealAccountScopedBlobCiphertext({ kind: PLUGIN_ACCOUNT_SETTINGS_ACCOUNT_SCOPED_BLOB_KIND_V1,
                    material: target.material, writePolicy: target.writePolicy, payload, randomBytes }),
            } });
        }
        for (const record of pluginRecords.storage) {
            assertCurrent();
            const envelope = assertPluginAccountStorageEnvelopeForModeV1(record.envelope, source.mode);
            const payload = envelope.t === 'plain' ? envelope.v : await openPluginAccountStoragePrivatePayloadWithHistoryV1({
                material: source.material!, ciphertext: envelope.c, readPredecessorHistory: source.readPredecessorHistory,
            });
            if (!payload) throw new Error('Plugin Account KV could not be opened for migration');
            storage.push({ ...record, envelope: target.mode === 'plain' ? { t: 'plain', v: payload } : {
                t: 'encrypted',
                c: sealPluginAccountStoragePrivatePayloadV1({ material: target.material, writePolicy: target.writePolicy,
                    payload, randomBytes }),
            } });
        }
        return { settings, storage };
    } finally {
        reader.dispose();
    }
}

async function convertRecordValues<Value>(
    values: Record<string, Value>,
    convert: (value: Value) => Promise<Value>,
): Promise<Record<string, Value>> {
    let converted: Record<string, Value> | undefined;
    for (const [field, value] of Object.entries(values)) {
        const next = await convert(value);
        if (next !== value) (converted ??= { ...values })[field] = next;
    }
    return converted ?? values;
}

async function convertCollectionPrivatePayload(
    payload: PluginCollectionPrivatePayloadV1,
    convertTag: (tag: string) => Promise<string>,
): Promise<PluginCollectionPrivatePayloadV1> {
    const target = { ...payload };
    const pending: Array<PluginCollectionPrivatePayloadV1 | PluginJsonValueV2[]> = [target];
    while (pending.length > 0) {
        const container = pending.pop()!;
        for (const [key, value] of Object.entries(container)) {
            let replacement: PluginJsonValueV2;
            if (typeof value === 'string') {
                replacement = await convertTag(value);
                if (replacement === value) continue;
            } else if (value !== null && typeof value === 'object') {
                replacement = Array.isArray(value) ? [...value] : { ...value };
                pending.push(replacement);
            } else {
                continue;
            }
            if (Array.isArray(container)) container[Number(key)] = replacement;
            else container[key] = replacement;
        }
    }
    return target;
}

async function buildCollectionReplacements(input: PluginDataMigrationInput): Promise<AccountEncryptionMigrateCollectionRowReplacement[]> {
    const { source, target, accountId, assertCurrent, randomBytes } = input;
    const sourceEnvelopes = new Map<AccountEncryptionMigrateCollectionRowInventoryItem, string>();
    const ownedTags = new Set<string>();
    for (const row of input.collections) {
        if (row.resource && (row.resource.ownerAccountId !== accountId
            || row.resource.access !== 'owner' || row.resource.encryptionMode !== source.mode)) {
            throw new Error('Plugin Collection migration source authority changed');
        }
        if (isPluginCollectionIdentityTagV1(row.rowId, source.mode)) ownedTags.add(row.rowId);
        for (const value of Object.values(row.projection)) {
            if (typeof value === 'string' && isPluginCollectionIdentityTagV1(value, source.mode)) ownedTags.add(value);
        }
        if (row.sourceEnvelope?.t === 'encrypted' && row.sourceEnvelope.k === 'collection') {
            const wrapped = row.resource?.callerDataEncryptionKey;
            if (!wrapped || !admitsPluginCollectionRowResourceKeyV1(row, true, isResourceDataKeyAuthoredByAccount(wrapped) ? 'account' : undefined)) {
                throw new AccountRecipientKeyUnavailableError('encryption_inconsistent');
            }
            sourceEnvelopes.set(row, wrapped);
        }
    }
    const sourceKeys = sourceEnvelopes.size > 0
        ? await input.openResourceKeys?.([...sourceEnvelopes.values()]) ?? []
        : [];
    const keysByRow = new Map([...sourceEnvelopes.keys()].map((row, index) => [row, sourceKeys[index]]));
    const encryptedStorage = source.mode === 'e2ee' ? source : target;
    const history = useAccountScopedPredecessorHistory(encryptedStorage.readPredecessorHistory);
    const reader = createPluginCollectionPrivatePayloadReaderV1(source.readPredecessorHistory ? history : undefined);
    const convert = async (tag: string) => {
        if (!isPluginCollectionIdentityTagV1(tag, source.mode)) return tag;
        const { material } = encryptedStorage;
        if (!material) throw new AccountScopedContentRootRequiredError();
        const predecessorHistory = material.type === 'contentRoot' ? await history.read() : undefined;
        assertCurrent();
        return convertPluginCollectionIdentityTagV1({ tag, targetAccountEncryptionMode: target.mode, material, predecessorHistory });
    };
    const verifyRecipient = createResourceRecipientVerificationPassV1();
    const replacements: AccountEncryptionMigrateCollectionRowReplacement[] = [];
    try {
        for (const row of input.collections) {
            assertCurrent();
            const { pluginId, collectionId, rowId, revision, schemaVersion, contractDigest } = row;
            const targetRowId = await convert(rowId);
            const targetProjection = await convertRecordValues(row.projection, async value =>
                typeof value === 'string' ? convert(value) : value,
            );
            const replacement = { pluginId, collectionId, rowId, expectedRevision: revision, schemaVersion, contractDigest,
                ...(targetRowId !== rowId ? { targetRowId } : {}),
                ...(targetProjection !== row.projection ? { targetProjection } : {}),
            };
            if (row.sourceEnvelope === null) {
                replacements.push({ ...replacement, targetEnvelope: null });
                continue;
            }

            const envelope = assertPluginCollectionContentEnvelopeForModeV1(row.sourceEnvelope, source.mode);
            const address = { ownerAccountId: accountId, pluginId, collectionId, rowId };
            let payload: PluginCollectionPrivatePayloadV1 | null;
            if (envelope.t === 'plain') {
                payload = envelope.v;
            } else if (envelope.k === 'collection') {
                const resourceDataKey = keysByRow.get(row);
                const opened = resourceDataKey?.length === ENCRYPTED_DATA_KEY_V1_BYTES
                    ? openPluginCollectionResourcePayloadForRowV1({
                        resourceDataKey, ciphertext: envelope.c, expected: address,
                    })
                    : null;
                if (opened === 'content-identity-mismatch') throw new Error('Plugin Collection ciphertext names another row');
                payload = opened?.payload ?? null;
            } else {
                payload = await reader.open({ material: source.material!, ciphertext: envelope.c });
            }
            if (!payload) throw new Error('Plugin Collection row could not be opened for migration');
            // An inbound share can carry a valid tag from an Account that is staying in its current mode.
            const targetPayload = await convertCollectionPrivatePayload(payload, async tag =>
                ownedTags.has(tag) ? convert(tag) : tag,
            );
            if (target.mode === 'plain') {
                replacements.push({ ...replacement, ...(row.resource ? { recipientKeyEnvelopes: [] } : {}),
                    targetEnvelope: { t: 'plain', v: targetPayload } });
            } else if (!row.resource) {
                replacements.push({ ...replacement, targetEnvelope: { t: 'encrypted', c: sealPluginCollectionPrivatePayloadV1({
                    payload: targetPayload, material: target.material, writePolicy: target.writePolicy, randomBytes,
                }) } });
            } else {
                const recipient = input.targetAccountRecipient;
                const { contentRoot } = target.material;
                if (recipient?.recipientAccountId !== accountId || !contentRoot) throw new AccountRecipientKeyUnavailableError('update_required');
                const recipients = row.resource.recipients.filter(item => item.recipientAccountId !== accountId);
                const resourceDataKey = randomBytes(ENCRYPTED_DATA_KEY_V1_BYTES);
                try {
                    const addressAtTarget = { ...address, rowId: targetRowId };
                    const owner = await prepareOwnResourceRecipientEnvelopeV1(recipient, resourceDataKey,
                        dataKey => encodeBase64(sealOwnResourceDataKeyEnvelopeV1({
                            purpose: 'collection', dataKey, contentRoot, randomBytes,
                        }), 'base64'));
                    const shared = await sealResourceRecipientKeyEnvelopesV1({
                        actor: { accountId }, admits: HOME_READABLE_ITEM_RECIPIENTS_V1, recipients,
                        purpose: 'collection', dataKey: resourceDataKey, randomBytes,
                        verifyRecipient, replaceExisting: true, homeId: input.targetRecipientHomeId,
                    });
                    input.reportSharedRecipients?.(recipients);
                    replacements.push({ ...replacement, recipientKeyEnvelopes: [owner, ...shared],
                        targetEnvelope: { t: 'encrypted', k: 'collection', c: sealPluginCollectionPrivatePayloadV1({
                            payload: targetPayload, resourceDataKey, sealedFor: addressAtTarget, randomBytes,
                        }) },
                    });
                } finally {
                    resourceDataKey.fill(0);
                }
            }
        }
        return replacements;
    } finally {
        reader.dispose();
        history.dispose();
        for (const key of sourceKeys) key?.fill(0);
    }
}

/** Build the plugin-data portion of the ordinary Account switch from the Home’s inventory. */
export async function buildAccountEncryptionPluginDataDirectives(input: PluginDataMigrationInput): Promise<Readonly<{
    pluginRecords: AccountEncryptionMigratePluginRecords;
    collections: AccountEncryptionMigrateCollectionRowReplacement[];
}>> {
    const pluginRecords = await buildPluginRecordReplacements(input);
    const collections = await buildCollectionReplacements(input);
    input.assertCurrent();
    return { pluginRecords, collections };
}
