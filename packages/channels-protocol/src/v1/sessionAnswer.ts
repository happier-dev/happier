import { defineProtocolLiteral, defineProtocolObject, defineProtocolString } from '@happier-dev/plugin-sdk/protocol';

import { ConversationBindingIdV1Schema } from './identity.js';

const answerText = defineProtocolString({ minLength: 1 });
const displayName = defineProtocolString({ minLength: 1 }).nullable();

const answerRouteSelectors = {
    bindingId: ConversationBindingIdV1Schema.optional(),
    replyToLocalId: defineProtocolString({ minLength: 1 }).optional(),
};

export const ReadChannelAnswerRouteInputV1Schema = defineProtocolObject(answerRouteSelectors, { policy: 'closed' });
export const ReadChannelAnswerRouteResultV1Schema = defineProtocolObject({
    accountName: displayName,
    ownerName: displayName,
    people: displayName,
    targetKey: defineProtocolString({ minLength: 1 }),
}, { policy: 'closed' });

export const SendChannelAnswerInputV1Schema = defineProtocolObject({
    ...answerRouteSelectors,
    text: answerText,
}, { policy: 'closed' });

const answerFacts = {
    question: displayName,
    channel: displayName,
};
export const SendChannelAnswerFactsV1Schema = defineProtocolObject(answerFacts, { policy: 'closed' });

const answerPreview = {
    from: defineProtocolObject({ accountName: displayName, ownerName: displayName }, { policy: 'closed' }),
    to: defineProtocolObject({ conversationName: displayName }, { policy: 'closed' }),
    ...answerFacts,
    text: answerText,
};
export const SendChannelAnswerPreviewV1Schema = defineProtocolObject(answerPreview, { policy: 'closed' });

export const SendChannelAnswerResultV1Schema = defineProtocolObject({
    kind: defineProtocolLiteral('accepted'),
    custodyId: defineProtocolString({ pattern: '^[A-Za-z0-9_-]{43}$' }),
    answer: defineProtocolObject({
        ...answerPreview,
        consentSentence: answerText.optional(),
    }, { policy: 'closed' }),
}, { policy: 'closed' });
export type SendChannelAnswerResultV1 = ReturnType<typeof SendChannelAnswerResultV1Schema.parse>;
export type SendChannelAnswerPreviewV1 = ReturnType<typeof SendChannelAnswerPreviewV1Schema.parse>;
