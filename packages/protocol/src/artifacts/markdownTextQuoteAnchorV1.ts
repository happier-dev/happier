/**
 * The passage a public-link guest marks in rendered Markdown, carried as a Discussion public-review pin. The
 * public page writes and finds it in its own text; the App finds the same words in the Document's source.
 */
export const MARKDOWN_TEXT_QUOTE_FRAME_ID = 'text_quote';

/** Portable text-quote anchor captured from a guest selection inside a rendered Markdown Artifact. */
export type MarkdownTextQuoteAnchorV1 = Readonly<{
    kind: 'text_quote';
    exact: string;
    prefix?: string;
    suffix?: string;
}>;

/** Structurally compatible with `ArtifactReviewAnchorV1` / `DiscussionPublicReviewPinV1`. */
export type MarkdownReviewPinV1 = Readonly<{
    frameId: string;
    nodeId: string;
    x: number;
    y: number;
}>;

export type MarkdownReviewAnchorInput = MarkdownTextQuoteAnchorV1 | MarkdownReviewPinV1;

function clampUnit(value: number): number {
    if (!Number.isFinite(value)) return 0;
    return Math.min(1, Math.max(0, value));
}

export function encodeMarkdownTextQuoteAnchor(
    quote: MarkdownTextQuoteAnchorV1,
    offsets?: Readonly<{ start: number; end: number; totalLength: number }>,
): MarkdownReviewPinV1 {
    const normalized: MarkdownTextQuoteAnchorV1 = {
        kind: 'text_quote',
        exact: quote.exact,
        ...(quote.prefix ? { prefix: quote.prefix } : {}),
        ...(quote.suffix ? { suffix: quote.suffix } : {}),
    };
    const total = offsets && offsets.totalLength > 0 ? offsets.totalLength : 0;
    const x = total > 0 ? clampUnit(offsets!.start / total) : 0;
    const y = total > 0 ? clampUnit(Math.max(offsets!.start, offsets!.end) / total) : x;
    return {
        frameId: MARKDOWN_TEXT_QUOTE_FRAME_ID,
        nodeId: JSON.stringify(normalized),
        x,
        y,
    };
}

export function decodeMarkdownTextQuoteAnchor(anchor: MarkdownReviewAnchorInput): MarkdownTextQuoteAnchorV1 | null {
    if ('kind' in anchor) {
        if (anchor.kind !== 'text_quote' || typeof anchor.exact !== 'string' || !anchor.exact.trim()) return null;
        return {
            kind: 'text_quote',
            exact: anchor.exact,
            ...(typeof anchor.prefix === 'string' && anchor.prefix.length > 0 ? { prefix: anchor.prefix } : {}),
            ...(typeof anchor.suffix === 'string' && anchor.suffix.length > 0 ? { suffix: anchor.suffix } : {}),
        };
    }
    if (anchor.frameId !== MARKDOWN_TEXT_QUOTE_FRAME_ID || typeof anchor.nodeId !== 'string') return null;
    try {
        const parsed: unknown = JSON.parse(anchor.nodeId);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
        const candidate = parsed as Record<string, unknown>;
        if (candidate.kind !== 'text_quote' || typeof candidate.exact !== 'string' || !candidate.exact.trim()) return null;
        return {
            kind: 'text_quote',
            exact: candidate.exact,
            ...(typeof candidate.prefix === 'string' && candidate.prefix.length > 0 ? { prefix: candidate.prefix } : {}),
            ...(typeof candidate.suffix === 'string' && candidate.suffix.length > 0 ? { suffix: candidate.suffix } : {}),
        };
    } catch {
        return null;
    }
}

function scoreOccurrence(fullText: string, index: number, exactLength: number, quote: MarkdownTextQuoteAnchorV1): number {
    let score = 0;
    if (quote.prefix) {
        const before = fullText.slice(Math.max(0, index - quote.prefix.length), index);
        if (before === quote.prefix) score += quote.prefix.length * 2;
        else {
            let matched = 0;
            for (let i = 1; i <= Math.min(before.length, quote.prefix.length); i += 1) {
                if (before[before.length - i] === quote.prefix[quote.prefix.length - i]) matched += 1;
                else break;
            }
            score += matched;
        }
    }
    if (quote.suffix) {
        const after = fullText.slice(index + exactLength, index + exactLength + quote.suffix.length);
        if (after === quote.suffix) score += quote.suffix.length * 2;
        else {
            let matched = 0;
            for (let i = 0; i < Math.min(after.length, quote.suffix.length); i += 1) {
                if (after[i] === quote.suffix[i]) matched += 1;
                else break;
            }
            score += matched;
        }
    }
    return score;
}

export function locateQuoteRangeInText(
    fullText: string,
    quote: MarkdownTextQuoteAnchorV1,
    position = 0,
): Readonly<{ start: number; end: number }> | null {
    if (!quote.exact || !fullText) return null;
    const candidates: number[] = [];
    for (let cursor = fullText.indexOf(quote.exact); cursor !== -1; cursor = fullText.indexOf(quote.exact, cursor + 1)) {
        candidates.push(cursor);
    }
    if (candidates.length === 0) return null;
    let bestIndex = candidates[0]!;
    let bestScore = -1;
    for (const candidate of candidates) {
        const score = scoreOccurrence(fullText, candidate, quote.exact.length, quote);
        // Repeats with the same text around them differ only in where the person selected.
        const nearer = Math.abs(candidate - position * fullText.length) < Math.abs(bestIndex - position * fullText.length);
        if (score > bestScore || (score === bestScore && nearer)) {
            bestScore = score;
            bestIndex = candidate;
        }
    }
    return { start: bestIndex, end: bestIndex + quote.exact.length };
}
