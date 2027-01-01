import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';

import { Icon } from '@/components/ui/icons/Icon';
import { t } from '@/text';
import { Text } from '@/components/ui/text/Text';
import { VersionPicture } from '@/components/projects/deployments/versions/VersionPicture';

import { describeExperimentReason, describeExperimentStage, describeExperimentUnmeasuredBefore, describeExperimentVisitorRound } from './experimentCopy';
import type { ExperimentVisitorVersion } from './experimentVisitorView';
import { EXPERIMENT_BEFORE_ID, isExperimentGain, isExperimentTryBroken, readExperimentNotHeld, readExperimentTryBase, resolveExperimentStepId, type ExperimentTry, type ExperimentView } from './experimentView';

const LONGEST_RISE_PX = 72;

/** The same path from top to bottom, for a phone: the best on top, and the space below a step is what it brought. */
export const ExperimentLadder = React.memo(function ExperimentLadder(props: Readonly<{ view: ExperimentView; onOpen: (id: string) => void }>) {
    const { view, onOpen } = props;
    const { theme } = useUnistyles();
    const { measure } = view;
    const reached = theme.colors.state.success.textForeground;
    const steps = [null, ...view.tries.filter((item) => item.outcome === 'kept' && item.value !== null)];
    const stepIds = new Set(steps.map((step) => step?.id ?? EXPERIMENT_BEFORE_ID));
    const missesOf = (id: string) => view.tries.filter((item) => !stepIds.has(item.id)
        && resolveExperimentStepId(view, item.baseId, (stepId) => stepIds.has(stepId)) === id);
    const rise = (item: ExperimentTry) => {
        const from = readExperimentTryBase(view, item);
        return from === null || item.value === null ? 0 : Math.abs(item.value - from);
    };
    const highest = Math.max(...view.tries.filter((item) => item.outcome === 'kept').map(rise), 0) || 1;

    return (
        <View testID="experiment-ladder">
            {view.current ? (
                <Rung mark="open" first last={false} onPress={() => onOpen(view.current!.id)} testID={`experiment-rung-${view.current.id}`}
                    name={view.current.name} line={view.paused ? t('experiments.paused') : describeExperimentVisitorRound(view) ?? describeExperimentStage(view.current)} picture={view.visitors?.pictures[view.current.id]} />
            ) : null}
            {steps.slice().reverse().map((item, index) => {
                const id = item?.id ?? EXPERIMENT_BEFORE_ID;
                const from = item ? readExperimentTryBase(view, item) : null;
                const value = item ? item.value : view.before.value;
                const misses = missesOf(id);
                return (
                    <React.Fragment key={id}>
                        {misses.slice().reverse().map((miss, missIndex) => (
                            <Miss key={miss.id} item={miss} view={view} first={!view.current && index === 0 && missIndex === 0} onPress={() => onOpen(miss.id)} />
                        ))}
                        <Rung mark={id === (view.bestId ?? EXPERIMENT_BEFORE_ID) ? 'best' : 'step'} testID={`experiment-rung-${id}`} picture={view.visitors?.pictures[id]}
                            first={!view.current && index === 0 && misses.length === 0} last={item === null}
                            name={item?.name ?? (view.compared ? t('experiments.today') : t('experiments.before'))} line={value === null ? describeExperimentUnmeasuredBefore(view) : measure.format(value)}
                            change={item && from !== null && item.value !== null ? measure.formatChange(from, item.value) : undefined} changeColor={isExperimentGain(view, from, value) ? reached : theme.colors.text.secondary}
                            room={item ? (rise(item) / highest) * LONGEST_RISE_PX : 0} onPress={() => onOpen(id)} />
                    </React.Fragment>
                );
            })}
        </View>
    );
});

function Rail(props: Readonly<{ first: boolean; last: boolean }>) {
    return <View pointerEvents="none" style={[styles.rail, props.first ? styles.railFirst : null, props.last ? styles.railLast : null]} />;
}

