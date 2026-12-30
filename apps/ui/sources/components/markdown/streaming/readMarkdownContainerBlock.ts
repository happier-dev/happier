import type { parser } from '@lezer/markdown';
import type { MarkdownBlock } from '../parseMarkdown';
import { markdownLineContentEnd } from '../markdownLineContent';
import { parseMarkdownBlockContent, parseMarkdownCodeSources, type MarkdownCodeSource } from '../parseMarkdownBlock';
import { parseMarkdownSpans } from '../parseMarkdownSpans';

type SyntaxNode = ReturnType<typeof parser.parse>['topNode'];

export type MarkdownContainerBlock = Readonly<{ sourceStart: number }> & (
    | Readonly<{ type: 'code'; block: MarkdownBlock; sourceOffsets: readonly number[] }>
    | Readonly<{ type: 'prose'; markdown: string; sourceOffsets: readonly number[] }>
    | Readonly<{ type: 'quote'; children: readonly MarkdownContainerBlock[] }>
    | Readonly<{ type: 'list'; items: readonly Readonly<{
        sourceStart: number;
        marker: string;
        checked?: boolean;
        label?: string;
        children: readonly MarkdownContainerBlock[];
    }>[] }>
);

/**
 * Compact UTF-16 offset description for decontainerized prose/code text.
 * Either a single contiguous slice (`runs === null`, offsets `[contiguousFrom .. contiguousFrom + text.length - 1]`)
 * or a flat run list where `(from, len)` emits `from..from+len-1` and `(-1, tabOffset, count)` emits `tabOffset` `count` times.
 */
type ProseSourceSpec = Readonly<{
    text: string;
    contiguousFrom: number;
    runs: readonly number[] | null;
}>;

function materializeProseOffsets(
    spec: ProseSourceSpec,
    prefixLen: number,
    prefixOffset: number,
): readonly number[] {
    const textLen = spec.text.length;
    const out = new Array<number>(prefixLen + textLen);
    let pos = 0;
    for (let i = 0; i < prefixLen; i += 1) {
        out[pos++] = prefixOffset;
    }
    const runs = spec.runs;
    if (runs === null) {
        const base = spec.contiguousFrom;
        for (let i = 0; i < textLen; i += 1) {
            out[pos++] = base + i;
        }
        return out;
    }
    for (let i = 0; i < runs.length; ) {
        const tag = runs[i++]!;
        if (tag === -1) {
            const offset = runs[i++]!;
            const count = runs[i++]!;
            for (let c = 0; c < count; c += 1) {
                out[pos++] = offset;
            }
        } else {
            const count = runs[i++]!;
            for (let c = 0; c < count; c += 1) {
                out[pos++] = tag + c;
            }
        }
    }
    return out;
}

function defineLazySourceOffsets<T extends { readonly sourceOffsets: readonly number[] }>(
    target: Omit<T, 'sourceOffsets'>,
    compute: () => readonly number[],
): T {
    let cached: readonly number[] | null = null;
    return Object.defineProperty(target, 'sourceOffsets', {
        enumerable: true,
        configurable: true,
        get() {
            if (cached === null) cached = compute();
            return cached;
        },
    }) as T;
}

export function mapMarkdownContainerSource(
    block: MarkdownContainerBlock,
    offset: (position: number) => number,
): MarkdownContainerBlock {
    const sourceStart = offset(block.sourceStart);
    if (block.type === 'quote') {
        return { ...block, sourceStart, children: block.children.map(child => mapMarkdownContainerSource(child, offset)) };
    }
    if (block.type === 'list') {
        return { ...block, sourceStart, items: block.items.map(item => ({
            ...item,
            sourceStart: offset(item.sourceStart),
            children: item.children.map(child => mapMarkdownContainerSource(child, offset)),
        })) };
    }
    if (block.type === 'code') {
        return defineLazySourceOffsets<Extract<MarkdownContainerBlock, { type: 'code' }>>(
            { type: block.type, block: block.block, sourceStart }, () => block.sourceOffsets.map(offset),
        );
    }
    return defineLazySourceOffsets<Extract<MarkdownContainerBlock, { type: 'prose' }>>(
        { type: block.type, markdown: block.markdown, sourceStart }, () => block.sourceOffsets.map(offset),
    );
}

