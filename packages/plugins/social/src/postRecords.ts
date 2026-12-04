import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { defineAccountCollection } from '@happier-dev/plugin-sdk/collections';
import { ConnectedAccountActionFormSelectionV1Schema, QualifiedConnectedAccountRefSchema } from '@happier-dev/plugin-sdk/connected-accounts';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { defineProtocolArray, defineProtocolJsonValue, defineProtocolLiteral, defineProtocolNumber, defineProtocolObject, defineProtocolString, defineProtocolUnion } from '@happier-dev/plugin-sdk/protocol';
import { requireAccountStorage } from '@happier-dev/plugin-sdk/storage';
import type { PublishOutcome } from './providers.js';

export const text = defineProtocolString({ minLength: 1 });
export const timestamp = defineProtocolNumber({ integer: true, minimum: 0 });
export const closed = { policy: 'closed' } as const;
export const jsonValue = defineProtocolJsonValue();
export const part = defineProtocolObject({
    text: defineProtocolString(),
    media: defineProtocolArray(defineProtocolObject({ path: text, altText: text.optional() }, closed)).optional(),
}, closed);
export const parts = defineProtocolArray(part, { minItems: 1 });
export const selection = ConnectedAccountActionFormSelectionV1Schema;

export const scheduledPosts = defineAccountCollection({
    id: 'scheduled-posts', schemaVersion: 1, rowIdField: 'id', identityFields: ['id'], serverReadable: ['id'], indexes: [],
    schema: defineProtocolObject({
        id: text, account: QualifiedConnectedAccountRefSchema, parts, scheduledAt: timestamp,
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
