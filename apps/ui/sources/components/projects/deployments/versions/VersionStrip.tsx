import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { Text } from '@/components/ui/text/Text';

import type { DeploymentVersionChoiceView } from './deploymentVersionViews';
import { measureFigure, measureOf, measureSuffix, uncountedWords, type DeploymentTestReading } from './testReading';
import { VersionBadge } from './VersionBadge';

/** The main number of every version on one line. */
export const VersionStrip = React.memo(function VersionStrip({ choices, reading, winnerId, replaced = false }: Readonly<{
    choices: readonly DeploymentVersionChoiceView[];
    reading: DeploymentTestReading;
    winnerId: string | null;
    replaced?: boolean;
}>) {
    const goal = reading.comparison.goals.find((candidate) => candidate.purpose === 'main');
    if (!goal) return null;
    const uncounted = uncountedWords(reading, goal, choices.map((choice) => choice.id));
    const words = uncounted ? <Text variant="meta" style={styles.suffix}>{uncounted}</Text> : null;
    if (goal.versions.every((entry) => entry.value === null)) return words;
    const { kind } = measureOf(reading, goal.id);
    const suffix = measureSuffix(kind, false);
    const numbers = (
        <View style={styles.root}>
            {choices.map((choice, index) => {
                const value = goal.versions.find((entry) => entry.version === choice.id)?.value;
                if (value == null) return null;
                const won = winnerId === choice.id;
                return (
                    <View key={choice.id} style={styles.version}>
                        <VersionBadge original={choice.original} index={index} winner={won} replaced={replaced} />
                        <Text variant="label" emphasis="semiBold" style={[styles.number, won ? styles.won : null]}>{measureFigure(kind, goal.unit, value)}</Text>
                    </View>
                );
            })}
            {suffix ? <Text variant="body" style={styles.suffix}>{suffix}</Text> : null}
        </View>
    );
    return words ? <View style={styles.incomplete}>{numbers}{words}</View> : numbers;
});

const styles = StyleSheet.create((theme) => ({
    root: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: theme.space.s14, rowGap: theme.space.s6 },
    incomplete: { gap: theme.space.s4 },
    version: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6 },
    number: { color: theme.colors.text.primary, fontVariant: ['tabular-nums'] },
    won: { color: theme.colors.state.success.foreground },
    suffix: { color: theme.colors.text.secondary },
}));
