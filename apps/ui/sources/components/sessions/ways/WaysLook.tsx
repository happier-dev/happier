import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { Text } from '@/components/ui/text/Text';
import { DateLeaf } from '@/components/workflows/run/DateLeaf';

/** One look on its day: what it came to, or the one that comes. */
export function WaysLook(props: Readonly<{ testID: string; atMs: number; timeZone: string | null; title: string; time: string; coming?: boolean }>) {
    return <View testID={props.testID} style={styles.look}>
        <DateLeaf atMs={props.atMs} timeZone={props.timeZone ?? undefined} inRow coming={props.coming} />
        <View style={styles.words}>
            <Text variant="label" emphasis="medium" style={props.coming ? styles.quiet : null}>{props.title}</Text>
            <Text variant="body" style={styles.quiet}>{props.time}</Text>
        </View>
    </View>;
}

const styles = StyleSheet.create((theme) => ({
    look: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: theme.space.s4 },
    words: { flex: 1, minWidth: 0 },
    quiet: { color: theme.colors.text.secondary },
}));
