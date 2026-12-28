import { parser, GFM } from '@lezer/markdown';
import type { MarkdownBlock } from '../parseMarkdown';
import { containsMarkdownCode, readMarkdownCodeBlock, readMarkdownContainerBlock, type MarkdownContainerBlock } from './readMarkdownContainerBlock';
import { readIncompleteMarkdownBlockKind, type IncompleteMarkdownBlockKind } from './isIncompleteMarkdownBlockSource';
import { parseMarkdownSpans } from '../parseMarkdownSpans';
import { applyEnrichedMarkdownImagePolicy } from '../enriched/enrichedMarkdownLinkHandling';
import { isStreamingIncompleteLinkHref } from './streamingMarkdownRepairConfig';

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

export type MarkdownBlockSource = Readonly<{
    index: number;
    source: string;
    sourceStart: number;
    blockType: string;
    referenceDefinitions: string;
    incompleteKind: IncompleteMarkdownBlockKind | null;
    container?: MarkdownContainerBlock;
    codeBlock?: MarkdownBlock;
    imageBlock?: Extract<MarkdownBlock, { type: 'image' }>;
}>;

function readImageParagraph(markdown: string, node: ReturnType<typeof parseMarkdownSyntax>['topNode']): Extract<MarkdownBlock, { type: 'image' }> | null {
    if (node.name !== 'Paragraph') return null;
    const image = node.firstChild;
    if (image?.name !== 'Image' || image.nextSibling || markdown.slice(node.from, image.from).trim() || markdown.slice(image.to, node.to).trim()) return null;
    const destination = image.getChild('URL');
    const marks = image.getChildren('LinkMark');
    if (!destination || marks.length < 2) return null;
    const imageDestination = markdown.slice(destination.from, destination.to).replace(/^<(.*)>$/, '$1').replace(/\\([\\()])/g, '$1');
    if (isStreamingIncompleteLinkHref(imageDestination)) return null;
    const altMarkdown = markdown.slice(marks[0]!.to, marks[1]!.from);
    const alt = parseMarkdownSpans(applyEnrichedMarkdownImagePolicy(altMarkdown), false).map(span => span.text).join('');
    return {
        type: 'image', alt,
        destination: imageDestination,
    };
}

type SyntaxNode = ReturnType<typeof parseMarkdownSyntax>['topNode'];

function readReferenceDefinitionNodes(tree: ReturnType<typeof parseMarkdownSyntax>): SyntaxNode[] {
    const definitions: SyntaxNode[] = [];
    tree.iterate({ enter(node) {
        if (node.name === 'LinkReference') definitions.push(node.node);
    } });
    return definitions;
}

/** Reference definitions belong to the document, including when its prose is rendered in separate runs. */
export function readMarkdownReferenceDefinitions(markdown: string, tree = parseMarkdownSyntax(markdown)): string {
    const definitions: string[] = [];
    for (const node of readReferenceDefinitionNodes(tree)) {
        // Container markers are grammar tokens, not part of a global definition.
        let cursor = node.from;
        let definition = '';
        for (const marker of node.getChildren('QuoteMark')) {
            definition += markdown.slice(cursor, marker.from);
            cursor = marker.to;
        }
        definitions.push(definition + markdown.slice(cursor, node.to));
    }
    return definitions.join('\n');
}

function referenceKey(label: string): string {
    return label.trim().replace(/\s+/gu, ' ').toUpperCase();
}

export function readMarkdownReferenceDestination(
    source: string, node: SyntaxNode, labelStart: number, labelEnd: number, destinations: ReadonlyMap<string, string>,
): string | undefined {
    const reference = node.getChild('LinkLabel');
    const label = reference && reference.to - reference.from > 2
        ? source.slice(reference.from + 1, reference.to - 1) : source.slice(labelStart, labelEnd);
    return destinations.get(referenceKey(label));
}

/** Lezer reads any bracketed words as a link; only a label defined in the document is one. */
export function readMarkdownReferenceDestinations(
    markdown: string, tree: ReturnType<typeof parseMarkdownSyntax>,
): ReadonlyMap<string, string> {
    const destinations = new Map<string, string>();
    if (!markdown.includes(']:')) return destinations;
    for (const node of readReferenceDefinitionNodes(tree)) {
        const label = node.getChild('LinkLabel');
        const url = node.getChild('URL');
        if (!label || !url) continue;
        const key = referenceKey(markdown.slice(label.from + 1, label.to - 1));
        if (!destinations.has(key)) destinations.set(key, markdown.slice(url.from, url.to).replace(/^<(.*)>$/u, '$1'));
    }
    return destinations;
}

export function markdownReferenceDefinitionPrefix(definitions: string): string {
    return definitions ? `${definitions}\n\n` : '';
}

/** One grammar owns boundaries for both grouped rendering and source-range measurement. */
export function splitMarkdownIntoBlockSources(markdown: string): MarkdownBlockSource[] {
    const tree = parseMarkdownSyntax(markdown);
    const referenceDefinitions = readMarkdownReferenceDefinitions(markdown, tree);
    const sources: MarkdownBlockSource[] = [];
    for (let node = tree.topNode.firstChild; node; node = node.nextSibling) {
        if (node.name === 'LinkReference') continue;
        const sourceStart = markdown.lastIndexOf('\n', node.from - 1) + 1;
        const source = markdown.slice(sourceStart, node.to);
        const imageBlock = readImageParagraph(markdown, node);
        sources.push({
            index: sources.length,
            source,
            sourceStart,
            blockType: node.name,
            referenceDefinitions,
            // The fence parser marks an unclosed code block itself.
            incompleteKind: node.name === 'FencedCode' ? null : readIncompleteMarkdownBlockKind(source),
            ...(imageBlock ? { imageBlock } : {}),
            ...((node.name === 'BulletList' || node.name === 'OrderedList' || node.name === 'Blockquote') && containsMarkdownCode(node)
                ? { container: readMarkdownContainerBlock(markdown, node, referenceDefinitions) } : null),
            ...(node.name === 'CodeBlock' ? { codeBlock: readMarkdownCodeBlock(markdown, node) } : null),
        });
    }
    return sources;
}
