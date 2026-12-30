import * as React from 'react';
import { Image } from 'expo-image';
import { View, type LayoutChangeEvent } from 'react-native';
import Animated, { useAnimatedStyle, withTiming } from 'react-native-reanimated';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { LeveledSettingDecisionV1 } from '@happier-dev/protocol/teams/managedDefaults';

import { Icon } from '@/components/ui/icons/Icon';
import { reanimatedMotionTokens } from '@/components/ui/motion/reanimatedMotionTokens';
import { Text } from '@/components/ui/text/Text';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { shadowLevelStyle } from '@/shadowElevation';
import { t } from '@/text';

type Source = LeveledSettingDecisionV1<unknown>['source'];

export type LeveledSettingSheet = Readonly<{
    key: string;
    source: Source;
    place: string;
    /** What this place says. A number stands large beside its unit; other words stand alone. */
    value: string;
    figure: Readonly<{ amount: string; unit: string }> | null;
    setAside?: boolean;
}>;

const FRONT = { width: 240, height: 150 };
const BEHIND = { width: 164, height: 112, top: 38, overlap: 20, step: 140, minStep: 64 };
const NARROW = { frontHeight: 116, rowHeight: 54, step: 42, firstTop: 104, below: 560 };

const PLACE_ICONS = {
    project: 'folder-open', 'personal-project': 'user-circle', member: 'user-circle', group: 'users', team: 'users', home: 'house',
} as const;

function PlaceMark(props: Readonly<{ source: Source; color: string }>) {
    const { theme } = useUnistyles();
    if (props.source === 'default') return <Image
        source={theme.dark ? require('@/assets/images/logo-white.png') : require('@/assets/images/logo-black.png')}
        contentFit="contain" style={{ width: 15, height: 15 }} />;
    const name = props.source in PLACE_ICONS ? PLACE_ICONS[props.source as keyof typeof PLACE_ICONS] : 'shield-check';
    return <Icon name={name} size={16} color={props.color} />;
}

/**
 * Every value somebody chose is a sheet; the one in front counts and the ones it beats lie behind it, nearest first.
 * Sheets keep their identity by place, so a choice that comes forward moves there and nothing seems lost.
 */
export const LeveledSettingSheets = React.memo(function LeveledSettingSheets(props: Readonly<{
    testID: string; front: LeveledSettingSheet; behind: readonly LeveledSettingSheet[]; locked: boolean;
}>) {
    const [width, setWidth] = React.useState(0);
    const onLayout = React.useCallback((event: LayoutChangeEvent) => setWidth(Math.round(event.nativeEvent.layout.width)), []);
    const narrow = width > 0 && width < NARROW.below;
    const count = props.behind.length;
    const step = count > 1
        ? Math.max(BEHIND.minStep, Math.min(BEHIND.step, (width - FRONT.width + BEHIND.overlap - BEHIND.width) / (count - 1)))
        : BEHIND.step;
    const height = narrow
        ? count ? NARROW.firstTop + (count - 1) * NARROW.step + NARROW.rowHeight : NARROW.frontHeight
        : FRONT.height;
    const order = [props.front, ...props.behind];
    // Painted back to front, in an order that follows the place: a sheet never remounts when it comes forward.
    const painted = [...order].sort((left, right) => left.key < right.key ? -1 : left.key > right.key ? 1 : 0);
    return (
        <View testID={props.testID} onLayout={onLayout} style={{ height }}>
            {width > 0 ? painted.map((sheet) => {
                const index = order.indexOf(sheet);
                const front = index === 0;
                return <Sheet
                    key={sheet.key} testID={`${props.testID}.${sheet.key}`} sheet={sheet} front={front} narrow={narrow}
                    locked={front && props.locked} layer={order.length - index}
                    x={front || narrow ? 0 : FRONT.width - BEHIND.overlap + (index - 1) * step}
                    y={front ? 0 : narrow ? NARROW.firstTop + (index - 1) * NARROW.step : BEHIND.top}
                    width={narrow ? width : front ? FRONT.width : BEHIND.width}
                    height={narrow ? front ? NARROW.frontHeight : NARROW.rowHeight : front ? FRONT.height : BEHIND.height}
                />;
            }) : null}
        </View>
    );
});

