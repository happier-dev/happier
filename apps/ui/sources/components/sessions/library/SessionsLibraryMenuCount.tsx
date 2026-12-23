import { StyleSheet } from 'react-native-unistyles';

import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import type { SessionsLibraryCoverage } from './sessionsLibraryState';
import { useSessionsLibraryCoverage } from './useSessionsLibraryCoverage';

/**
 * More is a passive reader of the selected Homes' retained base membership. The row already says "Sessions", so the
 * count is the number alone in the row's meta column. Partial coverage is labelled as a lower bound.
 */
export function SessionsLibraryMenuCount() {
    const label = readSessionsLibraryMenuCountLabel(useSessionsLibraryCoverage(true));
    if (label === null) return null;
    return <Text testID="sessions-library:more-count" variant="meta" numberOfLines={1} style={styles.count}>
        {label}
    </Text>;
}

/** The row's count, or nothing: a partial read that found none bounds nothing ("At least 0"), so it says nothing yet. */
export function readSessionsLibraryMenuCountLabel({ coverage, count }: SessionsLibraryCoverage): string | null {
    if (coverage === 'unknown' || (coverage === 'partial' && count === 0)) return null;
    return coverage === 'partial' ? t('sessionsList.library.partialCount', { count })
        : coverage === 'retained' ? t('sessionsList.library.retainedCount', { count })
            : t('sessionsList.library.count', { count });
}

const styles = StyleSheet.create((theme) => ({
    count: { color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
}));
