import { PAGE_EDITOR_NEEDS_CODE_CLOSE, PAGE_EDITOR_NEEDS_CODE_OPEN } from '@happier-dev/protocol/sessions/messages/sessionInputPromptFramesV1';

import { isClosingCodeFence, parseOpeningCodeFence, type OpeningCodeFence } from '@/components/markdown/markdownCodeFence';
import { readMarkdownLineContent } from '@/components/markdown/markdownLineContent';

/** This terminal answer block starts at column one, outside quoted or fenced Markdown. */
export function readPageEditorNeedsCode(text: string): Readonly<{ answer: string; wish: string }> | null {
    if (!text.includes(PAGE_EDITOR_NEEDS_CODE_CLOSE)) return null;
    const end = text.trimEnd();
    if (!end.endsWith(PAGE_EDITOR_NEEDS_CODE_CLOSE)) return null;
    const start = end.lastIndexOf(PAGE_EDITOR_NEEDS_CODE_OPEN);
    if (start < 0 || (start > 0 && end[start - 1] !== '\n')) return null;
    const wish = end.slice(start + PAGE_EDITOR_NEEDS_CODE_OPEN.length, -PAGE_EDITOR_NEEDS_CODE_CLOSE.length).trim();
    if (!wish || wish.includes(PAGE_EDITOR_NEEDS_CODE_CLOSE)
        || wish.split('\n').some(line => /^\s*>/.test(line) || parseOpeningCodeFence(readMarkdownLineContent(line)))) return null;

    const answer = end.slice(0, start).trimEnd();
    let fence: OpeningCodeFence | null = null;
    for (const rawLine of answer.split('\n')) {
        const line = readMarkdownLineContent(rawLine);
        if (!fence) fence = parseOpeningCodeFence(line);
        else if (isClosingCodeFence(line, fence)) fence = null;
    }
    return fence ? null : { answer, wish };
}
