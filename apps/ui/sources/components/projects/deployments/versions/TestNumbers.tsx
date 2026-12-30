import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import type { DeploymentVersionChoiceView } from './deploymentVersionViews';
import { measureFigure, measureOf, type DeploymentTestReading } from './testReading';
import { VersionBadge } from './VersionBadge';

type Judgment = Readonly<{ words: string; tone: 'good' | 'bad' | 'plain' }>;

/** Everything the test counted: goals first, then what must not get worse. */
export const TestNumbers = React.memo(function TestNumbers({ reading, choices, over }: Readonly<{ reading: DeploymentTestReading; over: boolean; choices: readonly DeploymentVersionChoiceView[] }>) {
    const { comparison } = reading;
    const cells = [
        ...comparison.goals.map((goal) => ({ measured: goal, judge: (id: string): Judgment | null => {
            const range = goal.contrasts.find((contrast) => contrast.version === id)?.range;
            if (!over || !range) return null;
            const up = range.lower > 0, down = range.upper < 0;
            if (!up && !down) return { words: t('visitorVersions.resClose'), tone: 'plain' };
            return (goal.direction === 'higher') === up ? { words: t('visitorVersions.better'), tone: 'good' } : { words: t('visitorVersions.worse'), tone: 'bad' };
        } })),
        ...comparison.limits.map((limit) => ({ measured: limit, judge: (id: string): Judgment | null => {
            const judgment = limit.contrasts.find((contrast) => contrast.version === id)?.judgment;
            if (!judgment) return null;
            return judgment === 'within' ? { words: t('visitorVersions.limitWithin'), tone: 'plain' }
                : judgment === 'worse' ? { words: t('visitorVersions.limitWorse'), tone: 'bad' } : { words: t('visitorVersions.limitUnsure'), tone: 'plain' };
        } })),
    ];
    if (cells.length < 2) return null;
    return (
        <View testID="visitor-test.numbers">
            <Text variant="heading" emphasis="semiBold" style={styles.title} accessibilityRole="header">{t('visitorVersions.allNumbers')}</Text>
            <View style={styles.cells}>
                {cells.map(({ measured, judge }) => {
                    const { title, kind } = measureOf(reading, measured.id);
                    return (
                        <View key={measured.id} style={styles.cell}>
                            <Text variant="label" emphasis="semiBold" style={styles.name}>{title}</Text>
                            {choices.map((choice, index) => {
                                const value = measured.versions.find((version) => version.version === choice.id)?.value ?? null;
                                const judgment = choice.original ? null : judge(choice.id);
                                return (
                                    <View key={choice.id} style={styles.row}>
                                        <View style={styles.badge}><VersionBadge original={choice.original} index={index} /></View>
                                        <Text variant="label" emphasis="semiBold" style={styles.value}>{value === null ? t('visitorVersions.noNumbersYet') : measureFigure(kind, measured.unit, value)}</Text>
                                        {judgment ? <Text variant="body" style={[styles.judgment, judgment.tone === 'good' ? styles.good : judgment.tone === 'bad' ? styles.bad : null]}>{judgment.words}</Text> : null}
                                    </View>
                                );
                            })}
                        </View>
                    );
                })}
            </View>
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    title: { color: theme.colors.text.primary, marginBottom: theme.space.s12 },
    cells: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s16 },
    cell: { flexGrow: 1, flexShrink: 1, flexBasis: 260, gap: theme.space.s8, padding: theme.space.s16, borderRadius: theme.borderRadius.xl, borderWidth: 1, borderColor: theme.colors.border.default, backgroundColor: theme.colors.edge.cardFill },
    name: { color: theme.colors.text.primary, marginBottom: theme.space.s2 },
    row: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, minHeight: 24 },
    badge: { width: 58, alignItems: 'flex-start' },
    value: { color: theme.colors.text.primary, fontVariant: ['tabular-nums'] },
    judgment: { flex: 1, color: theme.colors.text.secondary, textAlign: 'right' },
    good: { color: theme.colors.state.success.foreground },
    bad: { color: theme.colors.state.warning.foreground },
}));
