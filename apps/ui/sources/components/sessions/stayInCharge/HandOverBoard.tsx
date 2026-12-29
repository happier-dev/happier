import * as React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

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
    state: 'here' | 'moving' | 'over' | 'failed' | 'waiting';
    onTryAgain?: () => void;
}>;

const Card = React.memo(function Card({ good, onToggleHelper }: Readonly<{ good: HandOverGood; onToggleHelper?: (key: string) => void }>) {
    const { theme } = useUnistyles();
    return <View testID={`hand-over:${good.key}`} style={styles.card}>
        <View style={styles.cardIcon}>{good.attention ? <View style={styles.dot} />
            : <Icon name={good.icon} size={16} color={theme.colors.text.secondary} />}</View>
        <View style={styles.cardWords}>
            <Text style={styles.cardTitle}>{good.title}</Text>
            {good.line ? <Text style={[styles.cardLine, good.state === 'failed' ? styles.failed : null]}>{good.line}</Text> : null}
            {good.picture}
            {good.helpers ? <View style={styles.helpers}>{good.helpers.map(helper => <Pressable key={helper.key}
                testID={`hand-over:helper:${helper.key}`} accessibilityRole="checkbox" accessibilityState={{ checked: !helper.stays }}
                accessibilityLabel={helper.title} disabled={!onToggleHelper || good.state !== 'here'} onPress={() => onToggleHelper?.(helper.key)} hitSlop={6}
                style={({ pressed }) => [styles.helper, helper.stays ? styles.helperStays : null, pressed ? styles.pressed : null]}>
                <Text style={[styles.helperName, helper.stays ? styles.helperNameStays : null]}>{helper.title}</Text>
            </Pressable>)}</View> : null}
        </View>
        {good.state === 'moving' ? <ActivitySpinner size={14} />
            : good.onTryAgain ? <Pressable testID={`hand-over:${good.key}:again`} accessibilityRole="button" onPress={good.onTryAgain} hitSlop={10}
                style={({ pressed }) => pressed ? styles.pressed : null}><Text style={styles.again}>{t('common.retry')}</Text></Pressable> : null}
    </View>;
});

const Head = ({ party, right }: Readonly<{ party: HandOverParty | null; right?: boolean }>) => <View style={[styles.head, right ? styles.headRight : null, party?.past ? styles.past : null]}>
    {party ? <>{party.mark}<View style={styles.headWords}>
        <Text accessibilityRole="header" numberOfLines={2} style={[styles.headTitle, right ? styles.alignRight : null]}>{party.title}</Text>
        <Text numberOfLines={3} style={[styles.headLine, right ? styles.alignRight : null]}>{party.line}</Text>
    </View></> : null}
</View>;

/**
 * What goes over, drawn as what it is: the things stand with whoever has the work and move to the other side.
 * Where there is no room for two sides the cards keep one column and lean to the side of whoever has them.
 */
export const HandOverBoard = React.memo(function HandOverBoard({ from, to, goods, choice, notes, onToggleHelper }: Readonly<{
    from: HandOverParty;
    to: HandOverParty | null;
    goods: readonly HandOverGood[];
    /** Where it goes, chosen on the empty side. Absent once it is on its way. */
    choice?: React.ReactNode;
    /** What stays behind and who goes on paying, said before the press. */
    notes: readonly Readonly<{ key: string; text: React.ReactNode }>[];
    onToggleHelper?: (key: string) => void;
}>) {
    const { theme } = useUnistyles();
    const [width, setWidth] = React.useState(0);
    const stacked = width > 0 && width < 520;
    const isOver = (good: HandOverGood) => good.state === 'over' || good.state === 'waiting';
    const cards = (over: boolean) => goods.filter(good => isOver(good) === over).map(good => <Card key={good.key} good={good} onToggleHelper={onToggleHelper} />);
    return <View testID="hand-over" onLayout={event => setWidth(Math.round(event.nativeEvent.layout.width))} style={styles.board}>
        {stacked ? <>
            <View style={styles.heads}><Head party={from} /><Head party={to} right /></View>
            {choice}
            <View style={styles.stack}>{goods.map(good => <View key={good.key} style={isOver(good) ? styles.leanRight : styles.leanLeft}>
                <Card good={good} onToggleHelper={onToggleHelper} /></View>)}</View>
        </> : <View style={styles.sides}>
            <View style={styles.side}><Head party={from} /><View style={[styles.tray, styles.trayFrom]}>{cards(false)}</View></View>
            <View style={styles.side}><Head party={to} /><View style={styles.tray}>{choice}{cards(true)}</View></View>
        </View>}
        <View style={styles.notes}>{notes.map(note => <View key={note.key} style={styles.note}>
            <Icon name="info" size={14} color={theme.colors.text.secondary} />
            <Text style={styles.noteText}>{note.text}</Text>
        </View>)}</View>
    </View>;
});

