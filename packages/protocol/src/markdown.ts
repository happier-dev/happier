import { GFM, parser } from '@lezer/markdown';

const markdownParser = parser.configure(GFM);

export function parseMarkdownSyntax(source: string): ReturnType<typeof parser.parse> {
    return markdownParser.parse(source);
}

export function isMarkdownCodeBlock(node: { readonly name: string }): boolean {
    return node.name === 'FencedCode' || node.name === 'CodeBlock';
}

const optionLine = /^<option>(.*?)<\/option>$/;
const caseInsensitiveOptionLine = new RegExp(optionLine.source, 'i');

/** Read the label from a complete, dedicated choice line. */
export function readMarkdownOption(line: string, ignoreCase = false): string | null {
    const pattern = ignoreCase ? caseInsensitiveOptionLine : optionLine;
    return pattern.exec(line.trim())?.[1] ?? null;
}
