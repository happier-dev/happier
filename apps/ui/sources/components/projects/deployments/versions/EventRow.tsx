import * as React from 'react';
import { Image, Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { MiddleEllipsisText } from '@/components/ui/text/MiddleEllipsisText';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { formatMoment } from '@/utils/datetime/formatMoment';

import { readDeploymentEventWeek } from './projectDeploymentEvents';
import type { DeploymentEventView } from './useDeploymentEvents';

export type EventUse = DeploymentEventView['uses'][number];
type EventLink = Readonly<{ key: string; icon: IconName; title: string; onPress?: () => void }>;

const USE_ICONS: Record<EventUse['kind'], IconName> = { funnel: 'funnel-simple', test: 'flask', check: 'bell', product: 'chart-line' };
const SOURCE_ICONS: Record<DeploymentEventView['source'], IconName> = { page: 'cursor', code: 'code', builtIn: 'chart-line' };
const BARS_PX = 34;

/** What somebody does when this event comes. */
export function eventMeaning(event: Pick<DeploymentEventView, 'name' | 'meaning'>): string | null {
    return event.meaning ?? (event.name === '$pageview' ? t('visitorVersions.eventPageview') : null);
}

/** Where it happens, what it means, how often it comes and what counts on it. */
export const EventRow = React.memo(function EventRow({ event, nowMs, first, phone, picture, arrivedNow, onOpenUse, onOpenTests, onPointAgain, onMakePartOfCode, onUseInTest, onTellMe }: Readonly<{
    event: DeploymentEventView;
    nowMs: number;
    /** The first row of the list has no line above it. */
    first: boolean;
    phone: boolean;
    /** The page it happens on. */
    picture?: string;
    /** Its first one came while this list was open. */
    arrivedNow: boolean;
    onOpenUse?: (use: EventUse, eventName: string) => void;
    onOpenTests?: () => void;
    onPointAgain?: (event: DeploymentEventView) => void;
    onMakePartOfCode?: (event: DeploymentEventView) => void;
    onUseInTest?: (eventName: string) => void;
    onTellMe?: (event: DeploymentEventView) => void;
}>) {
    const { theme } = useUnistyles();
    const quiet = theme.colors.text.secondary;
    const meaning = eventMeaning(event);
    const count = readDeploymentEventWeek(event);
    const tests = event.uses.filter((use) => use.kind === 'test');
    // Somebody added it on the page to use it, so the next step stays until something counts on it.
    const unused = event.uses.length === 0 && (arrivedNow || (event.source === 'page' && !event.waitsForFirst));
    // Others still press it: the row stays an ordinary one and only tells where and when a visitor didn't have it.
    const gone = event.missing?.arrivedSince ? null : event.missing;
    const missed = event.missing?.arrivedSince ? event.missing : null;
    const links: EventLink[] = gone && (onPointAgain || onMakePartOfCode) ? [
        ...(onPointAgain ? [{ key: 'again', icon: 'cursor-click' as const, title: t('visitorVersions.pointAgain'), onPress: () => onPointAgain(event) }] : []),
        ...(onMakePartOfCode ? [{ key: 'code', icon: 'code' as const, title: t('visitorVersions.makePartOfCode'), onPress: () => onMakePartOfCode(event) }] : []),
    ] : [
        ...event.uses.filter((use) => use.kind !== 'test' || tests.length < 3).map((use): EventLink => ({ key: `${use.kind}.${use.id}`, icon: USE_ICONS[use.kind], title: use.title, ...(onOpenUse ? { onPress: () => onOpenUse(use, event.name) } : {}) })),
        ...(tests.length < 3 ? [] : [{ key: 'tests', icon: USE_ICONS.test, title: t('visitorVersions.testCount', { count: tests.length }), ...(onOpenTests ? { onPress: onOpenTests } : {}) }]),
        ...(unused && onUseInTest ? [{ key: 'use', icon: USE_ICONS.test, title: t('visitorVersions.useInTest'), onPress: () => onUseInTest(event.name) }] : []),
        ...(unused && onTellMe ? [{ key: 'tell', icon: USE_ICONS.check, title: t('visitorVersions.tellMe'), onPress: () => onTellMe(event) }] : []),
    ];
    const quietWeek = event.waitsForFirst || arrivedNow || gone;
    const words = (
        <View style={styles.words}>
            <Text variant="label" emphasis="semiBold" style={styles.title}>{meaning ?? event.name}</Text>
            {meaning ? <Text style={styles.name} numberOfLines={1}>{event.name}</Text> : null}
        </View>
    );
    const often = gone ? (
        <View testID={`visitor-events.${event.name}.missing`} style={styles.words}>
            <View style={styles.line}>
                <Icon name="warning-circle" size={15} color={theme.colors.state.warning.foreground} />
                <Text variant="body" emphasis="medium" style={styles.title}>{t('visitorVersions.partGone')}</Text>
            </View>
            <Text variant="meta" style={styles.quiet}>{t('visitorVersions.partMissing', { address: gone.address, when: formatMoment(gone.sinceMs, nowMs) })}</Text>
        </View>
    ) : arrivedNow ? (
        <Text testID={`visitor-events.${event.name}.first`} variant="body" emphasis="medium" style={styles.arrived} accessibilityLiveRegion="polite">{t('visitorVersions.firstArrived')}</Text>
    ) : event.waitsForFirst ? (
        <View style={styles.words}>
            <View style={styles.line}><View style={styles.circle} /><Text variant="body" emphasis="medium" style={styles.title}>{t('visitorVersions.countsFromNow')}</Text></View>
            <Text variant="meta" style={styles.quiet}>{t('visitorVersions.firstComes')}</Text>
        </View>
    ) : (
        <View style={styles.words}>
            <Text variant="body" emphasis="medium" style={styles.count}>{count === 0 ? t('visitorVersions.noneThisWeek') : t('visitorVersions.perWeek', { count: formatWithCachedNumberFormatter(count) })}</Text>
            <Text variant="meta" style={styles.quiet}>{event.lastArrivedAtMs === null ? t('visitorVersions.notSeenYet') : t('visitorVersions.lastOne', { when: formatMoment(event.lastArrivedAtMs, nowMs) })}</Text>
        </View>
    );
    const missedLine = missed ? (
        <Text testID={`visitor-events.${event.name}.missed`} variant="meta" style={styles.quiet}>{t('visitorVersions.partMissed', { address: placeWords(missed.address), when: formatMoment(missed.sinceMs, nowMs) })}</Text>
    ) : null;
    const uses = links.length > 0 ? (
        <View style={phone ? styles.usesPhone : styles.uses}>
            {links.map((link) => (
                <Pressable key={link.key} testID={`visitor-events.${event.name}.${link.key}`} accessibilityRole="link" disabled={!link.onPress} onPress={link.onPress} hitSlop={phone ? 6 : undefined} style={[styles.use, phone ? styles.usePhone : null]}>
                    {({ hovered }: { pressed: boolean; hovered?: boolean }) => <>
                        <Icon name={link.icon} size={14} color={hovered ? theme.colors.text.primary : quiet} />
                        <Text variant="body" style={[styles.useTitle, hovered ? styles.title : null]} numberOfLines={1}>{link.title}</Text>
                    </>}
                </Pressable>
            ))}
        </View>
    ) : null;
    const tile = (
        <View style={[styles.tile, phone ? styles.tilePhone : null, arrivedNow ? styles.tileArrived : null]}>
            {picture ? <Image source={{ uri: picture }} style={styles.picture} resizeMode="cover" accessibilityIgnoresInvertColors /> : <>
                <Icon name={SOURCE_ICONS[event.source]} size={20} color={quiet} />
                {event.place && !phone ? <View style={styles.address}><MiddleEllipsisText variant="meta" style={styles.quiet} value={placeWords(event.place.address)} /></View> : null}
            </>}
        </View>
    );
    return (
        <View testID={`visitor-events.${event.name}`} style={[styles.row, first ? styles.rowFirst : null]}>
            {tile}
            {phone ? <View style={styles.stack}>{words}{often}{missedLine}{uses}</View> : <>
                <View style={styles.what}>{words}</View>
                {quietWeek ? <View style={styles.oftenWide}>{often}{missedLine}</View> : (
                    <View style={styles.counted}>
                        <View style={styles.countedLine}>
                            <View style={styles.week} aria-hidden importantForAccessibility="no-hide-descendants">
                                {event.days.map((day, index) => <View key={index} style={[styles.bar, { height: Math.max(3, Math.round(day / Math.max(...event.days, 1) * BARS_PX)) }]} />)}
                            </View>
                            <View style={styles.often}>{often}</View>
                        </View>
                        {missedLine}
                    </View>
                )}
                <View style={styles.usesColumn}>{uses}</View>
            </>}
        </View>
    );
});

function placeWords(address: string): string {
    const { host, pathname } = new URL(address);
    return pathname === '/' ? host : pathname;
}

const styles = StyleSheet.create((theme) => ({
    row: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s20, paddingVertical: theme.space.s12, borderTopWidth: 1, borderTopColor: theme.colors.border.divider },
    rowFirst: { borderTopWidth: 0 },
    tile: { width: 116, height: 74, alignItems: 'center', justifyContent: 'center', gap: theme.space.s4, borderRadius: 9, overflow: 'hidden', backgroundColor: theme.colors.surface.inset, boxShadow: `inset 0 0 0 1px ${theme.colors.border.default}` },
    tilePhone: { width: 84, height: 54, alignSelf: 'flex-start' },
    tileArrived: { boxShadow: `0 0 0 2.5px ${theme.colors.state.success.foreground}` },
    picture: { width: '100%', height: '100%' },
    address: { maxWidth: '100%', paddingHorizontal: theme.space.s8 },
    stack: { flex: 1, minWidth: 0, gap: theme.space.s4 },
    what: { flexGrow: 1.5, flexShrink: 1, flexBasis: 0, minWidth: 0 },
    words: { flexShrink: 1, minWidth: 0 },
    week: { width: 74, flexDirection: 'row', alignItems: 'flex-end', gap: 4, height: BARS_PX },
    bar: { flex: 1, borderRadius: 2, backgroundColor: theme.colors.text.primary, opacity: 0.8 },
    // The bars and the count beside them, as wide as their two columns, so that a line below has room for an address.
    counted: { flexGrow: 0.8, flexShrink: 1, flexBasis: 74 + theme.space.s20, minWidth: 224, gap: theme.space.s8 },
    countedLine: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s20 },
    often: { flex: 1, minWidth: 0 },
    oftenWide: { flexGrow: 1.15, flexShrink: 1, flexBasis: 0, minWidth: 224 },
    usesColumn: { flexGrow: 1.25, flexShrink: 1, flexBasis: 0, minWidth: 0 },
    uses: { gap: 2, alignItems: 'flex-start' },
    usesPhone: { alignItems: 'flex-start' },
    use: { flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: 24, maxWidth: '100%' },
    usePhone: { minHeight: 32 },
    useTitle: { color: theme.colors.text.secondary, flexShrink: 1 },
    line: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    circle: { width: 12, height: 12, marginHorizontal: 2, borderRadius: 6, borderWidth: 1.75, borderColor: theme.colors.text.tertiary },
    title: { color: theme.colors.text.primary, flexShrink: 1 },
    count: { color: theme.colors.text.primary, fontVariant: ['tabular-nums'] },
    arrived: { color: theme.colors.state.success.foreground },
    name: { ...Typography.mono(), fontSize: 12, lineHeight: 18, color: theme.colors.text.secondary },
    quiet: { color: theme.colors.text.secondary },
}));
