import { parse, SelectorType, stringify, type Selector } from 'css-what';
import { list, type Rule } from 'postcss';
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

/** Match a factored scope as the same zero-specificity subject test used by older retained selectors. */
export function readDesignScopedSelectors(rule: Rule): Selector[][] | undefined {
    const parent = styleParent(rule);
    if (!parent) return parse(rule.selector);
    const guard = readScope(parent);
    if (!guard) return undefined;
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
