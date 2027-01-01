import * as React from 'react';
import { Image } from 'expo-image';
import { Platform, View, type LayoutChangeEvent } from 'react-native';
import Animated, { useAnimatedStyle, withTiming } from 'react-native-reanimated';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { LeveledSettingDecisionV1 } from '@happier-dev/protocol/teams/managedDefaults';

import { Avatar } from '@/components/ui/avatar/Avatar';
import { Icon } from '@/components/ui/icons/Icon';
import { reanimatedMotionTokens } from '@/components/ui/motion/reanimatedMotionTokens';
import { Text } from '@/components/ui/text/Text';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { shadowLevelStyle } from '@/shadowElevation';
import { getAvatarUrl } from '@/sync/domains/profiles/profile';
import { useProfile } from '@/sync/domains/state/storage';
import { t } from '@/text';

import { isOwnLeveledSettingSource } from './leveledSettingWords';
import { planLeveledSettingSheets, type LeveledSettingSheetPlacement } from './leveledSettingSheetPlan';

type Source = LeveledSettingDecisionV1<unknown>['source'];

export type LeveledSettingSheet = Readonly<{
    key: string;
    source: Source;
    place: string;
    /** What this place says. A number stands large beside its unit; other words stand alone. Null can't be read here. */
    value: string | null;
    figure: Readonly<{ amount: string; unit: string }> | null;
}>;

const PLACE_ICONS = {
    project: 'folder', group: 'users', team: 'users', home: 'house', policy: 'house',
    request: 'clock', preset: 'sliders-horizontal', 'crew-row': 'users', role: 'person', bot: 'robot',
    step: 'tree-structure', workflow: 'tree-structure', automation: 'calendar', parent: 'users',
} as const;
const MARK = { person: 17, icon: 15 };
/** Nothing stands in front while the value can't be read. */
const NO_SHADOW = Platform.OS === 'web' ? { boxShadow: 'none' } : { shadowOpacity: 0, elevation: 0 };
/** From the edge of the sheet that covers a part of this one to its words. */
const BESIDE = 9;
const HAPPIER_MARK = { width: MARK.icon, height: MARK.icon, opacity: 0.75 };
/** Longer words than this stand smaller, so they still fit the sheet. An East Asian letter is as wide as two others. */
const SHORT_WORD_WIDTH = 8;
const wordWidth = (words: string) => words.length + (words.match(/[\u2e80-\uffff]/g)?.length ?? 0);

const OwnMark = React.memo(function OwnMark() {
    const profile = useProfile();
    return <Avatar id={profile.id} size={MARK.person} imageUrl={getAvatarUrl(profile)} thumbhash={profile.avatar?.thumbhash} />;
});

function PlaceMark(props: Readonly<{ source: Source; color: string; botMark?: React.ReactNode }>) {
    const { theme } = useUnistyles();
    if (props.source === 'bot' && props.botMark) return <>{props.botMark}</>;
    if (isOwnLeveledSettingSource(props.source)) return <OwnMark />;
    if (props.source === 'default') return <Image
        source={theme.dark ? require('@/assets/images/logo-white.png') : require('@/assets/images/logo-black.png')}
        contentFit="contain" style={HAPPIER_MARK} />;
    const name = props.source in PLACE_ICONS ? PLACE_ICONS[props.source as keyof typeof PLACE_ICONS] : 'shield-check';
    return <Icon name={name} size={MARK.icon} color={props.color} />;
}

/** False on the first frame, so what opens can move from where it starts. */
function useArrived(): boolean {
    const [arrived, setArrived] = React.useState(false);
    React.useEffect(() => { setArrived(true); }, []);
    return arrived;
}

/** What opens under the row: the sheets, the sentence and the buttons come in together. */
export function LeveledSettingFan(props: Readonly<{ testID: string; compact?: boolean; children: React.ReactNode }>) {
    const reducedMotion = useReducedMotionPreference();
    const shown = useArrived() || reducedMotion;
    const arriving = useAnimatedStyle(() => {
        const timing = { duration: reducedMotion ? 0 : reanimatedMotionTokens.durationMs.base, easing: reanimatedMotionTokens.easing.standard };
        return { opacity: withTiming(shown ? 1 : 0, timing), transform: [{ translateY: withTiming(shown ? 0 : -6, timing) }] };
    }, [reducedMotion, shown]);
    return <Animated.View testID={props.testID} style={[styles.fan, props.compact ? styles.fanCompact : null, arriving]}>{props.children}</Animated.View>;
}

