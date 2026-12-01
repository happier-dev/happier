/** Content this much taller than the pane before the transcript counts as scrollable. */
const SCROLLABLE_SLACK_PX = 16;

export type TranscriptPaneFit = 'unknown' | 'fits' | 'overflowing' | 'scrollable';

/**
 * The one reading of committed transcript geometry that render consumes after open: the rail asks
 * whether the transcript fits its pane and pagination asks whether it scrolls. The content-height
 * commit policy commits a streamed height only when this answer changes.
 */
export function resolveTranscriptPaneFit(contentHeight: number, layoutHeight: number): TranscriptPaneFit {
    if (!Number.isFinite(layoutHeight) || layoutHeight <= 0) return 'unknown';
    if (!Number.isFinite(contentHeight) || contentHeight <= 0) return 'unknown';
    if (contentHeight <= layoutHeight) return 'fits';
    return contentHeight > layoutHeight + SCROLLABLE_SLACK_PX ? 'scrollable' : 'overflowing';
}
