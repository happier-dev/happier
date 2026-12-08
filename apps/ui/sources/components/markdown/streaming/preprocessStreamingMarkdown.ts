import remend from 'remend';

import {
    STREAMING_INCOMPLETE_LINK_HREF,
    STREAMING_MARKDOWN_REMEND_OPTIONS,
    STREAMING_MARKDOWN_REMEND_OPTIONS_WITHOUT_LINKS,
} from './streamingMarkdownRepairConfig';

const INCOMPLETE_LINK_TAIL = `](${STREAMING_INCOMPLETE_LINK_HREF})`;
const INCREMENTAL_REPAIR_MIN_CHARS = 1024;
const MAX_CHECKPOINT_ENTRIES = 4;
const MAX_CHECKPOINT_CHARS = 256_000;

const SINGLE_TILDE_RE = /(?<=[\p{L}\p{N}_])~(?!~)(?=[\p{L}\p{N}_])/u;
const COMPARISON_OP_RE = /^(\s*(?:[-*+]|\d+[.)]) +)>(=?\s*[$]?\d)/m;
const WORD_CHAR_RE = /[\p{L}\p{N}_]/u;

type StreamingRepairCheckpoint = Readonly<{
    rawPrefix: string;
    repairedPrefix: string;
    hasDisplayMath: boolean;
}>;

const checkpoints: StreamingRepairCheckpoint[] = [];

