import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

/** Why the start sheet's Start waits, above its footer. A reason a new read can clear ends in that read's Retry. */
export function ReviewStartFooterReason({ reason, onRetry }: Readonly<{ reason: string; onRetry?: () => void }>): React.ReactElement {
    return <View style={styles.row}>
        <Text testID="review-start-footer-status" variant="meta" accessibilityLiveRegion="polite" style={styles.reason}>{reason}</Text>
        {onRetry ? <TextLinkButton testID="review-start-footer-retry" size="meta" tone="strong" label={t('common.retry')} onPress={onRetry} /> : null}
    </View>;
}

const styles = StyleSheet.create((theme) => ({
    row: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    reason: { flexShrink: 1 },
}));
