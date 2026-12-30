import * as React from 'react';
import { View } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { StatusDot } from '@/components/ui/status/StatusDot';
import { t } from '@/text';

const DOT_PX = 13;
const GAP_PX = 4;
/** As high as 214 dots stand on a phone. More of them get smaller, until a dot can't be seen any more. */
const FIELD_HEIGHT_PX = 204;
const SMALLEST_DOT_PX = 3;

type Field = Readonly<{ dot: number; pitch: number; columns: number; height: number }>;

function layOut(total: number, width: number): Field | null {
    for (let size = DOT_PX; size >= SMALLEST_DOT_PX; size -= 1) {
        const gap = (GAP_PX * size) / DOT_PX;
        const columns = Math.max(1, Math.floor((width + gap) / (size + gap)));
        const pitch = (width + gap) / columns;
        const height = Math.ceil(total / columns) * pitch - gap;
        if (height <= FIELD_HEIGHT_PX) return { dot: pitch - gap, pitch, columns, height };
    }
    return null;
}

function drawDots(field: Field, from: number, to: number): string {
    const { columns, dot, pitch } = field;
    const r = dot * 0.27;
    const side = dot - 2 * r;
    let path = '';
    for (let index = from; index < to; index += 1) {
        const x = (index % columns) * pitch + r;
        const y = Math.floor(index / columns) * pitch;
        path += `M${x.toFixed(2)} ${y.toFixed(2)}h${side.toFixed(2)}a${r} ${r} 0 0 1 ${r} ${r}v${side.toFixed(2)}a${r} ${r} 0 0 1 ${-r} ${r}h${(-side).toFixed(2)}a${r} ${r} 0 0 1 ${-r} ${-r}v${(-side).toFixed(2)}a${r} ${r} 0 0 1 ${r} ${-r}z`;
    }
    return path;
}

/**
 * One dot for each thing a check looked at. A reading says how many hold and not which, so those that don't hold
 * stand last, and what wasn't looked at after them.
 */
export const GoalReadingDots = React.memo(function GoalReadingDots(props: Readonly<{
    passed: number;
    checked: number;
    total: number;
    working: boolean;
}>) {
    const { passed, total } = props;
    const { theme } = useUnistyles();
    const [width, setWidth] = React.useState(0);
    const field = React.useMemo(() => width > 0 && total > 0 ? layOut(total, width) : null, [total, width]);
    const checked = Math.max(passed, props.checked);
    const paths = React.useMemo(() => field && {
        holds: drawDots(field, 0, passed), open: drawDots(field, passed, checked), unseen: drawDots(field, checked, total),
    }, [checked, field, passed, total]);
    return (
        <View
            testID="session-goal-dots"
            accessibilityRole="image"
            accessibilityLabel={t('goalControl.conditions.covered', { passed, total })}
            onLayout={event => setWidth(event.nativeEvent.layout.width)}
            style={{ height: field?.height ?? 0 }}
        >
            {field && paths ? (
                <Svg width={width} height={field.height}>
                    <Path d={paths.holds} fill={theme.colors.text.primary} fillOpacity={0.15} />
                    <Path d={paths.open} fill={theme.colors.state.danger.foreground} />
                    <Path d={paths.unseen} fill={theme.colors.text.primary} fillOpacity={0.06} />
                </Svg>
            ) : null}
            {field && props.working && checked > passed ? (
                <View style={[styles.next, { left: (passed % field.columns) * field.pitch, top: Math.floor(passed / field.columns) * field.pitch,
                    width: field.dot, height: field.dot, borderRadius: field.dot * 0.27 }]}>
                    <StatusDot size={field.dot} color={theme.colors.state.danger.foreground} isPulsing style={{ borderRadius: field.dot * 0.27 }} />
                </View>
            ) : null}
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    // Covers the still dot below, so the pulse is seen against the card.
    next: { position: 'absolute', backgroundColor: theme.colors.surface.base },
}));
