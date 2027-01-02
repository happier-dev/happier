import * as React from 'react';
import { type LayoutChangeEvent, Platform, type TextStyle, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Circle, Defs, Line, LinearGradient, Path, Pattern, Rect, Stop, Svg } from 'react-native-svg';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';

import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { t } from '@/text';
import { Text } from '@/components/ui/text/Text';
import { VersionPicture } from '@/components/projects/deployments/versions/VersionPicture';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { capitalizeExperimentWords, describeExperimentNotHeld, describeExperimentOpenTry, describeExperimentOutcome, describeExperimentReason, describeExperimentUnmeasuredBefore, describeExperimentVisitorRound } from './experimentCopy';
import { EXPERIMENT_PATH_METRICS as M, layoutExperimentPath, TARGET_WORDS_PX } from './experimentPathLayout';
import { ExperimentStepPicture } from './ExperimentStepPicture';
import { EXPERIMENT_BEFORE_ID, isExperimentGain, isExperimentTryBroken, readExperimentBestValue, readExperimentStepPictures, readExperimentTryBase, type ExperimentView } from './experimentView';

const MARK_RADIUS = M.markRadius;
/** One time it was measured: 8 px wide inside its ring. */
const DOT_RADIUS = 5;
const CAPTION_OVERHANG_PX = 8;
// React Native Web breaks a long word, ends it with dots, and keeps a text inside its column.
const WEB_WHOLE_WORDS: TextStyle & { overflowWrap: 'normal'; wordBreak: 'normal'; textOverflow: 'clip' } = { overflowWrap: 'normal', wordBreak: 'normal', textOverflow: 'clip', maxWidth: '200%' };
const WHOLE_WORDS = Platform.OS === 'web' ? WEB_WHOLE_WORDS : null;
/** What came of it stands in a row where every neighbour may be long, so a word too long for its column ends in "…". */
const WEB_OWN_COLUMN: TextStyle & { overflowWrap: 'normal'; wordBreak: 'normal' } = { overflowWrap: 'normal', wordBreak: 'normal', maxWidth: '200%' };
/** Its lines stay as wide as the column; only the "…" may reach past the edge instead of being cut. */
const ELLIPSIS_ROOM_PX = 4;
const OWN_COLUMN = Platform.OS === 'web' ? WEB_OWN_COLUMN : null;
/** In a list a narrower step carries only its number; its name would be two letters. */
const SMALL_NAME_MIN_PX = 96;
/** Above the highest step its picture needs room, unless the line of good enough stands above it. */
const PICTURE_TOP_ROOM_PX = 84;
/** In a lower path a picture would cover the words of that line, so the steps stand without one. */
const PICTURES_MIN_HEIGHT_PX = 300;
/** The picture of a try is higher: in a lower path its room would press the steps flat. */
const TRY_PICTURES_MIN_HEIGHT_PX = 400;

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
    /** Who may read the pictures of the tries; without it the steps stand without them. */
    pictureLifetime?: ServerAccountScopeLifetime;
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
    const pictures = small || size.height < PICTURES_MIN_HEIGHT_PX ? undefined : view.visitors?.pictures;
    const { pictureLifetime } = props;
    const tryPictures = React.useMemo(() => small || !pictureLifetime || size.height < TRY_PICTURES_MIN_HEIGHT_PX ? undefined : readExperimentStepPictures(view), [pictureLifetime, size.height, small, view]);
    const [targetWidth, setTargetWidth] = React.useState(0);
    const layout = React.useMemo(() => {
        if (tryPictures) {
            const pictureRatios = Object.fromEntries(Object.entries(tryPictures).map(([id, { width, height }]) => [id, width / height]));
            return layoutExperimentPath(view, { ...size, topRoom: M.minimumTopRoom, pictureRatios, targetWidth });
        }
        const plain = layoutExperimentPath(view, { ...size, topRoom: M.minimumTopRoom, small });
        const { targetY = null } = plain ?? {};
        const pictureOnTop = plain !== null && pictures !== undefined && Object.keys(pictures).length > 0 && (targetY === null || plain.steps.some((step) => step.y < targetY));
        return pictures === undefined ? plain : layoutExperimentPath(view, { ...size, topRoom: pictureOnTop ? PICTURE_TOP_ROOM_PX : M.minimumTopRoom, small, pictureIds: Object.keys(pictures) });
    }, [pictures, size, small, targetWidth, tryPictures, view]);
    // The words stand where the line is free of steps and pictures; beside a step they would run into it.
    const targetLeft = layout?.targetWords.find(([from, to]) => to - from >= targetWidth)?.[0] ?? (layout?.earlier ? null : 0);
    // Beside the line of a new target its words have the room over the tries that were judged by the old one.
    const targetBeside = layout?.earlier && layout.earlier.until - layout.earlier.wordsFrom >= targetWidth ? layout.earlier.until - targetWidth : null;
    // An easier target can lie inside the steps that stand already. Then its words stand at the edge.
    const targetUnplaced = !small && targetBeside === null && targetLeft === null;
    const patternId = React.useId().replace(/[^a-zA-Z0-9]/g, '');
    const { measure } = view;
    const ink = theme.colors.text.primary;
    const danger = theme.colors.state.danger.textForeground;
    const reached = theme.colors.state.success.textForeground;
    const quiet = theme.colors.text.tertiary;
    const currentNumber = view.current ? describeExperimentVisitorRound(view) ?? t(view.compared ? 'experiments.versionNumber' : 'experiments.tryNumber', { count: view.current.order }) : null;
    const best = readExperimentBestValue(view);
    const place = layout?.unmeasured ?? null;
    const beforeName = view.compared ? t('experiments.today') : t('experiments.before');
    const direction = measure.lowerIsBetter ? -1 : 1;
    const aimOpen = measure.aim !== null && best !== null && direction * (measure.aim - best) > 0
        && (measure.target === null || direction * (measure.aim - measure.target) > 0);
    /** It belongs to its step, so a press on it opens the same. */
    const stepPicture = ({ id, x, y }: Readonly<{ id: string; x: number; y: number }>) => {
        const at = layout?.pictures.find((picture) => picture.id === id);
        const picture = tryPictures?.[id];
        return at && picture && pictureLifetime ? <ExperimentStepPicture id={id} picture={picture} lifetime={pictureLifetime} width={at.width} height={at.height} style={[styles.tryPicture, { left: at.x - x, top: at.y - y }]} /> : null;
    };

    return (
        <View testID={props.testID} style={[styles.root, small ? styles.small : null]}>
            {small ? null : <View style={styles.edge}>
                <View style={styles.header}>{props.header}</View>
                {measure.target !== null && layout !== null && (layout.targetY === null || targetUnplaced)
                    ? <EdgeNote beyond={layout.targetY === null} text={t('experiments.goodEnough', { target: measure.formatTarget(measure.target) })} /> : null}
                {aimOpen ? <EdgeNote beyond text={t('experiments.aim', { value: measure.format(measure.aim!) })} /> : null}
            </View>}
            <View style={styles.canvas} onLayout={onLayout}>
                {view.before.value === null && size.height > 0 ? (
                    <View style={[styles.pending, layout && place ? { bottom: size.height - layout.groundY, borderBottomWidth: 0 } : { bottom: small ? 2 : M.captionsHeight }]}>
                        <HappierPressable testID={`experiment-step-${EXPERIMENT_BEFORE_ID}`} accessibilityRole="button" selected={openId === EXPERIMENT_BEFORE_ID}
                            accessibilityLabel={`${beforeName}, ${describeExperimentUnmeasuredBefore(view)}`} onPress={() => onOpen(EXPERIMENT_BEFORE_ID)}
                            style={[styles.pendingStep, place ? { width: place.width, height: layout!.wordsHeight } : null, place && layout?.open[0]?.x === place.x + place.width ? styles.pendingBeside : null, openId === EXPERIMENT_BEFORE_ID ? styles.pendingOpen : null]}>
                            {place ? stepPicture(place) : null}
                            <Text variant="body" emphasis="medium">{beforeName}</Text>
                            <Text variant="meta" style={styles.quiet}>{describeExperimentUnmeasuredBefore(view)}</Text>
                        </HappierPressable>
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
                        {layout.open.map(({ item, x, width, y, dots }, index) => (
                            <React.Fragment key={item.id}>
                                <Rect x={x} y={y} width={width} height={layout.groundY - y} fill={theme.colors.surface.base} />
                                <Rect x={x} y={y} width={width} height={layout.groundY - y} fill={`url(#${patternId}hatch)`} />
                                <Path d={`M${x + 0.75} ${openId === layout.open[index - 1]?.item.id ? Math.max(y, layout.open[index - 1]!.y) : layout.groundY}V${y}h${width - 1.5}V${openId !== item.id && layout.open[index + 1] ? Math.max(y, layout.open[index + 1]!.y) : layout.groundY}`}
                                    fill="none" stroke={openId === item.id ? ink : quiet} strokeWidth={openId === item.id ? 1.5 : 1} strokeDasharray="4 3" />
                                {dots.map((dot, time) => <Circle key={time} cx={dot.x} cy={dot.y} r={DOT_RADIUS} fill={ink} stroke={theme.colors.surface.base} strokeWidth={2} />)}
                            </React.Fragment>
                        ))}
                        {layout.targetY === null ? null : layout.targetLines.map(([from, to]) => <Line key={from} x1={from} x2={to} y1={layout.targetY!} y2={layout.targetY!}
                            stroke={layout.targetReached ? reached : theme.colors.text.secondary} strokeWidth={1} strokeDasharray="3 2" />)}
                        {layout.earlier?.lines.map(([from, to]) => <Line key={from} x1={from} x2={to} y1={layout.earlier!.y} y2={layout.earlier!.y} stroke={theme.colors.text.secondary} strokeOpacity={0.5} strokeWidth={1} strokeDasharray="3 2" />)}
                        {layout.posts.map((post) => {
                            const x = post.x + post.width / 2;
                            const color = isExperimentTryBroken(post.item) ? danger : quiet;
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
                    {layout.targetY === null || measure.target === null || targetUnplaced ? null : (
                        <View testID="experiment-target-words" style={[styles.target, targetBeside === null ? { top: layout.targetY - TARGET_WORDS_PX, left: targetLeft ? targetLeft + theme.space.s8 : 0 } : { top: layout.targetY - TARGET_WORDS_PX / 2, left: targetBeside }]} pointerEvents="none"
                            onLayout={(event) => setTargetWidth(Math.ceil(event.nativeEvent.layout.width) + theme.space.s8)}>
                            {layout.targetReached ? <Icon name="check" size={ICON_SIZE.xs} color={reached} /> : null}
                            <Text variant="body" emphasis="medium" numberOfLines={1} style={layout.targetReached ? { color: reached } : undefined}>
                                {small ? capitalizeExperimentWords(measure.formatTarget(measure.target)) : t('experiments.goodEnough', { target: measure.formatTarget(measure.target) })}
                            </Text>
                        </View>
                    )}
                    {pictures === undefined ? null : layout.pictures.map(({ id, x, y, width }) => (
                        <View key={id} testID={`experiment-picture-${id}`} pointerEvents="none" style={[styles.picture, { width, left: x, top: y }]}>
                            <VersionPicture version={pictures[id]!} page />
                        </View>
                    ))}
                    {layout.steps.map((step) => {
                        const item = step.item;
                        const from = item ? readExperimentTryBase(view, item) : null;
                        const change = item && item.value !== null && from !== null ? measure.formatChange(from, item.value) : null;
                        const name = item?.name ?? beforeName;
                        const value = measure.format(item?.value ?? view.before.value!);
                        return (
                            <HappierPressable key={step.id} testID={`experiment-step-${step.id}`} accessibilityRole="button"
                                accessibilityLabel={[name, change, value].filter(Boolean).join(', ')} selected={openId === step.id}
                                onPress={() => onOpen(item?.id ?? EXPERIMENT_BEFORE_ID)}
                                style={[styles.words, { left: step.x, top: step.y, width: step.ownWidth, height: layout.groundY - step.y }]}>
                                {stepPicture(step)}
                                <Text variant={small ? 'label' : 'title'} emphasis={small ? 'semiBold' : undefined} numberOfLines={small ? 1 : 2} style={[styles.figure, change && !small && item?.outcome === 'kept' && isExperimentGain(view, from, item.value) && (!view.chosen || item.improved) ? { color: reached } : null]}>{small ? measure.formatBare(item?.value ?? view.before.value!) : change ?? value}</Text>
                                {small && step.ownWidth < SMALL_NAME_MIN_PX ? null : <Text variant="body" emphasis={small ? undefined : 'medium'} numberOfLines={small ? 1 : 2} style={small ? styles.quiet : undefined}>{name}</Text>}
                                {change && !small ? <Text variant="meta" style={styles.quiet}>{value}</Text> : null}
                            </HappierPressable>
                        );
                    })}
                    {layout.open.map(({ item, x, width, y, value }) => {
                        const followed = item === view.current;
                        return (
                            <HappierPressable key={item.id} testID={`experiment-step-${item.id}`} accessibilityRole="button" selected={openId === item.id}
                                accessibilityLabel={[item.name, value === null ? null : measure.format(value), describeExperimentOpenTry(view, item)].filter(Boolean).join(', ')} onPress={() => onOpen(item.id)}
                                style={[styles.words, { left: x, top: y, width, height: layout.groundY - y }]}>
                                {stepPicture({ id: item.id, x, y })}
                                {value === null ? null : <Text variant={small ? 'label' : 'title'} emphasis={small ? 'semiBold' : undefined} numberOfLines={small ? 1 : 2} style={styles.figure}>{small ? measure.formatBare(value) : measure.format(value)}</Text>}
                                {small && width < SMALL_NAME_MIN_PX ? null : <Text variant="body" emphasis={small ? undefined : 'medium'} numberOfLines={small ? 1 : 2} style={small ? styles.quiet : undefined}>{item.name}</Text>}
                                {small || !followed || currentNumber === item.name ? null : <Text variant="meta" style={styles.quiet}>{currentNumber}</Text>}
                            </HappierPressable>
                        );
                    })}
                    {layout.posts.map((post) => {
                        const broke = post.item.outcome === 'broke';
                        const broken = isExperimentTryBroken(post.item);
                        const top = post.y === null ? layout.groundY : Math.min(post.y, post.fromY) - MARK_RADIUS;
                        const reason = describeExperimentReason(post.item, view);
                        return (
                            <HappierPressable key={post.id} testID={`experiment-post-${post.id}`} accessibilityRole="button" selected={openId === post.id}
                                accessibilityLabel={[post.item.name, post.item.value === null ? null : measure.format(post.item.value), reason].filter(Boolean).join(', ')}
                                onPress={() => onOpen(post.id)} style={[styles.post, { left: post.x, width: post.width, top, height: size.height - top }]}>
                                {post.value ? (
                                    <Text variant="meta" emphasis="semiBold" numberOfLines={1} style={[styles.postValue, post.value.side === 'left' ? { right: post.width / 2 + MARK_RADIUS + 4, textAlign: 'right' } : { left: post.width / 2 + MARK_RADIUS + 4 }, {
                                        width: post.value.width, maxWidth: post.value.width, top: post.y! - top - 8, backgroundColor: post.y! < post.fromY ? theme.colors.surface.base : 'transparent', color: broken ? danger : theme.colors.text.secondary }]}>
                                        {post.value.text}
                                    </Text>
                                ) : null}
                                {layout.dense ? null : (
                                    <View style={[styles.caption, { top: layout.groundY - top + 4 }, openId === post.id ? styles.captionOpen : null]}>
                                        <Text variant="meta" emphasis="medium" numberOfLines={view.visitors ? 2 : 3} style={[styles.centered, WHOLE_WORDS, openId === post.id ? styles.underlined : null]}>{post.item.name}</Text>
                                        <Text variant="meta" numberOfLines={view.visitors ? 3 : layout.outcomeLines} style={[styles.ownColumn, OWN_COLUMN, broken ? { color: danger } : styles.quiet]}>{view.visitors ? reason : describeExperimentNotHeld(post.item, view) ?? describeExperimentOutcome(post.item, view)}</Text>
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

function EdgeNote(props: Readonly<{ text: string; beyond: boolean }>) {
    const { theme } = useUnistyles();
    return (
        <View style={styles.edgeNote}>
            {props.beyond ? <Icon name="arrow-up" size={ICON_SIZE.xs} color={theme.colors.text.secondary} /> : null}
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
    pendingStep: { width: 196, height: M.wordsHeight, paddingTop: theme.space.s8 - 1, paddingLeft: M.wordsInset - 1, borderWidth: 1, borderBottomWidth: 0, borderStyle: 'dashed', borderColor: theme.colors.text.tertiary },
    /** The version that comes next draws the line between them. */
    pendingBeside: { borderRightWidth: 0 },
    pendingOpen: { borderColor: theme.colors.text.primary },
    target: { position: 'absolute', height: 24, flexDirection: 'row', alignItems: 'center', gap: theme.space.s4 },
    words: { position: 'absolute', paddingTop: theme.space.s8, paddingLeft: M.wordsInset, paddingRight: theme.space.s2, alignItems: 'flex-start' },
    picture: { position: 'absolute', borderRadius: theme.borderRadius.lg, backgroundColor: theme.colors.surface.base, boxShadow: '0 4px 12px rgba(40, 25, 10, 0.16)' },
    tryPicture: { position: 'absolute' },
    figure: { fontVariant: ['tabular-nums'] },
    quiet: { color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
    post: { position: 'absolute' },
    postValue: { position: 'absolute', paddingHorizontal: 3, fontVariant: ['tabular-nums'] },
    caption: { position: 'absolute', left: 0, right: 0, paddingVertical: theme.space.s4, borderRadius: theme.borderRadius.md },
    captionOpen: { backgroundColor: theme.colors.surface.inset },
    /**
     * It keeps off its neighbours. A long word is never broken: it may stand out a little, and so may the three dots of a
     * name that is cut, so the box is wider than its lines.
     */
    ownColumn: { textAlign: 'center', marginHorizontal: -ELLIPSIS_ROOM_PX, paddingHorizontal: ELLIPSIS_ROOM_PX },
    centered: { textAlign: 'center', marginHorizontal: -CAPTION_OVERHANG_PX, paddingHorizontal: CAPTION_OVERHANG_PX + 1 },
    underlined: { textDecorationLine: 'underline' },
}));
