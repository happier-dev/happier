import { randomBytes } from 'node:crypto';
import { expect, it } from 'vitest';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { openPluginCollectionPrivatePayloadV1, preparePluginAccountCollectionContractV1, sealPluginCollectionPrivatePayloadV1 } from '@happier-dev/protocol/plugins/data/collectionsV1';
import { buildAccountEncryptionPluginDataDirectives } from './buildAccountEncryptionPluginDataDirectives';
import { CHANNEL_STATE_COLLECTION, CHANNEL_STATE_FIELD, CHANNEL_STATE_RECORD_KIND } from '../../../../../../packages/plugins/channels/src/collections.js';
import { deriveConversationCheckpointRowId } from '../../../../../../packages/plugins/channels/src/ingress.js';
import { PLUGIN_MANIFEST } from '../../../../../../packages/plugins/channels/src/manifest.js';

it.each(['plain', 'e2ee', 'replaced-key'] as const)('keeps the saved poll cursor at its connection-derived address (%s)', async to => {
    const { normalized: contract } = preparePluginAccountCollectionContractV1({
        pluginId: PLUGIN_MANIFEST.id,
        contribution: PLUGIN_MANIFEST.contributes?.accountCollections?.find(value => value.id === CHANNEL_STATE_COLLECTION.id),
    });
    const connection = { routingIdentityKey: randomBytes(32).toString('base64url'), connectionId: 'connection' };
    const rowId = await deriveConversationCheckpointRowId(connection);
    const projection = {
        [CHANNEL_STATE_FIELD.id]: rowId,
        [CHANNEL_STATE_FIELD.recordKind]: CHANNEL_STATE_RECORD_KIND.checkpoint,
        [CHANNEL_STATE_FIELD.version]: 1,
        [CHANNEL_STATE_FIELD.connectionId]: connection.connectionId,
        [CHANNEL_STATE_FIELD.createdAt]: 1_000,
        [CHANNEL_STATE_FIELD.updatedAt]: 1_000,
    };
    const plain = { mode: 'plain', material: null,
        writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: 1 }) } as const;
    const encrypted = { mode: 'e2ee', material: { type: 'dataKey', machineKey: randomBytes(32), contentRoot: randomBytes(32) },
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }) } as const;
    const [original, target] = to === 'e2ee' ? [plain, encrypted] : [encrypted, plain];
    const source = to === 'replaced-key' ? {
        ...encrypted, material: { type: 'contentRoot' as const, contentRoot: randomBytes(32) },
        readPredecessorHistory: async () => ({
            legacyContentKey: encrypted.material.machineKey.slice(),
            predecessorContentRoots: [encrypted.material.contentRoot.slice()],
        }),
    } : original;
    const payload = { payload: { authorityEpoch: 1, opaqueToken: { lastCommentId: '9001' }, nextPollNotBeforeMs: null } };
    const sourceEnvelope = original.mode === 'plain' ? { t: 'plain' as const, v: payload } : {
        t: 'encrypted' as const, c: sealPluginCollectionPrivatePayloadV1({
            payload, material: original.material, writePolicy: original.writePolicy, randomBytes,
        }),
    };
    const { collections: [moved] } = await buildAccountEncryptionPluginDataDirectives({
        accountId: 'owner', source, target, randomBytes, assertCurrent: () => {},
        pluginRecords: { settings: [], storage: [] },
        collections: [{ pluginId: contract.pluginId, collectionId: contract.collectionId,
            schemaVersion: contract.schemaVersion, contractDigest: contract.contractDigest,
            rowId, revision: 1, projection,
            sourceEnvelope,
        }],
    });
    if (!moved?.targetEnvelope) throw new Error('The switch omitted the checkpoint');
    expect(moved.targetRowId ?? moved.rowId).toBe(await deriveConversationCheckpointRowId(connection));
    const reopened = moved.targetEnvelope.t === 'plain' ? moved.targetEnvelope.v :
        openPluginCollectionPrivatePayloadV1({ material: encrypted.material, ciphertext: moved.targetEnvelope.c });
    expect(reopened).toEqual(payload);
});
