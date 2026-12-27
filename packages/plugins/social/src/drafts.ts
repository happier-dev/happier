import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { defineAccountCollection, PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1 } from '@happier-dev/plugin-sdk/collections';
import { QualifiedConnectedAccountRefSchema } from '@happier-dev/plugin-sdk/connected-accounts';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { defineProtocolArray, defineProtocolLiteral, defineProtocolNumber, defineProtocolObject, defineProtocolString, DesignLintResultV1Schema } from '@happier-dev/plugin-sdk/protocol';
import { requireAccountStorage } from '@happier-dev/plugin-sdk/storage';
import { SOCIAL_COLLECTION_MIGRATIONS, SOCIAL_POSTS_MIGRATIONS_ARTIFACT_ID } from './collectionMigrations.js';
import { draftPartOverrides } from './postDraft.js';
import { attachmentFields, closed, text } from './postRecords.js';

/** A post someone started and has not sent: what the Composer holds, without a time. `id` is random and says nothing. */
export const socialDraft = defineProtocolObject({
    id: text, text: defineProtocolString(), accounts: defineProtocolArray(QualifiedConnectedAccountRefSchema),
    campaign: text.optional(), keywordListIds: defineProtocolArray(text).optional(),
    media: defineProtocolArray(defineProtocolObject({ ...attachmentFields, designReport: DesignLintResultV1Schema.optional() }, closed)).optional(),
    overridesByNetwork: draftPartOverrides, overridesByAccount: draftPartOverrides,
    /** Written by the weekly proposals; the person's first edit saves the draft without it. */
    proposed: defineProtocolLiteral(true).optional(),
}, closed);
export type SocialDraft = ReturnType<typeof socialDraft.parse>;

export const socialDrafts = defineAccountCollection({
    id: 'drafts', schemaVersion: 2, readableSchemaVersions: [1, 2],
    rowIdField: 'id', identityFields: ['id'], serverReadable: ['id'], indexes: [],
    migrations: SOCIAL_COLLECTION_MIGRATIONS.drafts,
    migrationArtifact: { artifactId: SOCIAL_POSTS_MIGRATIONS_ARTIFACT_ID, exportName: 'collectionMigrations' },
    schema: socialDraft,
});

function drafts(context: PluginInvocationContext) {
    return requireAccountStorage(context, {
        code: 'social_storage_unavailable', message: 'Social drafts are unavailable.',
    }).collection(socialDrafts);
}

/** A draft with the revision it was read at; saving or deleting names it, so newer text from another device is noticed. */
export type SavedSocialDraft = Readonly<{ draft: SocialDraft; revision: number }>;
const expectedRevision = defineProtocolNumber({ integer: true, minimum: 0 }).optional();

export const listDraftsInput = defineProtocolObject({ draftId: text.optional() }, closed);
export async function listDrafts({ draftId }: ReturnType<typeof listDraftsInput.parse>, context: PluginInvocationContext) {
    const { signal } = context;
    if (draftId !== undefined) {
        const row = await drafts(context).get(draftId, { signal });
        return { items: row ? [{ draft: row.value, revision: row.revision }] : [] };
    }
    const items: SavedSocialDraft[] = [];
    let cursor: string | undefined;
    do {
        const page = await drafts(context).query({ index: PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1, order: 'desc', cursor }, { signal });
        items.push(...page.rows.map(({ value, revision }) => ({ draft: value, revision })));
        cursor = page.nextCursor;
    } while (cursor);
    return { items };
}

export const saveDraftInput = defineProtocolObject({ draft: socialDraft, expectedRevision }, closed);
/** Text saved since `expectedRevision` stays as it is: this one is then saved beside it as a draft of its own. */
export async function saveDraft({ draft, expectedRevision }: ReturnType<typeof saveDraftInput.parse>, context: PluginInvocationContext) {
    const { signal } = context;
    const saved = async (value: SocialDraft, revision: number | 'absent') => {
        const row = await drafts(context).put(value, { expectedRevision: revision, signal });
        return { id: value.id, revision: row.revision };
    };
    try {
        return await saved(draft, expectedRevision ?? 'absent');
    } catch (error) {
        if (!isPluginError(error) || error.code !== 'plugin_collection_conflict') throw error;
        const newer = await drafts(context).get(draft.id, { signal });
        return saved(newer ? { ...draft, id: globalThis.crypto.randomUUID() } : draft, 'absent');
    }
}

export const deleteDraftInput = defineProtocolObject({ draftId: text, expectedRevision }, closed);
/** Text saved since `expectedRevision` is not what was sent or removed, so it stays. */
export async function deleteDraft({ draftId, expectedRevision }: ReturnType<typeof deleteDraftInput.parse>, context: PluginInvocationContext) {
    const { signal } = context;
    const current = await drafts(context).get(draftId, { signal });
    if (current && (expectedRevision ?? current.revision) === current.revision) {
        const removed = await drafts(context).delete(draftId, { expectedRevision: current.revision, signal });
        // Drop the deletion mark too: nothing refers to a draft, and Undo or another open device can save the same id again.
        await drafts(context).forget(draftId, { expectedRevision: removed.revision, signal });
    }
    return { id: draftId };
}
