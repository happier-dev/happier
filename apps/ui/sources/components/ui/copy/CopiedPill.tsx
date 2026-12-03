import * as React from 'react';
import type { StyleProp, ViewStyle } from 'react-native';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { useHappierMaterialColorResolver } from '@happier-dev/plugin-ui/presentation';

import { SafeIonicons } from '@/components/ui/icons/SafeIonicons';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { Icon } from '@/components/ui/icons/Icon';

type CopiedPillProps = Readonly<{
    visible: boolean;
    label?: string;
    testID?: string;
    style?: StyleProp<ViewStyle>;
}>;

export function CopiedPill(props: CopiedPillProps) {
    const { theme } = useUnistyles();
    const paintColor = useHappierMaterialColorResolver();
    if (!props.visible) return null;

    const label = props.label ?? t('common.copied');

    return (
        <View
            testID={props.testID}
            pointerEvents="none"
            accessibilityRole="text"
            accessibilityLabel={label}
            accessibilityLiveRegion="polite"
            style={[styles.container, { backgroundColor: paintColor(theme.colors.surface.elevated) }, props.style]}
        >
            <Icon name="check" size={14} color={styles.icon.color} />
            <Text style={styles.label}>{label}</Text>
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    container: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s4,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: theme.colors.border.default,
        backgroundColor: theme.colors.surface.elevated,
        paddingHorizontal: theme.space.s8,
        paddingVertical: 3,
    },
    icon: {
        color: theme.colors.state.success.foreground,
    },
    label: {
        color: theme.colors.text.primary,
        fontSize: 12,
        lineHeight: 16,
    },
}));
