import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { formatWithCachedDateTimeFormatter, formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';

const DAY_MS = 86_400_000;
/** Up to a week every day has its number; a longer round is a row of thin marks. */
const NUMBERED_DAYS = 7;

/** The days of a round, today among them, and the day it goes on by itself. */
export function ExperimentVisitorDays(props: Readonly<{ startedAtMs: number; resultOnMs: number; nowMs: number; beside: boolean }>) {
    const { startedAtMs, beside } = props;
    const { theme } = useUnistyles();
    const count = Math.max(1, Math.round((props.resultOnMs - startedAtMs) / DAY_MS));
    const today = Math.min(count - 1, Math.max(0, Math.floor((props.nowMs - startedAtMs) / DAY_MS)));
    const numbered = count <= NUMBERED_DAYS;
    const words = (index: number, options: Intl.DateTimeFormatOptions) => formatWithCachedDateTimeFormatter(startedAtMs + index * DAY_MS, undefined, options);
    return (
        <View accessible accessibilityRole="image" accessibilityLabel={t('experimentVisitors.now.day', { day: formatWithCachedNumberFormatter(today + 1), count: formatWithCachedNumberFormatter(count) })}
            style={[styles.days, beside ? styles.beside : styles.below, numbered ? null : styles.thin]}>
            {Array.from({ length: count }, (_, index) => numbered ? (
                <View key={index} style={[styles.day, beside ? styles.dayBeside : null, index < today ? styles.gone : index === today ? styles.today : null]}>
                    <Text variant="body" emphasis="semiBold" style={index === today ? styles.todayWords : index < today ? styles.goneWords : styles.quiet} disableUiFontScaling>{words(index, { day: 'numeric' })}</Text>
                    {index === 0 ? <Text variant="meta" style={index === today ? styles.todayWords : styles.quiet} disableUiFontScaling>{words(index, { month: 'short' })}</Text> : null}
                </View>
            ) : <View key={index} style={[styles.mark, index <= today ? styles.markGone : null]} />)}
            <View style={[styles.wakes, beside ? null : styles.wakesNear]}>
                <Icon name="bell" size={ICON_SIZE.xs} color={theme.colors.text.primary} />
                {beside ? <Text variant="meta" emphasis="medium" disableUiFontScaling>{t('experimentVisitors.now.wakes')}</Text> : null}
            </View>
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    days: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4 },
    beside: { alignSelf: 'center' },
    below: { marginTop: theme.space.s12 },
    thin: { gap: 3, minWidth: 220 },
    day: { flexGrow: 1, flexBasis: 0, minWidth: 34, maxWidth: 46, height: 44, alignItems: 'center', justifyContent: 'center', borderRadius: theme.borderRadius.md, backgroundColor: theme.colors.surface.inset },
    dayBeside: { minWidth: 40 },
    gone: { backgroundColor: theme.colors.border.default },
    today: { backgroundColor: theme.colors.text.primary },
    goneWords: { color: theme.colors.text.primary, fontVariant: ['tabular-nums'] },
    todayWords: { color: theme.colors.surface.base, fontVariant: ['tabular-nums'] },
    quiet: { color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
    mark: { flex: 1, height: 16, borderRadius: 2, backgroundColor: theme.colors.border.default },
    markGone: { backgroundColor: theme.colors.text.primary },
    wakes: { height: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: theme.space.s4, paddingHorizontal: theme.space.s8, borderRadius: theme.borderRadius.md, borderWidth: 1, borderColor: theme.colors.border.default },
    wakesNear: { minWidth: 34, paddingHorizontal: 0 },
}));
