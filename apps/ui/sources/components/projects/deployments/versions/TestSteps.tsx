import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

const DOT_PX = 16;

/** Where a test stands: made, running, decided. `at` is the step it is in; the last one is done once somebody has `chosen`. */
export const TestSteps = React.memo(function TestSteps({ at, chosen = false }: Readonly<{ at: 0 | 1 | 2; chosen?: boolean }>) {
    const { theme } = useUnistyles();
    const names = [t('visitorVersions.stepMade'), t('visitorVersions.stepRunning'), t('visitorVersions.stepDecided')];
    return (
        <View testID="visitor-test.steps" accessible accessibilityRole="progressbar" accessibilityLabel={names[at]}
            accessibilityValue={{ min: 1, max: names.length, now: at + 1, text: names[at] }} style={styles.root}>
            {names.map((name, index) => {
                const done = index < at || chosen;
                const now = index === at && !done;
                const last = index === names.length - 1;
                return (
                    <View key={name} style={last ? styles.last : styles.step}>
                        <View style={styles.rail}>
                            <View style={[styles.dot, done || now ? styles.dotReached : null]}>
                                {done ? <Icon name="check" size={9} color={theme.colors.surface.base} /> : now ? <View style={styles.dotCore} /> : null}
                            </View>
                            {last ? null : <View style={[styles.line, index < at ? styles.lineReached : null]} />}
                        </View>
                        <Text variant="body" emphasis={now ? 'semiBold' : undefined} style={done || now ? styles.name : styles.nameAhead} numberOfLines={1}>{name}</Text>
                    </View>
                );
            })}
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    root: { flexDirection: 'row' },
    step: { flex: 1, gap: theme.space.s8 },
    last: { gap: theme.space.s8 },
    rail: { flexDirection: 'row', alignItems: 'center', height: DOT_PX },
    dot: { width: DOT_PX, height: DOT_PX, borderRadius: DOT_PX / 2, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: theme.colors.border.default },
    dotReached: { borderWidth: 0, backgroundColor: theme.colors.text.primary },
    dotCore: { width: 6, height: 6, borderRadius: 3, backgroundColor: theme.colors.surface.base },
    line: { flex: 1, height: 2, backgroundColor: theme.colors.border.divider },
    lineReached: { backgroundColor: theme.colors.text.primary },
    name: { color: theme.colors.text.primary },
    nameAhead: { color: theme.colors.text.secondary },
}));
