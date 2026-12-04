import { createHash } from 'node:crypto';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { defineAccountCollection } from '@happier-dev/plugin-sdk/collections';
import { ConnectedAccountActionFormSelectionV1Schema, QualifiedConnectedAccountRefSchema } from '@happier-dev/plugin-sdk/connected-accounts';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { defineProtocolArray, defineProtocolJsonValue, defineProtocolLiteral, defineProtocolNumber, defineProtocolObject, defineProtocolString, defineProtocolUnion } from '@happier-dev/plugin-sdk/protocol';
import { requireAccountStorage } from '@happier-dev/plugin-sdk/storage';
import type { Post } from './providers/contract.js';
import type { PublishOutcome } from './providers.js';

export const text = defineProtocolString({ minLength: 1 });
export const timestamp = defineProtocolNumber({ integer: true, minimum: 0 });
export const closed = { policy: 'closed' } as const;
export const jsonValue = defineProtocolJsonValue();
export const sha256 = defineProtocolString({ pattern: '^[a-f0-9]{64}$' });
export const artifactRevision = defineProtocolObject({ bodyVersion: timestamp, headerVersion: timestamp.optional() }, closed);
/** A project on a Machine: where a scheduled post's Automation runs and where an app page reads attached files. */
export const scheduledProject = defineProtocolObject({ machineId: text, directory: text, workspaceRefId: text.optional() }, closed);
const mimeType = defineProtocolUnion([defineProtocolLiteral('image/png'), defineProtocolLiteral('image/jpeg'), defineProtocolLiteral('video/mp4')]);
const attachment = defineProtocolObject({
    path: text, altText: text.optional(), sha256: sha256.optional(), artifactId: text.optional(),
    artifactRevision: artifactRevision.optional(), size: timestamp.optional(), mimeType: mimeType.optional(), mediaDeliveryUrl: text.optional(),
}, closed);
const postText = defineProtocolString();
const article = defineProtocolObject({ title: text, canonicalUrl: text.optional(), tags: defineProtocolArray(text).optional() }, closed);
export const providerOperand = {
    account: ConnectedAccountActionFormSelectionV1Schema.optional(),
    contributedAccount: QualifiedConnectedAccountRefSchema.optional(),
};
export const campaignFields = { campaign: text.optional(), keywordListIds: defineProtocolArray(text).optional(), publicToken: text.optional() };
const partFields = {
    article: article.optional(),
    media: defineProtocolArray(attachment).optional(),
};
export const part = defineProtocolObject({ text: postText, ...partFields }, closed);
export const parts = defineProtocolArray(part, { minItems: 1 });
export const partOverride = defineProtocolObject({ text: postText.optional(), ...partFields }, closed);
export const selection = ConnectedAccountActionFormSelectionV1Schema;

export type StoredPart = ReturnType<typeof part.parse>;
export type StoredAttachment = NonNullable<StoredPart['media']>[number];
export const postRefs = defineProtocolArray(defineProtocolObject({ id: text, url: text, cid: text.optional() }, closed));
export const scheduledPublicationClaim = { status: 'outcome_unknown', code: 'publish_in_progress' } as const;

export function hashBytes(bytes: string | Uint8Array) {
    return createHash('sha256').update(bytes).digest('hex');
}

export function hashContent(draft: readonly StoredPart[]) {
    return hashBytes(JSON.stringify(draft.map(({ text, media, article }) => [
        text, (media ?? []).map(attachment => [attachment.sha256, attachment.altText ?? null,
            ...(attachment.mediaDeliveryUrl === undefined ? [] : [attachment.mediaDeliveryUrl]),
        ]),
        ...(article ? [[article.title, article.canonicalUrl ?? null, article.tags ?? []]] : []),
    ])));
}

export function recordedPosts(outcome: Record<string, unknown>): readonly Post[] {
    return outcome.posts === undefined ? [] : postRefs.parse(outcome.posts);
}

export const scheduledPosts = defineAccountCollection({
    id: 'scheduled-posts', schemaVersion: 1, rowIdField: 'id', identityFields: ['id'], serverReadable: ['id'], indexes: [],
    schema: defineProtocolObject({
        id: text, account: QualifiedConnectedAccountRefSchema, parts, scheduledAt: timestamp, ...campaignFields, contentHash: sha256.optional(),
        automationId: defineProtocolUnion([text, defineProtocolLiteral(null)]), outcome: jsonValue,
    }, closed),
});

export function collection(context: PluginInvocationContext) {
    return requireAccountStorage(context, {
        code: 'social_storage_unavailable', message: 'Social post history is unavailable.',
    }).collection(scheduledPosts);
}

export function historyError(error: unknown) {
    return { code: isPluginError(error) ? error.code : 'social_storage_unavailable' };
}

export async function recordPublication(
    outcome: PublishOutcome,
    publishedAt: number,
    save: (receipt: PublishOutcome & { publishedAt: number }) => Promise<unknown>,
) {
    try {
        await save({ ...outcome, publishedAt });
        return outcome;
    } catch (error) {
        return { ...outcome, historyError: historyError(error) };
    }
}
