import { parser, GFM } from '@lezer/markdown';

const markdownBlockParser = parser.configure(GFM);

/** The same grammar owns rendering boundaries and display-to-source projections. */
export function parseMarkdownSyntax(markdown: string) {
    // Exclude the CR in CRLF from grammar input. Lezer maps node positions across the gaps.
    // Keep an initial blank line's CR so the first range still starts at source offset zero.
    let cr = markdown.indexOf('\r\n', 1);
    if (cr === -1) return markdownBlockParser.parse(markdown);

    const ranges: { from: number; to: number }[] = [];
    let from = 0;
    do {
        ranges.push({ from, to: cr });
        from = cr + 1;
        cr = markdown.indexOf('\r\n', from);
    } while (cr !== -1);
    ranges.push({ from, to: markdown.length });
    return markdownBlockParser.parse(markdown, [], ranges);
}
