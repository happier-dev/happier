import { computeSha256HexDigest } from '@happier-dev/plugin-sdk/protocol';
import type { StoredPart } from './postRecords.js';

export function hashBytes(bytes: string | Uint8Array) {
    return computeSha256HexDigest(bytes);
}

export function hashContent(draft: readonly StoredPart[]) {
    return hashBytes(JSON.stringify(draft.map(({ text, media, article }) => [
        text, (media ?? []).map(attachment => [attachment.sha256, attachment.altText ?? null,
            ...(attachment.mediaDeliveryUrl === undefined ? [] : [attachment.mediaDeliveryUrl]),
        ]),
        ...(article ? [[article.title, article.canonicalUrl ?? null, article.tags ?? []]] : []),
    ])));
}
