/** Where a name may go on to the next line: at spaces and hyphens, and between any two Chinese, Japanese or Korean signs. */
const WORD_BREAKS = /[\s\u2010-\u2015\u2E80-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFF00-\uFFEF-]+/;
/** The mean width of a letter in the medium and semi-bold steps, in text size; wide enough for Cyrillic. */
const LETTER_WIDTH = 0.62;

/** About the width the longest word of a text takes: narrower than this, a word would break inside. */
export function measureLongestWord(text: string, fontSize: number): number {
  return Math.ceil(fontSize * LETTER_WIDTH * text.split(WORD_BREAKS).reduce((longest, word) => Math.max(longest, word.length), 0));
}
