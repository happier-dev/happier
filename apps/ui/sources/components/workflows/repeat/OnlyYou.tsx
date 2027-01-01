import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

/** Nobody else gets what these windows make: it stands beside their answer. */
export function OnlyYou({ text = t('repeatResult.onlyYou') }: Readonly<{ text?: string }>) {
    const { theme } = useUnistyles();
    return <View style={styles.only}>
        <Icon name="lock" size={15} color={theme.colors.text.secondary} />
        <Text variant="body" style={styles.quiet}>{text}</Text>
    </View>;
}

const styles = StyleSheet.create((theme) => ({
    only: { flexDirection: 'row', alignItems: 'center', gap: 7 },
    quiet: { color: theme.colors.text.secondary },
}));
