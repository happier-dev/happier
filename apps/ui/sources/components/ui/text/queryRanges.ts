import type { FindTextRange } from '@happier-dev/plugin-ui/presentation';

const REGEX_META_CHARS = /[.*+?^${}()|[\]\\]/g;
const LITERAL_REGEX_CACHE_LIMIT = 32;
const literalRegexCache = new Map<string, RegExp>();

function getCachedLiteralRegex(trimmedQuery: string): RegExp {
    const existing = literalRegexCache.get(trimmedQuery);
    if (existing) return existing;
    const expression = new RegExp(trimmedQuery.replace(REGEX_META_CHARS, '\\$&'), 'giu');
    if (literalRegexCache.size >= LITERAL_REGEX_CACHE_LIMIT) {
        const oldestKey = literalRegexCache.keys().next().value;
        if (oldestKey !== undefined) literalRegexCache.delete(oldestKey);
    }
    literalRegexCache.set(trimmedQuery, expression);
    return expression;
}

function isAscii(value: string): boolean {
    for (let i = 0; i < value.length; i += 1) {
        if (value.charCodeAt(i) > 0x7f) return false;
    }
    return true;
}

/** Literal query marks for Search and prompt previews, in display-text UTF-16 coordinates. */
export function queryRanges(text: string, query: string, current = false): readonly FindTextRange[] | undefined {
    const trimmed = query.trim();
    if (!trimmed) return undefined;
    const expression = getCachedLiteralRegex(trimmed);
    expression.lastIndex = 0;
    const ranges: FindTextRange[] = [];
    let match: RegExpExecArray | null;
    while ((match = expression.exec(text)) !== null) {
        ranges.push({ start: match.index, end: match.index + match[0].length, current });
        if (match[0].length === 0) {
            const point = text.codePointAt(expression.lastIndex);
            expression.lastIndex += point !== undefined && point > 0xffff ? 2 : 1;
        }
    }
    return ranges;
}

/**
 * Whether a label tinted for `left` shows the same marks as for `right`: a refined query that marks the same
 * ranges keeps the row it already drew (Search rows reuse their option across refinements).
 */
export function sameQueryMarks(label: string, left: string | undefined, right: string | undefined): boolean {
    if (left === right) return true;
    // Item also uses the presence of a search query for its line allowance. Keep that presentation fact.
    if (Boolean(left) !== Boolean(right)) return false;
    const trimmedLeft = left?.trim() ?? '';
    const trimmedRight = right?.trim() ?? '';
    if (trimmedLeft === trimmedRight) return true;
    if (!trimmedLeft || !trimmedRight) {
        const active = trimmedLeft || trimmedRight;
        const expression = getCachedLiteralRegex(active);
        expression.lastIndex = 0;
        return !expression.test(label);
    }
    // Two distinct ASCII literal queries can only mark identical UTF-16 ranges when neither matches:
    // different lengths cannot produce equal-length marks, and distinct equal-length ASCII strings
    // have disjoint Unicode case-fold classes. Checking the shorter query with zero-alloc RegExp.test
    // decides typing/backspacing refinements in a single native pass.
    if (isAscii(trimmedLeft) && isAscii(trimmedRight)) {
        const leftLower = trimmedLeft.toLowerCase();
        const rightLower = trimmedRight.toLowerCase();
        if (leftLower === rightLower) return true;
        if (leftLower.length < rightLower.length && rightLower.includes(leftLower)) {
            const leftExpr = getCachedLiteralRegex(trimmedLeft);
            leftExpr.lastIndex = 0;
            return !leftExpr.test(label);
        }
        if (rightLower.length < leftLower.length && leftLower.includes(rightLower)) {
            const rightExpr = getCachedLiteralRegex(trimmedRight);
            rightExpr.lastIndex = 0;
            return !rightExpr.test(label);
        }
        const leftExpr = getCachedLiteralRegex(trimmedLeft);
        leftExpr.lastIndex = 0;
        if (leftExpr.test(label)) return false;
        const rightExpr = getCachedLiteralRegex(trimmedRight);
        rightExpr.lastIndex = 0;
        return !rightExpr.test(label);
    }
    const leftExpr = getCachedLiteralRegex(trimmedLeft);
    const rightExpr = getCachedLiteralRegex(trimmedRight);
    leftExpr.lastIndex = 0;
    rightExpr.lastIndex = 0;
    while (true) {
        const leftMatch = leftExpr.exec(label);
        const rightMatch = rightExpr.exec(label);
        if (leftMatch === null && rightMatch === null) return true;
        if (leftMatch === null || rightMatch === null) return false;
        if (leftMatch.index !== rightMatch.index || leftMatch[0].length !== rightMatch[0].length) return false;
        if (leftMatch[0].length === 0) {
            const point = label.codePointAt(leftExpr.lastIndex);
            const step = point !== undefined && point > 0xffff ? 2 : 1;
            leftExpr.lastIndex += step;
            rightExpr.lastIndex += step;
        }
    }
}