/**
 * Every value somebody chose is a sheet; the one in front counts and the ones it beats lie behind it, nearest first.
 * Values that cancel each other out stand apart from both. Sheets keep their identity by place, so a choice that
 * comes forward moves there and nothing seems lost.
 */
export const LeveledSettingSheets = React.memo(function LeveledSettingSheets(props: Readonly<{
    testID: string; front: LeveledSettingSheet; behind: readonly LeveledSettingSheet[]; apart: readonly LeveledSettingSheet[]; locked: boolean;
    /** The Bot's own face, for the sheet of what was chosen for it. */
    botMark?: React.ReactNode;
}>) {
    const [width, setWidth] = React.useState(0);
    const onLayout = React.useCallback((event: LayoutChangeEvent) => setWidth(Math.round(event.nativeEvent.layout.width)), []);
    const reducedMotion = useReducedMotionPreference();
    const measured = width > 0;
    const [opened, setOpened] = React.useState(false);
    React.useEffect(() => { if (measured) setOpened(true); }, [measured]);
    const plan = planLeveledSettingSheets({ width, behind: props.behind.length, apart: props.apart.length });
    const { height } = plan;
    const grown = useAnimatedStyle(() => ({
        height: withTiming(height, { duration: reducedMotion || !opened ? 0 : reanimatedMotionTokens.durationMs.slow, easing: reanimatedMotionTokens.easing.standard }),
    }), [height, opened, reducedMotion]);
    const order = [props.front, ...props.behind, ...props.apart];
    // Painted in an order that follows the place: a sheet never remounts when it comes forward.
    const painted = [...order].sort((left, right) => left.key < right.key ? -1 : left.key > right.key ? 1 : 0);
    return (
        <Animated.View testID={props.testID} onLayout={onLayout} style={grown}>
            {measured ? painted.map((sheet) => {
                const index = order.indexOf(sheet);
                const placement = plan.sheets[index];
                return placement ? <Sheet
                    key={sheet.key} testID={`${props.testID}.${sheet.key}`} sheet={sheet} placement={placement} size={plan.size}
                    botMark={props.botMark} locked={index === 0 && props.locked} layer={order.length - index} opened={opened} reducedMotion={reducedMotion}
                /> : null;
            }) : null}
        </Animated.View>
    );
});

