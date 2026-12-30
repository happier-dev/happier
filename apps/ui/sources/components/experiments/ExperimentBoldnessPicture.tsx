import * as React from 'react';
import { View } from 'react-native';
import Svg, { Circle, Path, Rect } from 'react-native-svg';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import type { ExperimentBoldness } from './experimentStartDraft';

const FLOOR = 92;
const DEPTH_X = 7;
const DEPTH_Y = 5;
type Step = readonly [x: number, width: number, height: number, tone?: 'before' | 'big'];
const STEPS: Readonly<Record<ExperimentBoldness, readonly Step[]>> = {
    careful: [[12, 25, 18], [37, 25, 25], [62, 25, 31], [87, 25, 38], [112, 25, 44]],
    big_steps: [[12, 25, 18], [37, 25, 27], [62, 25, 32], [87, 42, 72, 'big']],
    from_scratch: [[12, 34, 20, 'before'], [66, 30, 48], [96, 42, 68]],
};
/** Tries beside the path that brought nothing: they lead to the big step. */
const MISSES: Partial<Record<ExperimentBoldness, readonly (readonly [number, number])[]>> = { big_steps: [[72, 46], [80, 26]] };

/** A small path for each way to try. What tells them apart is where the big step is. */
export const ExperimentBoldnessPicture = React.memo(function ExperimentBoldnessPicture(props: Readonly<{ boldness: ExperimentBoldness }>) {
    const { theme } = useUnistyles();
    const ink = theme.colors.text.primary;
    return (
        <View style={StyleSheet.absoluteFill} accessibilityElementsHidden importantForAccessibility="no-hide-descendants"><Svg viewBox="4 8 146 88" width="100%" height="100%">
            {STEPS[props.boldness].map(([x, width, height, tone]) => {
                const top = FLOOR - height;
                const strength = tone === 'big' ? 0.3 : tone === 'before' ? 0.05 : 0.11;
                return (
                    <React.Fragment key={x}>
                        <Rect x={x} y={top} width={width} height={height} fill={ink} fillOpacity={strength} />
                        <Path d={`M${x} ${top}l${DEPTH_X} -${DEPTH_Y}h${width}l-${DEPTH_X} ${DEPTH_Y}z`} fill={ink} fillOpacity={tone === 'big' ? 1 : strength * 2.2} />
                        <Path d={`M${x + width} ${top}l${DEPTH_X} -${DEPTH_Y}V${FLOOR}h-${DEPTH_X}z`} fill={ink} fillOpacity={strength * 1.6} />
                    </React.Fragment>
                );
            })}
            {MISSES[props.boldness]?.map(([x, y]) => <Circle key={x} cx={x} cy={y} r={3} fill={theme.colors.surface.base} stroke={ink} strokeOpacity={0.6} strokeWidth={1.4} />)}
        </Svg></View>
    );
});
