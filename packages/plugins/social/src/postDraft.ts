import type { Article } from './providers/contract.js';

export function draftInput(draft: readonly {
    text: string;
    article?: Article;
    media?: readonly { path: string; altText?: string }[];
}[]) {
    return draft.map(({ text, media, article }) => ({
        text,
        ...(article ? { article } : {}),
        ...(media ? { media: media.map(({ path, altText }) => ({ path, ...(altText === undefined ? {} : { altText }) })) } : {}),
    }));
}
