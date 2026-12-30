import * as React from 'react';
import { View } from 'react-native';
import Animated, { FadeIn, ReduceMotion } from 'react-native-reanimated';
import Svg, { Circle } from 'react-native-svg';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

const SIZE = 132;
const CENTRE = SIZE / 2;
const RING_FADE_MS = 500;
const RING_STEP_MS = 70;

/** Rings of dots around the one in the middle, smaller and fainter further out. */
const RINGS = ([[13, 10], [25, 20], [37, 30], [49, 40], [61, 50]] as const).map(([radius, count], ring) => ({
    dotRadius: 2.1 - ring * 0.26,
    opacity: 1 - ring * 0.19,
    dots: Array.from({ length: count }, (_, dot) => {
        const angle = (dot / count) * Math.PI * 2 + ring * 0.4;
        return { x: CENTRE + radius * Math.cos(angle), y: CENTRE + radius * Math.sin(angle) };
    }),
}));

/** A target in dots, for a goal that waits for its start: the rings arrive once, from the middle, then stand still. */
export const GoalTarget = React.memo(function GoalTarget(props: Readonly<{ paused?: boolean }>) {
    const { theme } = useUnistyles();
    const ink = theme.colors.text.primary;
    return (
        <View aria-hidden pointerEvents="none" style={[styles.root, props.paused ? styles.paused : null]}>
            <Svg width={SIZE} height={SIZE} style={styles.ring}><Circle cx={CENTRE} cy={CENTRE} r={5} fill={ink} /></Svg>
            {RINGS.map((ring, index) => (
                <Animated.View
                    key={index}
                    entering={FadeIn.delay(index * RING_STEP_MS).duration(RING_FADE_MS).reduceMotion(ReduceMotion.System)}
                    style={styles.ring}
                >
                    <Svg width={SIZE} height={SIZE} opacity={ring.opacity}>
                        {ring.dots.map((dot, key) => <Circle key={key} cx={dot.x} cy={dot.y} r={ring.dotRadius} fill={ink} />)}
                    </Svg>
                </Animated.View>
            ))}
        </View>
    );
});

const styles = StyleSheet.create(() => ({
    root: { width: SIZE, height: SIZE },
    paused: { opacity: 0.4 },
    ring: { position: 'absolute', top: 0, left: 0, width: SIZE, height: SIZE },
}));
