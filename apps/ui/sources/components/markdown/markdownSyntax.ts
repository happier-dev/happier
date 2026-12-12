import { GFM, parser } from '@lezer/markdown';

const markdownParser = parser.configure(GFM);

export function parseMarkdownSyntax(source: string) {
    return markdownParser.parse(source);
}

export type MarkdownInlineCode = Readonly<{
    from: number;
    to: number;
    text: string;
    explicitLink?: Readonly<{
        from: number;
        to: number;
        labelFrom: number;
        labelTo: number;
        destination: string | null;
    }>;
}>;

export function readMarkdownInlineCode(source: string): MarkdownInlineCode[] {
    if (!source.includes('`')) return [];

    const codes: MarkdownInlineCode[] = [];
    parseMarkdownSyntax(source).iterate({
        enter(node) {
            if (node.name !== 'InlineCode') return;
            const marks = node.node.getChildren('CodeMark');
            if (marks.length !== 2) return;
            const [opening, closing] = marks;
            const literal = source.slice(opening.to, closing.from).replace(/\r\n?|\n/g, ' ');
            const text = literal.startsWith(' ') && literal.endsWith(' ') && literal.trim()
                ? literal.slice(1, -1)
                : literal;

            let parent = node.node.parent;
            while (parent && parent.name !== 'Link' && parent.name !== 'Image') parent = parent.parent;
            if (parent?.name === 'Image') return;
            const linkMarks = parent?.getChildren('LinkMark');
            const url = parent?.getChild('URL');
            const explicitLink = parent && linkMarks && linkMarks.length >= 2 ? {
                from: parent.from,
                to: parent.to,
                labelFrom: linkMarks[0].to,
                labelTo: linkMarks[1].from,
                destination: url ? source.slice(url.from, url.to).replace(/^<(.*)>$/, '$1') : null,
            } : undefined;
            codes.push({ from: node.from, to: node.to, text, explicitLink });
        },
    });
    return codes;
}
