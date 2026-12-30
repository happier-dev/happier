import { markdownLineContentEnd } from '../markdownLineContent';
import { readMarkdownSpecialCodeSources, type MarkdownContainerBlock } from '../streaming/readMarkdownContainerBlock';
import type { MarkdownSpan } from '@/components/markdown/parseMarkdown';
import { parseMarkdownSpans } from '../parseMarkdownSpans';
import { applyMarkdownEntityEdits, hasMarkdownEntity, readMarkdownEntityEdits, type MarkdownEntityEdit } from '../markdownEntities';
import { normalizeInlineCodeText } from '../parseMarkdownSpansCore';
import { markdownUiLinkPolicy } from '../enriched/enrichedMarkdownLinkHandling';
import { readInlineCodeMarkdownLink, type MarkdownLinkNormalizationOptions } from '../markdownLinkPolicyCore';
import { parseMarkdownTableSources } from '@/components/markdown/parseMarkdownBlock';
import { parseMarkdownSyntax } from '@/components/markdown/markdownSyntax';
import { createMarkdownReferenceSyntax, readMarkdownReferenceDestination, readMarkdownReferenceDestinations } from '../markdownReferenceSyntax';
import { splitMarkdownRenderSegments } from '@/components/markdown/rendering/splitMarkdownRenderSegments';
import { scanInlineReferenceTokensV1 } from '@happier-dev/protocol/runtime/input/inlineReferenceTokenV1';

type SyntaxNode = ReturnType<typeof parseMarkdownSyntax>['topNode'];

export type FindDisplayText = Readonly<{
    text: string;
    sourceOffsets: readonly number[];
    sourceEnds: readonly number[];
    /** A known displayable body was omitted; callers must retain partial coverage. */
    incomplete?: true;
}>;

export type TranscriptFindMarkdownSpan = FindDisplayText & Readonly<{
    styles: MarkdownSpan['styles'];
    url: string | null;
}>;

export function projectPlainFindText(text: string, sourceStart = 0): FindDisplayText {
    return {
        text,
        sourceOffsets: Array.from({ length: text.length }, (_, index) => sourceStart + index),
        sourceEnds: Array.from({ length: text.length }, (_, index) => sourceStart + index + 1),
    };
}

function projectEntityFindText(text: string, start: number, edits?: readonly MarkdownEntityEdit[]): FindDisplayText {
    if (!edits?.length) return projectPlainFindText(text, start);
    const sourceOffsets: number[] = [];
    const sourceEnds: number[] = [];
    let cursor = start;
    const appendLiteral = (end: number) => {
        while (cursor < end) {
            sourceOffsets.push(cursor);
            sourceEnds.push(++cursor);
        }
    };
    for (const edit of edits) {
        appendLiteral(edit.start);
        for (let index = 0; index < edit.text.length; index++) {
            sourceOffsets.push(edit.start);
            sourceEnds.push(edit.end);
        }
        cursor = edit.end;
    }
    appendLiteral(cursor + text.length - sourceOffsets.length);
    return { text, sourceOffsets, sourceEnds };
}

/** Rebase an existing display projection through grammar-owned decontainerization. */
export function projectFindTextThroughSourceOffsets(leaf: FindDisplayText, sourceOffsets: readonly number[], localStart = 0): FindDisplayText {
    return {
        ...leaf,
        sourceOffsets: leaf.sourceOffsets.map(offset => sourceOffsets[localStart + offset]!),
        sourceEnds: leaf.sourceEnds.map(end => sourceOffsets[localStart + end - 1]! + 1),
    };
}

export function projectFindTextThroughSourceMap<T extends FindDisplayText>(
    leaf: T,
    sourceOffset: (offset: number) => number,
    localStart = 0,
): T {
    return {
        ...leaf,
        sourceOffsets: leaf.sourceOffsets.map(offset => sourceOffset(localStart + offset)),
        sourceEnds: leaf.sourceEnds.map(end => sourceOffset(localStart + end)),
    };
}

