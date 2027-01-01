import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';

/** One line for what happens now: its mark, what it is, a sentence, and what is drawn under or beside them. */
export function ExperimentNowLine(props: Readonly<{ icon: React.ReactNode; title: React.ReactNode; line?: string; beside?: boolean; children?: React.ReactNode; testID?: string }>) {
    return (
        <View testID={props.testID} style={styles.now}>
            <View style={styles.mark}>{props.icon}</View>
            <View style={styles.words}>
                <Text variant="label" emphasis="semiBold" numberOfLines={typeof props.title === 'string' ? 2 : undefined}>{props.title}</Text>
                {props.line ? <Text variant="body" accessibilityLiveRegion="polite" style={styles.quiet}>{props.line}</Text> : null}
                {props.beside ? null : props.children}
            </View>
            {props.beside ? props.children : null}
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    now: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s12 },
    mark: { width: ICON_SIZE.sm, minHeight: 20, alignItems: 'center', justifyContent: 'center' },
    words: { flex: 1, minWidth: 0 },
    quiet: { color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
}));