const styles = StyleSheet.create(theme => ({
    board: { width: '100%', gap: theme.space.s12 },
    sides: { flexDirection: 'row', gap: theme.space.s24 },
    side: { flex: 1, minWidth: 0, gap: theme.space.s10 },
    heads: { flexDirection: 'row', justifyContent: 'space-between', gap: theme.space.s16 },
    head: { flexShrink: 1, flexDirection: 'row', alignItems: 'center', gap: theme.space.s10, minHeight: 44, paddingHorizontal: theme.space.s4 },
    headRight: { flexDirection: 'row-reverse' },
    past: { opacity: 0.5 },
    headWords: { flexShrink: 1, minWidth: 0 },
    headTitle: { ...Typography.variant('heading', 'semiBold'), color: theme.colors.text.primary },
    headLine: { ...Typography.variant('meta'), color: theme.colors.text.secondary },
    alignRight: { textAlign: 'right' },
    tray: { flex: 1, gap: theme.space.s6, padding: theme.space.s8, borderRadius: 16, borderWidth: 1, borderColor: theme.colors.border.default },
    trayFrom: { backgroundColor: theme.colors.surface.inset, borderColor: 'transparent' },
    stack: { gap: theme.space.s8 },
    leanLeft: { marginRight: '14%' },
    leanRight: { marginLeft: '14%' },
    card: {
        flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s10, padding: theme.space.s12, borderRadius: 10,
        borderWidth: 1, borderColor: theme.colors.border.default, backgroundColor: theme.colors.surface.base,
    },
    cardIcon: { width: 18, height: 18, alignItems: 'center', justifyContent: 'center' },
    dot: { width: 9, height: 9, borderRadius: 5, backgroundColor: theme.colors.state.warning.foreground },
    cardWords: { flex: 1, minWidth: 0, gap: theme.space.s2 },
    cardTitle: { ...Typography.variant('meta', 'semiBold'), color: theme.colors.text.primary },
    cardLine: { ...Typography.variant('meta'), color: theme.colors.text.secondary },
    failed: { color: theme.colors.state.danger.foreground },
    again: { ...Typography.variant('meta', 'semiBold'), color: theme.colors.text.primary },
    helpers: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s6, paddingTop: theme.space.s4 },
    helper: { paddingHorizontal: theme.space.s8, paddingVertical: 3, borderRadius: 6, borderWidth: 1, borderColor: 'transparent', backgroundColor: theme.colors.surface.inset },
    helperStays: { backgroundColor: 'transparent', borderColor: theme.colors.border.default },
    helperName: { ...Typography.variant('meta', 'medium'), color: theme.colors.text.primary },
    helperNameStays: { color: theme.colors.text.secondary, textDecorationLine: 'line-through' },
    pressed: { opacity: 0.6 },
    notes: { gap: theme.space.s6, paddingHorizontal: theme.space.s4 },
    note: { flexDirection: 'row', gap: theme.space.s8, alignItems: 'flex-start' },
    noteText: { ...Typography.variant('meta'), color: theme.colors.text.secondary, flex: 1 },
}));
