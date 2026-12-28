type ScrollRoot = {
    scrollTop: number;
};

type CurrentAnchor = Readonly<{
    scrollRoot: ScrollRoot;
    anchorY: number;
}>;

type RequestFrame = (callback: FrameRequestCallback) => unknown;

export function preserveWebScrollAnchorAfterToggle(params: Readonly<{
    anchorY: number;
    anchorScrollTop: number | null;
    readCurrentAnchor: () => CurrentAnchor | null;
    requestFrame: RequestFrame;
    onRestored?: (scrollTop: number) => void;
}>): void {
    let previousViewportY = params.anchorY;
    let previousContentY = params.anchorScrollTop === null ? null : params.anchorY + params.anchorScrollTop;
    let remainingFrames = 12;
    const restoreAnchor = () => {
        const current = params.readCurrentAnchor();
        if (current) {
            const scrollTop = current.scrollRoot.scrollTop;
            const contentY = current.anchorY + scrollTop;
            const viewportDelta = current.anchorY - previousViewportY;
            // Pure scrolling leaves the content position alone. The list can also compensate for a layout shift.
            const layoutMoved = previousContentY === null || Math.abs(contentY - previousContentY) > 1;
            if (layoutMoved && Math.abs(viewportDelta) > 1) {
                current.scrollRoot.scrollTop = Math.max(0, scrollTop + viewportDelta);
                params.onRestored?.(current.scrollRoot.scrollTop);
            }
            if (previousContentY !== null) {
                previousContentY = contentY;
                previousViewportY = current.anchorY - (current.scrollRoot.scrollTop - scrollTop);
            }
        }
        remainingFrames -= 1;
        if (remainingFrames > 0) {
            params.requestFrame(restoreAnchor);
        }
    };
    params.requestFrame(restoreAnchor);
}
