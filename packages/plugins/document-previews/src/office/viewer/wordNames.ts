import type { createStyleResolver } from '@betteroffice/docx/styles';
import type { Document, ParagraphContent } from '@betteroffice/docx/types/document';

import type { OfficeParagraphName } from './adapter.js';

const wholeSentence = /[.!?\u2026\u3002\uff01\uff1f]["'\u2019\u201d\u00bb)\]]*\s*$/u;

function words(content: readonly ParagraphContent[]): string {
    return content.map(piece => piece.type === 'run'
        ? piece.content.map(part => part.type === 'text' ? part.text : '').join('')
        : piece.type === 'hyperlink' ? words(piece.children)
        : piece.type === 'insertion' || piece.type === 'inlineSdt' ? words(piece.content) : '').join('');
}

/** "The second paragraph" as a reader counts: whole sentences under one heading, not the date, the greeting or the signature. */
export function nameParagraph(
    paragraphs: Iterable<Readonly<{ paragraph: number; text: string; heading: boolean }>>, paragraph: number,
): OfficeParagraphName | undefined {
    let heading: string | undefined;
    let count = 0;
    let nth: number | undefined;
    for (const entry of paragraphs) {
        const text = entry.text.trim();
        if (text && entry.heading) {
            if (nth !== undefined) break;
            heading = text;
            count = 0;
            continue;
        }
        if (!wholeSentence.test(text)) continue;
        count++;
        if (entry.paragraph === paragraph) nth = count;
    }
    return nth === undefined ? undefined : { nth, of: count, ...(heading && { heading }) };
}

export function wordParagraphName(
    document: Document, styles: ReturnType<typeof createStyleResolver>, paragraph: number,
): OfficeParagraphName | undefined {
    function* paragraphs() {
        for (const [index, block] of document.package.document.content.entries()) {
            if (block.type !== 'paragraph') continue;
            const { outlineLevel } = { ...styles.resolveParagraphStyle(block.formatting?.styleId).paragraphFormatting, ...block.formatting };
            yield { paragraph: block.sourceOrdinal ?? index, text: words(block.content), heading: outlineLevel !== undefined && outlineLevel < 9 };
        }
    }
    return nameParagraph(paragraphs(), paragraph);
}
