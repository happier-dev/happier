import * as React from 'react';
import { Pressable, View } from 'react-native';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withDelay, withTiming } from 'react-native-reanimated';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Text } from '@/components/ui/text/Text';
import { shadowLevelStyle } from '@/shadowElevation';
import { Typography } from '@/constants/Typography';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

/** Who has the work: an agent's chat or a person, with one line about it. */
export type HandOverParty = Readonly<{ title: string; line: string; mark: React.ReactNode; past?: boolean }>;

/** One thing that goes over. It stands on the side of whoever has it, so a part that failed is seen staying behind. */
export type HandOverGood = Readonly<{
    key: string;
    icon: IconName;
    /** An open question: the one thing here that waits for a person. */
    attention?: boolean;
    title: string;
    line?: string;
    /** The job's pieces, drawn. */
    picture?: React.ReactNode;
    /** The helpers, each of whom can be left where it is before the press. */
    helpers?: readonly Readonly<{ key: string; title: string; stays: boolean }>[];
    /** They stay whatever the person chooses: their computer is off. */
    fixed?: boolean;
    state: 'here' | 'moving' | 'over' | 'failed' | 'waiting';
    onTryAgain?: () => void;
}>;

const Card = React.memo(function Card({ good, stacked, onToggleHelper }: Readonly<{ good: HandOverGood; stacked: boolean; onToggleHelper?: (key: string) => void }>) {
    const { theme } = useUnistyles();
    return <View testID={`hand-over:${good.key}`} style={[styles.card, stacked ? styles.cardStacked : null]}>
        <View style={styles.cardIcon}>{good.attention ? <View style={styles.dot} />
            : <Icon name={good.icon} size={16} color={theme.colors.text.secondary} />}</View>
        <View style={styles.cardWords}>
            <Text style={styles.cardTitle}>{good.title}</Text>
            {good.picture ? <View style={styles.picture}><View style={styles.pictureMarks}>{good.picture}</View>{good.line ? <Text style={styles.pictureLine}>{good.line}</Text> : null}</View>
                : good.line ? <Text style={[styles.cardLine, good.state === 'failed' ? styles.failed : null]}>{good.line}</Text> : null}
            {good.helpers ? <View style={styles.helpers}>{good.helpers.map(helper => <Pressable key={helper.key}
                testID={`hand-over:helper:${helper.key}`} accessibilityRole="checkbox" accessibilityState={{ checked: !helper.stays }}
                accessibilityLabel={helper.title} disabled={!onToggleHelper || good.fixed || good.state !== 'here'} onPress={() => onToggleHelper?.(helper.key)} hitSlop={6}
                style={({ pressed }) => [styles.helper, helper.stays ? styles.helperStays : null, pressed ? styles.pressed : null]}>
                <Text numberOfLines={1} style={[styles.helperName, helper.stays ? styles.helperNameStays : null]}>{helper.title}</Text>
            </Pressable>)}</View> : null}
        </View>
        {good.state === 'moving' ? <ActivitySpinner size={14} />
            : good.onTryAgain ? <Pressable testID={`hand-over:${good.key}:again`} accessibilityRole="button" onPress={good.onTryAgain} hitSlop={10}
                style={({ pressed }) => pressed ? styles.pressed : null}><Text style={styles.again}>{t('common.retry')}</Text></Pressable> : null}
    </View>;
});

const Head = ({ party, right, stacked }: Readonly<{ party: HandOverParty; right?: boolean; stacked: boolean }>) => (
    <View style={[styles.head, stacked ? [styles.headStacked, right ? styles.headRight : null] : null, party.past ? styles.past : null]}>
        {party.mark}<View style={styles.headWords}>
            <Text accessibilityRole="header" numberOfLines={2} style={[styles.headTitle, stacked ? styles.headTitleStacked : null, stacked && right ? styles.alignRight : null]}>{party.title}</Text>
            {party.line ? <Text numberOfLines={2} style={[styles.headLine, stacked && right ? styles.alignRight : null]}>{party.line}</Text> : null}
        </View>
    </View>
);

/** One card, which goes to the side of whoever has it now, one after the other. */
function Seat({ over, index, travel, width, still, children }: Readonly<{
    over: boolean; index: number; travel: number; width: number; still: boolean; children: React.ReactNode;
}>) {
    const place = useSharedValue(over ? 1 : 0);
    React.useEffect(() => {
        const to = over ? 1 : 0;
        place.value = still ? to : withDelay(index * SEAT_DELAY_MS, withTiming(to, { duration: SEAT_MS, easing: SEAT_EASING }));
    }, [index, over, place, still]);
    const moved = useAnimatedStyle(() => ({ transform: [{ translateX: place.value * travel }] }), [travel]);
    return <Animated.View style={[{ width }, moved]}>{children}</Animated.View>;
}

