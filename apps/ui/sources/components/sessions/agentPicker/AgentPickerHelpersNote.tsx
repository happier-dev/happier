import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { ITEM_SUBTITLE_TEXT_METRICS } from '@/components/ui/lists/itemDensityMetrics';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

/** The agent window's last line in a chat with helpers: another agent takes this chat, and the helpers stay with it. */
export const AgentPickerHelpersNote = React.memo(function AgentPickerHelpersNote({ count }: Readonly<{ count: number }>) {
    return <View testID="agent-picker-helpers-note" style={styles.row}>
        <Text style={styles.text}>{t('stayInCharge.helpersStay', { count })}</Text>
    </View>;
});

const styles = StyleSheet.create(theme => ({
    row: {
        flexDirection: 'row', alignItems: 'center', gap: theme.space.s12,
        paddingHorizontal: theme.space.s12, paddingVertical: theme.space.s10,
        borderTopWidth: 1, borderTopColor: theme.colors.border.default,
    },
    text: { ...ITEM_SUBTITLE_TEXT_METRICS.compact, color: theme.colors.text.secondary, flex: 1 },
}));
