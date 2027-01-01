/** Overflow below this is measurement noise, not room for the reader to scroll. */
const MIN_NATIVE_TRANSCRIPT_OVERFLOW_PX = 16;

/** Whether measured native list geometry gives the reader anything to scroll. */
export function isNativeTranscriptScrollable(params: Readonly<{
    contentHeight: number;
    layoutHeight: number;
}>): boolean {
    const { contentHeight, layoutHeight } = params;
    if (!Number.isFinite(layoutHeight) || layoutHeight <= 0) return false;
    if (!Number.isFinite(contentHeight) || contentHeight <= 0) return false;
    return contentHeight > layoutHeight + MIN_NATIVE_TRANSCRIPT_OVERFLOW_PX;
}
