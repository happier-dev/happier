import * as React from 'react';
import { Platform, View, type StyleProp, type ViewStyle } from 'react-native';

import { ReportTranscriptCornerClearanceContext, useReportTranscriptCornerClearance } from './ComposerKeyboardContext';

// React Native Web passes `sticky` through to CSS; native platforms scroll the row with its card.
const IN_VIEW = Platform.OS === 'web' ? { position: 'sticky' as 'relative', bottom: 0, zIndex: 1 } : {};
/** The corner control's own place above the transcript's lower edge: 12 px under it, its 40 px, 12 px over it. */
const CORNER_BAND_PX = 64;
/** Eighths of a foot: enough for the control to travel with a foot that rests in its band. */
const FOOT_PARTS = Array.from({ length: 9 }, (_, part) => part / 8);

/**
 * The foot of a transcript card whose actions stay in view while any of the card is. While it stands at the
 * transcript's lower edge, or comes to rest in the corner control's own place, that control stands above it.
 */
export function TranscriptStickyFoot(props: Readonly<{
    children: React.ReactNode;
    style?: StyleProp<ViewStyle>;
}>): React.ReactElement {
    const inTranscript = React.useContext(ReportTranscriptCornerClearanceContext) !== null;
    const footRef = React.useRef<View | null>(null);
    const measureRef = React.useRef<(() => void) | null>(null);
    const [clearance, setClearance] = React.useState(0);
    useReportTranscriptCornerClearance(clearance);

    React.useLayoutEffect(() => {
        const foot = footRef.current as unknown as Element | null;
        if (!inTranscript || Platform.OS !== 'web' || typeof IntersectionObserver !== 'function' || !foot) return;
        let scroller = foot.parentElement;
        while (scroller && !/auto|scroll/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
        if (!scroller) return;
        const root = scroller;
        const measure = () => {
            const box = foot.getBoundingClientRect();
            const edge = root.getBoundingClientRect().bottom;
            const rest = Math.max(0, edge - box.bottom);
            setClearance(box.height > 0 && box.top < edge && rest < CORNER_BAND_PX ? Math.round(box.height + rest) : 0);
        };
        measureRef.current = measure;
        // The browser says when the foot enters, leaves or reaches the edge (1 px tells standing at it from resting
        // above it), and when it crosses the corner control's place, in two lines so that no part of it goes unseen.
        const observers = [1, CORNER_BAND_PX / 2, CORNER_BAND_PX].map(line => new IntersectionObserver(measure,
            { root, rootMargin: `0px 0px ${-line}px 0px`, threshold: FOOT_PARTS }));
        for (const observer of observers) observer.observe(foot);
        return () => {
            measureRef.current = null;
            for (const observer of observers) observer.disconnect();
        };
    }, [inTranscript]);
    // A foot that grows at the edge crosses nothing.
    const onLayout = React.useCallback(() => measureRef.current?.(), []);

    return <View ref={footRef} onLayout={onLayout} style={[IN_VIEW, props.style]}>{props.children}</View>;
}