function Rung(props: Readonly<{ mark: 'open' | 'best' | 'step'; first: boolean; last: boolean; name: string; line: string; change?: string; changeColor?: string; room?: number; picture?: ExperimentVisitorVersion; onPress: () => void; testID: string }>) {
    return (
        <HappierPressable testID={props.testID} accessibilityRole="button" onPress={props.onPress}
            accessibilityLabel={[props.name, props.line, props.change].filter(Boolean).join(', ')} style={[styles.row, { paddingBottom: 8 + (props.room ?? 0) }]}>
            <Rail first={props.first} last={props.last} />
            <View style={[styles.mark, props.mark === 'best' ? styles.markBest : props.mark === 'open' ? styles.markOpen : null]} />
            {props.picture ? <View style={styles.picture}><VersionPicture version={props.picture} page /></View> : null}
            <View style={styles.words}>
                <Text variant="label" emphasis="semiBold">{props.name}</Text>
                <Text variant="body" style={styles.quiet}>{props.line}</Text>
            </View>
            {props.change ? <Text variant="title" style={[styles.figure, { color: props.changeColor }]}>{props.change}</Text> : null}
        </HappierPressable>
    );
}

function Miss(props: Readonly<{ item: ExperimentTry; view: ExperimentView; first: boolean; onPress: () => void }>) {
    const { item, view } = props;
    const { theme } = useUnistyles();
    const broken = isExperimentTryBroken(item);
    const color = broken ? theme.colors.state.danger.textForeground : theme.colors.text.secondary;
    const reason = describeExperimentReason(item, view);
    // A tie says "no difference"; one that is still short of the aim says by which number.
    const line = item.value === null || item.outcome === 'tie' && (item.reason === undefined || item.verdict !== undefined) || item.outcome === 'left_out' || item.outcome === 'unresolved' && item.verdict !== undefined || readExperimentNotHeld(item) !== null ? reason : `${view.measure.format(item.value)}. ${reason}`;
    return (
        <HappierPressable testID={`experiment-rung-${item.id}`} accessibilityRole="button" accessibilityLabel={`${item.name}, ${line}`} onPress={props.onPress} style={[styles.row, styles.miss]}>
            <Rail first={props.first} last={false} />
            <View style={[styles.missMark, { borderColor: broken ? color : theme.colors.text.tertiary }, item.id === view.bestId ? styles.markBest : null]}>{item.outcome === 'broke' ? <Icon name="x" size={8} color={color} /> : null}</View>
            <View style={styles.words}>
                <Text variant="body" emphasis="medium">{item.name}</Text>
                <Text variant="body" style={{ color }}>{line}</Text>
            </View>
        </HappierPressable>
    );
}

const styles = StyleSheet.create((theme) => ({
    row: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s12, minHeight: 52, paddingVertical: theme.space.s8, paddingLeft: 26 },
    miss: { minHeight: 44, paddingLeft: 34, paddingVertical: theme.space.s4 },
    rail: { position: 'absolute', left: 6, top: 0, bottom: 0, width: 3, backgroundColor: theme.colors.border.default },
    railFirst: { top: 18 },
    railLast: { bottom: undefined, height: 18 },
    mark: { position: 'absolute', left: 0, top: 11, width: 15, height: 15, borderRadius: 8, borderWidth: 3, borderColor: theme.colors.text.tertiary, backgroundColor: theme.colors.surface.base },
    markBest: { backgroundColor: theme.colors.text.primary, borderColor: theme.colors.text.primary },
    markOpen: { borderWidth: 2 },
    missMark: { width: 16, height: 16, marginTop: 1, borderRadius: 8, borderWidth: 1.75, alignItems: 'center', justifyContent: 'center' },
    /** Smaller than a card: its corners follow. */
    picture: { width: 50, borderRadius: theme.borderRadius.sm, overflow: 'hidden' },
    words: { flex: 1, minWidth: 0 },
    quiet: { color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
    /** A long one goes on in a second line; the name keeps half of the row. */
    figure: { fontVariant: ['tabular-nums'], flexShrink: 1, maxWidth: '50%', textAlign: 'right' },
}));
