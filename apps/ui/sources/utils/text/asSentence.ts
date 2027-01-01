/** Words that stand before or after others as a sentence of their own. */
export function asSentence(words: string): string {
    if (/[.!?。！？]$/u.test(words)) return words;
    return words + (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]$/u.test(words) ? '。' : '.');
}
