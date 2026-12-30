import * as React from 'react';
import { Platform } from 'react-native';
import { EnrichedMarkdownTextAdapter } from '../enriched/EnrichedMarkdownTextAdapter';
import { MarkdownBlockView } from '../MarkdownBlockView';
import type { MarkdownBlock, MarkdownSpan } from '../parseMarkdown';
import { parseMarkdownSyntax } from '../markdownSyntax';
import { markdownReferenceDefinitionPrefix } from '../streaming/splitMarkdownIntoBlockSources';
import { readMarkdownReferenceDefinitions } from '../markdownReferenceSyntax';
import { projectFindTextThroughSourceMap, projectFindTextThroughSourceOffsets, projectMarkdownFindSpans } from '@/components/markdown/rendering/markdownFindProjection';
import type { FindTextRange } from '@happier-dev/plugin-ui/presentation';
import { markdownProfileToLegacyVariant } from './MarkdownRenderingProfile';
import { MarkdownFindDecorationContext, projectLeafRanges } from './MarkdownFindDecorationContext';
import { MarkdownWorkspaceFileLinksContext } from './MarkdownLinkPolicyContext';
import type { MarkdownView } from '../MarkdownView';

type SyntaxNode = ReturnType<typeof parseMarkdownSyntax>['topNode'];

type Props = Pick<React.ComponentProps<typeof MarkdownView>, 'onOptionPress' | 'onOptionLongPress' | 'onLinkPress' | 'textStyle' | 'inlineReferences'> & Readonly<{
    markdown: string;
    renderMarkdown?: string;
    contextMenuItems?: React.ComponentProps<typeof EnrichedMarkdownTextAdapter>['contextMenuItems'];
    sourceStart: number;
    ranges: readonly FindTextRange[];
    sourceOffsets?: readonly number[];
    sourceOffset?: (offset: number) => number;
    profile: NonNullable<React.ComponentProps<typeof MarkdownView>['profile']>;
    selectable: boolean;
    first: boolean;
    last: boolean;
    agentTexMath: boolean;
}>;

/** The native enriched API has no character decoration. Reuse the React block renderer
 * with leaves from the incumbent grammar while Find is active, including nested spans. */
export function MarkdownFindFallback(props: Props) {
    const workspaceFileLinks = React.useContext(MarkdownWorkspaceFileLinksContext);
    const prepared = React.useMemo(() => {
        const decorations = new Map<MarkdownSpan, readonly FindTextRange[]>();
        const tree = parseMarkdownSyntax(props.markdown);
        const referencePrefix = props.renderMarkdown !== undefined
            ? props.renderMarkdown.slice(0, props.renderMarkdown.length - props.markdown.length)
            : props.markdown.includes(']:') ? markdownReferenceDefinitionPrefix(readMarkdownReferenceDefinitions(props.markdown, tree)) : '';
        const spansAt = (start: number, end: number): MarkdownSpan[] => {
            const leaves = projectMarkdownFindSpans(referencePrefix + props.markdown.slice(start, end), { workspaceFileLinks });
            const localStart = start - referencePrefix.length;
            return leaves.map((leaf) => {
                const span: MarkdownSpan = { text: leaf.text, styles: leaf.styles, url: leaf.url };
                const projection = props.sourceOffsets ? projectFindTextThroughSourceOffsets(leaf, props.sourceOffsets, localStart)
                    : props.sourceOffset ? projectFindTextThroughSourceMap(leaf, props.sourceOffset, localStart) : leaf;
                decorations.set(span, projectLeafRanges(projection, projection === leaf ? props.sourceStart + localStart : 0, props.ranges));
                return span;
            });
        };
        const blocks: MarkdownBlock[] = [];
        const visit = (node: SyntaxNode) => {
            if (node.name === 'LinkReference') return;
            if (node.name === 'BulletList' || node.name === 'OrderedList') {
                const items: { depth: number; number: number; spans: MarkdownSpan[] }[] = [];
                const collect = (list: SyntaxNode, depth: number) => {
                    for (let item = list.firstChild; item; item = item.nextSibling) {
                        if (item.name !== 'ListItem') continue;
                        const content: MarkdownSpan[] = [];
                        for (let child = item.firstChild; child; child = child.nextSibling) {
                            if (child.name === 'ListMark') continue;
                            if (child.name === 'BulletList' || child.name === 'OrderedList') continue;
                            content.push(...spansAt(child.from, child.to));
                        }
                        const marker = item.getChild('ListMark');
                        items.push({ depth, number: marker ? Number.parseInt(props.markdown.slice(marker.from, marker.to), 10) || 1 : 1, spans: content });
                        for (let child = item.firstChild; child; child = child.nextSibling) {
                            if (child.name === 'BulletList' || child.name === 'OrderedList') collect(child, depth + 1);
                        }
                    }
                };
                collect(node, 0);
                blocks.push(node.name === 'OrderedList' ? { type: 'numbered-list', items } : { type: 'list', items });
            } else if (node.name.startsWith('ATXHeading') || node.name.startsWith('SetextHeading')) {
                const level = Number(node.name.slice(-1));
                blocks.push({ type: 'header', level: Math.max(1, Math.min(6, level)) as 1 | 2 | 3 | 4 | 5 | 6, content: spansAt(node.from, node.to) });
            } else if (node.name === 'HorizontalRule') {
                blocks.push({ type: 'horizontal-rule' });
            } else {
                blocks.push({ type: 'text', content: spansAt(node.from, node.to) });
            }
        };
        for (let node = tree.topNode.firstChild; node; node = node.nextSibling) visit(node);
        return { blocks, decorations, marked: [...decorations.values()].some(ranges => ranges.length > 0) };
    }, [props.markdown, props.renderMarkdown, props.ranges, props.sourceStart, props.sourceOffsets, props.sourceOffset, workspaceFileLinks]);
    // Find being open does not require character decoration on an unmarked block.
    // Retain its canonical native selection carrier; marked blocks keep their exact highlights.
    if (Platform.OS !== 'web' && props.contextMenuItems?.length && !prepared.marked) {
        return <EnrichedMarkdownTextAdapter markdown={props.renderMarkdown ?? props.markdown}
            profile={props.profile} selectable={props.selectable} onLinkPress={props.onLinkPress}
            textStyle={props.textStyle} streamingAnimated={false} agentTexMath={props.agentTexMath}
            inlineReferences={props.inlineReferences} contextMenuItems={props.contextMenuItems}
            suppressLeadingTopMargin={props.first} keepTrailingMargin={!props.last} />;
    }
    return <MarkdownFindDecorationContext.Provider value={prepared.decorations}>
        {prepared.blocks.map((block, index) => <MarkdownBlockView key={index} block={block}
            first={props.first && index === 0} last={props.last && index === prepared.blocks.length - 1}
            selectable={props.selectable} onOptionPress={props.onOptionPress} onOptionLongPress={props.onOptionLongPress}
            onLinkPress={props.onLinkPress} textStyle={props.textStyle} profile={props.profile}
            variant={markdownProfileToLegacyVariant(props.profile)} streamingReveal={false} agentTexMath={props.agentTexMath} />)}
    </MarkdownFindDecorationContext.Provider>;
}
