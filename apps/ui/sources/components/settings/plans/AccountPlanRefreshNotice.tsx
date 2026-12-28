import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { BareSectionContent } from '@/components/ui/lists/BareSectionContent';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { refreshAccountPlan, type AccountPlanEntry } from '@/sync/domains/plans/accountPlanResource';
import { t } from '@/text';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';

const timeOptions: Intl.DateTimeFormatOptions = Object.freeze({ hour: 'numeric', minute: '2-digit' });

export function AccountPlanRefreshNotice({ status, readAtMs }: Pick<AccountPlanEntry, 'status' | 'readAtMs'>) {
    if (status !== 'error' || readAtMs === null) return null;

    return (
        <ItemGroup surface="none" header="none">
            <BareSectionContent>
                <View style={styles.row}>
                    <Text style={styles.message} accessibilityRole="alert" accessibilityLiveRegion="polite">
                        {t('planSurface.refreshFailedLine', { time: formatWithCachedDateTimeFormatter(readAtMs, undefined, timeOptions) })}
                    </Text>
                    <RoundButton size="small" display="inverted" title={t('planSurface.retry')} action={() => refreshAccountPlan()}
                        testID="account-plan-refresh-retry" />
                </View>
            </BareSectionContent>
        </ItemGroup>
    );
}

const styles = StyleSheet.create(theme => ({
    row: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
    },
    message: {
        ...Typography.variant('body'),
        color: theme.colors.text.secondary,
        flexShrink: 1,
    },
}));
