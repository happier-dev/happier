export type EnrichedMarkdownFlavor = 'commonmark' | 'github';

function isClosedSingleLineDisplayMath(trimmedLine: string): boolean {
    return trimmedLine.length > 4 && trimmedLine.startsWith('$$') && trimmedLine.endsWith('$$');
}

export function resolveEnrichedMarkdownFlavor(markdown: string): EnrichedMarkdownFlavor {
    if (!markdown.includes('$$')) return 'commonmark';

    let insideDisplayMath = false;
    let cursor = 0;
    const len = markdown.length;

    while (cursor <= len) {
        const nextBreak = markdown.indexOf('\n', cursor);
        const lineEnd = nextBreak === -1 ? len : nextBreak;
        const rawEnd = lineEnd > cursor && markdown.charCodeAt(lineEnd - 1) === 13 ? lineEnd - 1 : lineEnd;
        const trimmedLine = markdown.slice(cursor, rawEnd).trim();

        if (!insideDisplayMath) {
            if (isClosedSingleLineDisplayMath(trimmedLine)) return 'github';
            if (trimmedLine === '$$') {
                insideDisplayMath = true;
            }
        } else if (trimmedLine === '$$' || trimmedLine.endsWith('$$')) {
            return 'github';
        }

        if (nextBreak === -1) break;
        cursor = nextBreak + 1;
    }

    return 'commonmark';
}
