import { GFM, parser } from '@lezer/markdown';

const markdownParser = parser.configure(GFM);

export function parseMarkdownSyntax(source: string): ReturnType<typeof parser.parse> {
    return markdownParser.parse(source);
}

export function isMarkdownCodeBlock(node: { readonly name: string }): boolean {
    return node.name === 'FencedCode' || node.name === 'CodeBlock';
}