function isWordChar(ch: string): boolean {
    if (!ch) return false;
    const code = ch.charCodeAt(0);
    if ((code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95) {
        return true;
    }
    return code > 127 && WORD_CHAR_RE.test(ch);
}

function isHtmlTagStart(ch: string): boolean {
    if (!ch) return false;
    const code = ch.charCodeAt(0);
    return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 47;
}

/**
 * Finds the last `\n\n` boundary starting from `startIndex` where every delimiter parity
 * and open construct tracked by `remend` is balanced (zero), so `remend` only needs to run
 * on the streaming tail after that boundary instead of rescanning the entire growing message.
 */
function findSafeRemendCut(text: string, startIndex: number): Readonly<{ cut: number; hasDisplayMath: boolean }> {
    const len = text.length;
    let inFence = false;
    let inInlineCode = false;
    let inDisplayMath = false;
    let inInlineMath = false;
    let hasDisplayMath = false;
    let boldCount = 0;
    let dblUnderCount = 0;
    let tripleStarCount = 0;
    let singleStarCount = 0;
    let singleUnderCount = 0;
    let strikeCount = 0;
    let bracketDepth = 0;
    let inSingleLineLinkUrl = false;
    let hasUnclosedLinkUrl = false;
    let inHtmlTag = false;
    let lastSafeCut = startIndex;

    for (let i = startIndex; i < len; i += 1) {
        const ch = text[i]!;
        if (ch === '\\' && i + 1 < len) {
            const next = text[i + 1]!;
            if (next === '`' || next === '$' || next === '*' || next === '_') {
                i += 1;
                continue;
            }
        }
        if (ch === '`') {
            if (i + 2 < len && text[i + 1] === '`' && text[i + 2] === '`') {
                inFence = !inFence;
                i += 2;
                continue;
            }
            if (!inFence) {
                inInlineCode = !inInlineCode;
            }
            continue;
        }
        if (inFence) {
            if (ch === '~' && i + 1 < len && text[i + 1] === '~') {
                strikeCount += 1;
                i += 1;
            }
            continue;
        }
        if (ch === '~' && i + 1 < len && text[i + 1] === '~') {
            strikeCount += 1;
            i += 1;
            continue;
        }
        if (!inInlineCode && ch === '$') {
            if (i + 1 < len && text[i + 1] === '$') {
                inDisplayMath = !inDisplayMath;
                hasDisplayMath = true;
                inInlineMath = false;
                i += 1;
                continue;
            }
            if (!inDisplayMath) inInlineMath = !inInlineMath;
            continue;
        }
        if (!inInlineCode) {
            if (ch === '[') {
                bracketDepth += 1;
            } else if (ch === ']') {
                if (bracketDepth > 0) bracketDepth -= 1;
                if (i + 1 < len && text[i + 1] === '(') {
                    inSingleLineLinkUrl = true;
                    hasUnclosedLinkUrl = true;
                    i += 1;
                    continue;
                }
            } else if (ch === ')') {
                inSingleLineLinkUrl = false;
                hasUnclosedLinkUrl = false;
            } else if (ch === '<' && i + 1 < len && isHtmlTagStart(text[i + 1]!)) {
                inHtmlTag = true;
            } else if (inHtmlTag && ch === '>') {
                inHtmlTag = false;
            }
        }
        if (ch === '*') {
            let run = 1;
            while (i + run < len && text[i + run] === '*') run += 1;
            if (run >= 3) tripleStarCount += Math.floor(run / 3);
            if (run >= 2) {
                boldCount += Math.floor(run / 2);
            } else {
                const prev = i > 0 ? text[i - 1]! : '';
                const next = i + 1 < len ? text[i + 1]! : '';
                const skip = (inInlineMath || inDisplayMath)
                    || (prev !== '' && next !== '' && isWordChar(prev) && isWordChar(next))
                    || ((prev === '' || prev === ' ' || prev === '\t' || prev === '\n')
                        && (next === '' || next === ' ' || next === '\t' || next === '\n'));
                if (!skip) singleStarCount += 1;
            }
            i += run - 1;
            continue;
        }
        if (ch === '_') {
            if (i + 1 < len && text[i + 1] === '_') {
                dblUnderCount += 1;
                i += 1;
                continue;
            }
            const prev = i > 0 ? text[i - 1]! : '';
            const next = i + 1 < len ? text[i + 1]! : '';
            const skip = (inInlineMath || inDisplayMath) || inSingleLineLinkUrl || inHtmlTag
                || (prev !== '' && next !== '' && isWordChar(prev) && isWordChar(next));
            if (!skip) singleUnderCount += 1;
            continue;
        }
        if (ch === '\n') {
            inSingleLineLinkUrl = false;
            inHtmlTag = false;
            if (i + 1 < len && text[i + 1] === '\n') {
                if (!inFence && !inInlineCode && !inDisplayMath && !inInlineMath
                    && bracketDepth === 0 && !hasUnclosedLinkUrl
                    && (boldCount & 1) === 0 && (dblUnderCount & 1) === 0
                    && (tripleStarCount & 1) === 0 && (singleStarCount & 1) === 0
                    && (singleUnderCount & 1) === 0 && (strikeCount & 1) === 0) {
                    lastSafeCut = i + 2;
                }
            }
        }
    }

    return { cut: lastSafeCut, hasDisplayMath };
}

function repairFullMarkdown(markdown: string): string {
    return completeStreamingMarkdownRepair(remend(markdown, STREAMING_MARKDOWN_REMEND_OPTIONS));
}

function repairSettledSlice(slice: string): string {
    if ((!slice.includes('~') || !SINGLE_TILDE_RE.test(slice))
        && (!slice.includes('>') || !COMPARISON_OP_RE.test(slice))) {
        return slice;
    }
    return repairFullMarkdown(slice);
}

function findMatchingCheckpoint(markdown: string): StreamingRepairCheckpoint | null {
    let best: StreamingRepairCheckpoint | null = null;
    for (let i = checkpoints.length - 1; i >= 0; i -= 1) {
        const entry = checkpoints[i]!;
        if (entry.rawPrefix.length <= markdown.length
            && markdown.startsWith(entry.rawPrefix)
            && (!best || entry.rawPrefix.length > best.rawPrefix.length)) {
            best = entry;
        }
    }
    return best;
}

function recordCheckpoint(next: StreamingRepairCheckpoint): void {
    if (next.rawPrefix.length === 0 || next.rawPrefix.length > MAX_CHECKPOINT_CHARS) return;
    // Update an existing streaming prefix chain in place to avoid filling slots with ancestors.
    for (let i = checkpoints.length - 1; i >= 0; i -= 1) {
        if (next.rawPrefix.startsWith(checkpoints[i]!.rawPrefix)) {
            checkpoints.splice(i, 1);
            checkpoints.push(next);
            return;
        }
    }
    checkpoints.push(next);
    while (checkpoints.length > MAX_CHECKPOINT_ENTRIES) {
        checkpoints.shift();
    }
}

/**
 * Finishes a remend pass that stopped early on an incomplete link.
 *
 * Shared with the native Worklet repair, which runs the first pass off the JS thread and
 * cannot make this decision there. A no-op for every chunk that does not end in the
 * placeholder, which is the overwhelming majority of them.
 */
export function completeStreamingMarkdownRepair(repairedMarkdown: string): string {
    if (!repairedMarkdown.endsWith(INCOMPLETE_LINK_TAIL)) return repairedMarkdown;
    return remend(repairedMarkdown, STREAMING_MARKDOWN_REMEND_OPTIONS_WITHOUT_LINKS);
}

export function preprocessStreamingMarkdown(markdown: string): string {
    if (!markdown || markdown.length < INCREMENTAL_REPAIR_MIN_CHARS) {
        return repairFullMarkdown(markdown);
    }

    const base = findMatchingCheckpoint(markdown);
    const startOffset = base ? base.rawPrefix.length : 0;
    const { cut, hasDisplayMath: deltaHasDisplayMath } = findSafeRemendCut(markdown, startOffset);
    if (cut <= 0) {
        return repairFullMarkdown(markdown);
    }

    const prefixHasDisplayMath = (base?.hasDisplayMath ?? false) || deltaHasDisplayMath;
    const tail = markdown.slice(cut);
    // remend's katex handler inspects the first `$$` in the document to decide `\n$$` vs `$$`;
    // when an earlier display-math block exists and the tail also contains `$$`, defer to full remend.
    if (prefixHasDisplayMath && tail.includes('$$')) {
        return repairFullMarkdown(markdown);
    }

    const repairedPrefix = cut === startOffset && base
        ? base.repairedPrefix
        : (base?.repairedPrefix ?? '') + repairSettledSlice(markdown.slice(startOffset, cut));

    if (cut > startOffset) {
        recordCheckpoint({
            rawPrefix: markdown.slice(0, cut),
            repairedPrefix,
            hasDisplayMath: prefixHasDisplayMath,
        });
    }

    if (tail.length === 0) {
        return repairedPrefix;
    }
    return repairedPrefix + repairFullMarkdown(tail);
}
