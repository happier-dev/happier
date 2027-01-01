import * as React from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import Animated, { useAnimatedStyle, withTiming } from 'react-native-reanimated';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import { StyleSheet } from 'react-native-unistyles';

import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { reanimatedMotionTokens } from '@/components/ui/motion/reanimatedMotionTokens';
import { Text } from '@/components/ui/text/Text';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { shadowLevelStyle } from '@/shadowElevation';
import { t } from '@/text';
import { SourceMarks } from './SourceMarks';
import type { RepeatEdition } from './repeatDates';
import type { RepeatResultSource } from './repeatResultSources';

/** Where a card lies: in front, first or second behind it, waiting out of sight, or already taken away. */
type Place = 0 | 1 | 2 | 3 | 'gone';
type Shape = Readonly<{ x: number; y: number; scale: number; width: number; turn: number; opacity: number }>;

/** The window these cards are laid out for. */
export const REPEAT_SHEET_WIDTH = 560;

/** Lab story 4: the front card shows its picture whole; the coming ones look out beside it, on a phone above it. */
const WIDE = {
    height: 232, card: 232, top: 0, picture: { width: 234, height: 172 },
    places: {
        0: { x: 0, y: 0, scale: 1, width: 234, turn: 0, opacity: 1 },
        1: { x: 207, y: 0, scale: 0.92, width: 186, turn: 0, opacity: 1 },
        2: { x: 356, y: 0, scale: 0.84, width: 186, turn: 0, opacity: 1 },
        3: { x: 364, y: 0, scale: 0.78, width: 186, turn: 0, opacity: 0 },
        gone: { x: -18, y: 0, scale: 1, width: 234, turn: -3, opacity: 0 },
    } satisfies Record<Place, Shape>,
} as const;
const PHONE = {
    height: 246, card: 150, top: 96, picture: { width: 204, height: 150 },
    places: {
        0: { x: 0, y: 0, scale: 1, width: 0, turn: 0, opacity: 1 },
        1: { x: 0, y: -48, scale: 0.95, width: 0, turn: 0, opacity: 1 },
        2: { x: 0, y: -93, scale: 0.9, width: 0, turn: 0, opacity: 1 },
        3: { x: 0, y: -130, scale: 0.85, width: 0, turn: 0, opacity: 0 },
        gone: { x: 0, y: 60, scale: 0.98, width: 0, turn: 0, opacity: 0 },
    } satisfies Record<Place, Shape>,
} as const;
export type RepeatPictureSize = Readonly<{ width: number; height: number }>;

/** One finished result as a card: its own picture above its name. */
export type RepeatResultCard = Readonly<{
    title: string;
    fact: string;
    picture: (size: RepeatPictureSize) => React.ReactNode;
}>;

const TRAVEL = { duration: 460, easing: reanimatedMotionTokens.easing.standard } as const;
const AT_ONCE = { duration: 0 } as const;

/**
 * What comes again and again: the real result in front, the next ones behind it as plain sheets with their dates.
 * `left` takes the result away, and every sheet steps one place forward.
 */
export function RepeatDeck(props: Readonly<{
    testID: string;
    result: RepeatResultCard;
    /** One made from the days so far; it lies before the first coming one. */
    example: RepeatResultCard | null;
    making: boolean;
    editions: readonly RepeatEdition[];
    /** What each coming one is made from: a small mark for each. */
    sources: readonly RepeatResultSource[];
    left: boolean;
    selectedAt: number | null;
    onSelect: (at: number) => void;
    phone: boolean;
}>) {
    const layout = props.phone ? PHONE : WIDE;
    const ahead = (props.left ? 0 : 1) + (props.example && !props.left ? 1 : 0);
    return (
        <View testID={props.testID} style={[styles.deck, { height: layout.height }]}>
            {[...props.editions].reverse().map((edition) => {
                const index = props.editions.indexOf(edition);
                const place = Math.min(3, index + ahead) as Place;
                return <DeckCard key={index} phone={props.phone} place={place}>
                    <Sheet testID={`${props.testID}:date-${index}`} edition={edition} sources={props.sources} place={place} phone={props.phone}
                        making={props.making && index === 0} selected={!props.left && props.selectedAt === edition.at}
                        onPress={props.left || place === 3 ? undefined : () => props.onSelect(edition.at)} />
                </DeckCard>;
            })}
            {props.example ? <DeckCard key="example" phone={props.phone} place={props.left ? 'gone' : 1}>
                <ResultCard card={props.example} phone={props.phone} behind tag={t('repeatResult.example')} />
            </DeckCard> : null}
            <DeckCard key="result" phone={props.phone} place={props.left ? 'gone' : 0}>
                <ResultCard card={props.result} phone={props.phone} />
            </DeckCard>
        </View>
    );
}