const hiddenMarks = new Set([
    'HeaderMark', 'EmphasisMark', 'StrikethroughMark', 'CodeMark', 'LinkMark',
    'LinkLabel', 'LinkTitle', 'ListMark', 'QuoteMark', 'TaskMarker',
]);

type MarkdownFindSpan = TranscriptFindMarkdownSpan & Readonly<{ joinsListItems?: true }>;

function isListNode(node: SyntaxNode | null): boolean {
    return node?.name === 'BulletList' || node?.name === 'OrderedList';
}

/** Display leaves use the rendering boundary's existing grammar, not a second Markdown parser. */
function projectMarkdownFindDisplay(markdown: string, options?: MarkdownLinkNormalizationOptions): readonly MarkdownFindSpan[] {
    const spans: MarkdownFindSpan[] = [];
    const append = (text: string, start: number, styles: MarkdownSpan['styles'] = [], url: string | null = null) => {
        if (text.length > 0) spans.push({ ...projectPlainFindText(text, start), styles, url });
    };
    const separator = (offset: number, joinsListItems = false) => {
        if (spans.length === 0 || spans[spans.length - 1]!.text.endsWith('\n')) return;
        spans.push({ ...projectPlainFindText('\n', offset), styles: [], url: null,
            ...(joinsListItems ? { joinsListItems: true } : null) });
    };
    let entityEdits: readonly MarkdownEntityEdit[] = [];
    let nextEntity = 0;
    const appendSourceText = (source: string, from: number, to: number, base: number, styles: MarkdownSpan['styles'], url: string | null | undefined) => {
        const raw = source.slice(from, to);
        const first = nextEntity;
        while (entityEdits[nextEntity] && entityEdits[nextEntity]!.end <= to) nextEntity++;
        if (first === nextEntity) {
            append(raw, base + from, styles, url);
            return;
        }
        const edits = entityEdits.slice(first, nextEntity).filter(edit => edit.start >= from)
            .map(edit => ({ ...edit, start: base + edit.start, end: base + edit.end }));
        const text = applyMarkdownEntityEdits(raw, edits, undefined, base + from);
        if (text) spans.push({ ...projectEntityFindText(text, base + from, edits), styles, url: url ?? null });
    };
    const appendText = (source: string, from: number, to: number, base: number, styles: MarkdownSpan['styles'], url: string | null | undefined) => {
        let cursor = from;
        while (cursor < to) {
            if (cursor > 0 && source[cursor - 1] === '\n') {
                while (cursor < to && /[ \t]/.test(source[cursor]!)) cursor++;
            }
            const newline = source.indexOf('\n', cursor);
            if (newline < 0 || newline >= to) {
                appendSourceText(source, cursor, to, base, styles, url);
                return;
            }
            let lineEnd = markdownLineContentEnd(source, newline);
            while (lineEnd > cursor && /[ \t]/.test(source[lineEnd - 1]!)) lineEnd--;
            appendSourceText(source, cursor, lineEnd, base, styles, url);
            append('\n', base + newline, styles, url);
            cursor = newline + 1;
        }
    };
    let referenceDestinations: ReadonlyMap<string, string>;
    const visit = (node: SyntaxNode, source: string, base: number, styles: MarkdownSpan['styles'] = [], url?: string | null): void => {
        if (hiddenMarks.has(node.name) || node.name === 'LinkReference' || node.name === 'HorizontalRule') return;
        if (node.name === 'Escape') {
            append(source.slice(node.from + 1, node.to), base + node.from + 1, styles, url);
            return;
        }
        if (node.name === 'HardBreak') {
            append('\n', base + node.to - 1, styles, url);
            return;
        }
        if (node.name === 'InlineCode') {
            const marks = node.getChildren('CodeMark');
            const from = marks[0]?.to ?? node.from;
            const to = marks[marks.length - 1]?.from ?? node.to;
            const rawCode = source.slice(from, to);
            const { text, leadingPadding } = normalizeInlineCodeText(rawCode);
            const target = url === undefined ? readInlineCodeMarkdownLink(rawCode, options ?? {}, markdownUiLinkPolicy) : url;
            append(text, base + from + leadingPadding, [...styles, 'code'], target);
            return;
        }
        if (node.name === 'StrongEmphasis') styles = [...styles, 'bold'];
        if (node.name === 'Emphasis') styles = [...styles, 'italic'];
        if (node.name === 'Strikethrough') styles = [...styles, 'strikethrough'];
        if (node.name === 'Link' || node.name === 'Image') {
            const marks = node.getChildren('LinkMark');
            const start = marks[0]?.to ?? node.from;
            const end = marks[1]?.from ?? node.to;
            const destination = node.getChild('URL');
            const referenceUrl = !destination && marks.length === 2
                ? readMarkdownReferenceDestination(source, node, start, end, referenceDestinations) : undefined;
            if (!destination && marks.length === 2 && referenceUrl === undefined) {
                appendText(source, node.from, start, base, styles, url);
                visitRange(node, source, base, start, end, styles, url);
                appendText(source, end, node.to, base, styles, url);
                return;
            }
            const linkUrl = node.name === 'Link'
                ? destination ? source.slice(destination.from, destination.to) : referenceUrl ?? null : null;
            visitRange(node, source, base, start, end, styles, linkUrl);
            return;
        }
        if (node.name === 'Autolink') {
            const destination = node.getChild('URL');
            if (destination) append(source.slice(destination.from, destination.to), base + destination.from, styles, source.slice(destination.from, destination.to));
            return;
        }
        const list = isListNode(node);
        if (list || node.name === 'Document') {
            for (let child = node.firstChild; child; child = child.nextSibling) {
                if (child.name === 'LinkReference' || child.name === 'HorizontalRule') continue;
                const previous = child.prevSibling;
                const joinsListItems = previous !== null && (list || (isListNode(child) && isListNode(previous)));
                separator(base + child.from, joinsListItems);
                visit(child, source, base, styles, url);
            }
            return;
        }
        if ((node.name === 'Blockquote' || node.name === 'ListItem') && node.getChild('Paragraph')) {
            for (let child = node.firstChild; child; child = child.nextSibling) {
                if (hiddenMarks.has(child.name)) continue;
                separator(base + child.from, node.name === 'ListItem' && isListNode(child));
                visit(child, source, base, styles, url);
            }
            return;
        }
        let displayEnd = node.to;
        if (node.name === 'Paragraph' || node.name.includes('Heading')) {
            // md4c excludes trailing block whitespace from displayed text leaves.
            while (displayEnd > node.from && /[ \t]/.test(source[displayEnd - 1]!)) displayEnd--;
        }
        visitRange(node, source, base, node.from, displayEnd, styles, url);
    };
    const visitRange = (node: SyntaxNode, source: string, base: number, start: number, end: number, styles: MarkdownSpan['styles'], url: string | null | undefined) => {
        let cursor = start;
        const structural = node.name.startsWith('ATXHeading') || node.name === 'ListItem' || node.name === 'Task' || node.name === 'Blockquote';
        for (let child = node.firstChild; child; child = child.nextSibling) {
            if (child.to <= start || child.from >= end) continue;
            if (child.from > cursor) {
                let gapStart = cursor;
                let gapEnd = Math.min(child.from, end);
                const previousMark = child.prevSibling?.name;
                if ((structural && cursor === start) || previousMark === 'HeaderMark' || previousMark === 'ListMark' || previousMark === 'QuoteMark' || previousMark === 'TaskMarker') {
                    while (gapStart < gapEnd && /[ \t]/.test(source[gapStart]!)) gapStart++;
                }
                if (child.name === 'HeaderMark') {
                    while (gapEnd > gapStart && /\s/.test(source[gapEnd - 1]!)) gapEnd--;
                }
                appendText(source, gapStart, gapEnd, base, styles, url);
            }
            visit(child, source, base, styles, url);
            cursor = Math.max(cursor, child.to);
        }
        if (cursor < end) {
            let from = cursor;
            const previousMark = node.lastChild?.name;
            if ((structural && cursor === start) || previousMark === 'HeaderMark' || previousMark === 'ListMark' || previousMark === 'QuoteMark' || previousMark === 'TaskMarker') {
                while (from < end && /[ \t]/.test(source[from]!)) from++;
            }
            appendText(source, from, end, base, styles, url);
        }
    };

    for (const segment of splitMarkdownRenderSegments({ markdown, streamingMode: 'static' })) {
        separator(segment.sourceStart);
        const firstSpan = spans.length;
        const restoreSources = () => {
            const offset = segment.sourceOffset;
            if (!offset) return;
            for (let index = firstSpan; index < spans.length; index += 1) {
                spans[index] = projectFindTextThroughSourceMap(spans[index]!, offset, -segment.sourceStart);
            }
        };
        if (segment.type === 'enriched-markdown') {
            const renderMarkdown = segment.renderMarkdown ?? segment.markdown;
            const definitionPrefixLength = renderMarkdown.length - segment.markdown.length;
            const originalTree = parseMarkdownSyntax(renderMarkdown);
            referenceDestinations = readMarkdownReferenceDestinations(renderMarkdown, originalTree);
            const tree = referenceDestinations.size > 0
                ? parseMarkdownSyntax(renderMarkdown, createMarkdownReferenceSyntax(referenceDestinations))
                : originalTree;
            entityEdits = hasMarkdownEntity(renderMarkdown) ? readMarkdownEntityEdits(renderMarkdown, tree)
                .filter(edit => edit.text !== renderMarkdown.slice(edit.start, edit.end)) : [];
            nextEntity = 0;
            visit(tree.topNode, renderMarkdown, segment.sourceStart - definitionPrefixLength);
            restoreSources();
            continue;
        }
        if (segment.type === 'container-block') {
            const visitContainer = (block: MarkdownContainerBlock): void => {
                if (block.type === 'code') {
                    if (block.block.type !== 'code-block') return;
                    separator(block.sourceStart);
                    spans.push({ text: block.block.content, sourceOffsets: block.sourceOffsets,
                        sourceEnds: block.sourceOffsets.map(offset => offset + 1), styles: ['code'], url: null });
                } else if (block.type === 'prose') {
                    separator(block.sourceStart);
                    for (const span of projectMarkdownFindSpans(block.markdown, options)) {
                        spans.push({ ...span, ...projectFindTextThroughSourceOffsets(span, block.sourceOffsets) });
                    }
                } else if (block.type === 'quote') block.children.forEach(visitContainer);
                else block.items.forEach(item => item.children.forEach(visitContainer));
            };
            visitContainer(segment.container);
            continue;
        }
        const codeSources = segment.blocks.some(block => block.type === 'code-block')
            ? readMarkdownSpecialCodeSources(segment.markdown, parseMarkdownSyntax(segment.markdown).topNode.firstChild) : null;
        const tableSources = segment.blocks.some((block) => block.type === 'table')
            ? parseMarkdownTableSources(segment.markdown)
            : undefined;
        let sourceCursor = 0;
        const appendSpecial = (text: string, styles: MarkdownSpan['styles'] = []) => {
            let found = segment.markdown.indexOf(text, sourceCursor);
            if (found < 0) found = sourceCursor;
            append(text, segment.sourceStart + found, styles);
            sourceCursor = found + text.length;
        };
        for (const [blockIndex, block] of segment.blocks.entries()) {
            if (block.type === 'code-block') {
                const projection = codeSources!.get(blockIndex)!;
                spans.push({ text: block.content, styles: ['code'], url: null,
                    sourceOffsets: projection.sourceOffsets.map(offset => segment.sourceStart + offset),
                    sourceEnds: projection.sourceEnds.map(end => segment.sourceStart + end) });
            } else if (block.type === 'mermaid') {
                // Diagrams are non-text media, including their error-source fallback.
                continue;
            } else if (block.type === 'text' || block.type === 'header') {
                for (const span of block.content) appendSpecial(span.text, span.styles);
            } else if (block.type === 'options') {
                for (const item of block.items) {
                    separator(segment.sourceStart + sourceCursor);
                    appendSpecial(item);
                }
            } else if (block.type === 'list' || block.type === 'numbered-list') {
                for (const item of block.items) {
                    separator(segment.sourceStart + sourceCursor);
                    for (const span of item.spans) appendSpecial(span.text, span.styles);
                }
            } else if (block.type === 'table') {
                const table = tableSources!.get(blockIndex)!;
                for (const row of [table.headers, ...table.rows]) {
                    separator(segment.sourceStart + sourceCursor);
                    for (const cell of row) {
                        separator(segment.sourceStart + sourceCursor);
                        for (const span of projectMarkdownTableCellSpans(cell.text, options)) {
                            spans.push({
                                ...span,
                                sourceOffsets: span.sourceOffsets.map((offset) => segment.sourceStart + cell.sourceOffsets[offset]!),
                                sourceEnds: span.sourceEnds.map((end) => segment.sourceStart + cell.sourceEnds[end - 1]!),
                            });
                        }
                        sourceCursor = cell.sourceEnds[cell.sourceEnds.length - 1] ?? sourceCursor;
                    }
                }
                sourceCursor = table.sourceEnd;
            }
        }
        restoreSources();
    }
    return spans;
}

