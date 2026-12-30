import * as React from 'react';
import { type LayoutChangeEvent, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Circle, Defs, Line, LinearGradient, Path, Pattern, Rect, Stop, Svg } from 'react-native-svg';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';

import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { t } from '@/text';
import { Text } from '@/components/ui/text/Text';

import { capitalizeExperimentWords, describeExperimentOutcome, describeExperimentReason, describeExperimentStage } from './experimentCopy';
import { EXPERIMENT_PATH_METRICS as M, layoutExperimentPath } from './experimentPathLayout';
import { EXPERIMENT_BEFORE_ID, isExperimentTryRefused, readExperimentBaseValue, readExperimentBestValue, type ExperimentView } from './experimentView';

const MARK_RADIUS = 7;
/** In a list a narrower step carries only its number; its name would be two letters. */
const SMALL_NAME_MIN_PX = 96;
/** Right of its mark a value needs this much of its column; the last one of a step has no neighbour to reach into. In a narrower column it stands left. */
const VALUE_BESIDE_MIN_PX = 60;
const LAST_VALUE_BESIDE_MIN_PX = 88;

/**
 * The path of an experiment on a wide page: every try that helped is a step one can stand on, as high as what
 * was measured. What didn't help stands on the step it was tried from, at its own height, with its reason
 * below the ground.
 */