/** The front card without the deck (lab story 4, "Repeat it exactly"); on a phone its picture alone. `children` stand on its corner. */
export function RepeatFrontCard({ card, phone, children }: React.PropsWithChildren<Readonly<{ card: RepeatResultCard; phone: boolean }>>) {
    return <View style={phone ? styles.alonePhone : styles.alone}>
        {phone ? <View style={[styles.paper, styles.frontShadow]}><View style={styles.clip}><CardPicture card={card} size={PHONE_ALONE_PICTURE} /></View></View>
            : <ResultCard card={card} phone={false} />}
        {children}
    </View>;
}

function CardPicture({ card, size, style }: Readonly<{ card: RepeatResultCard; size: RepeatPictureSize; style?: StyleProp<ViewStyle> }>) {
    return <View style={style ?? size} aria-hidden accessible={false} importantForAccessibility="no-hide-descendants" pointerEvents="none">{card.picture(size)}</View>;
}

function DeckCard(props: React.PropsWithChildren<Readonly<{ phone: boolean; place: Place }>>) {
    const layout = props.phone ? PHONE : WIDE;
    const timing = useReducedMotionPreference() ? AT_ONCE : TRAVEL;
    const { x, y, scale, width, turn, opacity } = layout.places[props.place];
    const moving = useAnimatedStyle(() => ({
        opacity: withTiming(opacity, timing),
        transform: [{ translateX: withTiming(x, timing) }, { translateY: withTiming(y, timing) },
            { rotate: withTiming(`${turn}deg`, timing) }, { scale: withTiming(scale, timing) }],
        ...(width === 0 ? {} : { width: withTiming(width, timing) }),
    }), [opacity, scale, timing, turn, width, x, y]);
    const hidden = props.place === 'gone' || props.place === 3;
    return <Animated.View pointerEvents={hidden ? 'none' : 'auto'} aria-hidden={hidden} accessibilityElementsHidden={hidden}
        importantForAccessibility={hidden ? 'no-hide-descendants' : 'auto'}
        style={[styles.place, props.phone ? styles.placePhone : styles.placeWide, { top: layout.top, height: layout.card,
            zIndex: props.place === 'gone' ? 5 : 4 - props.place }, moving]}>
        {props.children}
    </Animated.View>;
}

function Sheet(props: Readonly<{
    testID: string; edition: RepeatEdition; sources: readonly RepeatResultSource[]; place: Place; phone: boolean; making: boolean; selected: boolean; onPress?: () => void;
}>) {
    const { edition, phone, place } = props;
    const last = place === 2 || place === 3;
    const foot = props.making ? <View style={styles.making}>
        <ActivitySpinner size={14} />
        <Text variant="body" style={styles.quiet}>{t('repeatResult.makingOne')}</Text>
    </View> : <View style={phone ? styles.footLine : styles.footStack}>
        {edition.about ? <Text variant="body" numberOfLines={1} style={[styles.quiet, phone ? styles.footWords : null]}>{t('repeatResult.covers', { month: edition.about })}</Text> : null}
        <SourceMarks sources={props.sources} />
    </View>;
    const content = phone ? <View style={[styles.phoneSheet, last ? styles.later : null]}>
        <View style={styles.phoneHead}>
            <Text variant="display" style={styles.phoneDate}>{edition.date}</Text>
            <Text variant="label" emphasis="regular">{edition.weekdayTime}</Text>
        </View>
        {place === 0 ? foot : null}
    </View> : <View style={[styles.sheet, place === 1 ? styles.behindFirst : last ? styles.behindSecond : null, last ? styles.later : null]}>
        <Text variant="label" style={styles.quiet}>{edition.month}</Text>
        <Text variant="display" style={styles.day}>{edition.day}</Text>
        <Text variant="label" emphasis="regular" numberOfLines={1}>{edition.weekdayTime}</Text>
        <View style={styles.foot}>{foot}</View>
    </View>;
    const label = [edition.fullDate, edition.time, edition.about ? t('repeatResult.covers', { month: edition.about }) : null].filter(Boolean).join(', ');
    return <View style={[styles.paper, styles.sheetShadow, props.selected ? styles.selected : null]}>
        {props.onPress ? <HappierPressable testID={props.testID} accessibilityRole="button" accessibilityLabel={label}
            selected={props.selected} onPress={props.onPress} style={styles.fill}>{content}</HappierPressable> : content}
    </View>;
}

