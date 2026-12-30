import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ITEM_SUBTITLE_TEXT_METRICS } from '@/components/ui/lists/itemDensityMetrics';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

/** The agent window's last line in a chat with helpers: another agent takes this chat, and the helpers stay with it. */
export const AgentPickerHelpersNote = React.memo(function AgentPickerHelpersNote({ count, onHandOver }: Readonly<{
    count: number;
    /** The other way: another chat takes the helpers. Absent where the person can't give them away. */
    onHandOver?: () => void;
}>) {
    const phone = useDeviceType() === 'phone';
    return <View testID="agent-picker-helpers-note" style={styles.row}>
        <Text style={styles.text}>{t('stayInCharge.helpersStay', { count })}</Text>
        {onHandOver ? <RoundButton testID="agent-picker-hand-over" size={phone ? 'normal' : 'small'} display="secondary" title={t('stayInCharge.handOverInstead')} onPress={onHandOver} /> : null}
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
