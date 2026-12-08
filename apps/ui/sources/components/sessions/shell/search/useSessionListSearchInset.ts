import * as React from 'react';
import type { LayoutChangeEvent } from 'react-native';

import { SESSION_LIST_SEARCH_BAR_ESTIMATED_HEIGHT_PX } from './SessionListSearchBar';

type ScrollToOffset = (params: { offset: number; animated?: boolean }) => void;

/**
 * Owns the top inset the session list reserves under the pinned search bar, and the scroll
 * corrections that keep it from moving what the reader sees:
 *
 * - a query change that changes which sessions show restarts the results at the top, directly under
 *   the field; a keystroke that leaves the same results showing moves nothing;
 * - otherwise a changed inset (search opened or closed, the bar re-measured) shifts the viewport by
 *   the same amount, so the rows on screen stay where they are. The bar overlays the list: at the
 *   very top it covers the first rows until the reader scrolls up into the inset or types.
 */
export function useSessionListSearchInset(params: Readonly<{
    visible: boolean;
    query: string;
    /** Identifies the sessions currently shown, so a keystroke that changes nothing moves nothing. */
    resultsSignature: string;
    readOffsetY: () => number;
    scrollToOffset: ScrollToOffset;
}>): Readonly<{
    insetPx: number;
    handleBarLayout: (event: LayoutChangeEvent) => void;
}> {
    const { readOffsetY, scrollToOffset, visible } = params;
    const [barHeightPx, setBarHeightPx] = React.useState(SESSION_LIST_SEARCH_BAR_ESTIMATED_HEIGHT_PX);
    const insetPx = visible ? barHeightPx : 0;
    const trimmedQuery = params.query.trim();
    const { resultsSignature } = params;
    const previousRef = React.useRef({ insetPx, query: trimmedQuery, resultsSignature });

    React.useLayoutEffect(() => {
        const previous = previousRef.current;
        previousRef.current = { insetPx, query: trimmedQuery, resultsSignature };
        // Results that change on their own (live updates, late memory matches) keep the reader's place.
        if (trimmedQuery !== previous.query && resultsSignature !== previous.resultsSignature) {
            scrollToOffset({ offset: 0, animated: false });
            return;
        }
        const deltaPx = insetPx - previous.insetPx;
        if (deltaPx === 0) return;
        const offsetY = readOffsetY();
        const nextOffsetY = Math.max(0, offsetY + deltaPx);
        if (nextOffsetY === offsetY) return;
        scrollToOffset({ offset: nextOffsetY, animated: false });
    }, [insetPx, readOffsetY, resultsSignature, scrollToOffset, trimmedQuery]);

    const handleBarLayout = React.useCallback((event: LayoutChangeEvent) => {
        const height = event.nativeEvent?.layout?.height;
        if (typeof height !== 'number' || !Number.isFinite(height) || height < 0) return;
        setBarHeightPx((current) => (current === height ? current : height));
    }, []);

    return { insetPx, handleBarLayout };
}
