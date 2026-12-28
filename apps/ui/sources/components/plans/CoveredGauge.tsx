import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { MeterBar } from '@/components/ui/lists/MeterBar';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import type { CostsCovered } from '@/sync/api/supporters/readCostsCovered';
import { t } from '@/text';
import { formatWithCachedDateTimeFormatter, formatWithCachedNumberFormatter, getAppFormattingLocale } from '@/utils/datetime/cachedIntlFormatters';

const MONTH_FORMAT_OPTIONS: Intl.DateTimeFormatOptions = Object.freeze({ month: 'long', timeZone: 'UTC' });
const PERCENT_FORMAT_OPTIONS: Intl.NumberFormatOptions = Object.freeze({ style: 'percent', maximumFractionDigits: 0 });
const TRACK_HEIGHT_PX = 4;

/** "October: 8% of costs covered" over a thin bar (lab `sp3Prompt` with its costs gauge). */
export function CoveredGauge({ covered }: Readonly<{ covered: CostsCovered }>) {
    const { theme } = useUnistyles();
    const month = formatWithCachedDateTimeFormatter(new Date(`${covered.month}-01T00:00:00Z`), undefined, MONTH_FORMAT_OPTIONS);
    const share = covered.percent / 100;
    return (
        <View style={styles.gauge} testID="costs-covered">
            <Text style={styles.label}>
                {t('supporterAsk.costsCovered', {
                    // The month opens the line, and many languages write it in lower case.
                    month: month.charAt(0).toLocaleUpperCase(getAppFormattingLocale()) + month.slice(1),
                    percent: formatWithCachedNumberFormatter(share, undefined, PERCENT_FORMAT_OPTIONS),
                })}
            </Text>
            <MeterBar tone="neutral" fillFraction={share} height={TRACK_HEIGHT_PX} fillColor={theme.colors.supporter.accent} />
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    gauge: { gap: theme.space.s6 },
    label: {
        ...Typography.variant('meta'),
        ...Typography.tabular(),
        color: theme.colors.text.secondary,
    },
}));
