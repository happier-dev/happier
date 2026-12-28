import type { MarkdownExtension } from '@lezer/markdown';
import { applyMarkdownEntityEdits, readMarkdownEntityEdits } from '../markdownEntities';
import { createMarkdownSyntax, parseMarkdownSyntax } from '../markdownSyntax';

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
    const edits = readMarkdownEntityEdits(markdown, syntax);
    return applyMarkdownEntityEdits(markdown, edits, ({ start, end, text }) => {
        if (text === markdown.slice(start, end)) return '\\' + text;
        // A physical Markdown newline can start a new block. Use a text line
        // separator for display while Find keeps the original decoded value.
        return text.replace(/[\r\n]/g, '\u2028').replace(asciiPunctuation, '\\$&');
    });
}
