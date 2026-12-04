import type { StoredAttachment, StoredPart } from './postRecords.js';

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
}[], { includeMediaIdentity = true } = {}) {
    return draft.map(({ text, media, article }) => ({
        text,
        ...(article ? { article } : {}),
        ...(media ? { media: media.map(({ path, altText, sha256, artifactId, artifactRevision }) => ({
            path, ...(altText === undefined ? {} : { altText }),
            ...(includeMediaIdentity && sha256 !== undefined ? { sha256 } : {}),
            ...(includeMediaIdentity && artifactId !== undefined ? { artifactId } : {}),
            ...(includeMediaIdentity && artifactRevision !== undefined ? { artifactRevision } : {}),
        })) } : {}),
    }));
}
