import type { MarkdownBlock, MarkdownTableAlignment } from "./markdownTypes";
import { parseMarkdownSpans } from "./parseMarkdownSpansCore";
import { portableMarkdownLinkPolicy, type MarkdownLinkPolicy } from './markdownLinkPolicyCore';

const MIN_CODE_FENCE_LENGTH = 3;
const MAX_CODE_FENCE_INDENT = 3;
const OPENING_CODE_FENCE_RE = /^( {0,3})(`{3,}|~{3,})(.*)$/;
const CLOSING_CODE_FENCE_RE = /^( {0,3})(`{3,}|~{3,})[ \t]*$/;
const TABLE_SEPARATOR_RE = /^[|\s\-:=]*$/;
const NUMBERED_LIST_RE = /^(\s*)(\d+)\.\s+(.*)$/;
const BULLET_LIST_RE = /^(\s*)-\s+(.*)$/;

/** A line that carries on the list item above it: indented, and not another list line, fence, table row or option. */
function isListItemContinuation(line: string): boolean {
    const trimmed = line.trim();
    if (trimmed.length === 0 || !/^\s{2,}\S/.test(line)) return false;
    if (NUMBERED_LIST_RE.test(line) || BULLET_LIST_RE.test(line)) return false;
    return !trimmed.startsWith('```') && !trimmed.startsWith('<') && !trimmed.includes('|');
}

type CodeFenceMarker = '`' | '~';

type OpeningCodeFence = {
    marker: CodeFenceMarker;
    length: number;
    indent: number;
    language: string | null;
};

function findFirstNonWhitespaceIndex(line: string): number {
    let i = 0;
    const len = line.length;
    while (i < len) {
        const c = line.charCodeAt(i);
        if (c !== 32 && c !== 9 && c !== 13 && c !== 12 && c !== 11 && c !== 160) break;
        i += 1;
    }
    return i;
}

function parseHeaderLevel(line: string): 1 | 2 | 3 | 4 | 5 | 6 | null {
    if (line.charCodeAt(0) !== 35) return null;
    let level = 1;
    while (level < 6 && line.charCodeAt(level) === 35) level += 1;
    return line.charCodeAt(level) === 32 ? (level as 1 | 2 | 3 | 4 | 5 | 6) : null;
}

function parseOpeningCodeFence(line: string): OpeningCodeFence | null {
    // Fast-reject lines whose first non-space character within indent 0..3 is neither ` nor ~.
    let i = 0;
    while (i < 3 && line.charCodeAt(i) === 32) i += 1;
    const markerCode = line.charCodeAt(i);
    if (markerCode !== 96 && markerCode !== 126) return null;

    const match = OPENING_CODE_FENCE_RE.exec(line);
    if (!match) return null;

    const indent = match[1].length;
    if (indent > MAX_CODE_FENCE_INDENT) return null;

    const fence = match[2];
    const marker = fence[0] as CodeFenceMarker;
    if (fence.length < MIN_CODE_FENCE_LENGTH) return null;

    const infoString = match[3].trim();
    if (marker === '`' && infoString.includes('`')) return null;

    return {
        marker,
        length: fence.length,
        indent,
        language: infoString || null,
    };
}

function isClosingCodeFence(line: string, openingFence: OpeningCodeFence): boolean {
    let i = 0;
    while (i < 3 && line.charCodeAt(i) === 32) i += 1;
    const expectedCode = openingFence.marker === '`' ? 96 : 126;
    if (line.charCodeAt(i) !== expectedCode) return false;

    const match = CLOSING_CODE_FENCE_RE.exec(line);
    if (!match) return false;

    const fence = match[2];
    return fence[0] === openingFence.marker && fence.length >= openingFence.length;
}

function removeCodeFenceContentIndent(line: string, indent: number): string {
    if (indent <= 0) return line;

    let removableSpaces = 0;
    while (removableSpaces < indent && line[removableSpaces] === ' ') {
        removableSpaces++;
    }
    return line.slice(removableSpaces);
}

