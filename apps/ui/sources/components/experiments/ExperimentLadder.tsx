import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';

import { Icon } from '@/components/ui/icons/Icon';
import { t } from '@/text';
import { Text } from '@/components/ui/text/Text';
import { VersionPicture } from '@/components/projects/deployments/versions/VersionPicture';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { describeExperimentOpenTry, describeExperimentReason, describeExperimentResumed, describeExperimentUnmeasuredBefore } from './experimentCopy';
import { experimentPictureTile } from './experimentPathLayout';
import { ExperimentStepPicture } from './ExperimentStepPicture';
import { EXPERIMENT_BEFORE_ID, isExperimentGain, isExperimentTryBroken, listExperimentOpenTries, readExperimentNotHeld, readExperimentStepPictures, readExperimentTryBase, readExperimentValueSoFar, resolveExperimentStepId, type ExperimentCurrentTry, type ExperimentTry, type ExperimentView } from './experimentView';

const LONGEST_RISE_PX = 72;
/** As high as the two lines beside it, and as wide as what visitors saw. */
const PICTURE_HEIGHT_PX = 44;
const PICTURE_WIDTH_PX = 50;

/** The same path from top to bottom, for a phone: the best on top, and the space below a step is what it brought. */
export const ExperimentLadder = React.memo(function ExperimentLadder(props: Readonly<{ view: ExperimentView; onOpen: (id: string) => void;
    /** Who may read the pictures of the tries; without it the steps stand without them. */
    pictureLifetime?: ServerAccountScopeLifetime }>) {
    const { view, onOpen, pictureLifetime } = props;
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
    /** Its number as soon as there is one; visitors decide on theirs only at the end of a round. */
    const openLine = (item: ExperimentCurrentTry) => {
        const soFar = view.visitors ? null : readExperimentValueSoFar(item);
        return describeExperimentResumed(view, item) ?? (soFar === null ? describeExperimentOpenTry(view, item) : measure.format(soFar));
    };
    const tryPictures = React.useMemo(() => pictureLifetime && readExperimentStepPictures(view), [pictureLifetime, view]);
    const pictureOf = (id: string) => {
        const version = view.visitors?.pictures[id];
        if (version) return <View style={styles.picture}><VersionPicture version={version} page /></View>;
        const picture = tryPictures?.[id];
        return picture && pictureLifetime ? <ExperimentStepPicture id={id} picture={picture} lifetime={pictureLifetime} {...experimentPictureTile(picture.width / picture.height, PICTURE_HEIGHT_PX, PICTURE_WIDTH_PX)} /> : null;
    };
    const highest = Math.max(...view.tries.filter((item) => item.outcome === 'kept').map(rise), 0) || 1;

    return (
        <View testID="experiment-ladder">
            {listExperimentOpenTries(view).slice().reverse().map((item, index) => (
                <Rung key={item.id} mark="open" first={index === 0} last={false} onPress={() => onOpen(item.id)} testID={`experiment-rung-${item.id}`} name={item.name} picture={pictureOf(item.id)}
                    line={openLine(item)} />
            ))}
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
                        <Rung mark={id === (view.bestId ?? EXPERIMENT_BEFORE_ID) ? 'best' : 'step'} testID={`experiment-rung-${id}`} picture={pictureOf(id)}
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

function Rung(props: Readonly<{ mark: 'open' | 'best' | 'step'; first: boolean; last: boolean; name: string; line: string; change?: string; changeColor?: string; room?: number; picture?: React.ReactNode; onPress: () => void; testID: string }>) {
    return (
        <HappierPressable testID={props.testID} accessibilityRole="button" onPress={props.onPress}
            accessibilityLabel={[props.name, props.line, props.change].filter(Boolean).join(', ')} style={[styles.row, { paddingBottom: 8 + (props.room ?? 0) }]}>
            <Rail first={props.first} last={props.last} />
            <View style={[styles.mark, props.mark === 'best' ? styles.markBest : props.mark === 'open' ? styles.markOpen : null]} />
            {props.picture}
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
    picture: { width: PICTURE_WIDTH_PX, borderRadius: theme.borderRadius.sm, overflow: 'hidden' },
    words: { flex: 1, minWidth: 0 },
    quiet: { color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
    /** A long one goes on in a second line; the name keeps half of the row. */
    figure: { fontVariant: ['tabular-nums'], flexShrink: 1, maxWidth: '50%', textAlign: 'right' },
}));
