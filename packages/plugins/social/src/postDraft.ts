export function draftInput(draft: readonly {
    text: string;
    media?: readonly { path: string; altText?: string }[];
}[]) {
    return draft.map(({ text, media }) => ({
        text,
        ...(media ? { media: media.map(({ path, altText }) => ({ path, ...(altText === undefined ? {} : { altText }) })) } : {}),
    }));
}
