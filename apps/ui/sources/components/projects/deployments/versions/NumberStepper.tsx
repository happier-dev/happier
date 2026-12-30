import * as React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { IconButton } from '@/components/ui/buttons/IconButton';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';

/** One less or more, ten from 100 up; 0.1 + 1 stays 1.1. */
function stepped(value: number, direction: 1 | -1): number {
    const large = direction > 0 ? Math.abs(value) >= 100 : Math.abs(value) > 100;
    return Number((value + direction * (large ? 10 : 1)).toFixed(6));
}

/** − 40 +: a number changed in place. Pressing the number itself types it. */
export const NumberStepper = React.memo(function NumberStepper({ testID, label, value, disabled, onChange, onType }: Readonly<{
    testID: string;
    /** What the number is for. */
    label: string;
    value: number;
    disabled: boolean;
    onChange: (value: number) => void;
    onType: () => void;
}>) {
    const words = formatWithCachedNumberFormatter(value);
    return (
        <View style={styles.root}>
            <IconButton testID={`${testID}.less`} variant="plain" size={28} iconName="minus" accessibilityLabel={t('visitorVersions.numberLess')} disabled={disabled} onPress={() => onChange(stepped(value, -1))} />
            <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={`${label}: ${words}. ${t('visitorVersions.changeValue')}`} disabled={disabled} onPress={onType}
                style={({ hovered }: { pressed: boolean; hovered?: boolean }) => [styles.press, hovered ? styles.hovered : null]}>
                <Text variant="heading" emphasis="semiBold" style={styles.number}>{words}</Text>
            </Pressable>
            <IconButton testID={`${testID}.more`} variant="plain" size={28} iconName="plus" accessibilityLabel={t('visitorVersions.numberMore')} disabled={disabled} onPress={() => onChange(stepped(value, 1))} />
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    root: { flexDirection: 'row', alignItems: 'center' },
    press: { minWidth: 48, minHeight: 28, alignItems: 'center', justifyContent: 'center', paddingHorizontal: theme.space.s4, borderRadius: theme.borderRadius.md },
    hovered: { backgroundColor: theme.colors.surface.hover },
    number: { color: theme.colors.text.primary, fontVariant: ['tabular-nums'] },
}));