function Sheet(props: Readonly<{
    testID: string; sheet: LeveledSettingSheet; front: boolean; narrow: boolean; locked: boolean; layer: number;
    x: number; y: number; width: number; height: number;
}>) {
    const { theme } = useUnistyles();
    const reducedMotion = useReducedMotionPreference();
    const { x, y, width, height } = props;
    const moved = useAnimatedStyle(() => {
        const timing = { duration: reducedMotion ? 0 : reanimatedMotionTokens.durationMs.slow, easing: reanimatedMotionTokens.easing.standard };
        return {
            width: withTiming(width, timing), height: withTiming(height, timing),
            transform: [{ translateX: withTiming(x, timing) }, { translateY: withTiming(y, timing) }],
        };
    }, [height, reducedMotion, width, x, y]);
    const { front, narrow, sheet } = props;
    const color = front ? theme.colors.text.primary : theme.colors.text.secondary;
    const row = narrow && !front;
    const note = front ? t('leveledSettings.countsHere') : sheet.setAside ? t('leveledSettings.setAside') : null;
    return (
        <Animated.View testID={props.testID} accessible accessibilityLabel={[sheet.place, sheet.value, note].filter(Boolean).join(', ')}
            style={[styles.sheet, front ? styles.front : styles.behind, row ? styles.row : null,
                !front && !narrow ? styles.tucked : null, sheet.setAside ? styles.setAside : null, { zIndex: props.layer }, moved]}>
            <View style={[styles.place, row ? styles.placeInRow : null]}>
                <PlaceMark source={sheet.source} color={color} />
                <Text variant={front ? 'label' : 'body'} emphasis={front ? 'medium' : undefined} numberOfLines={1} style={[styles.placeName, { color }]}>{sheet.place}</Text>
                {props.locked ? <Icon name="lock" size={14} color={color} /> : null}
            </View>
            <View style={[styles.figure, row ? styles.figureInRow : front && note && !narrow ? styles.figureOverNote : null]}>
                <Text numberOfLines={sheet.figure || row ? 1 : 2} disableUiFontScaling={front && !!sheet.figure}
                    style={[front ? sheet.figure ? styles.amountFront : styles.wordsFront : row ? styles.amountRow : sheet.figure ? styles.amountBehind : styles.wordsBehind, { color }]}>
                    {sheet.figure ? sheet.figure.amount : sheet.value}
                </Text>
                {sheet.figure ? <Text variant={front ? 'heading' : 'body'} emphasis="medium" style={{ color }}>{sheet.figure.unit}</Text> : null}
            </View>
            {note && !row ? <Text variant={front ? 'body' : 'meta'} emphasis={front ? 'medium' : undefined} style={{ color }}>{note}</Text> : null}
        </Animated.View>
    );
}

const styles = StyleSheet.create((theme) => ({
    sheet: { position: 'absolute', left: 0, top: 0, borderRadius: theme.borderRadius.lg, borderWidth: StyleSheet.hairlineWidth, borderColor: theme.colors.border.default },
    front: {
        paddingHorizontal: theme.space.s16, paddingVertical: theme.space.s14, backgroundColor: theme.colors.edge.cardFill,
        ...shadowLevelStyle(theme.colors.shadowLevels[5]),
    },
    behind: { paddingLeft: theme.space.s12, paddingRight: theme.space.s10, paddingVertical: theme.space.s12, backgroundColor: theme.colors.surface.inset },
    // The left edge lies under the sheet before it.
    tucked: { paddingLeft: BEHIND.overlap + theme.space.s10 },
    row: { flexDirection: 'row', alignItems: 'flex-end', gap: theme.space.s10, paddingHorizontal: theme.space.s16, paddingTop: 0, paddingBottom: theme.space.s10 },
    setAside: { borderStyle: 'dashed', borderWidth: 1, borderColor: theme.colors.border.strong },
    place: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6, minWidth: 0 },
    placeInRow: { flex: 1 },
    placeName: { flexShrink: 1, minWidth: 0 },
    figure: { flexDirection: 'row', alignItems: 'baseline', gap: theme.space.s4, marginTop: 'auto' },
    figureInRow: { marginTop: 0 },
    figureOverNote: { marginBottom: theme.space.s8 },
    amountFront: { fontSize: 46, lineHeight: 50, letterSpacing: -2, fontWeight: '600', fontVariant: ['tabular-nums'] },
    wordsFront: { fontSize: 24, lineHeight: 30, letterSpacing: -0.5, fontWeight: '600' },
    amountBehind: { fontSize: 22, lineHeight: 26, letterSpacing: -0.5, fontWeight: '600', fontVariant: ['tabular-nums'] },
    wordsBehind: { fontSize: 15, lineHeight: 20, fontWeight: '600' },
    amountRow: { fontSize: 15, lineHeight: 18, fontWeight: '600', fontVariant: ['tabular-nums'] },
}));
