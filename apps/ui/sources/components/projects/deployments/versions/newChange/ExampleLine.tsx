import * as React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

const MARK = '\u0001';

/** One thing somebody could write; a press writes it. It keeps its place when it goes, so nothing moves. */
export const ExampleLine = React.memo(function ExampleLine({ example, hidden, onPress }: Readonly<{ example: string; hidden: boolean; onPress: () => void }>) {
    const [before, after] = t('pageChanges.forExample', { example: MARK }).split(MARK);
    const quoted = t('pageChanges.quoted', { text: example });
    return (
        <View style={[styles.line, hidden ? styles.hidden : null]} aria-hidden={hidden} importantForAccessibility={hidden ? 'no-hide-descendants' : 'auto'}>
            <Pressable testID="new-change.example" accessibilityRole="button" accessibilityLabel={t('pageChanges.forExample', { example: quoted })} disabled={hidden} onPress={onPress}
                style={({ hovered }: { pressed: boolean; hovered?: boolean }) => [styles.press, hovered ? styles.hovered : null]}>
                <Text variant="body" style={styles.words}>{before}<Text variant="body" emphasis="medium" style={styles.example}>{quoted}</Text>{after}</Text>
            </Pressable>
        </View>
    );
});

/** What happens with it once it is made. */
export function NoteLine({ children }: Readonly<{ children: string }>) {
    const { theme } = useUnistyles();
    return <View style={[styles.line, styles.note]}><Icon name="toggle-right" size={16} color={theme.colors.text.secondary} /><Text variant="body" style={styles.noteWords}>{children}</Text></View>;
}

const styles = StyleSheet.create((theme) => ({
    // The composer keeps an empty line under its card; this stands in it.
    line: { alignItems: 'center', marginTop: -20 },
    note: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'center', gap: 9, marginTop: -16, paddingHorizontal: theme.space.s10 },
    noteWords: { color: theme.colors.text.secondary, flexShrink: 1 },
    hidden: { opacity: 0, pointerEvents: 'none' },
    press: { paddingVertical: theme.space.s6, paddingHorizontal: theme.space.s10, borderRadius: 8, maxWidth: '100%' },
    hovered: { backgroundColor: theme.colors.surface.inset },
    words: { color: theme.colors.text.secondary, textAlign: 'center' },
    example: { color: theme.colors.text.primary },
}));