function Sheet(props: Readonly<{
    testID: string; sheet: LeveledSettingSheet; placement: LeveledSettingSheetPlacement; size: 'wide' | 'compact' | 'narrow';
    botMark?: React.ReactNode; locked: boolean; layer: number; opened: boolean; reducedMotion: boolean;
}>) {
    const { theme } = useUnistyles();
    const { placement, reducedMotion, sheet, size } = props;
    const { kind, x, y, top, width, height, rotate } = placement;
    const arrived = useArrived() || reducedMotion;
    // The ones behind slide out from under the front sheet when it opens; one that comes later grows in its place.
    const [slides] = React.useState(!props.opened);
    const moved = useAnimatedStyle(() => {
        const timing = { duration: reducedMotion ? 0 : reanimatedMotionTokens.durationMs.slow, easing: reanimatedMotionTokens.easing.standard };
        const away = !arrived && slides && kind !== 'front';
        return {
            width: withTiming(width, timing), height: withTiming(height, timing),
            opacity: withTiming(arrived || slides && kind === 'front' ? 1 : 0, timing),
            transform: [
                // Turned first, then moved along the turned line: of two that stand apart one lies lower, one higher.
                { rotate: `${rotate}deg` }, { translateX: withTiming(away ? 0 : x, timing) }, { translateY: withTiming(away ? top : y, timing) },
                { scale: withTiming(arrived || slides ? 1 : 0.92, timing) },
            ],
        };
    }, [arrived, height, kind, reducedMotion, rotate, slides, top, width, x, y]);
    const front = kind === 'front';
    const row = size === 'narrow' && !front;
    const color = front ? theme.colors.text.primary : theme.colors.text.secondary;
    const note = front ? sheet.value === null ? t(props.locked ? 'leveledSettings.source.notReadYet' : 'leveledSettings.source.unreadable') : t('leveledSettings.countsHere')
        : kind === 'apart' ? t('leveledSettings.setAside') : null;
    const words = sheet.value === null ? '' : sheet.figure ? sheet.figure.amount : sheet.value;
    const long = !sheet.figure && wordWidth(words) > SHORT_WORD_WIDTH;
    const crowded = placement.crowded !== null;
    return (
        <Animated.View testID={props.testID} accessible
            accessibilityLabel={[sheet.place, sheet.value, sheet.value === null && !front ? t('leveledSettings.source.unreadable') : null, note].filter(Boolean).join(', ')}
            style={[styles.sheet, front ? styles.front : kind === 'apart' ? styles.apart : styles.behind,
                front && size !== 'wide' ? size === 'narrow' ? styles.frontNarrow : styles.frontCompact : null,
                row ? styles.row : null, row && kind === 'apart' ? styles.rowApart : null, kind !== 'behind' || row ? null : crowded ? styles.crowded : { paddingLeft: placement.covered + BESIDE }, front && sheet.value === null ? [styles.frontUnreadable, NO_SHADOW] : null,
                { zIndex: props.layer }, moved]}>
            <View style={[styles.place, row ? styles.placeInRow : crowded ? styles.placeCrowded : null]}>
                <PlaceMark source={sheet.source} color={color} botMark={props.botMark} />
                {crowded ? null : <Text variant={front ? 'label' : 'body'} emphasis={front ? 'medium' : undefined} numberOfLines={1} style={[styles.placeName, { color }]}>{sheet.place}</Text>}
                {props.locked ? <View style={styles.lock}><Icon name="lock" size={14} color={color} /></View> : null}
            </View>
            {sheet.value === null ? <View style={row ? null : styles.said}><Icon name="key" size={front ? 26 : 15} color={theme.colors.text.secondary} /></View>
                : crowded && long ? null : (
                    <Text emphasis="semiBold" numberOfLines={!long || row ? 1 : front ? 2 : 3} disableUiFontScaling={front}
                        style={[styles.words, row ? null : styles.said, wordsStyle({ front, long, size, row }), crowded ? styles.wordsCrowded : null, { color }]}>
                        {words}
                        {sheet.figure && placement.crowded !== 'number' ? <Text emphasis="medium" disableUiFontScaling={front}
                            style={[styles.unit, front ? size === 'narrow' ? styles.unitFrontNarrow : styles.unitFront : row || crowded ? styles.unitRow : null, { color }]}>
                            {`\u00A0${sheet.figure.unit}`}</Text> : null}
                    </Text>
                )}
            {note && !row ? <Text variant={front ? 'body' : 'meta'} emphasis={front ? 'medium' : undefined}
                style={[front ? sheet.figure || sheet.value === null ? size === 'narrow' ? styles.noteUnderNumberNarrow : styles.noteUnderNumber : styles.noteUnderWords : sheet.figure ? styles.noteUnderWords : null, { color }]}>{note}</Text> : null}
        </Animated.View>
    );
}

function wordsStyle(input: Readonly<{ front: boolean; long: boolean; size: 'wide' | 'compact' | 'narrow'; row: boolean }>) {
    const { front, long, size, row } = input;
    if (row) return long ? styles.rowLong : styles.rowShort;
    if (!front) return long ? styles.behindLong : styles.behindShort;
    if (size === 'narrow') return long ? styles.frontNarrowLong : styles.frontNarrowShort;
    if (size === 'compact') return long ? styles.frontCompactLong : styles.frontCompactShort;
    return long ? styles.frontLong : styles.frontShort;
}

function sheetShadow(color: string, dark: boolean): string {
    const layer = (percent: number) => `color-mix(in srgb, ${color} ${percent}%, transparent)`;
    return dark ? `0 10px 28px ${layer(45)}` : `0 10px 28px ${layer(13)}, 0 2px 5px ${layer(6)}`;
}

