import * as React from 'react';
import { View, type LayoutChangeEvent } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { useWidgetPresentation } from '@happier-dev/plugin-ui';

import { useWidgetSummaryHeightPx, WidgetSummary, type WidgetSummaryProps } from './WidgetSummary';

/** In a short card the words take half of it, up to a readable measure; the picture takes the rest. */
const SIDE_SUMMARY_SHARE = 0.5;
const SIDE_SUMMARY_MAX_PX = 340;

/** The words' and the picture's widths in this card; no widths before the card is measured. */
export function resolveWidgetSummaryPictureWidths(presentation: ReturnType<typeof useWidgetPresentation>, gap: number) {
    const width = presentation?.geometry?.width;
    if (width === undefined || presentation?.footprint.height !== 'compact') return { summary: width, picture: width };
    const summary = Math.min(Math.floor((width - gap) * SIDE_SUMMARY_SHARE), SIDE_SUMMARY_MAX_PX);
    return { summary, picture: width - gap - summary };
}

/** The picture's room (no width before the card is measured), and whether it stands beside the words or under them. */
export type WidgetPictureRoom = Readonly<{ width: number | undefined; height: number; beside: boolean }>;

/**
 * A card body that is one summary and one picture (lab Workflows, Your Home, Local services). The card's footprint
 * decides how they stand: a regular-height card sets the summary over a full-width picture, a compact one sets them side
 * by side. The words are never shortened to make room; the picture takes what they leave.
 */
export function WidgetSummaryPicture(props: Readonly<{
    summary: Omit<WidgetSummaryProps, 'hairline' | 'widthPx' | 'unitWraps' | 'testID'>;
    /** The picture's key: beside the words of a regular card, under them when they leave no room; a short card leaves it out. */
    aside?: React.ReactNode;
    /** Null while there is nothing to draw: the summary stands alone. */
    picture: ((room: WidgetPictureRoom) => React.ReactNode) | null;
    testID: string;
}>) {
    const { theme } = useUnistyles();
    const presentation = useWidgetPresentation();
    const gap = theme.space.s16;
    const width = presentation?.geometry?.width;
    const room = presentation?.bodyAllowance ?? presentation?.geometry?.height ?? 0;
    const side = presentation?.footprint.height === 'compact' && props.picture !== null;
    const reserved = useWidgetSummaryHeightPx(side ? null
        : { unit: Boolean(props.summary.unit), sentence: Boolean(props.summary.sentence), hairline: false });
    const [measured, setMeasured] = React.useState<number | null>(null);
    const onSummaryLayout = React.useCallback((event: LayoutChangeEvent) => {
        setMeasured(Math.ceil(event.nativeEvent.layout.height));
    }, []);
    const widths = resolveWidgetSummaryPictureWidths(presentation, gap);
    const summaryWidth = side ? widths.summary : width;
    const summary = <WidgetSummary {...props.summary} testID={`${props.testID}.summary`} hairline={false} unitWraps widthPx={summaryWidth} />;
    const picture = props.picture?.({
        beside: side,
        width: side ? widths.picture : width,
        height: Math.max(0, side ? room : room - (measured ?? reserved) - gap),
    });
    // One tree for both, so a card that changes height keeps its picture mounted.
    return (
        <View style={side ? { flexDirection: 'row', alignItems: 'flex-start', gap } : { gap }}>
            <View testID={`${props.testID}.summary-room`} onLayout={onSummaryLayout}
                style={side ? { width: summaryWidth ?? `${SIDE_SUMMARY_SHARE * 100}%`, maxWidth: SIDE_SUMMARY_MAX_PX }
                    : props.aside ? { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: gap, rowGap: theme.space.s8 } : undefined}>
                {side || !props.aside ? summary : <>
                    <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: SIDE_SUMMARY_MAX_PX, minWidth: 0 }}>{summary}</View>
                    <View style={{ flexShrink: 1, minWidth: 0 }}>{props.aside}</View>
                </>}
            </View>
            {picture ? <View style={side ? { flex: 1, minWidth: 0 } : undefined}>{picture}</View> : null}
        </View>
    );
}
