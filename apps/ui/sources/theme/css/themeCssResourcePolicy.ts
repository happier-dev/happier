/** CSS tokens use ASCII whitespace, not JavaScript's broader Unicode whitespace. */
const isWhitespace = (char: string): boolean => char === ' ' || char === '\t' || char === '\r' || char === '\n' || char === '\f';
const isName = (char: string | undefined): boolean => char !== undefined && /[a-zA-Z0-9_\u0080-\uffff-]/.test(char);
const trimCssWhitespace = (value: string): string => {
    let start = 0;
    let end = value.length;
    while (start < end && isWhitespace(value[start])) start++;
    while (end > start && isWhitespace(value[end - 1])) end--;
    return value.slice(start, end);
};
export type ThemeCssKind = 'shareable' | 'personal';
const fetchingFunctions = new Set(['image-set', '-webkit-image-set', 'src', 'image']);
const cssEscape = /\\([0-9a-f]{1,6})(?:\r\n|[ \t\r\n\f])?|\\(?:\r\n|[\s\S])/giy;
const cssEscapeGlobal = /\\([0-9a-f]{1,6})(?:\r\n|[ \t\r\n\f])?|\\(?:\r\n|[\s\S])/gi;

/** CSSOM may still serialize authored tokens in custom properties. Decode token contents only. */
export function decodeThemeCssEscapes(value: string): string {
    if (!value.includes('\\')) return value;
    cssEscapeGlobal.lastIndex = 0;
    return value.replace(cssEscapeGlobal, (escape: string, hex?: string) => {
        if (!hex) return /^[\r\n\f]/.test(escape.slice(1)) ? '' : escape.slice(1);
        const point = Number.parseInt(hex, 16);
        return point === 0 || point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff)
            ? '\ufffd' : String.fromCodePoint(point);
    });
}

export function resolveThemeCssResourceAtRule(name: string, kind: ThemeCssKind): 'resource-at-rule' | 'condition' | null {
    const canonicalName = decodeThemeCssEscapes(name).toLowerCase();
    if (canonicalName !== 'import' && canonicalName !== 'font-face') return null;
    return kind === 'shareable' ? 'resource-at-rule' : 'condition';
}

/** One policy shared by native preparation and detached browser sanitation. */
export function themeCssResourceRejection(value: string, kind: ThemeCssKind): string | null {
    if (kind === 'personal') return null;
    let index = 0;
    const advance = (): void => {
        cssEscape.lastIndex = index;
        const escape = value[index] === '\\' ? cssEscape.exec(value) : null;
        index = escape ? cssEscape.lastIndex : index + 1;
    };
    const skipComment = (): boolean => {
        if (value[index] !== '/' || value[index + 1] !== '*') return false;
        const end = value.indexOf('*/', index + 2);
        index = end < 0 ? value.length : end + 2;
        return true;
    };
    while (index < value.length) {
        if (skipComment()) continue;
        const char = value[index];
        if (char === '"' || char === "'") {
            index++;
            while (index < value.length && value[index] !== char) advance();
            index++;
            continue;
        }
        if (!isName(char) && char !== '\\') { index++; continue; }
        const start = index;
        while (index < value.length && (isName(value[index]) || value[index] === '\\')) advance();
        if (value[index] !== '(') continue;
        const name = decodeThemeCssEscapes(value.slice(start, index)).toLowerCase();
        index++;
        if (fetchingFunctions.has(name)) return 'resource-function';
        if (name !== 'url') continue;
        while (index < value.length && isWhitespace(value[index])) index++;
        let argument = '';
        const quote = value[index] === '"' || value[index] === "'" ? value[index++] : null;
        if (quote) {
            const argumentStart = index;
            while (index < value.length && value[index] !== quote) advance();
            if (index === value.length) return 'invalid-url';
            argument = value.slice(argumentStart, index++);
            while (index < value.length && (isWhitespace(value[index]) || skipComment())) {
                if (isWhitespace(value[index])) index++;
            }
            if (value[index] !== ')') return 'invalid-url';
        } else {
            const argumentStart = index;
            while (index < value.length && value[index] !== ')') {
                // In an unquoted URL token, comment-looking characters are URL
                // characters. Removing them could turn a relative URL into data:.
                advance();
            }
            argument = value.slice(argumentStart, index);
            if (value[index] !== ')') return 'invalid-url';
        }
        index++;
        const address = trimCssWhitespace(decodeThemeCssEscapes(argument));
        if (!address.startsWith('#') && address.slice(0, 5).toLowerCase() !== 'data:') return 'external-url';
    }
    return null;
}
