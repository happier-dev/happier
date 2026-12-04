import type { QualifiedConnectedAccountRef } from '@happier-dev/plugin-sdk/connected-accounts';
import { defineProtocolArray, defineProtocolObject } from '@happier-dev/plugin-sdk/protocol';
import { partOverride, text, type StoredAttachment, type StoredPart } from './postRecords.js';
import { refusal } from './providers/contract.js';

const overrides = defineProtocolObject({}, {
    policy: 'additive-open/preserve', propertyNames: text, additionalProperties: defineProtocolArray(partOverride),
}).optional();
export const draftOverrideFields = { overridesByAccount: overrides, overridesByNetwork: overrides };
export type DraftOverrides = {
    overridesByAccount?: ReturnType<typeof overrides.parse>;
    overridesByNetwork?: ReturnType<typeof overrides.parse>;
};

export function resolveDraft(draft: readonly StoredPart[], request: DraftOverrides, account: QualifiedConnectedAccountRef) {
    const { overridesByAccount, overridesByNetwork } = request;
    const lookup = (entries: DraftOverrides['overridesByAccount'], id: string) =>
        entries && Object.hasOwn(entries, id) ? entries[id] : undefined;
    const network = lookup(overridesByNetwork, account.service.localId);
    const selected = lookup(overridesByAccount, account.accountId);
    if ((network && network.length > draft.length) || (selected && selected.length > draft.length)) throw refusal('invalid_input');
    return network || selected ? draft.map((part, index) => ({ ...part, ...network?.[index], ...selected?.[index] })) : draft;
}

export function findUnboundMedia(draft: readonly { media?: readonly StoredAttachment[] }[]) {
    for (const part of draft) {
        const unbound = part.media?.find(attachment => attachment.sha256 === undefined);
        if (unbound) return unbound;
    }
}

export function draftInput(draft: readonly {
    text: StoredPart['text'];
    article?: StoredPart['article'];
    media?: readonly StoredAttachment[];
}[], { includeMediaIdentity = true, includeDelivery = false } = {}) {
    return draft.map(({ text, media, article }) => ({
        text,
        ...(article ? { article } : {}),
        ...(media ? { media: media.map(({ mediaDeliveryUrl, ...attachment }) => {
            if (!includeMediaIdentity) return {
                path: attachment.path, ...(attachment.altText === undefined ? {} : { altText: attachment.altText }),
            };
            return includeDelivery && mediaDeliveryUrl !== undefined ? { ...attachment, mediaDeliveryUrl } : attachment;
        }) } : {}),
    }));
}
