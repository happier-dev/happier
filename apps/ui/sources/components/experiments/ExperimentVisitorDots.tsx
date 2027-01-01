import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

const VISITORS = 20;

/** Twenty visitors. Filled sees today's version (`old`: the one from before the experiment), a ring still another one, a broken ring nobody knows. */
export function ExperimentVisitorDots(props: Readonly<{ state: 'going' | 'unknown' | 'back'; old?: boolean }>) {
    const { state } = props;
    const known = state === 'going' ? VISITORS / 2 : state === 'back' ? VISITORS : 0;
    return (
        <View style={styles.root}>
            <View style={styles.dots} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden>
                {Array.from({ length: VISITORS }, (_, index) => <View key={index} style={[styles.dot, index < known ? styles.today : state === 'unknown' ? styles.unknown : null]} />)}
            </View>
            <View style={styles.words}>
                <Text variant="meta" style={styles.word}>{t(state === 'unknown' ? 'experimentVisitors.back.notKnown' : props.old ? 'experimentVisitors.kept.old' : 'experimentVisitors.back.today')}</Text>
                {state === 'going' ? <Text variant="meta" style={styles.word}>{t('experimentVisitors.back.going')}</Text> : null}
            </View>
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    root: { width: '100%', maxWidth: 260, marginTop: theme.space.s10, gap: theme.space.s4 },
    dots: { flexDirection: 'row', justifyContent: 'space-between' },
    dot: { width: 8, height: 8, borderRadius: 4, borderWidth: 1.5, borderColor: theme.colors.text.primary },
    today: { backgroundColor: theme.colors.text.primary },
    unknown: { borderStyle: 'dashed', borderColor: theme.colors.text.secondary },
    words: { flexDirection: 'row' },
    word: { flex: 1, color: theme.colors.text.secondary },
}));