export type MarkdownCodeSource = Readonly<{
    text: string;
    sourceOffsets: readonly number[];
    sourceEnds: readonly number[];
}>;

export type MarkdownTableCellSource = Readonly<{
    text: string;
    sourceOffsets: readonly number[];
    sourceEnds: readonly number[];
}>;

export type MarkdownTableSource = Readonly<{
    sourceEnd: number;
    headers: readonly MarkdownTableCellSource[];
    rows: readonly (readonly MarkdownTableCellSource[])[];
}>;

export type MarkdownImagePolicy = Readonly<{
    apply(markdown: string): string;
    split(markdown: string): readonly Readonly<{
        sourceStart: number;
        source: string;
        imageBlock?: Extract<MarkdownBlock, { type: 'image' }>;
    }>[];
}>;

// GFM: `\|` is a literal pipe inside a cell (code spans included); every other `|` delimits a cell.
function splitTableRowTexts(line: string): string[] {
    if (!line.includes('\\|')) {
        const raw = line.split('|');
        const cells = new Array<string>(raw.length);
        for (let i = 0; i < raw.length; i += 1) cells[i] = raw[i]!.trim();
        if (cells[0] === '') cells.shift();
        if (cells[cells.length - 1] === '') cells.pop();
        return cells;
    }
    const cells: string[] = [];
    let current = '';
    for (let index = 0; index < line.length; index++) {
        const char = line[index];
        if (char === '\\' && line[index + 1] === '|') {
            current += '|';
            index++;
            continue;
        }
        if (char === '|') {
            cells.push(current.trim());
            current = '';
            continue;
        }
        current += char;
    }
    cells.push(current.trim());
    if (cells[0] === '') cells.shift();
    if (cells[cells.length - 1] === '') cells.pop();
    return cells;
}

function splitTableRowCells(line: string, sourceStart: number): MarkdownTableCellSource[] {
    const cells: MarkdownTableCellSource[] = [];
    let current = '';
    let offsets: number[] = [];
    const appendCell = () => {
        const text = current.trim();
        const leading = current.length - current.trimStart().length;
        const sourceOffsets = offsets.slice(leading, leading + text.length);
        const sourceEnds = new Array<number>(sourceOffsets.length);
        for (let i = 0; i < sourceOffsets.length; i += 1) sourceEnds[i] = sourceOffsets[i]! + 1;
        cells.push({ text, sourceOffsets, sourceEnds });
        current = '';
        offsets = [];
    };
    for (let index = 0; index < line.length; index++) {
        const char = line[index];
        if (char === '\\' && line[index + 1] === '|') {
            current += '|';
            offsets.push(sourceStart + index + 1);
            index++;
            continue;
        }
        if (char === '|') {
            appendCell();
            continue;
        }
        current += char;
        offsets.push(sourceStart + index);
    }
    appendCell();
    // Only the leading/trailing delimiter artifacts are removed; interior empty cells remain.
    if (cells[0]?.text === '') cells.shift();
    if (cells[cells.length - 1]?.text === '') cells.pop();
    return cells;
}

function parseTableAlignment(separatorCell: string): MarkdownTableAlignment {
    const cell = separatorCell.trim();
    const startsWithColon = cell.startsWith(':');
    const endsWithColon = cell.endsWith(':');

    if (startsWithColon && endsWithColon) return 'center';
    if (startsWithColon) return 'left';
    if (endsWithColon) return 'right';
    return 'default';
}