export const ExperimentPath = React.memo(function ExperimentPath(props: Readonly<{
    view: ExperimentView;
    openId: string | null;
    onOpen: (id: string) => void;
    /** Inside a list: fewer words, and nothing below the ground. */
    small?: boolean;
    /** Stands over the path; what lies beyond it (the aim) is noted at its right. */
    header?: React.ReactNode;
    testID?: string;
}>) {
    const { view, openId, onOpen, small = false } = props;
    const { theme } = useUnistyles();
    const [size, setSize] = React.useState({ width: 0, height: 0 });
    const onLayout = React.useCallback((event: LayoutChangeEvent) => {
        const { width, height } = event.nativeEvent.layout;
        setSize((previous) => previous.width === width && previous.height === height ? previous : { width, height });
    }, []);
    const layout = React.useMemo(() => layoutExperimentPath(view, { ...size, topRoom: M.minimumTopRoom, small }), [size, small, view]);
    // The words stand where the line is free of steps; beside a step they would run into it.
    const [targetWidth, setTargetWidth] = React.useState(0);
    const targetLeft = layout?.targetLines.find(([from, to]) => to - from >= targetWidth)?.[0] ?? 0;
    const patternId = React.useId().replace(/[^a-zA-Z0-9]/g, '');
    const { measure } = view;
    const ink = theme.colors.text.primary;
    const danger = theme.colors.state.danger.textForeground;
    const reached = theme.colors.state.success.textForeground;
    const quiet = theme.colors.text.tertiary;
    const currentNumber = view.current ? t(view.compared ? 'experiments.versionNumber' : 'experiments.tryNumber', { count: view.current.order }) : null;
    const best = readExperimentBestValue(view);
    const direction = measure.lowerIsBetter ? -1 : 1;
    const aimOpen = measure.aim !== null && best !== null && direction * (measure.aim - best) > 0
        && (measure.target === null || direction * (measure.aim - measure.target) > 0);

    return (
        <View testID={props.testID} style={[styles.root, small ? styles.small : null]}>
            {small ? null : <View style={styles.edge}>
                <View style={styles.header}>{props.header}</View>
                {measure.target !== null && layout !== null && layout.targetY === null
                    ? <EdgeNote text={t('experiments.goodEnough', { target: measure.formatTarget(measure.target) })} /> : null}
                {aimOpen ? <EdgeNote text={t('experiments.aim', { value: measure.format(measure.aim!) })} /> : null}
            </View>}
            <View style={styles.canvas} onLayout={onLayout}>
                {view.before.value === null && size.height > 0 ? (
                    <View style={[styles.pending, { bottom: small ? 2 : M.captionsHeight }]}>
                        <View style={styles.pendingStep}>
                            <Text variant="body" emphasis="medium">{view.compared ? t('experiments.today') : t('experiments.before')}</Text>
                            <Text variant="meta" style={styles.quiet}>{t(view.before.problem !== undefined || view.end !== null ? 'experiments.outcomeUnmeasured' : 'experiments.beingMeasured')}</Text>
                        </View>
                    </View>
                ) : null}
                {layout === null ? null : <>
                    <Svg width={size.width} height={size.height} style={StyleSheet.absoluteFill} pointerEvents="none">
                        <Defs>
                            <LinearGradient id={`${patternId}step`} x1="0" y1="0" x2="0" y2="1">
                                <Stop offset="0" stopColor={ink} stopOpacity={0.1} />
                                <Stop offset="1" stopColor={ink} stopOpacity={0.03} />
                            </LinearGradient>
                            <LinearGradient id={`${patternId}best`} x1="0" y1="0" x2="0" y2="1">
                                <Stop offset="0" stopColor={ink} stopOpacity={0.18} />
                                <Stop offset="1" stopColor={ink} stopOpacity={0.05} />
                            </LinearGradient>
                            <Pattern id={`${patternId}hatch`} width={7} height={7} patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                                <Line x1={0} y1={0} x2={0} y2={7} stroke={ink} strokeOpacity={0.14} strokeWidth={1} />
                            </Pattern>
                        </Defs>
                        {layout.steps.map((step) => (
                            <React.Fragment key={step.id}>
                                {/* A step stands in front of the one before it: its own ground hides that one's side. */}
                                <Rect x={step.x} y={step.y} width={step.width} height={layout.groundY - step.y} fill={theme.colors.surface.base} />
                                <Rect x={step.x} y={step.y} width={step.width} height={layout.groundY - step.y}
                                    fill={`url(#${patternId}${step.best ? 'best' : 'step'})`} />
                                <Line x1={step.x + 0.5} x2={step.x + 0.5} y1={step.y} y2={layout.groundY} stroke={ink} strokeOpacity={0.1} />
                                <Path d={`M${step.x} ${step.y}l${M.depthX} ${-M.depthY}h${step.width}l${-M.depthX} ${M.depthY}z`} fill={theme.colors.surface.base} />
                                <Path d={`M${step.x} ${step.y}l${M.depthX} ${-M.depthY}h${step.width}l${-M.depthX} ${M.depthY}z`}
                                    fill={ink} fillOpacity={step.best ? 1 : theme.dark ? 0.26 : 0.15} />
                                <Path d={`M${step.x + step.width} ${step.y}l${M.depthX} ${-M.depthY}V${layout.groundY - M.depthY}l${-M.depthX} ${M.depthY}z`}
                                    fill={ink} fillOpacity={0.12} />
                                {openId === step.id ? <Rect x={step.x + 1} y={step.y + 1} width={step.width - 2} height={layout.groundY - step.y - 1}
                                    fill="none" stroke={ink} strokeWidth={2} /> : null}
                            </React.Fragment>
                        ))}
                        {layout.current ? <>
                            <Rect x={layout.current.x} y={layout.current.y} width={layout.current.width} height={layout.groundY - layout.current.y}
                                fill={theme.colors.surface.base} />
                            <Rect x={layout.current.x} y={layout.current.y} width={layout.current.width} height={layout.groundY - layout.current.y}
                                fill={`url(#${patternId}hatch)`} />
                            <Path d={`M${layout.current.x + 0.75} ${layout.groundY}V${layout.current.y}h${layout.current.width - 1.5}V${layout.groundY}`}
                                fill="none" stroke={openId === view.current?.id ? ink : quiet} strokeWidth={openId === view.current?.id ? 1.5 : 1} strokeDasharray="4 3" />
                        </> : null}
                        {layout.targetY === null ? null : layout.targetLines.map(([from, to]) => <Line key={from} x1={from} x2={to} y1={layout.targetY!} y2={layout.targetY!}
                            stroke={layout.targetReached ? reached : theme.colors.text.secondary} strokeWidth={1} strokeDasharray="3 2" />)}
                        {layout.posts.map((post) => {
                            const x = post.x + post.width / 2;
                            const color = isExperimentTryRefused(post.item) ? danger : quiet;
                            if (post.y === null) return null;
                            const selected = openId === post.id;
                            return (
                                <React.Fragment key={post.id}>
                                    {Math.abs(post.y - post.fromY) < 1 ? null : <Line x1={x} x2={x} y1={post.fromY} y2={post.y} stroke={color}
                                        strokeWidth={2} strokeDasharray="2 3" />}
                                    {selected ? <Circle cx={x} cy={post.y} r={MARK_RADIUS + 4} fill="none" stroke={ink} strokeWidth={2} /> : null}
                                    <Circle cx={x} cy={post.y} r={MARK_RADIUS} fill={theme.colors.surface.base} stroke={color} strokeWidth={1.75} />
                                    {post.item.outcome === 'broke' ? <Path d={`M${x - 2.5} ${post.y - 2.5}l5 5m0 -5l-5 5`} stroke={color} strokeWidth={1.5} strokeLinecap="round" /> : null}
                                </React.Fragment>
                            );
                        })}
                        <Line x1={0} x2={size.width} y1={layout.groundY} y2={layout.groundY} stroke={ink} strokeOpacity={0.16} />
                    </Svg>
                    {layout.targetY === null || measure.target === null ? null : (
                        <View style={[styles.target, { top: layout.targetY - 26, left: targetLeft === 0 ? 0 : targetLeft + theme.space.s8 }]} pointerEvents="none"
                            onLayout={(event) => setTargetWidth(Math.ceil(event.nativeEvent.layout.width) + theme.space.s8)}>
                            {layout.targetReached ? <Icon name="check" size={ICON_SIZE.xs} color={reached} /> : null}
                            <Text variant="body" emphasis="medium" numberOfLines={1} style={layout.targetReached ? { color: reached } : undefined}>
                                {small ? capitalizeExperimentWords(measure.formatTarget(measure.target)) : t('experiments.goodEnough', { target: measure.formatTarget(measure.target) })}
                            </Text>
                        </View>
                    )}
                    {layout.steps.map((step) => {
                        const item = step.item;
                        const from = item ? readExperimentBaseValue(view, item.baseId) : null;
                        const change = item && item.value !== null && from !== null ? measure.formatChange(from, item.value) : null;
                        const name = item?.name ?? (view.compared ? t('experiments.today') : t('experiments.before'));
                        const value = measure.format(item?.value ?? view.before.value!);
                        return (
                            <HappierPressable key={step.id} testID={`experiment-step-${step.id}`} accessibilityRole="button"
                                accessibilityLabel={[name, change, value].filter(Boolean).join(', ')} selected={openId === step.id}
                                onPress={() => onOpen(item?.id ?? EXPERIMENT_BEFORE_ID)}
                                style={[styles.words, { left: step.x, top: step.y, width: step.ownWidth, height: layout.groundY - step.y }]}>
                                <Text variant={small ? 'label' : 'title'} emphasis={small ? 'semiBold' : undefined} numberOfLines={1} style={[styles.figure, change && !small && item?.outcome === 'kept' && (!view.chosen || item.improved) ? { color: reached } : null]}>{small ? measure.formatBare(item?.value ?? view.before.value!) : change ?? value}</Text>
                                {small && step.ownWidth < SMALL_NAME_MIN_PX ? null : <Text variant="body" emphasis={small ? undefined : 'medium'} numberOfLines={small ? 1 : 2} style={small ? styles.quiet : undefined}>{name}</Text>}
                                {change && !small ? <Text variant="meta" style={styles.quiet}>{value}</Text> : null}
                            </HappierPressable>
                        );
                    })}
                    {layout.current && view.current ? (
                        <HappierPressable testID={`experiment-step-${view.current.id}`} accessibilityRole="button" selected={openId === view.current.id}
                            accessibilityLabel={`${view.current.name}, ${describeExperimentStage(view.current)}`} onPress={() => onOpen(view.current!.id)}
                            style={[styles.words, { left: layout.current.x, top: layout.current.y, width: layout.current.width, height: layout.groundY - layout.current.y }]}>
                            {small && layout.current.width < SMALL_NAME_MIN_PX ? null : <Text variant="body" emphasis={small ? undefined : 'medium'} numberOfLines={small ? 1 : 2} style={small ? styles.quiet : undefined}>{view.current.name}</Text>}
                            {small || currentNumber === view.current.name ? null : <Text variant="meta" style={styles.quiet}>{currentNumber}</Text>}
                        </HappierPressable>
                    ) : null}
                    {layout.posts.map((post, index) => {
                        const broke = post.item.outcome === 'broke';
                        const refused = isExperimentTryRefused(post.item);
                        const top = post.y === null ? layout.groundY : Math.min(post.y, post.fromY) - MARK_RADIUS;
                        const reason = describeExperimentReason(post.item, view);
                        const showValue = !small && post.y !== null && post.item.value !== null && Math.abs(post.y - post.fromY) >= 1;
                        return (
                            <HappierPressable key={post.id} testID={`experiment-post-${post.id}`} accessibilityRole="button" selected={openId === post.id}
                                accessibilityLabel={[post.item.name, post.item.value === null ? null : measure.format(post.item.value), reason].filter(Boolean).join(', ')}
                                onPress={() => onOpen(post.id)} style={[styles.post, { left: post.x, width: post.width, top, height: size.height - top }]}>
                                {showValue ? (
                                    <Text variant="meta" emphasis="semiBold" numberOfLines={1} style={[styles.postValue, post.width < (layout.posts[index + 1]?.fromY === post.fromY ? VALUE_BESIDE_MIN_PX : LAST_VALUE_BESIDE_MIN_PX) ? { right: post.width / 2 + MARK_RADIUS + 4 } : { left: post.width / 2 + MARK_RADIUS + 4 }, {
                                        top: post.y! - top - 8, backgroundColor: post.y! < post.fromY ? theme.colors.surface.base : 'transparent', color: refused ? danger : theme.colors.text.secondary }]}>
                                        {measure.format(post.item.value!)}
                                    </Text>
                                ) : null}
                                {layout.dense ? null : (
                                    <View style={[styles.caption, { top: layout.groundY - top + 4 }, openId === post.id ? styles.captionOpen : null]}>
                                        <Text variant="meta" emphasis="medium" numberOfLines={3} style={[styles.centered, openId === post.id ? styles.underlined : null]}>{post.item.name}</Text>
                                        <Text variant="meta" numberOfLines={2} style={[styles.centered, refused ? { color: danger } : styles.quiet]}>{describeExperimentOutcome(post.item, view)}</Text>
                                    </View>
                                )}
                            </HappierPressable>
                        );
                    })}
                </>}
            </View>
        </View>
    );
});

