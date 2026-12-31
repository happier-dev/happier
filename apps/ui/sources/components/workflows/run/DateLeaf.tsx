import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';

/** The box a row gives the leaf; the leaf stands a little past it above and below, so it adds no height. */
export const DATE_LEAF_WIDTH_PX = 40;
/** What the month band holds at its size: "March" and "April" stand whole, "September" is "Sep". */
const WHOLE_MONTH_MAX_LENGTH = 5;

/** One day as a leaf of a wall calendar: when a repeated date is, or a calendar while its day is unknown. The words beside it say the date, so it stays silent.
 * In a list of schedules (`inRow`) it weighs what the names beside it do. One that is still to come (`coming`) is a dashed leaf. */
export const DateLeaf = React.memo(function DateLeaf(props: Readonly<{ atMs: number | null; timeZone?: string; quiet?: boolean; inRow?: boolean; coming?: boolean }>) {
    const { theme } = useUnistyles();
    const write = (at: number, options: Intl.DateTimeFormatOptions) => formatWithCachedDateTimeFormatter(at, undefined, { ...options, timeZone: props.timeZone });
    const month = props.atMs === null ? '' : write(props.atMs, { month: 'long' });
    return <View style={[styles.leaf, props.quiet ? styles.quiet : null, props.coming ? styles.coming : null]} aria-hidden accessible={false} importantForAccessibility="no-hide-descendants">
        {props.atMs === null ? <Icon name="calendar" size={18} color={theme.colors.text.secondary} /> : <>
            <Text variant="micro" numberOfLines={1} style={styles.month}>{month.length <= WHOLE_MONTH_MAX_LENGTH ? month
                : write(props.atMs, { month: 'short' }).replace(/\.$/u, '')}</Text>
            <Text variant="label" emphasis={props.inRow ? 'medium' : 'semiBold'} style={styles.day}>{write(props.atMs, { day: 'numeric' }).replace(/\D/gu, '')}</Text>
        </>}
    </View>;
});

const styles = StyleSheet.create(theme => ({
    leaf: {
        width: DATE_LEAF_WIDTH_PX, height: 44, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', borderRadius: theme.borderRadius.md,
        borderWidth: 1, borderColor: theme.colors.border.default, backgroundColor: theme.colors.surface.base,
    },
    quiet: { opacity: 0.72 },
    coming: { borderStyle: 'dashed', borderColor: theme.colors.border.strong },
    month: { alignSelf: 'stretch', textAlign: 'center', fontSize: 10, lineHeight: 15, color: theme.colors.text.secondary, backgroundColor: theme.colors.surface.inset },
    day: { flex: 1, fontSize: 18, lineHeight: 26, fontVariant: ['tabular-nums'] },
}));
