import * as React from 'react';
import { View } from 'react-native';
import Animated, { useAnimatedStyle, withTiming } from 'react-native-reanimated';
import { StyleSheet } from 'react-native-unistyles';

import { reanimatedMotionTokens } from '@/components/ui/motion/reanimatedMotionTokens';
import { Text } from '@/components/ui/text/Text';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { shadowLevelStyle } from '@/shadowElevation';
import { t } from '@/text';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { joinList } from '@/utils/text/joinList';
import { monthName } from './repeatDates';

/** Lab story 4, "When something happens": the two months up to the end of this one, and a sheet where a report came. */
const PAPER = { width: 38, height: 48 } as const;
const GROWN = 1.34;
const TRAVEL = { duration: 320, easing: reanimatedMotionTokens.easing.standard } as const;
const AT_ONCE = { duration: 0 } as const;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Closer to today than this, a date centred on its paper would run into the today line: it ends at the line instead. */
const BESIDE_TODAY_MS = 10 * DAY_MS;

const monthStart = (date: Date, offset: number) => new Date(date.getFullYear(), date.getMonth() + offset, 1).getTime();

/** The days the strip stands for, in this device's own calendar. */
export function readEventStripRange(now: number): Readonly<{ start: number; middle: number; end: number }> {
    const today = new Date(now);
    return { start: monthStart(today, -1), middle: monthStart(today, 0), end: monthStart(today, 1) };
}

/** `came` are only days on which a report really came; without one the strip is just the two months. */
export function EventStrip(props: Readonly<{
    testID: string;
    now: number;
    came: readonly number[];
    mark: React.ReactNode;
    /** Another event is chosen now: what came belongs to the one before. */
    dim: boolean;
    phone: boolean;
}>) {
    const { came, now, phone, dim } = props;
    const { start, middle, end } = readEventStripRange(now);
    const place = (at: number) => `${(at - start) / (end - start) * 100}%` as const;
    const shown = came.filter(at => at >= start && at < end);
    const newest = shown.length > 0 ? Math.max(...shown) : null;
    const day = (at: number) => formatWithCachedDateTimeFormatter(at, undefined, { day: 'numeric', month: 'long' });
    const label = newest === null || dim ? null : day(newest);
    const beside = newest !== null && now - newest < BESIDE_TODAY_MS;
    const months = [start, middle].map(at => monthName(new Date(at - new Date(at).getTimezoneOffset() * 60_000).toISOString()));
    return <View testID={props.testID} accessible accessibilityRole="image" accessibilityLabel={joinList([...months, ...shown.map(day)])}
        style={[styles.strip, newest === null ? styles.bare : phone ? styles.phone : styles.wide]}>
        {[start, middle].map((at, index) => <React.Fragment key={at}>
            {index === 1 ? <View style={[styles.tick, { left: place(at) }]} /> : null}
            <Text variant="meta" numberOfLines={1} style={[styles.month, { left: place(at) }]}>{months[index]}</Text>
        </React.Fragment>)}
        <View testID={`${props.testID}:today`} style={[styles.today, { left: place(now) }]}>
            <Text variant="meta" numberOfLines={1} style={[styles.todayWord, (now - start) / (end - start) > 0.8 ? styles.before : styles.after]}>{t('repeatResult.event.today')}</Text>
            {label !== null && beside ? <Text variant="body" emphasis="semiBold" numberOfLines={1} style={[styles.date, styles.dateBeside]}>{label}</Text> : null}
        </View>
        {shown.map(at => <Paper key={at} testID={`${props.testID}:came-${Math.floor((at - start) / DAY_MS)}`} left={place(at)} mark={props.mark}
            grown={at === newest && !dim} label={at === newest && !beside ? label : null} dim={dim} />)}
    </View>;
}

function Paper(props: Readonly<{ testID: string; left: `${number}%`; mark: React.ReactNode; grown: boolean; label: string | null; dim: boolean }>) {
    const reduced = useReducedMotionPreference();
    const travel = reduced ? AT_ONCE : TRAVEL;
    const { dim, grown } = props;
    const motion = useAnimatedStyle(() => ({
        opacity: withTiming(dim ? 0.4 : 1, travel),
        transform: [{ scale: withTiming(grown ? GROWN : 1, travel) }],
    }), [dim, grown, travel]);
    return <View testID={props.testID} style={[styles.place, { left: props.left }]}>
        {props.label === null ? null : <Text variant="body" emphasis="semiBold" numberOfLines={1} style={styles.date}>{props.label}</Text>}
        <Animated.View style={[styles.paper, motion]}>{props.mark}</Animated.View>
    </View>;
}

const LABEL_WIDTH = 140;

const styles = StyleSheet.create((theme) => ({
    strip: { position: 'relative', borderBottomWidth: 1.5, borderBottomColor: theme.colors.border.default, marginBottom: 40 },
    wide: { height: 128, marginHorizontal: 18 },
    phone: { height: 118, marginHorizontal: theme.space.s12 },
    bare: { height: 40 },
    month: { position: 'absolute', top: '100%', marginTop: 6, color: theme.colors.text.secondary },
    tick: { position: 'absolute', bottom: -1.5, width: 1.5, height: 6, backgroundColor: theme.colors.border.default },
    today: { position: 'absolute', top: 0, bottom: 0, borderLeftWidth: 1.5, borderStyle: 'dashed', borderLeftColor: theme.colors.text.tertiary },
    // A width of its own: the line it hangs on has none to give, and a one-line text is never wider than its parent on the web.
    todayWord: { position: 'absolute', top: -3, width: LABEL_WIDTH, maxWidth: LABEL_WIDTH, color: theme.colors.text.secondary },
    after: { left: 6 },
    before: { right: 6, textAlign: 'right' },
    place: { position: 'absolute', bottom: 6, width: PAPER.width, height: PAPER.height, marginLeft: -PAPER.width / 2 },
    paper: {
        flex: 1, alignItems: 'center', justifyContent: 'center', transformOrigin: '50% 100%', borderRadius: 6, borderWidth: 1, borderColor: theme.colors.border.default,
        backgroundColor: theme.dark ? theme.colors.surface.elevated : theme.colors.surface.base, ...shadowLevelStyle(theme.colors.shadowLevels[3]),
    },
    date: { position: 'absolute', bottom: PAPER.height * GROWN + 6, left: (PAPER.width - LABEL_WIDTH) / 2, width: LABEL_WIDTH, maxWidth: LABEL_WIDTH, textAlign: 'center' },
    dateBeside: { bottom: PAPER.height * GROWN + 12, left: undefined, right: 8, textAlign: 'right' },
}));
