import { decodeHTMLStrict } from 'entities/decode';
import { parseMarkdownSyntax } from './markdownSyntax';

export type MarkdownEntityEdit = Readonly<{ start: number; end: number; text: string }>;

// Also recognize unknown names so the enriched renderer can keep their ampersand literal.
const entityCandidate = /\\[\\&]|&(?:[a-z][a-z0-9]*|#[0-9]+|#[xX][a-f0-9]+);/gi;
const numericEntity = /^&#(?:([0-9]{1,7})|[xX]([a-f0-9]{1,6}));$/i;

/** Most text with an ampersand (`a && b`, `?x=1&y=2`) spells no reference and needs no parse. */
export function hasMarkdownEntity(source: string): boolean {
    return /&[#a-z][a-z0-9]*;/i.test(source);
}

function decodeEntity(source: string): string {
    if (source.startsWith('\\')) return source.slice(1);
    if (!source.startsWith('&#')) return decodeHTMLStrict(source);
    const match = numericEntity.exec(source);
    if (!match) return source;
    const value = match[1] === undefined ? Number.parseInt(match[2]!, 16) : Number(match[1]);
    return value === 0 || value > 0x10ffff || (value >= 0xd800 && value <= 0xdfff)
        ? '\ufffd' : String.fromCodePoint(value);
}

export function* scanMarkdownTextEntities(source: string): Iterable<MarkdownEntityEdit> {
    for (const { 0: spelling, index } of source.matchAll(entityCandidate)) {
        if (spelling !== '\\\\') yield { start: index, end: index + spelling.length, text: decodeEntity(spelling) };
    }
}

const literalNodes = new Set(['FencedCode', 'CodeBlock', 'InlineCode', 'LinkReference', 'LinkLabel', 'Autolink', 'LinkTitle', 'EntityMath']);

export function readMarkdownEntityEdits(
    source: string,
    syntax = parseMarkdownSyntax(source),
): readonly MarkdownEntityEdit[] {
    const literal: Array<{ from: number; to: number }> = [];
    syntax.iterate({ enter(node) {
        if (literalNodes.has(node.name) || (node.name === 'URL' && ['Link', 'Image'].includes(node.node.parent?.name ?? ''))) {
            literal.push({ from: node.from, to: node.to });
            return false;
        }
    } });
    const edits: MarkdownEntityEdit[] = [];
    let index = 0;
    for (const edit of scanMarkdownTextEntities(source)) {
        while (literal[index] && literal[index]!.to <= edit.start) index++;
        if (!literal[index] || literal[index]!.from >= edit.end) edits.push(edit);
    }
    return edits;
}

export function applyMarkdownEntityEdits(
    source: string,
    edits: readonly MarkdownEntityEdit[],
    format: (edit: MarkdownEntityEdit) => string = (edit) => edit.text,
    sourceStart = 0,
): string {
    let output = '';
    let cursor = 0;
    for (const edit of edits) {
        output += source.slice(cursor, edit.start - sourceStart) + format(edit);
        cursor = edit.end - sourceStart;
    }
    return output + source.slice(cursor);
}
