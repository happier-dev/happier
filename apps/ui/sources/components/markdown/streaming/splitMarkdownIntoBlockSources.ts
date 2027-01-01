import { parseMarkdownSyntax } from '../markdownSyntax';
import { readMarkdownReferenceDefinitions } from '../markdownReferenceSyntax';
import type { MarkdownBlock } from '../parseMarkdown';
import { MARKDOWN_OPTIONS_CLOSE, MARKDOWN_OPTIONS_OPEN, readMarkdownOption } from '../markdownOptions';
import { containsMarkdownCode, readMarkdownCodeBlock, readMarkdownContainerBlock, type MarkdownContainerBlock } from './readMarkdownContainerBlock';
import { readIncompleteMarkdownBlockKind, type IncompleteMarkdownBlockKind } from './isIncompleteMarkdownBlockSource';
import { parseMarkdownSpans } from '../parseMarkdownSpans';
import { applyEnrichedMarkdownImagePolicy } from '../enriched/enrichedMarkdownLinkHandling';
import { isStreamingIncompleteLinkHref } from './streamingMarkdownRepairConfig';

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

export function markdownReferenceDefinitionPrefix(definitions: string): string {
    return definitions ? `${definitions}\n\n` : '';
}

function findOptionsContinuation(markdown: string, opener: ReturnType<typeof parseMarkdownSyntax>['topNode']) {
    for (let node = opener.nextSibling; node; node = node.nextSibling) {
        const lines = markdown.slice(node.from, node.to).trimEnd().split('\n');
        const close = lines.findIndex((line) => line.trim() === MARKDOWN_OPTIONS_CLOSE);
        const choices = close < 0 ? lines : lines.slice(0, close);
        if (choices.some((line) => line.trim() && readMarkdownOption(line) === null)) break;
        // An HTML block can also contain prose after the closing tag. Keep that
        // source for the block renderer, as with a wrapper without blank lines.
        if (close >= 0) return node.name === 'HTMLBlock' ? node : null;
    }
    return null;
}

/** One grammar owns boundaries for both grouped rendering and source-range measurement. */
export function splitMarkdownIntoBlockSources(markdown: string): MarkdownBlockSource[] {
    const tree = parseMarkdownSyntax(markdown);
    const referenceDefinitions = readMarkdownReferenceDefinitions(markdown, tree);
    const sources: MarkdownBlockSource[] = [];
    for (let node = tree.topNode.firstChild; node; node = node.nextSibling) {
        if (node.name === 'LinkReference') continue;
        const sourceStart = markdown.lastIndexOf('\n', node.from - 1) + 1;
        let source = markdown.slice(sourceStart, node.to);
        let lastNode = node;
        let incompleteKind = node.name === 'FencedCode' ? null : readIncompleteMarkdownBlockKind(source);
        if (node.name === 'HTMLBlock' && incompleteKind === 'options' && source.split('\n', 1)[0]?.trim() === MARKDOWN_OPTIONS_OPEN) {
            // Markdown splits HTML at a blank line. Rejoin a complete choice wrapper only when
            // the following blocks contain dedicated option lines and its closing tag.
            const continuation = findOptionsContinuation(markdown, node);
            if (continuation) {
                source = markdown.slice(sourceStart, continuation.to);
                lastNode = continuation;
                incompleteKind = null;
            }
        }
        const imageBlock = readImageParagraph(markdown, node);
        sources.push({
            index: sources.length,
            source,
            sourceStart,
            blockType: node.name,
            referenceDefinitions,
            // The fence parser marks an unclosed code block itself.
            incompleteKind,
            ...(imageBlock ? { imageBlock } : {}),
            ...((node.name === 'BulletList' || node.name === 'OrderedList' || node.name === 'Blockquote') && containsMarkdownCode(node)
                ? { container: readMarkdownContainerBlock(markdown, node, referenceDefinitions) } : null),
            ...(node.name === 'CodeBlock' ? { codeBlock: readMarkdownCodeBlock(markdown, node) } : null),
        });
        node = lastNode;
    }
    return sources;
}
