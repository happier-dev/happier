import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';

/**
 * A start form's section heading (Who, Question) on the form's one edge, with its controls at its end (lab
 * presets-crews-final `pcWho`). A start form is not a list, so it does not borrow the list's quiet group label.
 */
export function ContextualStartLabel(props: Readonly<{ title: string; actions?: React.ReactNode }>) {
    return <View style={styles.row}>
        <Text accessibilityRole="header" numberOfLines={1} style={styles.title}>{props.title}</Text>
        {props.actions}
    </View>;
}

const styles = StyleSheet.create((theme) => ({
    row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: theme.space.s12, paddingBottom: theme.space.s8 },
    title: { ...Typography.variant('label', 'semiBold'), color: theme.colors.text.primary, flexShrink: 1 },
}));
