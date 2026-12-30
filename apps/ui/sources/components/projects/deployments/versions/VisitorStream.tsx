import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import Svg, { Circle, Path } from 'react-native-svg';

import {
    VISITOR_DOT_COUNT,
    VISITOR_STREAM_HEIGHT_PX,
    visitorStreamDot,
    visitorStreamDotOpacity,
    visitorStreamLaneAt,
    visitorStreamLanes,
    visitorStreamX,
    type VisitorStreamLane,
} from './visitorStreamGeometry';

export type VisitorStreamProps = Readonly<{
    shares: readonly number[];
    widthPx: number;
    /** How wide each lane is beside the others. */
    weights?: readonly number[];
    /** False while nobody looks at the page: the picture stands still. */
    active: boolean;
}>;

const STEPS = 12;

function lanePath(lane: VisitorStreamLane): string {
    const at = (across: number, step: number) =>
        `${visitorStreamX(lane, across, step / STEPS).toFixed(1)} ${(step / STEPS * VISITOR_STREAM_HEIGHT_PX).toFixed(1)}`;
    const left = Array.from({ length: STEPS + 1 }, (_, step) => at(0, step));
    const right = Array.from({ length: STEPS + 1 }, (_, step) => at(1, STEPS - step));
    return `M${[...left, ...right].join('L')}Z`;
}

/** Who gets which version, as a stream of visitors. A still picture; the browser's own file lets it run. */
export const VisitorStream = React.memo(function VisitorStream({ shares, widthPx, weights }: VisitorStreamProps) {
    const { theme } = useUnistyles();
    const lanes = React.useMemo(() => visitorStreamLanes(shares, widthPx, weights), [shares, weights, widthPx]);
    return (
        <View style={{ height: VISITOR_STREAM_HEIGHT_PX }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            {lanes.length === 0 ? null : (
                <Svg width={widthPx} height={VISITOR_STREAM_HEIGHT_PX}>
                    {lanes.map((lane, index) => lane.part === 0 ? null
                        : <Path key={index} d={lanePath(lane)} fill={theme.colors.surface.inset} />)}
                    {Array.from({ length: VISITOR_DOT_COUNT }, (_, index) => {
                        const dot = visitorStreamDot(index);
                        const lane = lanes[visitorStreamLaneAt(lanes, dot.place)]!;
                        return <Circle key={index} cx={visitorStreamX(lane, dot.across, dot.down)} cy={dot.down * VISITOR_STREAM_HEIGHT_PX}
                            r={dot.radius} fill={theme.colors.text.primary} opacity={visitorStreamDotOpacity(dot.down)} />;
                    })}
                </Svg>
            )}
        </View>
    );
});
