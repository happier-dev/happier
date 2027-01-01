import { isTraversal, parse, SelectorType, stringify, type Selector } from 'css-what';
import postcss, { list, type AtRule, type ChildNode, type Root, type Rule } from 'postcss';
import { DESIGN_LAYER_ATTRIBUTE } from './designMarkup.js';

export function isDesignScope(token: Selector): boolean {
    return token.type === SelectorType.Pseudo && token.name === 'where'
        && Array.isArray(token.data) && token.data.some(group => group.some(part =>
            part.type === SelectorType.Attribute && part.name === DESIGN_LAYER_ATTRIBUTE));
}

function styleParent(rule: Rule): Rule | undefined {
    let parent = rule.parent;
    while (parent?.type === 'atrule') parent = parent.parent;
    return parent?.type === 'rule' ? parent : undefined;
}

function readScope(parent: Rule): Selector | undefined {
    if (!parent.selector.trimStart().startsWith(':where(')) return;
    const groups = parse(parent.selector);
    const guard = groups[0]?.[0];
    return groups.length === 1 && groups[0]?.length === 1 && guard && isDesignScope(guard) ? guard : undefined;
}

export function readDesignRuleSelectorTokens(rule: Rule): Selector[][] {
    const parent = styleParent(rule);
    if (!parent || !readScope(parent)) return parse(rule.selector);
    return list.comma(rule.selector).flatMap(selector => parse(selector.startsWith('&') ? selector.slice(1) : selector));
}

export function writeDesignRuleSelectorTokens(rule: Rule, selectors: Selector[][]): string {
    const parent = styleParent(rule);
    return parent && readScope(parent) ? selectors.map(selector => '&' + stringify([selector])).join(', ') : stringify(selectors);
}

const nestedSelectorParent = '--happier-design-nesting-parent';
// css-what does not tokenize CSS's nesting selector. Preserve quoted and escaped
// ampersands and comments before representing the nesting token as a pseudo-class.
const nestingTokens = /\\[\s\S]|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\/\*[\s\S]*?\*\/|(&)/gu;

function resolveAuthoredNesting(selector: string, parent: Selector[][]): Selector[][] {
    const parentSubject: Selector = { type: SelectorType.Pseudo, name: 'is', data: parent };
    const replaceParent = (group: Selector[]): Selector[] => group.map(token => {
        if (token.type !== SelectorType.Pseudo) return token;
        if (token.name === nestedSelectorParent) return parentSubject;
        return Array.isArray(token.data) ? { ...token, data: token.data.map(replaceParent) } : token;
    });
    // Split before substitution so each selector can still have an implicit parent.
    return list.comma(selector).flatMap(part => {
        let explicit = false;
        const expanded = part.replace(nestingTokens, (matched, nesting: string | undefined) => {
            if (!nesting) return matched;
            explicit = true;
            return `:${nestedSelectorParent}`;
        });
        return parse(expanded).map(group => explicit ? replaceParent(group) : [
            parentSubject, ...(group[0] && isTraversal(group[0]) ? [] : [{ type: SelectorType.Descendant } as const]), ...group,
        ]);
    });
}

/** Match a factored scope as the same zero-specificity subject test used by older retained selectors. */
export function readDesignScopedSelectors(rule: Rule): Selector[][] {
    const parent = styleParent(rule);
    if (!parent) return parse(rule.selector);
    const guard = readScope(parent);
    if (!guard) return resolveAuthoredNesting(rule.selector, readDesignScopedSelectors(parent));
    return list.comma(rule.selector).flatMap(selector => {
        if (!selector.startsWith('&')) return [];
        return parse(selector.slice(1)).map(([first, ...tail]) => {
            if (first?.type === SelectorType.Pseudo && first.name === 'is'
                && Array.isArray(first.data) && first.data.length === 1) {
                return [...first.data[0]!, guard, ...tail];
            }
            return first ? [guard, first, ...tail] : [guard];
        });
    });
}

export function scopeDesignSelector(selector: Selector[]): string {
    const pseudoElement = selector.findIndex(token => token.type === SelectorType.PseudoElement);
    const split = pseudoElement < 0 ? selector.length : pseudoElement;
    const subject = selector.slice(0, split);
    const match: Selector[] = subject.length ? [{ type: SelectorType.Pseudo, name: 'is', data: [subject] }] : [];
    return '&' + stringify([[...match, ...selector.slice(split)]]);
}

/** Scope each matching subject independently before retaining selected layers. */
export function flattenDesignNestedStyleRules(stylesheet: Root): void {
    const flatten = (container: Rule | AtRule, selector: string): ChildNode[] => {
        const flattened: ChildNode[] = [];
        let declarations: Rule | undefined;
        for (const node of container.nodes ?? []) {
            if (node.type === 'rule') {
                declarations = undefined;
                const subject = stringify(readDesignScopedSelectors(node));
                if (subject) flattened.push(...flatten(node, subject));
            } else if (node.type === 'atrule' && node.nodes && ['media', 'container'].includes(node.name.toLowerCase())) {
                declarations = undefined;
                flattened.push(node.clone({ nodes: flatten(node, selector) }));
            } else {
                if (!declarations) {
                    declarations = postcss.rule({ selector });
                    flattened.push(declarations);
                }
                declarations.append(node.clone());
            }
        }
        return flattened;
    };
    const authored: Rule[] = [];
    stylesheet.walkRules(rule => {
        if (styleParent(rule) || readScope(rule)) return;
        rule.walkRules(() => {
            authored.push(rule);
            return false;
        });
    });
    for (const rule of authored) {
        try { rule.replaceWith(...flatten(rule, rule.selector)); }
        catch { /* Leave unparseable CSS for the existing retention path. */ }
    }
}
