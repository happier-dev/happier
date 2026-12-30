import { describe, expect, it } from 'vitest';
import { x25519 } from '@noble/curves/ed25519';
import { CHANNEL_DELIVERIES_COLLECTION_ID, CONVERSATION_CORE_PLUGIN_ID_V1 } from '@happier-dev/protocol/actions/channelManagementActionIdsV1';
import { sealEncryptedDataKeyEnvelopeV1, openEncryptedDataKeyEnvelopeV1, sealOwnResourceDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';

import {
    admitAccountWritePolicy,
    derivePluginCollectionIdentityTagV1,
    openAccountScopedBlobCiphertext,
} from '@happier-dev/protocol/crypto/accountScopedCipher';
import { openPluginAccountStoragePrivatePayloadV1 } from '@happier-dev/protocol/plugins/data/accountKvV1';
import { createPluginCollectionPrivatePayloadReaderV1, openPluginCollectionPrivatePayloadV1, sealPluginCollectionPrivatePayloadV1 } from '@happier-dev/protocol/plugins/data/collectionsV1';
import { PLUGIN_ACCOUNT_SETTINGS_ACCOUNT_SCOPED_BLOB_KIND_V1 } from '@happier-dev/protocol/plugins/settings/accountSettingsV1';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { ENCRYPTED_DATA_KEY_SELF_TAG, readEncryptedDataKeyEnvelopeV1Base64Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import type { AccountScopedStorageContext } from '@/sync/encryption/accountStorageContext';

import { buildAccountEncryptionPluginDataDirectives } from './buildAccountEncryptionPluginDataDirectives';

const material = { type: 'dataKey', machineKey: new Uint8Array(32).fill(0xf1), contentRoot: new Uint8Array(32).fill(0xc3) } as const;
const plain = {
    mode: 'plain', material: null,
    writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
} satisfies AccountScopedStorageContext;
const encrypted = {
    mode: 'e2ee', material,
    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
} satisfies AccountScopedStorageContext;

const identity = { pluginId: 'example.unknown-plugin', collectionId: 'notes', schemaVersion: 1, contractDigest: 'A'.repeat(43) };
const source = { ...identity, revision: 3 };
function sealOwnCollectionKey(dataKey: Uint8Array) {
    return encodeBase64(sealOwnResourceDataKeyEnvelopeV1({
        purpose: 'collection', contentRoot: material.contentRoot, dataKey, randomBytes: getRandomBytes,
    }), 'base64');
}
function tag(storage: typeof plain | typeof encrypted, field: string, value: string) {
    return derivePluginCollectionIdentityTagV1({ ...identity, field, components: [value],
        accountEncryptionMode: storage.mode, material: storage.material });
}

describe('Account encryption plugin records', () => {
    it('round-trips an absent plugin’s Settings, KV entries, Collection identities and tombstone in one directive', async () => {
        const settings = { v: 1, values: { enabled: false } } as const;
        const storage = { v: 1, values: { theme: { version: 4, value: 'blue' }, retired: { version: 9, deleted: true } } } as const;
        const pluginRecords = {
            settings: [{ pluginId: identity.pluginId, revision: 5, envelope: { t: 'plain' as const, v: settings } }],
            storage: [{ pluginId: identity.pluginId, revision: 7, envelope: { t: 'plain' as const, v: storage } }],
        };
        const linked = tag(plain, 'id', 'linked');
        const project = tag(plain, 'project', 'project-1');
        const canonical = 'A'.repeat(43);
        const unassigned = canonical.slice(0, -1) + 'D';
        const note = `a private note containing ${linked}`;
        const row = {
            ...source,
            rowId: tag(plain, 'id', 'live'),
            sourceEnvelope: { t: 'plain' as const, v: { relation: linked, note, origin: { [linked]: [linked, canonical, unassigned, { ref: project }] } } },
            projection: { project, label: 'a public label', stable: '1c1671b1-5cc1-4f55-b2f6-ff23ab63cb4a' },
        };
        const tombstone = { ...source, rowId: linked, sourceEnvelope: null, projection: {} };
        const sealed = await buildAccountEncryptionPluginDataDirectives({
            source: plain, target: encrypted, pluginRecords, collections: [row, tombstone],
            accountId: 'account', assertCurrent: () => {}, randomBytes: getRandomBytes,
        });
        expect(sealed.pluginRecords.settings).toMatchObject([{ pluginId: identity.pluginId, revision: 5, envelope: { t: 'encrypted' } }]);
        const sealedSettings = sealed.pluginRecords.settings[0]?.envelope;
        expect(sealedSettings?.t === 'encrypted' && openAccountScopedBlobCiphertext({
            kind: PLUGIN_ACCOUNT_SETTINGS_ACCOUNT_SCOPED_BLOB_KIND_V1, material, ciphertext: sealedSettings.c,
        })?.value).toEqual(settings);
        const sealedStorage = sealed.pluginRecords.storage[0]?.envelope;
        expect(sealedStorage?.t === 'encrypted' && openPluginAccountStoragePrivatePayloadV1({
            material, ciphertext: sealedStorage.c,
        })).toEqual(storage);
        const [sealedRow, sealedTombstone] = sealed.collections;
        const linkedAtTarget = tag(encrypted, 'id', 'linked');
        expect(sealedRow).toMatchObject({ expectedRevision: 3, targetRowId: tag(encrypted, 'id', 'live'),
            targetProjection: { ...row.projection, project: tag(encrypted, 'project', 'project-1') } });
        const sealedPayload = sealedRow?.targetEnvelope;
        expect(sealedPayload?.t === 'encrypted' && openPluginCollectionPrivatePayloadV1({ material, ciphertext: sealedPayload.c }))
            .toEqual({ relation: linkedAtTarget, note, origin: { [linked]: [linkedAtTarget, canonical, unassigned, { ref: tag(encrypted, 'project', 'project-1') }] } });
        expect(sealedTombstone).toMatchObject({ expectedRevision: 3, targetRowId: tag(encrypted, 'id', 'linked'), targetEnvelope: null });

        const opened = await buildAccountEncryptionPluginDataDirectives({
            source: encrypted, target: plain, pluginRecords: sealed.pluginRecords,
            collections: sealed.collections.map((item, index) => {
                const expected = [row, tombstone][index]!;
                return { ...expected, rowId: item.targetRowId ?? item.rowId,
                    sourceEnvelope: item.targetEnvelope, projection: item.targetProjection ?? expected.projection };
            }),
            accountId: 'account', assertCurrent: () => {}, randomBytes: getRandomBytes,
        });
        expect(opened.pluginRecords).toEqual(pluginRecords);
        expect(opened.collections).toMatchObject([
            { targetRowId: row.rowId, targetEnvelope: row.sourceEnvelope, targetProjection: row.projection },
            { targetRowId: tombstone.rowId, targetEnvelope: null },
        ]);
    });

    it('opens and relocates an older tagged row using the admitted recovery history', async () => {
        const payload = { note: 'saved before replacing the recovery key' };
        const ciphertext = sealPluginCollectionPrivatePayloadV1({
            payload, material, writePolicy: encrypted.writePolicy, randomBytes: getRandomBytes,
        });
        const rotated = {
            ...encrypted,
            material: { type: 'contentRoot', contentRoot: new Uint8Array(32).fill(0xc5) },
            readPredecessorHistory: async () => ({
                legacyContentKey: material.machineKey.slice(),
                predecessorContentRoots: [material.contentRoot.slice()],
            }),
        } satisfies AccountScopedStorageContext;
        const reader = createPluginCollectionPrivatePayloadReaderV1(rotated.readPredecessorHistory);
        try {
            await expect(reader.open({ material: rotated.material, ciphertext })).resolves.toEqual(payload);
        } finally {
            reader.dispose();
        }
        const { collections } = await buildAccountEncryptionPluginDataDirectives({
            source: rotated, target: plain, pluginRecords: { settings: [], storage: [] },
            collections: [{ ...source, rowId: tag(encrypted, 'id', 'before recovery'), projection: {},
                sourceEnvelope: { t: 'encrypted', c: ciphertext } }],
            accountId: 'account', assertCurrent: () => {}, randomBytes: getRandomBytes,
        });
        expect(collections).toMatchObject([{
            targetRowId: tag(plain, 'id', 'before recovery'),
            targetEnvelope: { t: 'plain', v: payload },
        }]);
    });

    it('keeps an Automation’s scheduled-post address across the switch alongside a tagged row', async () => {
        const collection = { ...identity, pluginId: 'happier.social', collectionId: 'scheduled-posts' };
        const stableId = 'c11a3ffb-fe65-48a5-aa4e-0ac8d054134f';
        const automation = { inputs: { scheduledPostId: stableId } };
        const taggedId = derivePluginCollectionIdentityTagV1({ ...collection, field: 'id', components: ['other-row'],
            accountEncryptionMode: 'plain', material: null });
        const scheduled = { ...source, ...collection, rowId: stableId,
            sourceEnvelope: { t: 'plain' as const, v: { parts: [{ text: 'Fire at 10' }] } }, projection: { id: stableId },
        };
        const other = { ...scheduled, rowId: taggedId, projection: { id: taggedId } };
        const { collections } = await buildAccountEncryptionPluginDataDirectives({
            source: plain, target: encrypted, pluginRecords: { settings: [], storage: [] },
            collections: [scheduled, other], accountId: 'account', assertCurrent: () => {}, randomBytes: getRandomBytes,
        });
        const stored = new Map(collections.map(row => [row.targetRowId ?? row.rowId, row.targetEnvelope]));
        const byOriginalAutomationInput = stored.get(automation.inputs.scheduledPostId);
        expect(byOriginalAutomationInput?.t === 'encrypted' && openPluginCollectionPrivatePayloadV1({
            material, ciphertext: byOriginalAutomationInput.c,
        })).toEqual(scheduled.sourceEnvelope.v);
        expect(collections[0]?.targetProjection).toBeUndefined();
        expect(collections[1]?.targetRowId).toBe(derivePluginCollectionIdentityTagV1({
            ...collection, field: 'id', components: ['other-row'], accountEncryptionMode: 'e2ee', material,
        }));
        expect(stored.has(taggedId)).toBe(false);

        const { collections: restored } = await buildAccountEncryptionPluginDataDirectives({
            source: encrypted, target: plain, pluginRecords: { settings: [], storage: [] },
            collections: collections.map((row, index) => {
                const original = index === 0 ? scheduled : other;
                return { ...original, revision: row.expectedRevision + 1, rowId: row.targetRowId ?? row.rowId,
                    sourceEnvelope: row.targetEnvelope, projection: row.targetProjection ?? original.projection };
            }),
            accountId: 'account', assertCurrent: () => {}, randomBytes: getRandomBytes,
        });
        const restoredById = new Map(restored.map(row => [row.targetRowId ?? row.rowId, row.targetEnvelope]));
        expect(restoredById.get(automation.inputs.scheduledPostId)).toEqual(scheduled.sourceEnvelope);
        expect(restored[0]?.targetProjection).toBeUndefined();
        expect(restored[1]).toMatchObject({ targetRowId: taggedId, targetEnvelope: other.sourceEnvelope,
            targetProjection: other.projection });
    });

    it('refuses a record whose envelope disagrees with the source Account mode', async () => {
        await expect(buildAccountEncryptionPluginDataDirectives({
            source: encrypted, target: plain, collections: [], accountId: 'account', assertCurrent: () => {}, randomBytes: getRandomBytes,
            pluginRecords: { settings: [{ pluginId: identity.pluginId, revision: 1, envelope: { t: 'plain', v: { v: 1, values: {} } } }], storage: [] },
        })).rejects.toThrow('does not match the Account encryption mode');
    });

    it('turns encryption off with both an ordinary own row and a hosted delivery', async () => {
        const rows = [
            { ...source, rowId: 'private-note', note: 'Owner-authored note', hosted: false },
            { ...source, pluginId: CONVERSATION_CORE_PLUGIN_ID_V1, collectionId: CHANNEL_DELIVERIES_COLLECTION_ID,
                rowId: 'hosted-delivery', note: 'Hosted digest', hosted: true },
        ].map(row => {
            const resourceDataKey = getRandomBytes(32);
            const wrapped = row.hosted ? encodeBase64(sealEncryptedDataKeyEnvelopeV1({
                suite: 'legacy', purpose: 'collection', dataKey: resourceDataKey, randomBytes: getRandomBytes,
                recipientPublicKey: x25519.getPublicKey(material.machineKey),
            }), 'base64') : sealOwnCollectionKey(resourceDataKey);
            const c = sealPluginCollectionPrivatePayloadV1({
                payload: { note: row.note }, resourceDataKey, randomBytes: getRandomBytes,
                sealedFor: { pluginId: row.pluginId, collectionId: row.collectionId, rowId: row.rowId, ownerAccountId: 'account' },
            });
            return { ...row, projection: {}, sourceEnvelope: { t: 'encrypted' as const, k: 'collection' as const, c },
                resource: { ownerAccountId: 'account', access: 'owner' as const, encryptionMode: 'e2ee' as const,
                    dataEncryptionKey: wrapped, callerDataEncryptionKey: wrapped, recipients: [] } };
        });
        const { collections } = await buildAccountEncryptionPluginDataDirectives({
            source: encrypted, target: plain, pluginRecords: { settings: [], storage: [] },
            collections: rows, accountId: 'account', assertCurrent: () => {}, randomBytes: getRandomBytes,
            openResourceKeys: async envelopes => envelopes.map(envelope => openEncryptedDataKeyEnvelopeV1({
                envelope: decodeBase64(envelope, 'base64'), purpose: 'collection', contentRoot: material.contentRoot,
                recipientSecretKeyOrSeed: material.machineKey,
            })),
        });
        expect(collections).toMatchObject(rows.map(({ rowId, note }) => ({
            rowId, targetEnvelope: { t: 'plain', v: { note } }, recipientKeyEnvelopes: [],
        })));
    });

    it('explicitly clears the shared row’s key envelopes when making its content plain', async () => {
        const rowId = 'c11a3ffb-fe65-48a5-aa4e-0ac8d054134f';
        const payload = { note: 'shared content' };
        const resourceDataKey = new Uint8Array(32).fill(0xc4);
        const wrappedOwnerKey = sealOwnCollectionKey(resourceDataKey);
        const ciphertext = sealPluginCollectionPrivatePayloadV1({
            payload, resourceDataKey, randomBytes: getRandomBytes,
            sealedFor: { ownerAccountId: 'account', pluginId: identity.pluginId, collectionId: identity.collectionId, rowId },
        });
        const { collections } = await buildAccountEncryptionPluginDataDirectives({
            source: encrypted, target: plain, pluginRecords: { settings: [], storage: [] },
            collections: [{ ...source, rowId, projection: {}, sourceEnvelope: { t: 'encrypted', k: 'collection', c: ciphertext },
                resource: { ownerAccountId: 'account', encryptionMode: 'e2ee', access: 'owner',
                    dataEncryptionKey: wrappedOwnerKey, callerDataEncryptionKey: wrappedOwnerKey, recipients: [] } }],
            accountId: 'account', assertCurrent: () => {}, randomBytes: getRandomBytes,
            openResourceKeys: async envelopes => envelopes.map(envelope => envelope === wrappedOwnerKey ? resourceDataKey.slice() : null),
        });
        expect(collections).toMatchObject([{ rowId, targetEnvelope: { t: 'plain', v: payload }, recipientKeyEnvelopes: [] }]);
        const targetRecipient = { recipientAccountId: 'account', bindingFingerprint: 'owner-binding', publicKey: new Uint8Array() };
        const restored = await buildAccountEncryptionPluginDataDirectives({
            source: plain, target: encrypted, pluginRecords: { settings: [], storage: [] },
            collections: [{ ...source, rowId, projection: {}, sourceEnvelope: { t: 'plain', v: payload },
                resource: { ownerAccountId: 'account', encryptionMode: 'plain', access: 'owner',
                    dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [] } }],
            accountId: 'account', assertCurrent: () => {}, randomBytes: getRandomBytes, targetAccountRecipient: targetRecipient,
        });
        expect(restored.collections[0]).toMatchObject({ targetEnvelope: { t: 'encrypted', k: 'collection' },
            recipientKeyEnvelopes: [{ recipientAccountId: 'account', recipientContentPublicKeyFingerprint: 'owner-binding' }] });
        expect(readEncryptedDataKeyEnvelopeV1Base64Tag(restored.collections[0]!.recipientKeyEnvelopes![0]!.encryptedDataKey))
            .toBe(ENCRYPTED_DATA_KEY_SELF_TAG);
    });
});
