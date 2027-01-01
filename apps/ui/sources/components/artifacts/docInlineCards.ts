import { splitMarkdownRenderSegments } from '@/components/markdown/rendering/splitMarkdownRenderSegments';

import type { DocBodySegment } from './docSuggestionPaint';

type Placed = Readonly<{ id: string; range: Readonly<{ start: number; end: number }> }>;

/** The Doc's body as runs with a gap after each paragraph that carries cards, and which cards stand in each gap. */
export type DocInlineCards = Readonly<{
  segments: readonly DocBodySegment[];
  /** Keyed by the run the cards follow. */
  after: ReadonlyMap<number, readonly string[]>;
}>;

/**
 * Where cards stand when there is no margin beside the body (a phone, a narrow pane): right under the paragraph they are
 * about. Every run stays the Doc's own Markdown at its own source offset; block boundaries are the Markdown owner's.
 */
export function planDocInlineCards(segments: readonly DocBodySegment[], placed: readonly Placed[]): DocInlineCards | null {
  if (placed.length === 0) return null;
  const next: DocBodySegment[] = [];
  const after = new Map<number, string[]>();
  const waiting = [...placed].sort((left, right) => left.range.end - right.range.end);
  const take = (end: number) => {
    const ids: string[] = [];
    while (waiting.length > 0 && waiting[0]!.range.end <= end) ids.push(waiting.shift()!.id);
    if (ids.length > 0) after.set(next.length - 1, ids);
  };
  for (const segment of segments) {
    const segmentEnd = segment.start + segment.markdown.length;
    if (segment.kind === 'suggestion' || !waiting.some(card => card.range.end <= segmentEnd)) {
      next.push(segment);
      take(segmentEnd);
      continue;
    }
    let cursor = 0;
    for (const block of splitMarkdownRenderSegments({ markdown: segment.markdown, streamingMode: 'static', splitEnrichedSourceRanges: true })) {
      const blockEnd = block.sourceStart + block.sourceLength;
      if (blockEnd <= cursor || !waiting.some(card => card.range.end <= segment.start + blockEnd)) continue;
      next.push({ kind: 'prose', start: segment.start + cursor, markdown: segment.markdown.slice(cursor, blockEnd) });
      take(segment.start + blockEnd);
      cursor = blockEnd;
    }
    // Blank lines alone are no run of their own.
    if (cursor < segment.markdown.length && (segment.markdown.slice(cursor).trim() !== '' || cursor === 0)) {
      next.push({ kind: 'prose', start: segment.start + cursor, markdown: segment.markdown.slice(cursor) });
    }
    take(segmentEnd);
  }
  return { segments: next, after };
}
