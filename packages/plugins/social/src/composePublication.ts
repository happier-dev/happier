import { QualifiedConnectedAccountRefSchema } from '@happier-dev/plugin-sdk/connected-accounts';
import { defineProtocolArray, defineProtocolLiteral, defineProtocolObject, defineProtocolUnion } from '@happier-dev/plugin-sdk/protocol';
import { SOCIAL_PLUGIN_ID } from './actionIds.js';
import { campaignFields, closed, jsonValue, parts, sha256, text } from './postRecords.js';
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

const target = defineProtocolUnion([
    defineProtocolObject({ account: QualifiedConnectedAccountRefSchema, parts, contentHash: sha256.optional() }, closed),
    defineProtocolObject({ contributedAccount: QualifiedConnectedAccountRefSchema, parts, contentHash: sha256.optional() }, closed),
]);

export const composeTargets = defineProtocolArray(target, { minItems: 1 });
export const publishComposeInput = defineProtocolObject({
    targets: composeTargets, ...campaignFields,
}, closed);
export type PublishComposeInput = ReturnType<typeof publishComposeInput.parse>;

const retainReceipt = { policy: 'additive-open/preserve' } as const;
const cause = defineProtocolObject({ code: text, details: jsonValue.optional() }, closed);
export const publishComposeResult = defineProtocolObject({
    targets: defineProtocolArray(defineProtocolObject({
        account: QualifiedConnectedAccountRefSchema,
        outcome: defineProtocolUnion([
            defineProtocolObject({ status: defineProtocolLiteral('published') }, retainReceipt),
            defineProtocolObject({ status: defineProtocolLiteral('partial'), cause }, retainReceipt),
            defineProtocolObject({ status: defineProtocolLiteral('outcome_unknown') }, retainReceipt),
            defineProtocolObject({ status: defineProtocolLiteral('failed'), cause }, closed),
        ]),
    }, closed)),
}, closed);
