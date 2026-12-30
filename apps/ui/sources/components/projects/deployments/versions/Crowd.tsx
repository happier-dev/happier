import * as React from 'react';
import { View, type LayoutChangeEvent } from 'react-native';
import Svg, { Circle } from 'react-native-svg';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

const COLUMNS = 20;
const ROWS = 5;
const ROW_PX = 13;

/** A hundred visitors: the filled ones get this version. The same places stay filled when it becomes more. */
export const Crowd = React.memo(function Crowd({ count, from }: Readonly<{ count: number; from: 'start' | 'end' }>) {
    const { theme } = useUnistyles();
    const [width, setWidth] = React.useState(0);
    const column = width / COLUMNS;
    const radius = Math.min(4, column * 0.32);
    return (
        <View style={styles.root} onLayout={(event: LayoutChangeEvent) => setWidth(event.nativeEvent.layout.width)} importantForAccessibility="no-hide-descendants" aria-hidden>
            {width > 0 ? (
                <Svg width={width} height={ROWS * ROW_PX}>
                    {Array.from({ length: COLUMNS * ROWS }, (_, index) => {
                        const filled = from === 'start' ? index < count : index >= COLUMNS * ROWS - count;
                        return <Circle key={index} cx={(Math.floor(index / ROWS) + 0.5) * column} cy={(index % ROWS + 0.5) * ROW_PX} r={filled ? radius : radius - 0.5}
                            fill={filled ? theme.colors.text.primary : 'none'} fillOpacity={0.72} stroke={filled ? 'none' : theme.colors.text.tertiary} strokeOpacity={0.6} />;
                    })}
                </Svg>
            ) : null}
        </View>
    );
});

const styles = StyleSheet.create(() => ({ root: { height: ROWS * ROW_PX } }));
