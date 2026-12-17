import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';

const GLYPH_PX = 14;

/** One settled fact between replies (lab side-chats-anywhere `sca-nav`, `sca-settled`): a glyph, a meta line, and at most one link. */
export function TranscriptQuietLine(props: Readonly<{
    testID: string;
    icon: IconName;
    children: React.ReactNode;
    action?: React.ReactNode;
}>) {
    const { theme } = useUnistyles();
    return <View testID={props.testID} style={styles.line}>
        <View style={styles.glyph}><Icon name={props.icon} size={GLYPH_PX} color={theme.colors.text.tertiary} /></View>
        <Text variant="meta" numberOfLines={2} style={styles.text}>{props.children}</Text>
        {props.action}
    </View>;
}

/** A name inside the line, set apart by weight and ink. */
export function TranscriptQuietLineName(props: Readonly<{ children: string }>) {
    return <Text variant="meta" emphasis="medium" style={styles.name}>{props.children}</Text>;
}

const styles = StyleSheet.create(theme => ({
    line: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s8, minWidth: 0 },
    // The glyph centres on the first line of text, also when the names wrap.
    glyph: { height: theme.space.s16, justifyContent: 'center' },
    text: { flexShrink: 1, minWidth: 0, color: theme.colors.text.secondary },
    name: { color: theme.colors.text.primary },
}));
