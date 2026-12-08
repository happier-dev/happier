/** Display cells occupied by one code point in a monospace table. */
export function markdownTableCodePointWidth(character: string, codePoint: number): 0 | 1 | 2 {
    if (codePoint < 0x7f) return 1;
    if (/[\p{Mark}\p{Format}]/u.test(character)) return 0;
    if ((codePoint >= 0x1100 && codePoint <= 0x115f)
        || (codePoint >= 0x2600 && codePoint <= 0x27bf)
        || (codePoint >= 0x2e80 && codePoint <= 0xa4cf)
        || (codePoint >= 0xac00 && codePoint <= 0xd7a3)
        || (codePoint >= 0xf900 && codePoint <= 0xfaff)
        || (codePoint >= 0xfe30 && codePoint <= 0xfe4f)
        || (codePoint >= 0xff00 && codePoint <= 0xff60)
        || (codePoint >= 0xffe0 && codePoint <= 0xffe6)
        || (codePoint >= 0x1f000 && codePoint <= 0x1faff)
        || (codePoint >= 0x20000 && codePoint <= 0x3fffd)) return 2;
    return 1;
}
