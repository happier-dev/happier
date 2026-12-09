import type { FindOptions } from './findTypes.js';

export type FindTextMatchRange = [start16: number, end16: number];
export type FindTextMatchResult = { ranges: FindTextMatchRange[] } | { invalidPattern: true };

const REGEX_ESCAPE_PATTERN = /[.*+?^${}()|[\]\\]/g;
const COMPILED_PATTERN_CACHE_MAX = 64;
const compiledPatternCache = new Map<string, RegExp | null>();

function getCompiledFindExpression(query: string, options: FindOptions): RegExp | null {
    const cacheKey = `${options.regex ? 'r' : 'l'}:${options.matchCase ? 'c' : 'i'}:${query}`;
    const cached = compiledPatternCache.get(cacheKey);
    if (cached !== undefined) {
        // Refresh LRU position.
        compiledPatternCache.delete(cacheKey);
        compiledPatternCache.set(cacheKey, cached);
        return cached;
    }
    const pattern = options.regex ? query : query.replace(REGEX_ESCAPE_PATTERN, '\\$&');
    let expression: RegExp | null;
    try {
        expression = new RegExp(pattern, options.matchCase ? 'gu' : 'giu');
    } catch {
        expression = null;
    }
    if (compiledPatternCache.size >= COMPILED_PATTERN_CACHE_MAX) {
        const oldestKey = compiledPatternCache.keys().next().value;
        if (oldestKey !== undefined) compiledPatternCache.delete(oldestKey);
    }
    compiledPatternCache.set(cacheKey, expression);
    return expression;
}

/** Match the display string without changing its UTF-16 coordinate space. */
export function matchFindText(text: string, query: string, options: FindOptions): FindTextMatchResult {
    if (query.length === 0) return { ranges: [] };

    // Fast literal case-sensitive scan: exact UTF-16 code-unit coordinates with zero RegExp allocation.
    if (!options.regex && options.matchCase) {
        const ranges: FindTextMatchRange[] = [];
        const step = query.length;
        let index = text.indexOf(query, 0);
        while (index !== -1) {
            ranges.push([index, index + step]);
            index = text.indexOf(query, index + step);
        }
        return { ranges };
    }

    const expression = getCompiledFindExpression(query, options);
    if (expression === null) return { invalidPattern: true };
    expression.lastIndex = 0;

    const ranges: FindTextMatchRange[] = [];
    let match: RegExpExecArray | null;
    while ((match = expression.exec(text)) !== null) {
        ranges.push([match.index, match.index + match[0].length]);
        if (match[0].length === 0) {
            // RegExp.exec does not advance an empty global match. Advancing a scalar
            // avoids repeating a match inside a surrogate pair under the Unicode flag.
            const point = text.codePointAt(expression.lastIndex);
            expression.lastIndex += point !== undefined && point > 0xffff ? 2 : 1;
        }
    }
    return { ranges };
}