const styles = StyleSheet.create((theme) => ({
    fan: { gap: theme.space.s16, paddingTop: theme.space.s10, paddingBottom: theme.space.s10 },
    fanCompact: { gap: 13, paddingTop: theme.space.s2, paddingBottom: theme.space.s16 },
    // Every padding counts the one pixel of the edge in.
    sheet: { position: 'absolute', left: 0, top: 0, borderRadius: theme.borderRadius.xl, borderWidth: 1, borderColor: theme.colors.edge.default },
    front: {
        paddingHorizontal: 17, paddingVertical: 13, backgroundColor: theme.colors.edge.floatingFill,
        // The sheet in front lies on the others: softer and wider than the ladder's floating steps, which are for surfaces above the page.
        ...(Platform.OS === 'web' ? { boxShadow: sheetShadow(theme.colors.shadow.color, theme.dark) } : shadowLevelStyle(theme.colors.shadowLevels[5])),
    },
    frontCompact: { paddingHorizontal: 15, paddingVertical: 11 },
    frontNarrow: { paddingHorizontal: 15, paddingVertical: theme.space.s12 },
    frontUnreadable: { backgroundColor: theme.colors.surface.inset },
    // The left side lies under the sheet before it, so the words begin beside that one (`covered`). On dark the page's own step keeps it below the front sheet.
    behind: {
        paddingTop: theme.space.s10, paddingBottom: theme.space.s10, paddingRight: theme.space.s8,
        backgroundColor: theme.dark ? theme.colors.surface.base : theme.colors.surface.inset,
    },
    apart: { paddingVertical: theme.space.s10, paddingHorizontal: theme.space.s12, borderStyle: 'dashed', borderWidth: 1.5, borderColor: theme.colors.border.strong },
    crowded: { paddingLeft: 0, paddingRight: theme.space.s10 },
    row: {
        flexDirection: 'row', alignItems: 'flex-end', gap: theme.space.s10, paddingHorizontal: theme.space.s16, paddingTop: 0, paddingBottom: 9,
    },
    rowApart: { backgroundColor: theme.colors.surface.base },
    place: { flexDirection: 'row', alignItems: 'center', gap: 7, minWidth: 0 },
    placeInRow: { flex: 1 },
    placeCrowded: { justifyContent: 'flex-end' },
    placeName: { flexShrink: 1, minWidth: 0 },
    lock: { marginLeft: 'auto' },
    said: { marginTop: 'auto' },
    words: { fontVariant: ['tabular-nums'] },
    wordsCrowded: { textAlign: 'right' },
    // The large words' lines are lower than their letters: a letter such as y keeps its tail, and nothing moves for it.
    frontShort: { fontSize: 46, lineHeight: 50, letterSpacing: -2, paddingBottom: 4, marginBottom: -4 },
    frontLong: { fontSize: 21, lineHeight: 26, letterSpacing: -0.5 },
    frontCompactShort: { fontSize: 40, lineHeight: 44, letterSpacing: -2, paddingBottom: 4, marginBottom: -4 },
    frontCompactLong: { fontSize: 18, lineHeight: 23, letterSpacing: -0.5 },
    frontNarrowShort: { fontSize: 38, lineHeight: 42, letterSpacing: -1.5, paddingBottom: 4, marginBottom: -4 },
    frontNarrowLong: { fontSize: 19, lineHeight: 24, letterSpacing: -0.4 },
    behindShort: { fontSize: 22, lineHeight: 26, letterSpacing: -0.5 },
    behindLong: { fontSize: 14, lineHeight: 18, letterSpacing: -0.1 },
    rowShort: { fontSize: 15, lineHeight: 18, letterSpacing: -0.1 },
    rowLong: { fontSize: 13, lineHeight: 18, letterSpacing: -0.1, maxWidth: '58%', textAlign: 'right' },
    unit: { fontSize: 14, letterSpacing: 0 },
    unitFront: { fontSize: 18 },
    unitFrontNarrow: { fontSize: 16 },
    unitRow: { fontSize: 12 },
    noteUnderNumber: { marginTop: theme.space.s12 },
    noteUnderNumberNarrow: { marginTop: theme.space.s10 },
    noteUnderWords: { marginTop: theme.space.s2 },
}));