export function containsMarkdownCode(node: SyntaxNode): boolean {
    if (node.name === 'FencedCode' || node.name === 'CodeBlock') return true;
    for (let child = node.firstChild; child; child = child.nextSibling) {
        if (containsMarkdownCode(child)) return true;
    }
    return false;
}

const EMPTY_OFFSETS: readonly number[] = Object.freeze([]);

function mapFencedCodeContentOffsets(source: ProseSourceSpec, contentLength: number): readonly number[] {
    if (contentLength === 0) return EMPTY_OFFSETS;
    const text = source.text;
    // Opening fence is on line 0; leading indent (0..3 spaces) is stripped from content lines.
    const firstNl = text.indexOf('\n');
    if (firstNl === -1) return EMPTY_OFFSETS;
    let fenceIndent = 0;
    while (fenceIndent < firstNl && text.charCodeAt(fenceIndent) === 32 /* ' ' */) {
        fenceIndent += 1;
    }
    const proseOffsets = materializeProseOffsets(source, 0, 0);
    const out = new Array<number>(contentLength);
    let outPos = 0;
    let lineStart = firstNl + 1;
    let lineIndex = 0;
    while (outPos < contentLength && lineStart <= text.length) {
        const nl = text.indexOf('\n', lineStart);
        const lineEnd = markdownLineContentEnd(text, nl === -1 ? text.length : nl);
        let strip = 0;
        while (strip < fenceIndent && lineStart + strip < lineEnd && text.charCodeAt(lineStart + strip) === 32) {
            strip += 1;
        }
        if (lineIndex > 0) {
            out[outPos++] = proseOffsets[lineStart - 1]!;
        }
        const contentStart = lineStart + strip;
        for (let idx = contentStart; idx < lineEnd && outPos < contentLength; idx += 1) {
            out[outPos++] = proseOffsets[idx]!;
        }
        lineIndex += 1;
        if (nl === -1) break;
        lineStart = nl + 1;
    }
    return out;
}

export function readMarkdownCodeSource(markdown: string, node: SyntaxNode): Readonly<{ block: MarkdownBlock; sourceOffsets: readonly number[] }> {
    if (node.name === 'FencedCode') {
        // The incumbent parser owns fence indentation, language and diagram policy.
        const source = readProseSourceSpec(markdown, node);
        const parsed = parseMarkdownBlockContent(source.text);
        const block = parsed.blocks[0];
        if (!block || (block.type !== 'code-block' && block.type !== 'mermaid')) {
            throw new Error('Markdown grammar produced a code fence without a code block');
        }
        return defineLazySourceOffsets<{ block: MarkdownBlock; sourceOffsets: readonly number[] }>(
            { block },
            () => mapFencedCodeContentOffsets(source, block.content.length),
        );
    }
    const chunks: string[] = [];
    const runs: number[] = [];
    let previousEnd: number | null = null;
    for (let child = node.firstChild; child; child = child.nextSibling) {
        if (child.name !== 'CodeText') continue;
        if (previousEnd !== null) {
            let nlRunStart = -1;
            for (let index = previousEnd; index < child.from; index += 1) {
                const code = markdown.charCodeAt(index);
                if (code === 10 /* '\n' */ || code === 13 /* '\r' */) {
                    if (nlRunStart === -1) nlRunStart = index;
                } else if (nlRunStart !== -1) {
                    chunks.push(markdown.slice(nlRunStart, index));
                    runs.push(nlRunStart, index - nlRunStart);
                    nlRunStart = -1;
                }
            }
            if (nlRunStart !== -1) {
                chunks.push(markdown.slice(nlRunStart, child.from));
                runs.push(nlRunStart, child.from - nlRunStart);
            }
        }
        if (child.to > child.from) {
            chunks.push(markdown.slice(child.from, child.to));
            runs.push(child.from, child.to - child.from);
        }
        previousEnd = child.to;
    }
    const content = chunks.length === 1 ? chunks[0]! : chunks.join('');
    const spec: ProseSourceSpec = { text: content, contiguousFrom: 0, runs };
    return defineLazySourceOffsets<{ block: MarkdownBlock; sourceOffsets: readonly number[] }>(
        { block: { type: 'code-block', content, language: null } },
        () => materializeProseOffsets(spec, 0, 0),
    );
}

