import * as React from 'react';
import { Dimensions, Platform, View, type LayoutChangeEvent, type StyleProp, type ViewStyle } from 'react-native';
import { HAPPIER_PAGE_METRICS, useHappierCollectionDetailWidth, useHappierCollectionLayout } from '@happier-dev/plugin-ui/presentation';

import { useLayoutMaxWidth } from './layout';
import type { PageColumn } from './contentWidthMode';
import { PageColumnProvider, PageFrameWidthsContext, useContainedPageScope } from '@/components/ui/lists/listPresentation';
import { useAppShellTail } from '@/components/navigation/shell/appShellTail';
import { useOptionalAppPaneScopeLayout } from '@/components/appShell/panes/hooks/useAppPaneScopeLayout';
import { usePaneRegion } from '@/components/appShell/panes/paneRegionContext';
import { useModalContentViewport } from '@/modal/context/ModalBoundaryContext';

export type PageFrameProps = Readonly<{
    children?: React.ReactNode;
    column?: PageColumn | 'conversation';
    /** Sections own their header/gutters/gaps; free content gets the page anatomy here. */
    content?: 'free' | 'sections' | 'column';
    underNativeChrome?: boolean;
    style?: StyleProp<ViewStyle>;
    testID?: string;
}>;

/** One frame for pages and the existing constrained-column adapters. */
export const PageFrame = React.memo(function PageFrame(props: PageFrameProps) {
    const content = props.content ?? 'free';
    const column = props.column ?? (content === 'column' ? undefined : 'reading');
    const maxWidth = useLayoutMaxWidth(column);
    // Beside a collection's list (a settings rail) the page keeps a side of its own; alone in a pane, a phone
    // included, its sheets sit on the sheet inset.
    const side = useHappierCollectionLayout()?.detailBeside === true && content !== 'column'
        ? HAPPIER_PAGE_METRICS.detailSideInsetPx : 0;
    const detailWidth = useHappierCollectionDetailWidth();
    const modalViewport = useModalContentViewport();
    const paneLayout = useOptionalAppPaneScopeLayout();
    const paneRegion = usePaneRegion();
    const shell = useAppShellTail();
    const contained = useContainedPageScope();
    const paneWidth = modalViewport?.width
        ?? (paneRegion === 'main' ? paneLayout?.mainRegionWidthPx : undefined)
        ?? detailWidth
        ?? (paneRegion === 'side' ? paneLayout?.sideRegionWidthPx : paneRegion === 'details' ? paneLayout?.detailsRegionWidthPx : undefined);
    const containerWidth = paneWidth ?? shell?.containerWidthPx ?? Dimensions.get('window').width;
    const frameMaxWidth = maxWidth + 2 * side;
    const inset = content === 'free' ? HAPPIER_PAGE_METRICS.sheetInsetPx + side : side;
    // No pane named this page's width, so the sheet's is only a first guess: in a split the page has a part of it.
    // The frame then reads its own, on the web before the first paint.
    const measures = paneWidth === undefined;
    const frameRef = React.useRef<View>(null);
    const [measuredWidth, setMeasuredWidth] = React.useState<number | null>(null);
    React.useLayoutEffect(() => {
        if (!measures || Platform.OS !== 'web') return;
        const width = (frameRef.current as (View & Pick<HTMLElement, 'offsetWidth'>) | null)?.offsetWidth;
        if (width) setMeasuredWidth(width);
    }, [measures]);
    const onLayout = React.useCallback((event: LayoutChangeEvent) => {
        const { width } = event.nativeEvent.layout;
        // A hidden tab has no width; it keeps the last one.
        if (width > 0) setMeasuredWidth(width);
    }, []);
    const outerWidth = (measures ? measuredWidth : null)
        ?? (content === 'sections' ? containerWidth : Math.min(containerWidth, frameMaxWidth));
    const innerWidth = outerWidth - 2 * inset;
    const columnWidth = Math.min(innerWidth, content === 'sections' && !contained ? maxWidth : Infinity);
    const widths = React.useMemo(() => outerWidth > 0 && columnWidth > 0
        ? { outer: outerWidth, column: columnWidth } : null, [outerWidth, columnWidth]);
    const frame = (
        <View
            ref={frameRef}
            onLayout={measures ? onLayout : undefined}
            testID={props.testID}
            style={[
                { width: '100%', alignSelf: 'center' },
                // Sections cap their inner content through the same named-column context.
                content === 'sections' ? (side > 0 ? { paddingHorizontal: side } : null) : { maxWidth: frameMaxWidth },
                content === 'free' ? {
                    paddingHorizontal: inset,
                    paddingTop: props.underNativeChrome
                        ? HAPPIER_PAGE_METRICS.pageHeaderUnderChromePaddingTopPx
                        : HAPPIER_PAGE_METRICS.pageHeaderPaddingTopPx,
                    gap: HAPPIER_PAGE_METRICS.sectionGapPx,
                } : null,
                content === 'column' ? null : { paddingBottom: HAPPIER_PAGE_METRICS.pagePaddingBottomPx },
                props.style,
            ]}
        >
            {props.children}
        </View>
    );
    return (
        <PageFrameWidthsContext.Provider value={widths}>
            {column && column !== 'conversation' ? <PageColumnProvider value={column}>{frame}</PageColumnProvider> : frame}
        </PageFrameWidthsContext.Provider>
    );
});