function EdgeNote(props: Readonly<{ text: string }>) {
    const { theme } = useUnistyles();
    return (
        <View style={styles.edgeNote}>
            <Icon name="arrow-up" size={ICON_SIZE.xs} color={theme.colors.text.secondary} />
            <Text variant="body" style={styles.quiet}>{props.text}</Text>
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    root: { flex: 1, minHeight: 300 },
    small: { minHeight: 0 },
    edge: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s16 },
    header: { flex: 1, minWidth: 0 },
    edgeNote: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4, marginTop: theme.space.s8 },
    canvas: { flex: 1, minHeight: 0 },
    pending: { position: 'absolute', left: 0, right: 0, borderBottomWidth: 1, borderBottomColor: theme.colors.border.default },
    pendingStep: { width: 196, height: M.wordsHeight, paddingTop: theme.space.s8, paddingLeft: M.wordsInset, borderWidth: 1, borderBottomWidth: 0, borderStyle: 'dashed', borderColor: theme.colors.text.tertiary },
    target: { position: 'absolute', height: 24, flexDirection: 'row', alignItems: 'center', gap: theme.space.s4 },
    words: { position: 'absolute', paddingTop: theme.space.s8, paddingLeft: M.wordsInset, paddingRight: theme.space.s2, alignItems: 'flex-start' },
    figure: { fontVariant: ['tabular-nums'] },
    quiet: { color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
    post: { position: 'absolute' },
    postValue: { position: 'absolute', paddingHorizontal: 3, fontVariant: ['tabular-nums'] },
    caption: { position: 'absolute', left: 0, right: 0, paddingVertical: theme.space.s4, borderRadius: theme.borderRadius.md },
    captionOpen: { backgroundColor: theme.colors.surface.inset },
    centered: { textAlign: 'center' },
    underlined: { textDecorationLine: 'underline' },
}));
