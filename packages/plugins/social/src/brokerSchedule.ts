import { QualifiedConnectedAccountRefSchema } from '@happier-dev/plugin-sdk/connected-accounts';
import { defineProtocolArray, defineProtocolObject } from '@happier-dev/plugin-sdk/protocol';
import { SOCIAL_ACTIONS, socialActionId } from './actionIds.js';
import { article, closed, jsonValue, mimeType, postText, sha256, text, timestamp, type StoredPart } from './postRecords.js';

export const SOCIAL_BROKER_PUBLISH_ACTION_ID = socialActionId(SOCIAL_ACTIONS.publish);
export const brokerMediaDescriptor = defineProtocolObject({
    sha256, size: timestamp, type: mimeType, name: text, altText: text.optional(),
}, closed);
const brokerPart = defineProtocolObject({
    text: postText, article: article.optional(), media: defineProtocolArray(brokerMediaDescriptor).optional(),
}, closed);
export type BrokerSocialMediaDescriptor = ReturnType<typeof brokerMediaDescriptor.parse>;
export const brokerScheduledPublicationInput = defineProtocolObject({
    continuationOperationId: text.optional(),
    targets: defineProtocolArray(defineProtocolObject({
        entryDigest: text,
        destination: QualifiedConnectedAccountRefSchema,
        parts: defineProtocolArray(brokerPart, { minItems: 1 }),
    }, closed), { minItems: 1 }),
}, closed);
export type BrokerScheduledPublicationInput = ReturnType<typeof brokerScheduledPublicationInput.parse>;

export const brokerPublicationReceipt = defineProtocolObject({
    operationId: text,
    targets: defineProtocolArray(defineProtocolObject({
        entryDigest: text,
        reviewedPartsDigest: text,
        outcome: jsonValue,
    }, closed)),
}, closed);

export function describeBrokerSocialPart(part: StoredPart) {
    return brokerPart.parse({
        text: part.text, ...(part.article ? { article: part.article } : {}),
        ...(part.media?.length ? { media: part.media.map(media => ({
            sha256: media.sha256, size: media.size, type: media.mimeType, name: media.path.split(/[\\/]/).at(-1) ?? media.path,
            ...(media.altText === undefined ? {} : { altText: media.altText }),
        })) } : {}),
    });
}
