import { randomBytes } from 'node:crypto';
import { expect, it } from 'vitest';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { preparePluginAccountCollectionContractV1 } from '@happier-dev/protocol/plugins/data/collectionsV1';
import { decodePluginCollectionLogicalRowV1, encodePluginCollectionLogicalValueV1 } from '@happier-dev/protocol/plugins/data/collectionLogicalCodecV1';
import { isJsonObject, StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { createInMemoryAccountCollection } from '@happier-dev/plugin-sdk/collections';

import { SOCIAL_ACTIONS } from '../../../../../../packages/plugins/social/src/actionIds.js';
import * as social from '../../../../../../packages/plugins/social/src/manifest.js';
import { scheduledPosts } from '../../../../../../packages/plugins/social/src/postRecords.js';
import { harness, schedulePost } from '../../../../../../packages/plugins/social/src/scheduled.test-support.js';
import { buildAccountEncryptionPluginDataDirectives } from './buildAccountEncryptionPluginDataDirectives';

it.each(['plain', 'e2ee'] as const)('publishes the retained scheduled post from its existing Automation after switching to %s', async mode => {
    const fixture = harness();
    const { scheduledPostId, automationId } = await schedulePost(fixture);
    const saved = await fixture.store.get(scheduledPostId);
    const automation = fixture.automations.get(automationId);
    if (!saved || !automation) throw new Error('Scheduling did not persist the post and its Automation');

    const { normalized: contract } = preparePluginAccountCollectionContractV1({
        pluginId: social.manifest.id,
        contribution: social.manifest.contributes.accountCollections?.find(record => record.id === scheduledPosts.id),
    });
    const plain = { mode: 'plain', material: null,
        writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: 1 }) } as const;
    const encrypted = { mode: 'e2ee',
        material: { type: 'dataKey', machineKey: randomBytes(32), contentRoot: randomBytes(32) },
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }) } as const;
    const [source, target] = mode === 'plain' ? [encrypted, plain] : [plain, encrypted];
    const encoded = encodePluginCollectionLogicalValueV1({
        contract, value: saved.value, encryptionMode: source.mode, material: source.material,
        writePolicy: source.writePolicy, randomBytes,
        isValidLogicalValue: candidate => scheduledPosts.schema.safeParse(candidate).success,
    });
    if (encoded.status !== 'encoded') throw new Error('Could not encode the retained scheduled post');
    const { collections: [migrated] } = await buildAccountEncryptionPluginDataDirectives({
        accountId: 'owner', source, target, randomBytes, assertCurrent: () => {},
        pluginRecords: { settings: [], storage: [] },
        collections: [{
            pluginId: contract.pluginId, collectionId: contract.collectionId, rowId: encoded.rowId,
            revision: saved.revision, schemaVersion: contract.schemaVersion,
            contractDigest: contract.contractDigest,
            sourceEnvelope: encoded.content, projection: encoded.projection,
        }],
    });
    if (!migrated?.targetEnvelope) throw new Error('The Switch omitted the scheduled post');
    const decoded = decodePluginCollectionLogicalRowV1({
        contract, encryptionMode: target.mode, material: target.material,
        row: { rowId: migrated.targetRowId ?? migrated.rowId, content: migrated.targetEnvelope,
            projection: migrated.targetProjection ?? encoded.projection, revision: migrated.expectedRevision + 1 },
        parseStoredLogicalValue: candidate => {
            const parsed = scheduledPosts.schema.safeParse(candidate);
            return parsed.success ? parsed.data : null;
        },
    });
    if (decoded.status !== 'decoded') throw new Error('Could not reopen the migrated scheduled post');
    const reopened = createInMemoryAccountCollection({ definition: scheduledPosts, pluginId: social.manifest.id });
    const storedPost = StrictJsonValueSchema.parse(decoded.value);
    if (!isJsonObject(storedPost)) throw new Error('The reopened scheduled post was not an object');
    reopened.control.seed(storedPost);
    fixture.reopenCollection(reopened.collection);

    const host = await fixture.actionHost();
    try {
        await expect(host.invokeAction(SOCIAL_ACTIONS.scheduledPublish, StrictJsonValueSchema.parse(automation.inputs), fixture.context(2000, true)))
            .resolves.toMatchObject({ status: 'published' });
        expect((await reopened.collection.get(scheduledPostId))?.value.outcome).toMatchObject({ status: 'published' });
        expect(fixture.calls.filter(request => request.url.endsWith('/tweets'))).toHaveLength(1);
    } finally {
        await host.dispose();
    }
});
