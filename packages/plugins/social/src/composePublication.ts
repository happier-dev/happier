import { QualifiedConnectedAccountRefSchema } from '@happier-dev/plugin-sdk/connected-accounts';
import { defineProtocolArray, defineProtocolLiteral, defineProtocolObject, defineProtocolUnion } from '@happier-dev/plugin-sdk/protocol';
import { SOCIAL_PLUGIN_ID } from './actionIds.js';
import { campaignFields, closed, jsonValue, parts, postRefs, publicationFields, sha256, text, timestamp } from './postRecords.js';
import { refusal } from './providers/contract.js';

const account = QualifiedConnectedAccountRefSchema;
export const composeAccount = defineProtocolUnion([
    defineProtocolObject({ account }, closed),
    defineProtocolObject({ contributedAccount: account }, closed),
]);

export function exactComposeAccount(target: ReturnType<typeof composeAccount.parse>) {
    const account = 'account' in target ? target.account : target.contributedAccount;
    if (('account' in target) !== (account.service.pluginId === SOCIAL_PLUGIN_ID)) throw refusal('invalid_input');
    return account;
}

export function composeTarget<Fields extends Parameters<typeof defineProtocolObject>[0]>(fields: Fields) {
    return defineProtocolUnion([
        defineProtocolObject({ account, ...fields }, closed),
        defineProtocolObject({ contributedAccount: account, ...fields }, closed),
    ]);
}

export const composeTargets = defineProtocolArray(composeTarget({ parts, contentHash: sha256.optional(), publicToken: text.optional() }), { minItems: 1 });
export const publishComposeInput = defineProtocolObject({
    targets: composeTargets, ...publicationFields,
}, closed);
export type PublishComposeInput = ReturnType<typeof publishComposeInput.parse>;
export const nextSlotResult = defineProtocolObject({ scheduledAt: timestamp }, closed);

export const previewPublicationInput = defineProtocolUnion([
    defineProtocolObject({ siteId: text, ...campaignFields, targets: composeTargets }, closed),
    defineProtocolObject({
        parts, tracking: defineProtocolObject({ site: text, network: text, publicToken: text }, closed).optional(),
    }, closed),
]);

const retainReceipt = { policy: 'additive-open/preserve' } as const;
const publishedOutcome = defineProtocolObject({
    status: defineProtocolLiteral('published'),
    posts: postRefs.optional(),
    historyError: defineProtocolObject({ code: text }, closed).optional(),
}, retainReceipt);
export type ComposePublishedOutcome = ReturnType<typeof publishedOutcome.parse>;

const cause = defineProtocolObject({ code: text, details: jsonValue.optional() }, closed);
export const scheduleComposeResult = defineProtocolObject({
    targets: defineProtocolArray(defineProtocolObject({
        account,
        outcome: defineProtocolUnion([
            defineProtocolObject({ status: defineProtocolLiteral('scheduled'), scheduledPostId: text, automationId: text }, closed),
            defineProtocolObject({ status: defineProtocolLiteral('outcome_unknown') }, closed),
            defineProtocolObject({ status: defineProtocolLiteral('failed'), cause }, closed),
        ]),
    }, closed)),
}, closed);
export const publishComposeResult = defineProtocolObject({
    targets: defineProtocolArray(defineProtocolObject({
        account: QualifiedConnectedAccountRefSchema,
        outcome: defineProtocolUnion([
            publishedOutcome,
            defineProtocolObject({ status: defineProtocolLiteral('partial'), cause }, retainReceipt),
            defineProtocolObject({ status: defineProtocolLiteral('outcome_unknown') }, retainReceipt),
            defineProtocolObject({ status: defineProtocolLiteral('failed'), cause }, closed),
        ]),
    }, closed)),
}, closed);
