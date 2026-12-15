import { StyleSheet } from 'react-native-unistyles';

import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import { useSessionsLibraryCoverage } from './useSessionsLibraryCoverage';

/**
 * More is a passive reader of the selected Homes' retained base membership. The row already says "Sessions", so the
 * count is the number alone in the row's meta column. Partial coverage is labelled as a lower bound.
 */
export function SessionsLibraryMenuCount() {
    const { coverage, count } = useSessionsLibraryCoverage(true);
    if (coverage === 'unknown') return null;
    const label = coverage === 'partial' ? t('sessionsList.library.partialCount', { count })
        : coverage === 'retained' ? t('sessionsList.library.retainedCount', { count })
            : t('sessionsList.library.count', { count });
    return <Text testID="sessions-library:more-count" variant="meta" numberOfLines={1} style={styles.count}>
        {label}
    </Text>;
}

const styles = StyleSheet.create((theme) => ({
    count: { color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
}));
