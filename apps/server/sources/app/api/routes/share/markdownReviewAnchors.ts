/// <reference lib="dom" />

export const MARKDOWN_TEXT_QUOTE_FRAME_ID = 'text_quote';
const CONTEXT_WINDOW_CHARS = 32;
const MAX_DESCRIBE_QUOTE_CHARS = 72;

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

export type CapturedMarkdownSelectionV1 = Readonly<{
    quote: MarkdownTextQuoteAnchorV1;
    anchor: MarkdownReviewPinV1;
    label: string;
}>;

export type MarkdownReviewAnchorsV1 = Readonly<{
    describe(anchor: MarkdownReviewAnchorInput): string | null;
    reveal(anchor: MarkdownReviewAnchorInput): void;
    pickSelection(): CapturedMarkdownSelectionV1 | null;
    clearHighlight(): void;
    dispose(): void;
}>;

function clampUnit(value: number): number {
    if (!Number.isFinite(value)) return 0;
    return Math.min(1, Math.max(0, value));
}

function formatQuoteLabel(exact: string): string {
    const collapsed = exact.replace(/\s+/gu, ' ').trim();
    const display = collapsed.length > MAX_DESCRIBE_QUOTE_CHARS
        ? `${collapsed.slice(0, MAX_DESCRIBE_QUOTE_CHARS - 1)}…`
        : collapsed;
    return `On "${display}"`;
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

type TextSegment = Readonly<{ node: Text; start: number; end: number }>;

function collectTextSegments(container: HTMLElement): Readonly<{ fullText: string; segments: readonly TextSegment[] }> {
    const document = container.ownerDocument;
    const segments: TextSegment[] = [];
    let fullText = '';
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
            const parent = node.parentElement;
            if (parent?.closest('[data-markdown-review-pick]')) return NodeFilter.FILTER_REJECT;
            return node.nodeValue && node.nodeValue.length > 0 ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
        },
    });
    for (let current = walker.nextNode(); current; current = walker.nextNode()) {
        const textNode = current as Text;
        const value = textNode.nodeValue ?? '';
        const start = fullText.length;
        fullText += value;
        segments.push({ node: textNode, start, end: fullText.length });
    }
    return { fullText, segments };
}

function offsetFromBoundary(container: HTMLElement, targetNode: Node, targetOffset: number): number | null {
    if (!container.contains(targetNode)) return null;
    const range = container.ownerDocument.createRange();
    range.selectNodeContents(container);
    range.setEnd(targetNode, targetOffset);
    return range.toString().length;
}

