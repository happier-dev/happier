import type { MarkdownExtension } from '@lezer/markdown';
import { applyMarkdownEntityEdits, readMarkdownEntityEdits } from '../markdownEntities';
import { createMarkdownSyntax, parseMarkdownSyntax } from '../markdownSyntax';
import { readMarkdownReferenceDestination, readMarkdownReferenceDestinations } from '../markdownReferenceSyntax';

// In math spans md4c already treats the payload literally. Recognize those spans
// before looking for text edits, including the opt-in backslash delimiters.
function protectMath(agentTexMath: boolean): MarkdownExtension {
    const dollar = /(\${1,2})(?!\$)(?:\\[\s\S]|[^\\])*?(?<!\$)\1(?!\$)(?=$|[\s\p{P}\p{S}])/uy;
    const inlineTex = /\\\((?:\\(?![()])[\s\S]|[^\\\r\n])+?\\\)/y;
    const displayTex = /\\\[(?:\\(?![[\]])[\s\S]|[^\\])+?\\\](?=[ \t]*(?:\r?\n|$))/y;
    return {
        defineNodes: ['EntityMath'],
        parseInline: [{
            name: 'EntityMath',
            before: 'Escape',
            parse(context, next, position) {
                const local = position - context.offset;
                const previous = context.text[local - 1];
                const atLineStart = previous === undefined || previous === '\n';
                let pattern: RegExp;
                if (next === 36 && (atLineStart || /[\s\p{P}\p{S}]/u.test(previous)) && previous !== '$') {
                    pattern = dollar;
                } else if (agentTexMath && next === 92 && context.text[local + 1] === '(') {
                    pattern = inlineTex;
                } else if (agentTexMath && next === 92 && context.text[local + 1] === '['
                    && /^[ \t]*$/.test(context.text.slice(context.text.lastIndexOf('\n', local - 1) + 1, local))) {
                    pattern = displayTex;
                } else return -1;
                pattern.lastIndex = local;
                const match = pattern.exec(context.text);
                if (!match) return -1;
                return context.addElement(context.elt('EntityMath', position, context.offset + pattern.lastIndex));
            },
        }],
    };
}
const dollarMathSyntax = createMarkdownSyntax(protectMath(false));
const agentMathSyntax = createMarkdownSyntax(protectMath(true));
const asciiPunctuation = /[!-/:-@[-\u0060{-~]/g;

export function prepareEnrichedMarkdownEntities(markdown: string, agentTexMath: boolean): string {
    const syntax = parseMarkdownSyntax(markdown, agentTexMath ? agentMathSyntax : dollarMathSyntax);
    const entities = readMarkdownEntityEdits(markdown, syntax);
    const edits = [...entities];
    let next = 0;
    // `[A &amp; B]` finds its definition by that spelling. Name it beside the label whose text changes.
    const labels = new Map<number, string>();
    const destinations = readMarkdownReferenceDestinations(markdown, syntax);
    if (destinations.size > 0) syntax.iterate({ enter({ name, node }) {
        const [open, close] = node.getChildren('LinkMark');
        const reference = node.getChild('LinkLabel');
        if ((name !== 'Link' && name !== 'Image') || !open || !close || node.getChild('URL')
            || (reference && reference.to - reference.from > 2)
            || readMarkdownReferenceDestination(markdown, node, open.to, close.from, destinations) === undefined) return;
        // Links come in reading order, like the entities.
        while (next < entities.length && entities[next]!.start < open.to) next++;
        if (next === entities.length || entities[next]!.end > close.from) return;
        labels.set(close.to, `[${markdown.slice(open.to, close.from)}]`);
        edits.push({ start: close.to, end: node.to, text: '' });
    } });
    if (labels.size > 0) edits.sort((a, b) => a.start - b.start);
    return applyMarkdownEntityEdits(markdown, edits, ({ start, end, text }) => {
        if (!text) return labels.get(start) ?? '';
        if (text === markdown.slice(start, end)) return '\\' + text;
        // A physical Markdown newline can start a new block. Use a text line
        // separator for display while Find keeps the original decoded value.
        return text.replace(/[\r\n]/g, '\u2028').replace(asciiPunctuation, '\\$&');
    });
}