/** Custom options and fences share the incumbent parser; indented code is grammar-owned. */
export function readMarkdownSpecialCodeSources(markdown: string, node: SyntaxNode | null): ReadonlyMap<number, MarkdownCodeSource> {
    if (node?.name === 'CodeBlock') {
        const projection = readMarkdownCodeSource(markdown, node);
        if (projection.block.type !== 'code-block') throw new Error('Indented Markdown code did not produce a code block');
        const sourceOffsets = projection.sourceOffsets;
        const sourceEnds = new Array<number>(sourceOffsets.length);
        for (let i = 0; i < sourceOffsets.length; i += 1) {
            sourceEnds[i] = sourceOffsets[i]! + 1;
        }
        return new Map([[0, { text: projection.block.content, sourceOffsets, sourceEnds }]]);
    }
    return parseMarkdownCodeSources(markdown);
}

export function readMarkdownCodeBlock(markdown: string, node: SyntaxNode): MarkdownBlock {
    return readMarkdownCodeSource(markdown, node).block;
}

function measureContainerIndent(markdown: string, nodeFrom: number): number {
    const start = markdown.lastIndexOf('\n', nodeFrom - 1) + 1;
    let indent = 0;
    for (let i = start; i < nodeFrom; i += 1) {
        const code = markdown.charCodeAt(i);
        if (code === 62 /* '>' */) {
            if (i + 1 < nodeFrom && markdown.charCodeAt(i + 1) === 32 /* ' ' */) i += 1;
            continue;
        }
        if (code === 9 /* '\t' */) {
            indent += 4 - (indent % 4);
        } else {
            indent += 1;
            // Match Array.from(prefix) Unicode code-point counting for surrogate pairs.
            if (code >= 0xd800 && code <= 0xdbff && i + 1 < nodeFrom) {
                const next = markdown.charCodeAt(i + 1);
                if (next >= 0xdc00 && next <= 0xdfff) i += 1;
            }
        }
    }
    return indent;
}

/** Decontainerize grammar-owned leaves while retaining compact UTF-16 offset runs. */
function readProseSourceSpec(markdown: string, node: SyntaxNode): ProseSourceSpec {
    const indent = measureContainerIndent(markdown, node.from);
    let taskMarker: SyntaxNode | null = null;
    let rawSpans: number[] | null = null;
    let cursor = node.from;
    for (let child = node.firstChild; child; child = child.nextSibling) {
        if (taskMarker === null && child.name === 'TaskMarker') {
            taskMarker = child;
            cursor = child.to + (markdown.charCodeAt(child.to) === 32 ? 1 : 0);
        } else if (child.name === 'QuoteMark') {
            rawSpans ??= [];
            if (child.from > cursor) rawSpans.push(cursor, child.from);
            cursor = child.to + (markdown.charCodeAt(child.to) === 32 ? 1 : 0);
        }
    }

    // Fast path: no embedded QuoteMarks and either zero indent or single-line leaf.
    if (rawSpans === null) {
        if (indent === 0) {
            return { text: markdown.slice(cursor, node.to), contiguousFrom: cursor, runs: null };
        }
        const firstNewline = markdown.indexOf('\n', cursor);
        if (firstNewline === -1 || firstNewline >= node.to) {
            return { text: markdown.slice(cursor, node.to), contiguousFrom: cursor, runs: null };
        }
        rawSpans = [cursor, node.to];
    } else if (node.to > cursor) {
        rawSpans.push(cursor, node.to);
    }

    const chunks: string[] = [];
    const runs: number[] = [];
    let stripping = false;
    let column = 0;

    for (let spanIndex = 0; spanIndex < rawSpans.length; spanIndex += 2) {
        let p = rawSpans[spanIndex]!;
        const spanTo = rawSpans[spanIndex + 1]!;
        while (p < spanTo) {
            if (stripping) {
                const code = markdown.charCodeAt(p);
                if (code === 32 /* ' ' */) {
                    column += 1;
                    p += 1;
                    if (column >= indent) stripping = false;
                    continue;
                }
                if (code === 9 /* '\t' */) {
                    column += 4 - (column % 4);
                    const tabOffset = p;
                    p += 1;
                    if (column >= indent) {
                        const padding = column - indent;
                        if (padding > 0) {
                            chunks.push(' '.repeat(padding));
                            runs.push(-1, tabOffset, padding);
                        }
                        stripping = false;
                    }
                    continue;
                }
                stripping = false;
            }

            if (indent === 0) {
                chunks.push(markdown.slice(p, spanTo));
                runs.push(p, spanTo - p);
                p = spanTo;
                continue;
            }

            const nl = markdown.indexOf('\n', p);
            if (nl === -1 || nl >= spanTo) {
                chunks.push(markdown.slice(p, spanTo));
                runs.push(p, spanTo - p);
                p = spanTo;
            } else {
                const end = nl + 1;
                chunks.push(markdown.slice(p, end));
                runs.push(p, end - p);
                p = end;
                stripping = true;
                column = 0;
            }
        }
    }

    const text = chunks.length === 0 ? '' : chunks.length === 1 ? chunks[0]! : chunks.join('');
    return { text, contiguousFrom: 0, runs };
}