export function captureMarkdownSelectionAnchor(
    container: HTMLElement,
    selection: Selection | null = container.ownerDocument.defaultView?.getSelection() ?? null,
): CapturedMarkdownSelectionV1 | null {
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null;
    const range = selection.getRangeAt(0);
    if (!container.contains(range.startContainer) || !container.contains(range.endContainer)) return null;
    const rawExact = range.toString();
    if (!rawExact.trim()) return null;
    const start = offsetFromBoundary(container, range.startContainer, range.startOffset);
    const end = offsetFromBoundary(container, range.endContainer, range.endOffset);
    if (start === null || end === null || end <= start) return null;
    const { fullText } = collectTextSegments(container);
    const exact = fullText.slice(start, end);
    if (!exact.trim()) return null;
    const prefix = fullText.slice(Math.max(0, start - CONTEXT_WINDOW_CHARS), start);
    const suffix = fullText.slice(end, Math.min(fullText.length, end + CONTEXT_WINDOW_CHARS));
    const quote: MarkdownTextQuoteAnchorV1 = {
        kind: 'text_quote',
        exact,
        ...(prefix ? { prefix } : {}),
        ...(suffix ? { suffix } : {}),
    };
    const anchor = encodeMarkdownTextQuoteAnchor(quote, { start, end, totalLength: fullText.length });
    return { quote, anchor, label: formatQuoteLabel(exact) };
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

function locateQuoteRangeInText(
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

function locateQuoteInContainer(
    container: HTMLElement,
    quote: MarkdownTextQuoteAnchorV1,
    position: number | undefined,
): Readonly<{ start: number; end: number; segments: readonly TextSegment[] }> | null {
    const { fullText, segments } = collectTextSegments(container);
    const range = locateQuoteRangeInText(fullText, quote, position);
    return range ? { ...range, segments } : null;
}

function clearHighlightsInContainer(container: HTMLElement): void {
    if (typeof container.querySelectorAll !== 'function') return;
    const marks = container.querySelectorAll('mark[data-markdown-review-highlight]');
    const parents = new Set<Node>();
    for (const mark of marks) {
        const parent = mark.parentNode;
        if (!parent) continue;
        while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
        parent.removeChild(mark);
        parents.add(parent);
    }
    for (const parent of parents) parent.normalize();
}

function applyHighlightInContainer(
    container: HTMLElement,
    located: Readonly<{ start: number; end: number; segments: readonly TextSegment[] }>,
): HTMLElement | null {
    const document = container.ownerDocument;
    const overlapping = located.segments.filter(segment => segment.end > located.start && segment.start < located.end);
    let firstMark: HTMLElement | null = null;
    // Wrap from last segment to first so earlier text-node offsets stay valid.
    for (let index = overlapping.length - 1; index >= 0; index -= 1) {
        const segment = overlapping[index]!;
        const localStart = Math.max(0, located.start - segment.start);
        const localEnd = Math.min(segment.node.length, located.end - segment.start);
        if (localEnd <= localStart) continue;
        let targetNode = segment.node;
        if (localEnd < targetNode.length) targetNode.splitText(localEnd);
        if (localStart > 0) targetNode = targetNode.splitText(localStart);
        const mark = document.createElement('mark');
        mark.setAttribute('data-markdown-review-highlight', 'true');
        targetNode.parentNode?.insertBefore(mark, targetNode);
        mark.appendChild(targetNode);
        firstMark = mark;
    }
    return firstMark;
}

/**
 * Zero-dependency DOM `ArtifactReviewAnchorsV1` adapter for rendered Markdown Artifacts on `/s/:id`.
 * Guests can pick any text span inside `container`, comment cards describe it as `On "<exact>"`,
 * and clicking a comment highlights and scrolls to the quoted span (or degrades cleanly to null ->
 * "On an earlier version" when the text no longer exists).
 */
export function createMarkdownReviewAnchorsV1(
    container: HTMLElement,
    options?: Readonly<{
        onPick?: (anchor: MarkdownReviewPinV1, label: string, quote: MarkdownTextQuoteAnchorV1) => void;
        signal?: AbortSignal;
    }>,
): MarkdownReviewAnchorsV1 {
    const document = container.ownerDocument;
    const lifecycle = new AbortController();
    const onAbort = () => dispose();
    options?.signal?.addEventListener('abort', onAbort, { once: true });

    let pendingPick: CapturedMarkdownSelectionV1 | null = null;
    let pickButton: HTMLButtonElement | null = null;
    let cachedFullText: string | null = null;
    const descriptionCache = new Map<string, string | null>();
    const readFullText = (): string => (cachedFullText ??= collectTextSegments(container).fullText);

    if (options?.onPick) {
        pickButton = document.createElement('button');
        pickButton.type = 'button';
        pickButton.setAttribute('data-markdown-review-pick', 'true');
        pickButton.textContent = 'Comment on selection';
        pickButton.hidden = true;
        pickButton.addEventListener('mousedown', event => { event.preventDefault(); }, { signal: lifecycle.signal });
        pickButton.addEventListener('click', event => {
            event.stopPropagation();
            if (!pendingPick) return;
            const picked = pendingPick;
            pendingPick = null;
            if (pickButton) pickButton.hidden = true;
            options.onPick?.(picked.anchor, picked.label, picked.quote);
        }, { signal: lifecycle.signal });
        const host = container.parentElement ?? document.body;
        if (host && typeof host.appendChild === 'function') host.appendChild(pickButton);

        const syncSelection = () => {
            pendingPick = captureMarkdownSelectionAnchor(container);
            if (pickButton) pickButton.hidden = pendingPick === null;
        };
        if (typeof container.addEventListener === 'function') {
            container.addEventListener('mouseup', syncSelection, { signal: lifecycle.signal });
            container.addEventListener('keyup', syncSelection, { signal: lifecycle.signal });
        }
        if (typeof document.addEventListener === 'function') {
            document.addEventListener('selectionchange', syncSelection, { signal: lifecycle.signal });
        }
    }

    function clearHighlight(): void {
        clearHighlightsInContainer(container);
    }

    function dispose(): void {
        if (!lifecycle.signal.aborted) lifecycle.abort();
        options?.signal?.removeEventListener('abort', onAbort);
        pendingPick = null;
        cachedFullText = null;
        descriptionCache.clear();
        if (pickButton) {
            pickButton.remove();
            pickButton = null;
        }
        clearHighlight();
    }

    return {
        describe(anchor) {
            const quote = decodeMarkdownTextQuoteAnchor(anchor);
            if (!quote) return null;
            const cacheKey = JSON.stringify([quote.exact, quote.prefix ?? '', quote.suffix ?? '']);
            const cached = descriptionCache.get(cacheKey);
            if (cached !== undefined) return cached;
            const located = locateQuoteRangeInText(readFullText(), quote);
            const label = located ? formatQuoteLabel(quote.exact) : null;
            descriptionCache.set(cacheKey, label);
            return label;
        },
        reveal(anchor) {
            clearHighlight();
            const quote = decodeMarkdownTextQuoteAnchor(anchor);
            if (!quote) return;
            const located = locateQuoteInContainer(container, quote, 'x' in anchor ? anchor.x : undefined);
            if (!located) return;
            const mark = applyHighlightInContainer(container, located);
            if (mark && typeof mark.scrollIntoView === 'function') {
                mark.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }
        },
        pickSelection() {
            return captureMarkdownSelectionAnchor(container);
        },
        clearHighlight,
        dispose,
    };
}