function parseTable(
    lines: string[],
    startIndex: number,
    tableSourceStart: number,
    includeTableSources: boolean,
): { table: MarkdownBlock | null; nextIndex: number; source: MarkdownTableSource | null } {
    let index = startIndex;
    const tableLines: string[] = [];

    // Collect consecutive lines that contain pipe characters to identify potential table rows
    while (index < lines.length && lines[index].includes('|')) {
        tableLines.push(lines[index]);
        index++;
    }

    if (tableLines.length < 2) {
        return { table: null, nextIndex: startIndex, source: null };
    }

    // Validate that the second line is a separator containing dashes, which distinguishes tables from plain text
    const separatorLine = tableLines[1].trim();
    const isSeparator = separatorLine.includes('-') && TABLE_SEPARATOR_RE.test(separatorLine);

    if (!isSeparator) {
        return { table: null, nextIndex: startIndex, source: null };
    }

    // Extract header cells from the first line, trimming only leading/trailing pipe artifacts
    const headerSources = includeTableSources ? splitTableRowCells(tableLines[0], tableSourceStart) : null;
    const headers = headerSources ? headerSources.map((cell) => cell.text) : splitTableRowTexts(tableLines[0]);

    if (headers.length === 0) {
        return { table: null, nextIndex: startIndex, source: null };
    }

    const separatorCells = splitTableRowTexts(separatorLine);
    const alignments = headers.map((_, columnIndex) =>
        parseTableAlignment(separatorCells[columnIndex] ?? '')
    );

    // Extract data rows from remaining lines (skipping the separator line), preserving empty cells
    const rows: string[][] = [];
    const rowSources: MarkdownTableCellSource[][] | null = includeTableSources ? [] : null;
    let sourceStart = tableSourceStart + tableLines[0].length + tableLines[1].length + 2;
    for (let i = 2; i < tableLines.length; i++) {
        const rowLine = tableLines[i].trim();
        if (rowLine.startsWith('|')) {
            if (rowSources) {
                const cellSources = splitTableRowCells(tableLines[i], sourceStart);
                const rowCells = cellSources.map((cell) => cell.text);

                // Pad row to match header count (handles rows with fewer cells)
                while (rowCells.length < headers.length) {
                    rowCells.push('');
                    cellSources.push({ text: '', sourceOffsets: [], sourceEnds: [] });
                }

                // Include rows (even if all cells are empty, as long as they have pipe structure)
                rows.push(rowCells);
                rowSources.push(cellSources.slice(0, headers.length));
            } else {
                const rowCells = splitTableRowTexts(tableLines[i]);
                while (rowCells.length < headers.length) {
                    rowCells.push('');
                }
                rows.push(rowCells);
            }
        }
        sourceStart += tableLines[i].length + 1;
    }

    const table: MarkdownBlock = {
        type: 'table',
        headers,
        rows,
        alignments,
    };

    return {
        table,
        nextIndex: index,
        source: headerSources && rowSources ? { sourceEnd: sourceStart - 1, headers: headerSources, rows: rowSources } : null,
    };
}

/** Table cell mappings keyed by their block index in the canonical parser output. */
export function parseMarkdownTableSources(markdown: string, policy: MarkdownLinkPolicy = portableMarkdownLinkPolicy): ReadonlyMap<number, MarkdownTableSource> {
    return parseMarkdownBlockContent(markdown, {}, policy).tableSources;
}

/** Only a complete, dedicated option line is an interactive choice. */
export function readMarkdownOption(line: string): string | null {
    const trimmed = line.trim();
    if (
        trimmed.length >= 17
        && trimmed.charCodeAt(0) === 60
        && trimmed.startsWith('<option>')
        && trimmed.endsWith('</option>')
        && !trimmed.includes('\n')
    ) {
        return trimmed.slice(8, -9);
    }
    return null;
}

export function parseMarkdownBlock(
    markdown: string,
    options: Readonly<{ imagesEnabled?: boolean; optionsEnabled?: boolean }> = {},
    policy: MarkdownLinkPolicy = portableMarkdownLinkPolicy,
    imagePolicy?: MarkdownImagePolicy,
) {
    return parseMarkdownBlockContent(markdown, { ...options, includeTableSources: false }, policy, imagePolicy).blocks;
}

export function parseMarkdownCodeSources(markdown: string, policy: MarkdownLinkPolicy = portableMarkdownLinkPolicy): ReadonlyMap<number, MarkdownCodeSource> {
    return parseMarkdownBlockContent(markdown, { includeCodeSources: true, includeTableSources: false }, policy).codeSources;
}