function readProse(markdown: string, node: SyntaxNode): string {
    return readProseSourceSpec(markdown, node).text;
}

export function readMarkdownContainerBlock(markdown: string, node: SyntaxNode, referenceDefinitions: string): MarkdownContainerBlock {
    const sourceStart = node.from;
    if (node.name === 'FencedCode' || node.name === 'CodeBlock') {
        const codeSource = readMarkdownCodeSource(markdown, node);
        return defineLazySourceOffsets<Extract<MarkdownContainerBlock, { type: 'code' }>>(
            { type: 'code', sourceStart, block: codeSource.block },
            () => codeSource.sourceOffsets,
        );
    }
    const readChildren = (parent: SyntaxNode) => {
        const children: MarkdownContainerBlock[] = [];
        for (let child = parent.firstChild; child; child = child.nextSibling) {
            if (child.name === 'QuoteMark' || child.name === 'ListMark' || child.name === 'LinkReference') continue;
            children.push(readMarkdownContainerBlock(markdown, child, referenceDefinitions));
        }
        return children;
    };
    if (node.name === 'Blockquote') return { type: 'quote', sourceStart, children: readChildren(node) };
    if (node.name === 'BulletList' || node.name === 'OrderedList') {
        const ordered = node.name === 'OrderedList';
        const items = node.getChildren('ListItem');
        const firstMarker = items[0]?.getChild('ListMark');
        const firstNumber = firstMarker ? Number.parseInt(markdown.slice(firstMarker.from, firstMarker.to), 10) : 1;
        return {
            type: 'list', sourceStart,
            items: items.map((item, index) => {
                const taskNode = item.getChild('Task');
                const task = taskNode?.getChild('TaskMarker');
                return {
                    sourceStart: item.from,
                    marker: ordered ? `${firstNumber + index}.` : '•',
                    checked: task ? markdown.slice(task.from, task.to).toLowerCase() === '[x]' : undefined,
                    label: task && taskNode ? parseMarkdownSpans(readProse(markdown, taskNode), true).map(span => span.text).join('') : undefined,
                    children: readChildren(item),
                };
            }),
        };
    }
    const source = readProseSourceSpec(markdown, node);
    const defLen = referenceDefinitions ? referenceDefinitions.length + 2 : 0;
    const text = defLen > 0 ? `${referenceDefinitions}\n\n${source.text}` : source.text;
    return defineLazySourceOffsets<Extract<MarkdownContainerBlock, { type: 'prose' }>>(
        { type: 'prose', sourceStart, markdown: text },
        () => materializeProseOffsets(source, defLen, sourceStart),
    );
}