/** A way to choose who leads from now on. */
export function HandOverWay({ icon, title, line, selected, onPress, testID }: Readonly<{
    icon: IconName; title: string; line?: string; selected: boolean; onPress: () => void; testID: string;
}>) {
    const { theme } = useUnistyles();
    const phone = useDeviceType() === 'phone';
    return <Pressable testID={testID} accessibilityRole="button" accessibilityState={{ selected }} accessibilityLabel={line ? `${title}, ${line}` : title} onPress={onPress}
        style={({ hovered, pressed }: { hovered?: boolean; pressed: boolean }) => [styles.way, phone ? styles.wayPhone : null, hovered || pressed ? styles.wayHovered : null, selected ? (phone ? styles.wayPhoneSelected : styles.waySelected) : null]}>
        <Icon name={icon} size={17} color={selected ? theme.colors.text.primary : theme.colors.text.secondary} />
        <View style={styles.wayWords}>
            <Text style={[styles.wayTitle, selected ? styles.wayTitleSelected : null]}>{title}</Text>
            {line ? <Text style={styles.wayLine}>{line}</Text> : null}
        </View>
    </Pressable>;
}

/**
 * What goes over, drawn as what it is: the things stand with whoever has the work and move to the other side.
 * Where there is no room for two sides the cards keep one column and lean to the side of whoever has them.
 */
export const HandOverBoard = React.memo(function HandOverBoard({ from, to, goods, choice, beside, notes, onToggleHelper }: Readonly<{
    from: HandOverParty;
    to: HandOverParty;
    goods: readonly HandOverGood[];
    /** Where it goes, chosen on the empty side. Absent once it is on its way. */
    choice?: React.ReactNode;
    /** Opened under the choice, on the empty side; without two sides it follows the notes. */
    beside?: React.ReactNode;
    /** What stays behind and who goes on paying, said before the press. */
    notes: readonly Readonly<{ key: string; text: React.ReactNode }>[];
    onToggleHelper?: (key: string) => void;
}>) {
    const { theme } = useUnistyles();
    const still = useReducedMotionPreference();
    const [width, setWidth] = React.useState(0);
    const stacked = width > 0 && width < 520;
    const isOver = (good: HandOverGood) => good.state === 'over' || good.state === 'waiting';
    const room = stacked ? width : width - 2 * BOX_PADDING;
    const cardWidth = stacked ? Math.round(width * 0.84) : Math.max(0, room / 2 - 24);
    const travel = stacked ? width - cardWidth : room / 2 + 24;
    const cards = width === 0 ? null : goods.map((good, index) => <Seat key={good.key} over={isOver(good)} index={index} travel={travel} width={cardWidth} still={still}>
        <Card good={good} stacked={stacked} onToggleHelper={onToggleHelper} /></Seat>);
    return <View testID="hand-over" onLayout={event => setWidth(Math.round(event.nativeEvent.layout.width))} style={styles.board}>
        <View style={[styles.heads, stacked ? styles.headsStacked : null]}><Head party={from} stacked={stacked} /><Head party={to} stacked={stacked} right /></View>
        {stacked ? <>{choice}<View style={styles.stack}>{cards}</View></>
            : <View style={[styles.box, beside ? styles.boxWithBeside : null]}>
                <View style={[styles.frame, styles.frameLeft, from.past ? styles.frameEmpty : styles.frameHas]} />
                <View style={[styles.frame, styles.frameRight, from.past ? styles.frameHas : styles.frameEmpty]} />
                <View style={styles.cards}>{cards}</View>
                {choice || beside ? <View style={styles.empty}>{choice}{beside ? <View style={styles.beside}>{beside}</View> : null}</View> : null}
            </View>}
        <View style={styles.notes}>{notes.map(note => <View key={note.key} style={styles.note}>
            <Icon name="info" size={15} color={theme.colors.text.secondary} />
            <Text style={styles.noteText}>{note.text}</Text>
        </View>)}</View>
        {stacked && beside ? <View style={styles.besideBelow}>{beside}</View> : null}
    </View>;
});

const BOX_PADDING = 10;
const SEAT_MS = 620;
const SEAT_DELAY_MS = 95;
const SEAT_EASING = Easing.bezier(0.3, 0.9, 0.25, 1);

