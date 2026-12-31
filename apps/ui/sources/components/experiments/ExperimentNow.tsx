import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import { capitalizeExperimentWords, describeExperimentConfirmation, describeExperimentEnd, describeExperimentStage } from './experimentCopy';
import { ExperimentQuestion } from './ExperimentQuestion';
import { hasUnkeptBetterVersion, isExperimentStartUnmeasured, type ExperimentView } from './experimentView';
import type { ExperimentAnswering } from './useExperimentAnswer';

/** What happens now: the running try, the question after one, the pause, or why it ended. */
export function ExperimentNow(props: Readonly<{ view: ExperimentView; beside?: boolean; question?: ExperimentAnswering }>) {
    const { view } = props;
    const { theme } = useUnistyles();
    const { end } = view;
    if (end !== null) {
        if (view.before.problem !== undefined) {
            return <NowLine icon={<Icon name="warning-circle" size={ICON_SIZE.sm} color={theme.colors.state.danger.textForeground} />} title={view.before.problem} line={t('experiments.endStays')} />;
        }
        const best = view.tries.find((item) => item.id === view.bestId);
        const fell = view.confirmed === 'did_not_hold' ? view.tries.find((item) => item.outcome === 'not_confirmed') : undefined;
        if (fell) {
            const broke = fell.mustStay?.find((entry) => entry.state === 'broke');
            const first = fell.readings.find((entry) => entry.label === 'with');
            const again = fell.readings.find((entry) => entry.label === 'again');
            return (
                <NowLine icon={<Icon name="warning-circle" size={ICON_SIZE.sm} color={theme.colors.state.danger.textForeground} />} title={t('experiments.fellTitle')}
                    line={[broke ? `${t('experiments.brokeName', { name: broke.name })}.` : first && again ? t('experiments.fellLine', { name: fell.name, value: view.measure.format(again.value), first: view.measure.format(first.value) }) : null,
                        // The person chose it: it stays, whatever measuring it again said.
                        best === fell ? t('experiments.chosenTally', { name: fell.name }) : best && best.value !== null ? t('experiments.fellBest', { name: best.name, value: view.measure.format(best.value) }) : t('experiments.endStays')].filter(Boolean).join(' ')} />
            );
        }
        const again = view.confirmed === null ? null : describeExperimentConfirmation(view.confirmed, view.confirmedByOwnCheck === true);
        if (view.compared && end !== 'stopped' && end !== 'failed') {
            return <NowLine icon={<Icon name={best && view.confirmed !== 'not_known' ? 'check-circle' : 'minus-circle'} size={ICON_SIZE.sm} color={best && view.confirmed !== 'not_known' ? theme.colors.state.success.foreground : theme.colors.text.secondary} />}
                title={best ? view.chosen ? t('experiments.chosenTally', { name: best.name }) : t('experiments.compareEnd', { name: best.name }) : t(hasUnkeptBetterVersion(view) ? 'experiments.compareEndNotKept' : 'experiments.compareEndNone')} line={best ? again ?? undefined : t('experiments.endStays')} />;
        }
        const sure = end === 'reached' && view.confirmed !== 'not_known';
        return (
            <NowLine icon={<Icon name={sure ? 'check-circle' : 'minus-circle'} size={ICON_SIZE.sm} color={sure ? theme.colors.state.success.foreground : theme.colors.text.secondary} />}
                title={sure && view.measure.target !== null ? capitalizeExperimentWords(view.measure.formatTarget(view.measure.target)) : view.endReason !== undefined && isExperimentStartUnmeasured(view) ? t('experiments.moved.unmeasured') : describeExperimentEnd(end)}
                line={best && best.value !== null ? view.confirmed === 'held' && view.confirmedByOwnCheck !== true ? t('experiments.endHeldTwice', { value: view.measure.format(best.value), name: best.name }) : [t('experiments.endBest', { value: view.measure.format(best.value), name: best.name }), ...(again === null ? [] : [again])].join(' ') : view.endReason ?? t('experiments.endStays')} />
        );
    }
    if (view.hold !== undefined) return <NowLine testID="experiment-hold" icon={<Icon name="clock" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />} title={view.hold} beside={props.beside} />;
    const asked = view.tries.find((item) => item.id === view.asksAfterId);
    if (asked) return <ExperimentQuestion answering={null} problem={null} {...props.question} view={view} item={asked} />;
    const current = view.current ?? readConfirming(view) ?? readNext(view);
    const still = view.paused ? 'pause' : current?.stage === 'queued' ? 'clock' : current?.stage === 'needs_you' ? 'warning-circle' : null;
    const mark = still ? <Icon name={still} size={ICON_SIZE.sm} color={theme.colors.text.secondary} /> : <ActivitySpinner size={ICON_SIZE.xs} color={theme.colors.text.secondary} />;
    if (!current) return <NowLine icon={mark} title={view.paused ? t('experiments.paused') : t('experiments.headlineMeasuring')} />;
    const measuring = current.stage === 'measuring' || current.stage === 'measuring_again';
    return (
        <NowLine icon={mark} title={current.name} line={view.paused ? t('experiments.paused') : describeExperimentStage(current)} beside={props.beside}>
            {measuring ? (
                <View style={[styles.pips, props.beside ? styles.pipsBeside : null]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
                    {Array.from({ length: current.readingsTotal }, (_, index) => <View key={index} style={[styles.pip, index < current.readingsDone ? styles.pipDone : null]} />)}
                </View>
            ) : null}
        </NowLine>
    );
}

/** Between the last try and the end, the best one is measured again; versions side by side go there at once. */
function readConfirming(view: ExperimentView) {
    const best = view.tries.find((item) => item.id === view.bestId);
    if (!best || (view.confirmed === null && !view.compared && view.triesOver !== true)) return null;
    const count = (label: 'with' | 'again') => best.readings.find((entry) => entry.label === label)?.values.length ?? 0;
    return { name: best.name, order: best.order, stage: view.chosen ? 'measuring' as const : 'measuring_again' as const, readingsDone: count('again'), readingsTotal: Math.max(count('with'), count('again'), 1) };
}

/** One try is settled and the next one isn't there yet. */
function readNext(view: ExperimentView) {
    const last = view.tries.at(-1);
    return last && !view.compared ? { name: t('experiments.tryNumber', { count: last.order + 1 }), order: last.order + 1, stage: 'queued' as const, readingsDone: 0, readingsTotal: 1 } : null;
}

function NowLine(props: Readonly<{ icon: React.ReactNode; title: string; line?: string; beside?: boolean; children?: React.ReactNode; testID?: string }>) {
    return (
        <View testID={props.testID} style={styles.now}>
            <View style={styles.nowMark}>{props.icon}</View>
            <View style={styles.nowWords}>
                <Text variant="label" emphasis="semiBold" numberOfLines={2}>{props.title}</Text>
                {props.line ? <Text variant="body" accessibilityLiveRegion="polite" style={styles.quiet}>{props.line}</Text> : null}
                {props.beside ? null : props.children}
            </View>
            {props.beside ? props.children : null}
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    now: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s12 },
    nowMark: { width: ICON_SIZE.sm, minHeight: 20, alignItems: 'center', justifyContent: 'center' },
    nowWords: { flex: 1, minWidth: 0 },
    pips: { flexDirection: 'row', gap: theme.space.s4, marginTop: theme.space.s8 },
    pipsBeside: { width: 120, marginTop: 0, alignSelf: 'center' },
    pip: { flex: 1, height: 4, borderRadius: 2, backgroundColor: theme.colors.border.default },
    pipDone: { backgroundColor: theme.colors.text.primary },
    quiet: { color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
}));
