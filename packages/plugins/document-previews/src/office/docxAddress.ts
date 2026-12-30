export function docxParagraphAt(index: number) {
    return { story: 'body', paraId: `body:p${index}`, ref: `p${index + 1}` } as const;
}

export function docxParagraphIndex(paraId: string): number | null {
    const match = /^body:p(0|[1-9]\d*)$/u.exec(paraId);
    if (!match) return null;
    const index = Number(match[1]);
    return Number.isSafeInteger(index + 1) ? index : null;
}

export function docxParagraphIndexFromRef(ref: string): number | null {
    const match = /^p([1-9]\d*)$/u.exec(ref);
    if (!match) return null;
    const index = Number(match[1]);
    return Number.isSafeInteger(index) ? index - 1 : null;
}
