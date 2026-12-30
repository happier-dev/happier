import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';

import { t } from '@/text';
import { Text } from '@/components/ui/text/Text';

import { describeExperimentReason, describeExperimentStage } from './experimentCopy';
import { EXPERIMENT_BEFORE_ID, isExperimentTryRefused, readExperimentBaseValue, type ExperimentTry, type ExperimentView } from './experimentView';

type Row = Readonly<{ id: string; name: string; change?: string; result: string; against: string; verdict: string; kept?: boolean; refused?: boolean }>;

/** Every try in the order it was made, in fixed columns; a narrow page keeps the name, the result and the reason. */
export const ExperimentTryList = React.memo(function ExperimentTryList(props: Readonly<{ view: ExperimentView; openId: string | null; compact: boolean; onOpen: (id: string) => void }>) {
    const { view, compact } = props;
    const { theme } = useUnistyles();
    const { measure } = view;
    const against = (item: ExperimentTry) => {
        const from = readExperimentBaseValue(view, item.baseId);
        return item.value === null || from === null || item.value === from ? '' : measure.formatChange(from, item.value);
    };
    const rows: readonly Row[] = [
        { id: EXPERIMENT_BEFORE_ID, name: view.compared ? t('experiments.today') : t('experiments.before'), change: view.compared ? undefined : t('experiments.startedHere'), result: view.before.value === null ? '' : measure.format(view.before.value), against: '', verdict: '' },
        ...view.tries.map((item): Row => ({ id: item.id, name: item.name, change: item.change, result: item.value === null ? '' : measure.format(item.value),
            against: against(item), verdict: describeExperimentReason(item, view), kept: item.outcome === 'kept', refused: isExperimentTryRefused(item) })),
        ...(view.current ? [{ id: view.current.id, name: view.current.name, change: view.current.change, result: '', against: '',
            verdict: view.paused ? t('experiments.paused') : describeExperimentStage(view.current) }] : []),
    ];
    const verdictColor = (row: Row) => row.refused ? theme.colors.state.danger.textForeground : theme.colors.text.secondary;
    return (
        <ScrollView testID="experiment-list" scrollEnabled={!compact} contentContainerStyle={compact ? null : styles.body}>
            <View role="table" accessibilityLabel={t('experiments.viewList')}>
                {compact ? null : (
                    <View role="row" style={styles.head}>
                        {[[t('experiments.columnTry'), styles.name], [t('experiments.columnChange'), styles.change], [t('experiments.columnResult'), styles.result], [view.compared ? t('experiments.againstToday') : t('experiments.columnAgainst'), styles.against], [t('experiments.columnVerdict'), styles.verdict]].map(([label, style]) => (
                            <View key={label as string} role="columnheader" style={style as object}><Text variant="meta" style={styles.quiet}>{label as string}</Text></View>
                        ))}
                    </View>
                )}
                {rows.map((row) => (
                    <HappierPressable key={row.id} testID={`experiment-row-${row.id}`} accessibilityRole="button" selected={props.openId === row.id}
                        accessibilityLabel={[row.name, row.result, row.against, row.verdict].filter(Boolean).join(', ')} onPress={() => props.onOpen(row.id)}
                        style={[styles.row, props.openId === row.id && !compact ? styles.rowOpen : null]}>
                        <View style={compact ? styles.fill : styles.name}>
                            <Text variant="label">{row.name}</Text>
                            {compact && row.verdict ? <Text variant="body" style={{ color: verdictColor(row) }}>{row.verdict}</Text> : null}
                        </View>
                        {compact ? null : <View style={styles.change}><Text variant="body" numberOfLines={2} style={styles.quiet}>{row.change ?? ''}</Text></View>}
                        <View style={styles.result}><Text variant="body" emphasis="semiBold" style={styles.number}>{row.result}</Text></View>
                        {compact ? null : <View style={styles.against}><Text variant="body" emphasis="medium" style={[styles.number, { color: row.kept ? theme.colors.state.success.textForeground : theme.colors.text.secondary }]}>{row.against}</Text></View>}
                        {compact ? null : <View style={styles.verdict}><Text variant="body" numberOfLines={2} style={row.kept ? undefined : { color: verdictColor(row) }}>{row.verdict}</Text></View>}
                    </HappierPressable>
                ))}
            </View>
        </ScrollView>
    );
});

const styles = StyleSheet.create((theme) => ({
    body: { paddingBottom: theme.space.s24 },
    head: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s16, minHeight: 32, paddingHorizontal: theme.space.s8 },
    row: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s16, minHeight: 52, paddingVertical: theme.space.s8, paddingHorizontal: theme.space.s8, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.default },
    rowOpen: { backgroundColor: theme.colors.surface.inset },
    fill: { flex: 1, minWidth: 0 },
    name: { flexGrow: 1.2, flexShrink: 1, flexBasis: 0, minWidth: 0 },
    change: { flexGrow: 1.4, flexShrink: 1, flexBasis: 0, minWidth: 0 },
    result: { minWidth: 56, alignItems: 'flex-end' },
    against: { width: 112, alignItems: 'flex-end' },
    verdict: { width: 132 },
    quiet: { color: theme.colors.text.secondary },
    number: { fontVariant: ['tabular-nums'] },
}));
