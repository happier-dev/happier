import { describe, expect, it, onTestFinished } from 'vitest';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { createInMemoryAccountCollection } from '@happier-dev/plugin-sdk/collections';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { pluginActionRequiresPresentUserIntent } from '../../../../apps/cli/src/plugins/testkit/pluginHostContracts.testkit.js';
import { SOCIAL_ACTIONS } from './actionIds.js';
import { collectionMigrations } from './collectionMigrationArtifact.js';
import { socialDrafts } from './drafts.js';
import * as social from './manifest.js';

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

describe('Social drafts', () => {
    it('returns everything a post was started with on the other device, the most recently changed first', async () => {
        const { phone, desktop } = await account();
        await phone(SOCIAL_ACTIONS.draftsSave, { draft });
        const tagged = { id: 'draft-2', text: '', accounts: [], campaign: 'only-a-tag' };
        await phone(SOCIAL_ACTIONS.draftsSave, { draft: tagged });
        const revision = expect.any(Number);
        await expect(desktop(SOCIAL_ACTIONS.draftsList)).resolves.toEqual({ items: [{ draft: tagged, revision }, { draft, revision }] });
        await expect(desktop(SOCIAL_ACTIONS.draftsList, { draftId: draft.id })).resolves.toEqual({ items: [{ draft, revision }] });
        await expect(desktop(SOCIAL_ACTIONS.draftsList, { draftId: 'gone' })).resolves.toEqual({ items: [] });
    });

    it('preserves a version 1 draft and its network copy when the next version opens it', () => {
        const migration = collectionMigrations().drafts?.[0];
        expect(migration).toBeDefined();
        expect(socialDrafts.schema.parse(migration!.migrate(draft))).toEqual(draft);
    });

    it('keeps both texts when two devices edited one draft, and goes on in the copy', async () => {
        const { collection, phone, desktop } = await account();
        const opened = await phone(SOCIAL_ACTIONS.draftsSave, { draft }) as { revision: number };
        await desktop(SOCIAL_ACTIONS.draftsSave, { draft: { ...draft, text: 'From the desktop' }, expectedRevision: opened.revision });
        const copy = await phone(SOCIAL_ACTIONS.draftsSave, { draft: { ...draft, text: 'From the phone' }, expectedRevision: opened.revision }) as { id: string; revision: number };
        expect(copy.id).not.toBe(draft.id);
        await phone(SOCIAL_ACTIONS.draftsSave, { draft: { ...draft, id: copy.id, text: 'More from the phone' }, expectedRevision: copy.revision });
        expect((await collection.get(draft.id))?.value).toEqual({ ...draft, text: 'From the desktop' });
        expect((await collection.get(copy.id))?.value).toEqual({ ...draft, id: copy.id, text: 'More from the phone' });
        // Sending the older text leaves the newer one where it is.
        await phone(SOCIAL_ACTIONS.draftsDelete, { draftId: draft.id, expectedRevision: opened.revision });
        await expect(collection.get(draft.id)).resolves.not.toBeNull();
    });

    it('removes the record on delete, is satisfied when it is already gone, and lets Undo or an open page save it again', async () => {
        const { collection, phone, desktop } = await account();
        const { revision } = await phone(SOCIAL_ACTIONS.draftsSave, { draft }) as { revision: number };
        await desktop(SOCIAL_ACTIONS.draftsDelete, { draftId: draft.id, expectedRevision: revision });
        await phone(SOCIAL_ACTIONS.draftsDelete, { draftId: draft.id, expectedRevision: revision });
        await expect(collection.get(draft.id)).resolves.toBeNull();
        await expect(phone(SOCIAL_ACTIONS.draftsSave, { draft, expectedRevision: revision })).resolves.toMatchObject({ id: draft.id });
        await expect(desktop(SOCIAL_ACTIONS.draftsList)).resolves.toMatchObject({ items: [{ draft }] });
    });

    it('lets the Home read no more than the random id, lets an Agent write a draft, and asks before one deletes it', () => {
        const declared = social.manifest.contributes.accountCollections?.find(({ id }) => id === 'drafts');
        expect(declared).toMatchObject({ serverReadable: ['id'], rowIdField: 'id' });
        const asks = (id: string, input: Parameters<typeof pluginActionRequiresPresentUserIntent>[2]) => pluginActionRequiresPresentUserIntent(
            social.manifest.contributes.actions.find(item => item.id === id)!, 'agent', input, 'account_automation');
        expect(asks(SOCIAL_ACTIONS.draftsSave, { draft: { id: 'draft', text: 'For review' } })).toBe(false);
        // The question comes once, with the post that shows the picture.
        expect(asks(SOCIAL_ACTIONS.mediaPrepare, { path: 'card.png', project: { machineId: 'machine', directory: '/work' } })).toBe(false);
        expect(asks(SOCIAL_ACTIONS.draftsDelete, { id: 'draft' })).toBe(true);
    });
});
