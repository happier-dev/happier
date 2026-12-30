import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';

import type { DeploymentVersionView } from './deploymentVersionViews';
import { testDayWords } from './testNow';

type Rounds = Pick<DeploymentVersionView, 'countedRounds' | 'test'>;

/** Rounds of the test that is open here, ended because somebody changed the shares. */
export function roundsApart({ countedRounds, test }: Rounds) {
    return countedRounds?.flatMap(({ comparison, interruptedPeriod }) => interruptedPeriod && comparison.testId === test?.id ? [{ comparison, interruptedPeriod }] : []) ?? [];
}

/** What this test counted with other shares: those people keep their page, and no number below has them. */
export const RoundsApart = React.memo(function RoundsApart({ version }: Readonly<{ version: Rounds }>) {
    const { theme } = useUnistyles();
    return <>{roundsApart(version).map(({ comparison, interruptedPeriod }) => (
        <View key={comparison.round} testID={`visitor-test.apart.${comparison.round}`} style={styles.line}>
            <View style={styles.icon}><Icon name="clock" size={16} color={theme.colors.text.secondary} /></View>
            <Text variant="body" style={styles.words}>
                <Text variant="body" emphasis="semiBold" style={styles.strong}>{t('visitorVersions.roundApart', { from: testDayWords(interruptedPeriod.fromMs), to: testDayWords(interruptedPeriod.toMs) })}</Text>
                {' '}{t('visitorVersions.roundApartBody', { people: formatWithCachedNumberFormatter(comparison.versions.reduce((sum, { assigned }) => sum + assigned, 0)) })}
            </Text>
        </View>
    ))}</>;
});

const styles = StyleSheet.create((theme) => ({
    line: { flexDirection: 'row', gap: theme.space.s10, paddingVertical: theme.space.s12, paddingHorizontal: theme.space.s14, borderRadius: theme.borderRadius.lg, backgroundColor: theme.colors.surface.inset },
    icon: { paddingTop: theme.space.s2 },
    words: { flex: 1, color: theme.colors.text.secondary },
    strong: { color: theme.colors.text.primary },
}));
