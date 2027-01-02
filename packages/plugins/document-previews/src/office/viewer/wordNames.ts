import type { DocxParagraphText } from '@betteroffice/docx/yrs';

import type { OfficeParagraphName } from './adapter.js';

const wholeSentence = /[.!?\u2026\u3002\uff01\uff1f]["'\u2019\u201d\u00bb)\]]*\s*$/u;

/** "The second paragraph" as a reader counts: whole sentences under one heading, not the date, the greeting or the signature. */
export function nameParagraph(
    paragraphs: Iterable<Readonly<{ paragraph: string | number; text: string; heading: boolean }>>, paragraph: string | number,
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

/** Use the engine's resolved heading classification, also used by the native Office outline. */
export function wordParagraphName(
    paragraphs: readonly DocxParagraphText[], paraId: string,
): OfficeParagraphName | undefined {
    function* entries() {
        for (const paragraph of paragraphs) {
            yield { paragraph: paragraph.paraId, text: paragraph.text, heading: paragraph.outlineLevel != null };
        }
    }
    return nameParagraph(entries(), paraId);
}
