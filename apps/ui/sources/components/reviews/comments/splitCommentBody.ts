import { stripMarkdown } from '@/utils/sessions/messageUtils';

/** Longer than this it is a paragraph to read, not the comment's name. */
const TITLE_MAX = 200;
/** Text that opens as a block (a list, a quote, code, a picture, HTML) stays whole. */
const BLOCK = /^(?:[-*+>|<]\s?|!\[|```|~~~|\d+[.)]\s)/;

/** A comment's first paragraph in plain words, which leads its card, and what it says after that as Markdown. */
export function splitCommentBody(markdown: string): Readonly<{ title: string | null; rest: string }> {
    const text = markdown.trim();
    const [first = '', ...more] = text.split(/\n\s*\n/);
    const strong = /^\*\*|^__/.test(first);
    const title = !strong && BLOCK.test(first) ? '' : stripMarkdown(first).replace(/\s+/g, ' ').trim();
    return title === '' || title.length > TITLE_MAX ? { title: null, rest: text } : { title, rest: more.join('\n\n').trim() };
}
