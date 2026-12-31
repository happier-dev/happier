import { isMap, parseDocument } from 'yaml';

/** Keep the original delimiter and body so writers can retain human-authored text. */
export function readMarkdownFrontmatter(markdown: string) {
    const header = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/mu.exec(markdown);
    if (!header || header.index !== 0) return { body: markdown, header: '', document: null };
    const body = markdown.slice(header[0].length);
    try {
        const document = parseDocument(header[1]);
        if (!document.errors.length && isMap(document.contents)) return { body, header: header[0], document };
    } catch {
        // A malformed header still leaves a readable body.
    }
    return { body, header: header[0], document: null };
}
