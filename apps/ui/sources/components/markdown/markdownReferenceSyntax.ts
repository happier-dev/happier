import type { InlineContext } from '@lezer/markdown';

import { indexClosingMarkdownDelimiters } from './markdownLinkPolicyCore';
import { createMarkdownSyntax, parseMarkdownSyntax } from './markdownSyntax';

type SyntaxNode = ReturnType<typeof parseMarkdownSyntax>['topNode'];

/** Reference definitions belong to the document, including when its prose is rendered in separate runs. */
export function readMarkdownReferenceDefinitions(markdown: string, tree = parseMarkdownSyntax(markdown)): string {
    const definitions: string[] = [];
    for (const { node } of readMarkdownReferenceContext(markdown, tree).definitions) {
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

function readMarkdownReferenceKey(source: string, node: SyntaxNode, labelStart: number, labelEnd: number): string {
    const reference = node.getChild('LinkLabel');
    const label = reference && reference.to - reference.from > 2
        ? source.slice(reference.from + 1, reference.to - 1) : source.slice(labelStart, labelEnd);
    return referenceKey(label);
}

export function readMarkdownReferenceDestination(
    source: string, node: SyntaxNode, labelStart: number, labelEnd: number, destinations: ReadonlyMap<string, string>,
): string | undefined {
    return destinations.get(readMarkdownReferenceKey(source, node, labelStart, labelEnd));
}

/** Read definitions as written. Each renderer applies its own destination policy. */
export function readMarkdownReferenceContext(markdown: string, tree: ReturnType<typeof parseMarkdownSyntax>) {
    const definitions: { key: string; node: SyntaxNode }[] = [];
    const destinations = new Map<string, string>();
    if (!markdown.includes(']:')) return { definitions, destinations };
    tree.iterate({ enter(node) {
        if (node.name !== 'LinkReference') return;
        const label = node.node.getChild('LinkLabel');
        const url = node.node.getChild('URL');
        if (!label || !url) return false;
        const key = referenceKey(markdown.slice(label.from + 1, label.to - 1));
        definitions.push({ key, node: node.node });
        if (!destinations.has(key)) destinations.set(key, markdown.slice(url.from, url.to).replace(/^<(.*)>$/u, '$1'));
        return false;
    } });
    return { definitions, destinations };
}

export function readMarkdownReferenceDestinations(
    markdown: string, tree: ReturnType<typeof parseMarkdownSyntax>,
): ReadonlyMap<string, string> {
    return readMarkdownReferenceContext(markdown, tree).destinations;
}

function isNestedLink(source: string, node: SyntaxNode, destinations: ReadonlyMap<string, string>): boolean {
    if (node.name === 'Autolink') return true;
    if (node.name !== 'Link') return false;
    const [open, close, extra] = node.getChildren('LinkMark');
    return extra !== undefined || node.getChild('URL') !== null
        || (open !== undefined && close !== undefined
            && readMarkdownReferenceDestination(source, node, open.to, close.from, destinations) !== undefined);
}

function indexLabelsContainingLinks(text: string, brackets: ReadonlyMap<number, number>, destinations: ReadonlyMap<string, string>) {
    // Classify inner links once so code spans, escapes and unresolved references use the same grammar as the probe.
    const prefix = 'x ';
    const source = prefix + text;
    const linkEnds = new Map<number, number>();
    parseMarkdownSyntax(source).iterate({ enter({ node }) {
        if (isNestedLink(source, node, destinations)) linkEnds.set(node.from - prefix.length, node.to - prefix.length);
    } });
    const blocked = new Set<number>();
    let nearestLinkEnd = Infinity;
    for (let start = text.length - 1; start >= 0; start--) {
        const close = brackets.get(start);
        if (close !== undefined && nearestLinkEnd <= close) blocked.add(start);
        const linkEnd = linkEnds.get(start);
        if (linkEnd !== undefined) nearestLinkEnd = Math.min(nearestLinkEnd, linkEnd);
    }
    return blocked;
}

/** Extend the existing link grammar where an unresolved inner bracket pair would disable the outer opener. */
export function createMarkdownReferenceSyntax(destinations: ReadonlyMap<string, string>) {
    const closers = new WeakMap<InlineContext, ReadonlyMap<number, number>>();
    const blockedLabels = new WeakMap<InlineContext, ReadonlySet<number>>();
    return createMarkdownSyntax({ parseInline: [{
        name: 'NestedReferenceLink',
        before: 'Link',
        parse(context, next, position) {
            if (next !== 91) return -1;
            const start = position - context.offset;
            let brackets = closers.get(context);
            if (!brackets) {
                brackets = indexClosingMarkdownDelimiters(context.text);
                closers.set(context, brackets);
            }
            const labelEnd = brackets.get(start);
            if (labelEnd === undefined || context.text[labelEnd + 1] !== '[') return -1;
            const inner = context.text.indexOf('[', start + 1);
            if (inner < 0 || inner >= labelEnd) return -1;
            const end = brackets.get(labelEnd + 1);
            if (end === undefined || !destinations.has(referenceKey(context.text.slice(labelEnd + 2, end)))) return -1;

            let blocked = blockedLabels.get(context);
            if (!blocked) {
                blocked = indexLabelsContainingLinks(context.text, brackets, destinations);
                blockedLabels.set(context, blocked);
            }
            if (blocked.has(start)) return -1;

            // Image syntax uses the same Lezer label/reference production, but allows bracketed
            // content that Lezer provisionally treats as a link. Check that none of it resolves.
            const probe = '!' + context.text.slice(start, end + 1);
            const image = parseMarkdownSyntax(probe).topNode.firstChild?.firstChild;
            if (image?.name !== 'Image' || image.to !== probe.length) return -1;
            const [open, close] = image.getChildren('LinkMark');
            const reference = image.getChild('LinkLabel');
            if (!open || !close || !reference || close.from !== labelEnd - start + 1
                || readMarkdownReferenceDestination(probe, image, open.to, close.from, destinations) === undefined) return -1;
            let nestedLink = false;
            image.cursor().iterate(({ node }) => {
                if (isNestedLink(probe, node, destinations)) nestedLink = true;
            });
            if (nestedLink) return -1;

            const closePosition = context.offset + labelEnd;
            const referenceEnd = context.offset + end + 1;
            return context.addElement(context.elt('Link', position, referenceEnd, [
                context.elt('LinkMark', position, position + 1),
                ...context.parser.parseInline(context.slice(position + 1, closePosition), position + 1),
                context.elt('LinkMark', closePosition, closePosition + 1),
                context.elt('LinkLabel', closePosition + 1, referenceEnd),
            ]));
        },
    }] });
}

export type MarkdownReferenceLink = Readonly<{ key: string; end: number; labelStart: number; labelEnd: number; destination: string }>;

/** Project resolved references from an inline span such as a heading, list item or table cell. */
export function readMarkdownReferenceLinks(
    text: string, destinations: ReadonlyMap<string, string>, syntax: ReturnType<typeof createMarkdownReferenceSyntax>,
): ReadonlyMap<number, MarkdownReferenceLink> {
    const links = new Map<number, MarkdownReferenceLink>();
    if (!text.includes('[')) return links;
    const prefix = 'x ';
    const source = prefix + text;
    parseMarkdownSyntax(source, syntax).iterate({ enter({ name, node }) {
        if (name === 'Image' || name === 'LinkReference') return false;
        if (name !== 'Link' || node.getChild('URL')) return;
        const [open, close, extra] = node.getChildren('LinkMark');
        if (!open || !close || extra) return;
        const key = readMarkdownReferenceKey(source, node, open.to, close.from);
        const destination = destinations.get(key);
        if (destination === undefined) return;
        links.set(node.from - prefix.length, {
            key, end: node.to - prefix.length, labelStart: open.to - prefix.length,
            labelEnd: close.from - prefix.length, destination,
        });
        return false;
    } });
    return links;
}