const styles = StyleSheet.create(theme => ({
    board: { width: '100%' },
    heads: { flexDirection: 'row', gap: 28 },
    headsStacked: { justifyContent: 'space-between', gap: theme.space.s16, marginBottom: 8 },
    head: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48, paddingHorizontal: 14 },
    headStacked: { flexShrink: 1, flexGrow: 0, flexBasis: 'auto', minHeight: 42, gap: 9, paddingHorizontal: 0 },
    headRight: { flexDirection: 'row-reverse' },
    past: { opacity: 0.45 },
    headWords: { flexShrink: 1, minWidth: 0 },
    headTitle: { ...Typography.variant('heading', 'semiBold'), fontSize: 18, lineHeight: 23, letterSpacing: -0.3, color: theme.colors.text.primary },
    headTitleStacked: { fontSize: 16 },
    headLine: { ...Typography.variant('body', 'regular'), lineHeight: 18, color: theme.colors.text.secondary },
    alignRight: { textAlign: 'right' },
    // Both sides stand in the flow, so the box is as high as the higher one.
    box: { flexDirection: 'row', marginTop: 2, padding: BOX_PADDING },
    cards: { width: '50%', gap: 8 },
    boxWithBeside: { minHeight: 320 },
    frame: { position: 'absolute', top: 0, bottom: 0, width: '50%', borderRadius: 18, borderWidth: 1.5 },
    frameLeft: { left: 0, marginRight: 14, right: '50%', width: 'auto' },
    frameRight: { right: 0, marginLeft: 14, left: '50%', width: 'auto' },
    frameHas: { backgroundColor: theme.colors.surface.inset, borderColor: 'transparent' },
    frameEmpty: { borderColor: theme.colors.border.default },
    empty: { flex: 1, minWidth: 0, marginTop: 6, marginLeft: 20, marginRight: -4, zIndex: 2, gap: 8 },
    beside: { flexGrow: 1, paddingHorizontal: 3 },
    besideBelow: { marginTop: 10 },
    way: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 52, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 9 },
    wayPhone: { minHeight: 48, marginBottom: 6, paddingHorizontal: 8, borderWidth: 1.5, borderColor: 'transparent', backgroundColor: theme.colors.surface.inset },
    wayPhoneSelected: { borderColor: theme.colors.text.primary },
    wayHovered: { backgroundColor: theme.colors.surface.hover },
    waySelected: { backgroundColor: theme.colors.surface.selected },
    wayWords: { flex: 1, minWidth: 0 },
    wayTitle: { ...Typography.variant('body', 'medium'), lineHeight: 19, color: theme.colors.text.secondary },
    wayTitleSelected: { color: theme.colors.text.primary },
    wayLine: { ...Typography.variant('micro', 'regular'), lineHeight: 16, color: theme.colors.text.secondary },
    stack: { gap: 8, paddingVertical: 8 },
    card: {
        flexDirection: 'row', alignItems: 'flex-start', gap: 12, minHeight: 56, paddingHorizontal: 13, paddingTop: 9, paddingBottom: 10, borderRadius: 12,
        borderWidth: 1, borderColor: theme.colors.edge.default, backgroundColor: theme.colors.edge.cardFill, ...shadowLevelStyle(theme.colors.shadowLevels[1]),
    },
    cardStacked: { minHeight: 52, paddingHorizontal: 12, paddingTop: 8, paddingBottom: 9 },
    cardIcon: { width: 17, height: 19, alignItems: 'center', justifyContent: 'center' },
    dot: { width: 10, height: 10, borderRadius: 5, backgroundColor: theme.colors.state.warning.foreground },
    cardWords: { flex: 1, minWidth: 0 },
    cardTitle: { ...Typography.variant('body', 'semiBold'), lineHeight: 19, color: theme.colors.text.primary },
    cardLine: { ...Typography.variant('body', 'regular'), lineHeight: 18, color: theme.colors.text.secondary },
    picture: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, paddingTop: 4 },
    // Many pieces go on in the next row instead of out of the card.
    pictureMarks: { flexShrink: 1 },
    pictureLine: { ...Typography.variant('micro', 'regular'), color: theme.colors.text.secondary },
    failed: { color: theme.colors.state.danger.foreground },
    again: { ...Typography.variant('body', 'semiBold'), color: theme.colors.text.primary },
    helpers: { flexDirection: 'row', flexWrap: 'wrap', gap: 4, paddingTop: 5 },
    helper: { height: 24, maxWidth: '100%', justifyContent: 'center', paddingHorizontal: 9, borderRadius: 7, borderWidth: 1, borderColor: 'transparent', backgroundColor: theme.colors.surface.selected },
    helperStays: { backgroundColor: 'transparent', borderColor: theme.colors.border.default },
    helperName: { ...Typography.variant('meta', 'medium'), color: theme.colors.text.primary },
    helperNameStays: { color: theme.colors.text.tertiary, textDecorationLine: 'line-through' },
    pressed: { opacity: 0.6 },
    notes: { gap: 5, marginTop: 10 },
    note: { flexDirection: 'row', gap: 9, alignItems: 'flex-start' },
    noteText: { ...Typography.variant('body', 'regular'), lineHeight: 18, color: theme.colors.text.secondary, flex: 1 },
}));