/** The real result: its picture whole, and under it (on a phone beside it) what it is. */
function ResultCard(props: Readonly<{ card: RepeatResultCard; phone: boolean; behind?: boolean; tag?: string }>) {
    const { card, phone, behind } = props;
    const size = phone ? behind ? PHONE_SMALL_PICTURE : PHONE.picture : WIDE.picture;
    const words = <View style={[styles.caption, phone ? styles.captionPhone : null, phone && behind ? styles.captionPeek : null]}>
        <Text variant="label" emphasis="semiBold" numberOfLines={phone && !behind ? 3 : 1}>{card.title}</Text>
        {phone && behind ? null : <Text variant="meta" numberOfLines={1} style={styles.quiet}>{card.fact}</Text>}
    </View>;
    return <View style={[styles.paper, styles.frontShadow]}>
        <View style={[styles.clip, phone ? styles.row : behind ? styles.besideFront : null]}>
            <CardPicture card={card} size={size} style={[phone || !behind ? size : styles.behindPicture, phone ? styles.edgeRight : styles.edgeBottom]} />
            {words}
        </View>
        {props.tag ? <View style={[styles.tag, phone ? styles.tagPhone : styles.tagWide]}>
            <Text variant="meta" emphasis="semiBold" style={styles.tagText}>{props.tag}</Text>
        </View> : null}
    </View>;
}

const PHONE_SMALL_PICTURE = { width: 104, height: 77 } as const;
const PHONE_ALONE_PICTURE = { width: 148, height: 110 } as const;

const styles = StyleSheet.create((theme) => ({
    deck: { position: 'relative' },
    alone: { width: WIDE.places[0].width, height: WIDE.card },
    alonePhone: { width: PHONE_ALONE_PICTURE.width + 2, height: PHONE_ALONE_PICTURE.height + 2, alignSelf: 'center' },
    place: { position: 'absolute', left: 0 },
    placeWide: { transformOrigin: '0% 50%' },
    placePhone: { right: 0, transformOrigin: '50% 0%' },
    paper: {
        flex: 1, borderRadius: theme.borderRadius.lg, borderWidth: 1, borderColor: theme.colors.border.default,
        backgroundColor: theme.dark ? theme.colors.surface.elevated : theme.colors.surface.base,
    },
    sheetShadow: { ...shadowLevelStyle(theme.colors.shadowLevels[3]) },
    frontShadow: { ...shadowLevelStyle(theme.colors.shadowLevels[4]) },
    selected: { borderColor: theme.colors.text.primary },
    fill: { flex: 1 },
    clip: { flex: 1, overflow: 'hidden', borderRadius: theme.borderRadius.lg - 1 },
    row: { flexDirection: 'row' },
    // Behind the front card its first 24 points are covered; the picture keeps its height and is cut at the side.
    besideFront: { paddingLeft: 24 },
    behindPicture: { height: WIDE.picture.height, alignSelf: 'stretch' },
    edgeBottom: { borderBottomWidth: 1, borderBottomColor: theme.colors.border.default, overflow: 'hidden' },
    edgeRight: { borderRightWidth: 1, borderRightColor: theme.colors.border.default, overflow: 'hidden' },
    caption: { paddingHorizontal: 14, paddingTop: 9 },
    captionPhone: { flex: 1, minWidth: 0, alignSelf: 'center', paddingVertical: 12 },
    captionPeek: { alignSelf: 'flex-start', paddingVertical: 11, paddingRight: 90 },
    sheet: { flex: 1, padding: 15 },
    behindFirst: { paddingLeft: 41 },
    behindSecond: { paddingLeft: 39 },
    later: { opacity: 0.75 },
    quiet: { color: theme.colors.text.secondary },
    day: { fontSize: 52, lineHeight: 58, letterSpacing: -2, marginLeft: -2, fontVariant: ['tabular-nums'], color: theme.colors.text.primary },
    foot: { flex: 1, justifyContent: 'flex-end' },
    footStack: { gap: 8 },
    footLine: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
    footWords: { flexShrink: 1 },
    making: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    phoneSheet: { flex: 1, paddingHorizontal: 15, paddingTop: 10, paddingBottom: 13, justifyContent: 'space-between' },
    phoneHead: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: theme.space.s8 },
    phoneDate: { fontSize: 22, lineHeight: 30, letterSpacing: -0.5, color: theme.colors.text.primary },
    tag: { position: 'absolute', right: 10, paddingHorizontal: 8, borderRadius: theme.borderRadius.sm, backgroundColor: theme.colors.text.primary },
    tagWide: { bottom: 68 },
    tagPhone: { top: 10 },
    tagText: { lineHeight: 22, color: theme.colors.surface.base },
}));
