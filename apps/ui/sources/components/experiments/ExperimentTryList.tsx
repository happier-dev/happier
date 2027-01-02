import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';

import { t } from '@/text';
import { Text } from '@/components/ui/text/Text';

import { describeExperimentOpenTry, describeExperimentPause, describeExperimentReason } from './experimentCopy';
import { EXPERIMENT_BEFORE_ID, isExperimentGain, isExperimentTryBroken, listExperimentOpenTries, readExperimentBaseValue, readExperimentTryBase, readExperimentValueSoFar, type ExperimentView } from './experimentView';

type Row = Readonly<{ id: string; name: string; result: string; against: string; verdict: string; kept?: boolean; gain?: boolean; start?: boolean; broken?: boolean }>;

/** Every try in the order it was made, in fixed columns; a narrow page keeps the name, the result and the reason, the newest first. */
export const ExperimentTryList = React.memo(function ExperimentTryList(props: Readonly<{ view: ExperimentView; openId: string | null; compact: boolean; onOpen: (id: string) => void }>) {
    const { view, compact } = props;
    const { theme } = useUnistyles();
    const { measure } = view;
    const untried = view.ideas?.untried ?? [];
    const against = (from: number | null, value: number | null) => value === null || from === null ? '' : value === from ? measure.formatBare(0) : measure.formatChange(from, value);
    const tries = view.tries.map((item): Row => ({ id: item.id, name: item.name, result: item.value === null ? '' : measure.format(item.value),
            against: against(readExperimentTryBase(view, item), item.value), verdict: describeExperimentReason(item, view), kept: item.outcome === 'kept', gain: item.outcome === 'kept' && isExperimentGain(view, readExperimentTryBase(view, item), item.value), broken: isExperimentTryBroken(item) }));
    const open = listExperimentOpenTries(view);
    const current = open.map((item): Row => {
        const soFar = readExperimentValueSoFar(item);
        return { id: item.id, name: item.name, result: soFar === null ? '' : measure.format(soFar), against: against(readExperimentBaseValue(view, item.baseId), soFar),
            // In the last column the try it stands at says that it is paused.
            verdict: (item.id === view.current?.id ? describeExperimentPause(view) : null) ?? describeExperimentOpenTry(view, item) };
    });
    // On a phone the newest stands first: the rest is a long way down.
    const orders = new Map([...view.tries, ...open].map((item) => [item.id, item.order]));
    const made = [...tries, ...current].sort((left, right) => orders.get(left.id)! - orders.get(right.id)!);
    const rows: readonly Row[] = [
        ...(compact ? made.reverse() : made),
        { id: EXPERIMENT_BEFORE_ID, name: view.compared ? t('experiments.today') : t('experiments.before'), result: view.before.value === null ? '' : measure.format(view.before.value), against: '', verdict: '', start: true },
    ];
    const verdictColor = (row: Row) => row.broken ? theme.colors.state.danger.textForeground : theme.colors.text.secondary;
    /** What one stands on, and what is being tried now; the rest is over. */
    const strong = (row: Row) => row.kept === true || row.start === true || open.some((item) => item.id === row.id);
    return (
        <ScrollView testID="experiment-list" scrollEnabled={!compact} contentContainerStyle={compact ? null : styles.body}>
            <View role="table" accessibilityLabel={t('experiments.viewList')}>
                {compact ? null : (
                    <View role="row" style={styles.head}>
                        {[[t('experiments.columnTry'), styles.name], [t('experiments.columnResult'), styles.result], [view.compared ? t('experiments.againstToday') : t('experiments.columnAgainst'), styles.against], [t('experiments.columnVerdict'), styles.verdict]].map(([label, style]) => (
                            <View key={label as string} role="columnheader" style={style as object}><Text variant="meta" style={styles.quiet}>{label as string}</Text></View>
                        ))}
                    </View>
                )}
                {rows.map((row) => (
                    <HappierPressable key={row.id} testID={`experiment-row-${row.id}`} accessibilityRole="button" selected={props.openId === row.id}
                        accessibilityLabel={[row.name, row.result, row.against, row.verdict].filter(Boolean).join(', ')} onPress={() => props.onOpen(row.id)}
                        style={[styles.row, props.openId === row.id && !compact ? styles.rowOpen : null]}>
                        <View style={compact ? styles.fill : styles.name}>
                            <Text variant="label" style={strong(row) ? undefined : styles.quiet}>{row.name}</Text>
                            {compact && row.verdict ? <Text variant="body" style={{ color: verdictColor(row) }}>{row.verdict}</Text> : null}
                        </View>
                        <View style={[styles.result, compact ? styles.resultEnd : null]}><Text variant="body" emphasis={strong(row) ? 'semiBold' : 'medium'} style={[styles.number, strong(row) ? null : styles.quiet]}>{row.result}</Text></View>
                        {compact ? null : <View style={styles.against}><Text variant="body" emphasis="medium" style={[styles.number, { color: row.gain ? theme.colors.state.success.textForeground : theme.colors.text.secondary }]}>{row.against}</Text></View>}
                        {compact ? null : <View style={styles.verdict}><Text variant="body" numberOfLines={2} style={{ color: verdictColor(row) }}>{row.verdict}</Text></View>}
                    </HappierPressable>
                ))}
            </View>
            {untried.length === 0 ? null : (
                <Text testID="experiment-ideas-left" variant="body" style={styles.left}>
                    <Text variant="body" emphasis="medium" style={styles.leftTitle}>{t(view.end === null ? 'experiments.ideas.stillOnList' : 'experiments.ideas.neverTried')}</Text>{`  ${untried.join(', ')}`}
                </Text>
            )}
        </ScrollView>
    );
});

const styles = StyleSheet.create((theme) => ({
    body: { paddingBottom: theme.space.s24 },
    head: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s16, minHeight: 32, paddingHorizontal: theme.space.s8 },
    row: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s16, minHeight: 52, paddingVertical: theme.space.s8, paddingHorizontal: theme.space.s8, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.default },
    rowOpen: { backgroundColor: theme.colors.surface.inset },
    fill: { flex: 1, minWidth: 0 },
    name: { flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0 },
    result: { minWidth: 72 },
    resultEnd: { alignItems: 'flex-end' },
    against: { width: 112 },
    verdict: { width: '30%' },
    left: { marginTop: theme.space.s16, paddingHorizontal: theme.space.s8, color: theme.colors.text.secondary },
    leftTitle: { color: theme.colors.text.primary },
    quiet: { color: theme.colors.text.secondary },
    number: { fontVariant: ['tabular-nums'] },
}));