export function parseMarkdownBlockContent(
    markdown: string,
    options: Readonly<{ includeCodeSources?: boolean; includeTableSources?: boolean; imagesEnabled?: boolean; optionsEnabled?: boolean }> = {},
    policy: MarkdownLinkPolicy = portableMarkdownLinkPolicy,
    imagePolicy?: MarkdownImagePolicy,
): Readonly<{
    blocks: MarkdownBlock[];
    tableSources: ReadonlyMap<number, MarkdownTableSource>;
    codeSources: ReadonlyMap<number, MarkdownCodeSource>;
}> {
    const includeCodeSources = options.includeCodeSources === true;
    const includeTableSources = options.includeTableSources !== false;
    const imagesEnabled = options.imagesEnabled === true && imagePolicy !== undefined;
    const optionsEnabled = options.optionsEnabled !== false;
    const blocks: MarkdownBlock[] = [];
    const tableSources = new Map<number, MarkdownTableSource>();
    const codeSources = new Map<number, MarkdownCodeSource>();
    const lines = markdown.split('\n');
    let lineOffsets: number[] | null = null;
    if (includeCodeSources || includeTableSources || imagesEnabled) {
        lineOffsets = new Array<number>(lines.length);
        let sourceOffset = 0;
        for (let i = 0; i < lines.length; i += 1) {
            lineOffsets[i] = sourceOffset;
            sourceOffset += lines[i]!.length + 1;
        }
    }
    const imageSources = imagesEnabled ? new Map(imagePolicy!.split(markdown)
        .filter(source => source.imageBlock).map(source => [source.sourceStart, source])) : null;
    const parseSpans = (text: string, header: boolean) => parseMarkdownSpans(
        imagesEnabled ? imagePolicy!.apply(text) : text, header, {}, undefined, policy,
    );
    let index = 0;
    outer: while (index < lines.length) {
        const line = lines[index]!;
        index++;

        // Headers
        const headerLevel = parseHeaderLevel(line);
        if (headerLevel !== null) {
            blocks.push({ type: 'header', level: headerLevel, content: parseSpans(line.slice(headerLevel + 1).trim(), true) });
            continue outer;
        }

        // Trim
        const trimmed = line.trim();

        if (imageSources !== null) {
            const imageSource = imageSources.get(lineOffsets![index - 1]!);
            if (imageSource?.imageBlock) {
                blocks.push(imageSource.imageBlock);
                index += imageSource.source.split('\n').length - 1;
                continue;
            }
        }

        // Code block
        const openingCodeFence = parseOpeningCodeFence(line);
        if (openingCodeFence) {
            const content: string[] = [];
            const sourceOffsets: number[] | null = includeCodeSources ? [] : null;
            let closed = false;
            while (index < lines.length) {
                const nextLine = lines[index]!;
                if (isClosingCodeFence(nextLine, openingCodeFence)) {
                    closed = true;
                    index++;
                    break;
                }
                const contentLine = removeCodeFenceContentIndent(nextLine, openingCodeFence.indent);
                if (sourceOffsets) {
                    if (content.length > 0) sourceOffsets.push(lineOffsets![index]! - 1);
                    const start = lineOffsets![index]! + nextLine.length - contentLine.length;
                    for (let offset = 0; offset < contentLine.length; offset++) sourceOffsets.push(start + offset);
                }
                content.push(contentLine);
                index++;
            }
            const contentString = content.join('\n');
            if (sourceOffsets) {
                const sourceEnds = new Array<number>(sourceOffsets.length);
                for (let i = 0; i < sourceOffsets.length; i += 1) sourceEnds[i] = sourceOffsets[i]! + 1;
                codeSources.set(blocks.length, { text: contentString, sourceOffsets, sourceEnds });
            }

            // A diagram needs its whole source; until the fence closes it reads as code.
            if (closed && openingCodeFence.language === 'mermaid') {
                blocks.push({ type: 'mermaid', content: contentString });
            } else {
                blocks.push({ type: 'code-block', language: openingCodeFence.language, content: contentString, ...(closed ? null : { unclosed: true as const }) });
            }
            continue;
        }

        if (trimmed.length === 0) {
            continue;
        }

        // Horizontal rule
        if (trimmed === '---') {
            blocks.push({ type: 'horizontal-rule' });
            continue;
        }

        // Options block
        if (optionsEnabled && trimmed.charCodeAt(0) === 60) {
            const hasOptionsWrapper = trimmed.startsWith('<options>');
            const firstOption = readMarkdownOption(trimmed);
            if (hasOptionsWrapper || firstOption !== null) {
                const items: string[] = firstOption === null ? [] : [firstOption];
                while (index < lines.length) {
                    const nextLine = lines[index]!;
                    if (nextLine.trim() === '</options>') {
                        index++;
                        break;
                    }
                    const option = readMarkdownOption(nextLine);
                    if (option !== null) {
                        items.push(option);
                    } else if (!hasOptionsWrapper) {
                        // Continuations have no enclosing block to delimit unrelated prose.
                        break;
                    }
                    index++;
                }
                if (items.length > 0) {
                    blocks.push({ type: 'options', items });
                }
                continue;
            }
        }

        const firstNonWs = findFirstNonWhitespaceIndex(line);
        const firstCode = line.charCodeAt(firstNonWs);

        // If it is a numbered list
        if (firstCode >= 48 && firstCode <= 57) {
            const numberedListMatch = NUMBERED_LIST_RE.exec(line);
            if (numberedListMatch) {
                const allLines = [{
                    depth: Math.floor(numberedListMatch[1]!.length / 2),
                    number: parseInt(numberedListMatch[2]!, 10),
                    content: numberedListMatch[3]!,
                }];
                while (index < lines.length) {
                    const nextLine = lines[index]!;
                    const nextMatch = NUMBERED_LIST_RE.exec(nextLine);
                    if (!nextMatch) {
                        if (!isListItemContinuation(nextLine)) break;
                        const last = allLines[allLines.length - 1]!;
                        last.content = `${last.content} ${nextLine.trim()}`;
                        index++;
                        continue;
                    }
                    allLines.push({
                        depth: Math.floor(nextMatch[1]!.length / 2),
                        number: parseInt(nextMatch[2]!, 10),
                        content: nextMatch[3]!,
                    });
                    index++;
                }
                blocks.push({
                    type: 'numbered-list',
                    items: allLines.map((l) => ({ depth: l.depth, number: l.number, spans: parseSpans(l.content, false) })),
                });
                continue;
            }
        }

        // If it is a list
        if (firstCode === 45) {
            const bulletListMatch = BULLET_LIST_RE.exec(line);
            if (bulletListMatch) {
                const allLines = [{ depth: Math.floor(bulletListMatch[1]!.length / 2), content: bulletListMatch[2]! }];
                while (index < lines.length) {
                    const nextLine = lines[index]!;
                    const nextMatch = BULLET_LIST_RE.exec(nextLine);
                    if (!nextMatch) {
                        if (!isListItemContinuation(nextLine)) break;
                        const last = allLines[allLines.length - 1]!;
                        last.content = `${last.content} ${nextLine.trim()}`;
                        index++;
                        continue;
                    }
                    allLines.push({ depth: Math.floor(nextMatch[1]!.length / 2), content: nextMatch[2]! });
                    index++;
                }
                blocks.push({
                    type: 'list',
                    items: allLines.map((l) => ({ depth: l.depth, spans: parseSpans(l.content, false) })),
                });
                continue;
            }
        }

        // Check for table
        if (trimmed.includes('|') && !trimmed.startsWith('```')) {
            const { table, nextIndex, source } = parseTable(
                lines,
                index - 1,
                lineOffsets ? lineOffsets[index - 1]! : 0,
                includeTableSources,
            );
            if (table) {
                if (source) tableSources.set(blocks.length, source);
                blocks.push(table);
                index = nextIndex;
                continue outer;
            }
        }

        // Fallback
        blocks.push({ type: 'text', content: parseSpans(trimmed, false) });
    }
    return { blocks, tableSources, codeSources };
}