export function projectMarkdownTableCellSpans(
    markdown: string,
    options?: MarkdownLinkNormalizationOptions,
): readonly TranscriptFindMarkdownSpan[] {
    const spans: TranscriptFindMarkdownSpan[] = [];
    parseMarkdownSpans(markdown, false, options, (span, sourceStart, entityEdits) => {
        spans.push(projectReadableInlineReferenceFindText({ ...span, ...projectEntityFindText(span.text, sourceStart, entityEdits) }));
    });
    return spans;
}

export function projectMarkdownFindSpans(markdown: string, options?: MarkdownLinkNormalizationOptions): readonly MarkdownFindSpan[] {
    return projectMarkdownFindDisplay(markdown, options).map(projectReadableInlineReferenceFindText);
}

/** Literal code can contain a full token. Keep its label and original source mapping. */
export function projectReadableInlineReferenceFindText<T extends FindDisplayText>(span: T): T {
    const tokens = scanInlineReferenceTokensV1(span.text);
    if (tokens.length === 0) return span;
    const indices: number[] = [];
    const chunks: string[] = [];
    let cursor = 0;
    for (const token of tokens) {
        chunks.push(span.text.slice(cursor, token.start), token.label);
        for (let index = cursor; index < token.start; index++) indices.push(index);
        let labelCursor = token.start + 1;
        for (let index = 0; index < token.label.length; index++) {
            if (span.text[labelCursor] === '\\' && /[\\[\]]/.test(span.text[labelCursor + 1] ?? '')) labelCursor++;
            indices.push(labelCursor++);
        }
        cursor = token.end;
    }
    chunks.push(span.text.slice(cursor));
    for (let index = cursor; index < span.text.length; index++) indices.push(index);
    return { ...span, text: chunks.join(''), sourceOffsets: indices.map(index => span.sourceOffsets[index]!),
        sourceEnds: indices.map(index => span.sourceEnds[index]!) };
}

export function projectMarkdownFindText(
    markdown: string,
    options?: Readonly<{ includeListItemJoins: true }>,
): FindDisplayText & Readonly<{ listItemJoins?: ReadonlySet<number> }> {
    const spans = projectMarkdownFindSpans(markdown);
    const listItemJoins = options?.includeListItemJoins ? new Set<number>() : undefined;
    let length = 0;
    const text = spans.map(span => {
        if (span.joinsListItems) listItemJoins?.add(length);
        length += span.text.length;
        return span.text;
    }).join('');
    return {
        text,
        sourceOffsets: spans.flatMap((span) => span.sourceOffsets),
        sourceEnds: spans.flatMap((span) => span.sourceEnds),
        ...(listItemJoins?.size ? { listItemJoins } : null),
    };
}
