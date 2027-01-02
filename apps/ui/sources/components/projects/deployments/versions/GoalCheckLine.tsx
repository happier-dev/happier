import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';

export type GoalCheck = Readonly<{
    /** What the test looked for, as people call it. */
    goal: string;
    /** Whom it counts: everybody who does it, or every time it happens. */
    counts: 'people' | 'events';
    /** The check that is on; null when none is. */
    on: Readonly<{ automationId: string; side: 'above' | 'below'; limit: number }> | null;
    onOpen: () => void;
}>;

/** After the choice: whether somebody is told when the goal goes wrong later. */
export const GoalCheckLine = React.memo(function GoalCheckLine({ check, environmentName }: Readonly<{ check: GoalCheck; environmentName: string }>) {
    const { theme } = useUnistyles();
    const { goal, counts, on, onOpen } = check;
    return (
        <View testID="visitor-test.check" style={styles.line}>
            <Icon name="bell" size={16} color={theme.colors.text.secondary} />
            <Text variant="body" style={styles.words}>
                {on ? t(on.side === 'below' ? 'visitorVersions.checkBelow' : 'visitorVersions.checkAbove', { goal, limit: formatWithCachedNumberFormatter(on.limit) }) : t('visitorVersions.checkOff', { goal })}
                <Text variant="body" style={styles.counts}>{' '}{t(counts === 'people' ? 'visitorVersions.checkPeople' : 'visitorVersions.checkEvents', { environment: environmentName })}</Text>
            </Text>
            <TextLinkButton testID="visitor-test.check.open" label={t(on ? 'common.change' : 'visitorVersions.tellMe')} onPress={onOpen} />
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    line: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s10, paddingVertical: theme.space.s12, paddingLeft: theme.space.s16, paddingRight: theme.space.s14, borderRadius: theme.borderRadius.lg, backgroundColor: theme.colors.surface.inset },
    words: { flex: 1, color: theme.colors.text.primary },
    counts: { color: theme.colors.text.secondary },
}));
