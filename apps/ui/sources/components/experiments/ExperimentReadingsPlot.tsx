import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { t } from '@/text';
import { Text } from '@/components/ui/text/Text';

import { capitalizeExperimentWords } from './experimentCopy';
import type { ExperimentMeasure, ExperimentReadings } from './experimentView';

const DOT = 8;
const LABELS = { before: 'experiments.before', with: 'experiments.readingWith', again: 'experiments.readingAgain' } as const;

/** Every reading is a dot, on one scale for all rows, so one sees how far apart they lie. */
export const ExperimentReadingsPlot = React.memo(function ExperimentReadingsPlot(props: Readonly<{ measure: ExperimentMeasure; rows: readonly ExperimentReadings[]; compared?: boolean; running?: boolean }>) {
    const { measure, rows } = props;
    const nameOf = (label: ExperimentReadings['label']) => label === 'before' && props.compared ? t('experiments.today') : t(LABELS[label]);
    const all = [...rows.flatMap((row) => [...row.values, row.value]), ...(measure.target === null ? [] : [measure.target])];
    const lowest = Math.min(...all);
    const highest = Math.max(...all);
    const pad = (highest - lowest || Math.abs(highest) || 1) * 0.12;
    const left = (value: number): `${number}%` => `${((value - lowest + pad) / (highest - lowest + 2 * pad)) * 100}%`;
    return (
        <View>
            {measure.target === null ? null : (
                <View style={styles.axis}>
                    <View style={styles.labelColumn} />
                    <View style={styles.track}>
                        <Text variant="meta" style={[styles.quiet, styles.target, { left: left(measure.target) }]} numberOfLines={1}>{capitalizeExperimentWords(measure.formatTarget(measure.target))}</Text>
                    </View>
                    <View style={styles.valueColumn} />
                </View>
            )}
            {rows.map((row, rowIndex) => {
                const seen = new Map<number, number>();
                // The last row of a try that is still being measured can move with the next reading.
                const soFar = props.running === true && row.label !== 'before' && rowIndex === rows.length - 1;
                const quiet = row.label === 'before' || soFar;
                return (
                    <View key={`${row.label}${rowIndex}`} style={styles.row} accessible accessibilityLabel={`${nameOf(row.label)}: ${row.values.map(measure.format).join(', ')}`}>
                        <Text variant="body" style={[styles.labelColumn, styles.quiet]} numberOfLines={1}>{nameOf(row.label)}</Text>
                        <View style={[styles.track, styles.base]}>
                            {measure.target === null ? null : <View style={[styles.targetLine, { left: left(measure.target) }]} />}
                            {row.values.map((value, index) => {
                                const level = seen.get(value) ?? 0;
                                seen.set(value, level + 1);
                                return <View key={index} style={[styles.dot, row.label === 'before' ? styles.dotBefore : null, { left: left(value), bottom: 5 + level * (DOT + 1) }]} />;
                            })}
                            {/* The middle one counts. */}
                            <View style={[styles.middle, row.label === 'before' ? styles.dotBefore : null, { left: left(row.value) }]} />
                        </View>
                        <View style={styles.valueColumn}>
                            <Text variant="body" emphasis={quiet ? 'medium' : 'semiBold'} style={[styles.value, quiet ? styles.quiet : null]}>{measure.format(row.value)}</Text>
                            {soFar ? <Text variant="meta" style={[styles.value, styles.quiet]}>{t('experiments.soFar')}</Text> : null}
                        </View>
                    </View>
                );
            })}
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    axis: { flexDirection: 'row', height: 20, gap: theme.space.s8 },
    row: { flexDirection: 'row', alignItems: 'center', minHeight: 40, gap: theme.space.s8 },
    labelColumn: { width: 76 },
    valueColumn: { width: 64 },
    value: { textAlign: 'right', fontVariant: ['tabular-nums'] },
    track: { flex: 1, minWidth: 0, alignSelf: 'stretch' },
    base: { borderBottomWidth: 1, borderBottomColor: theme.colors.border.default },
    target: { position: 'absolute', transform: [{ translateX: '-50%' }] },
    targetLine: { position: 'absolute', top: 0, bottom: 0, width: 1, backgroundColor: theme.colors.text.secondary },
    dot: { position: 'absolute', width: DOT, height: DOT, marginLeft: -DOT / 2, borderRadius: DOT / 2, backgroundColor: theme.colors.text.primary },
    middle: { position: 'absolute', bottom: -1, width: 14, height: 2, marginLeft: -7, backgroundColor: theme.colors.text.primary },
    dotBefore: { backgroundColor: theme.colors.text.tertiary },
    quiet: { color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
}));
