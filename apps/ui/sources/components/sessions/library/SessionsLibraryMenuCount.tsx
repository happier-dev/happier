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
    return <Text testID="sessions-library:more-count" variant="meta" numberOfLines={1} style={styles.count}>
        {t(coverage === 'partial' ? 'sessionsList.library.partialCount' : 'sessionsList.library.count', { count })}
    </Text>;
}

const styles = StyleSheet.create((theme) => ({
    count: { color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
}));
