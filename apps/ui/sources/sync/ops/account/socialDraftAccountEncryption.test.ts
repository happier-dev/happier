import { randomBytes } from 'node:crypto';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { preparePluginAccountCollectionContractV1 } from '@happier-dev/protocol/plugins/data/collectionsV1';
import { decodePluginCollectionLogicalRowV1, encodePluginCollectionLogicalValueV1 } from '@happier-dev/protocol/plugins/data/collectionLogicalCodecV1';
import { buildAccountEncryptionPluginDataDirectives } from './buildAccountEncryptionPluginDataDirectives';
import { describe, expect, it, onTestFinished } from 'vitest';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { createInMemoryAccountCollection } from '@happier-dev/plugin-sdk/collections';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { SOCIAL_ACTIONS } from '../../../../../../packages/plugins/social/src/actionIds.js';
import { socialDrafts } from '../../../../../../packages/plugins/social/src/drafts.js';
import * as social from '../../../../../../packages/plugins/social/src/manifest.js';

const alice = { accountId: 'alice', service: { pluginId: 'happier.social', localId: 'x' } };
const draft = {
    id: 'draft-1', text: 'Lumen 1.43 ships today.\nSecond line', accounts: [alice], campaign: 'lumen', keywordListIds: ['phrases'],
    media: [{ path: 'attachment.png', artifactId: 'card', artifactRevision: { bodyVersion: 4, headerVersion: 1 },
        sha256: 'b'.repeat(64), mimeType: 'image/png', size: 48_213, altText: 'Launch card',
        designReport: { issues: [], summary: { errors: 0, warnings: 0 } } }],
    overridesByNetwork: { x: [{ text: 'Shorter for X' }] },
};

async function account() {
    const { collection } = createInMemoryAccountCollection({ definition: socialDrafts, pluginId: social.manifest.id });
    // Two devices of one Account: each runs its own host over the same saved rows.
    const device = async () => {
        const host = await createPluginTestkit({ manifest: social.manifest, module: social.plugin,
            services: { storage: { account: { collection: () => collection } } } as never });
        onTestFinished(() => host.dispose());
        return (id: string, input: JsonValue = {}) => host.invokeAction(id, input, { surface: 'ui' });
    };
    return { collection, phone: await device(), desktop: await device() };
}

describe('Social draft continuity across an Account switch', () => {
    it.each(['plain', 'e2ee', 'replaced-key'] as const)('reopens the same saved draft address after switching to %s', async mode => {
        const before = await account();
        const savedDraft = { ...draft, id: 'A'.repeat(43) };
        await before.phone(SOCIAL_ACTIONS.draftsSave, { draft: savedDraft });
        await expect(before.desktop(SOCIAL_ACTIONS.draftsList, { draftId: savedDraft.id }))
            .resolves.toMatchObject({ items: [{ draft: savedDraft }] });
        const saved = await before.collection.get(savedDraft.id);
        if (!saved) throw new Error('The Social draft was not saved');
        const { normalized: contract } = preparePluginAccountCollectionContractV1({
            pluginId: social.manifest.id,
            contribution: social.manifest.contributes.accountCollections?.find(record => record.id === socialDrafts.id),
        });
        const plain = { mode: 'plain', material: null,
            writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: 1 }) } as const;
        const encrypted = { mode: 'e2ee',
            material: { type: 'dataKey', machineKey: randomBytes(32), contentRoot: randomBytes(32) },
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }) } as const;
        const [source, target] = mode === 'e2ee' ? [plain, encrypted] : [encrypted, plain];
        const currentSource = mode === 'replaced-key' ? {
            ...encrypted, material: { type: 'contentRoot' as const, contentRoot: randomBytes(32) },
            readPredecessorHistory: async () => ({
                legacyContentKey: encrypted.material.machineKey.slice(),
                predecessorContentRoots: [encrypted.material.contentRoot.slice()],
            }),
        } : source;
        const encoded = encodePluginCollectionLogicalValueV1({
            contract, value: saved.value, encryptionMode: source.mode, material: source.material,
            writePolicy: source.writePolicy, randomBytes,
            isValidLogicalValue: candidate => socialDrafts.schema.safeParse(candidate).success,
        });
        if (encoded.status !== 'encoded') throw new Error('Could not encode the Social draft');
        const { collections: [migrated] } = await buildAccountEncryptionPluginDataDirectives({
            accountId: 'owner', source: currentSource, target, randomBytes, assertCurrent: () => {},
            pluginRecords: { settings: [], storage: [] },
            collections: [{
                pluginId: contract.pluginId, collectionId: contract.collectionId, rowId: encoded.rowId,
                revision: saved.revision, schemaVersion: contract.schemaVersion,
                contractDigest: contract.contractDigest,
                sourceEnvelope: encoded.content, projection: encoded.projection,
            }],
        });
        if (!migrated?.targetEnvelope) throw new Error('The switch omitted the draft');
        const decoded = decodePluginCollectionLogicalRowV1({
            contract, encryptionMode: target.mode, material: target.material,
            row: { rowId: migrated.targetRowId ?? migrated.rowId, content: migrated.targetEnvelope,
                projection: migrated.targetProjection ?? encoded.projection, revision: migrated.expectedRevision + 1 },
            parseStoredLogicalValue: candidate => {
                const parsed = socialDrafts.schema.safeParse(candidate);
                return parsed.success ? parsed.data : null;
            },
        });
        if (decoded.status !== 'decoded') throw new Error('Could not decode the migrated Social draft');
        const reopened = await account();
        await reopened.collection.put(decoded.value, { expectedRevision: 'absent' });
        await expect(reopened.desktop(SOCIAL_ACTIONS.draftsList, { draftId: savedDraft.id }))
            .resolves.toMatchObject({ items: [{ draft: savedDraft }] });
    });
});
