import * as React from 'react';
import { PanResponder, Pressable, ScrollView, View, type TextStyle } from 'react-native';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';
import type { UsageRecapComposed } from '@happier-dev/protocol/usage/usageRecap';
import type { PlanetDotPose } from '@happier-dev/brand/planet';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { happierFocusRingStyle, HappierPressable } from '@happier-dev/plugin-ui/presentation';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';

import { StorySheetFrame, useStoryFrameSize } from '@/components/ui/storyDeck/StorySheetFrame';
import { StoryDeckKeyboardShortcuts } from '@/components/ui/storyDeck/StoryDeckKeyboardShortcuts';
import { announceAccessibilityMessage } from '@/components/ui/accessibility/announceAccessibilityMessage';
import { useChromeSafeAreaInsets } from '@/components/ui/layout/useChromeSafeAreaInsets';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { INSTRUMENT_DURATIONS, useMotionPreferences } from '@/components/instrument';
import type {
    UsageAnalyticsViewModel,
    UsageCacheSavingsViewModel,
    UsageFilterState,
    UsageSummaryActivityPoint,
} from '@/sync/api/account/usageAnalytics';

import { projectPluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { usageActivityGridPresentation, UsageGridValues } from '../../usageGridPresentation';
import { usageChartValuesLabels } from '../usageChartHost';
import { formatUsageCalendarDate } from '@/sync/domains/usage/usageCalendarPresentation';
import { formatIdentifierLabel } from '@/utils/format/usageNumbers';
import { buildRecapStorySlides, type RecapStorySlide, type RecapStorySlideId } from '@/sync/domains/usage/recap/buildRecapStorySlides';
import { Icon } from '@/components/ui/icons/Icon';
import { useCurrentUiContextLocalCommands, type CurrentUiContextCommandInvocation } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { DotLattice, readDotFigure } from './DotFigure';
import { describeMixGroup, MixBar, PlanetDots } from './UsageStatCard';
import { buildUsageStatCardModel, type UsageStatCardMixGroup } from './usageStatCardModel';
import { fitUsageStatFigureSize, resolveUsageStatCardPalette, type UsageStatCardPalette, type UsageStatCardTone } from './usageStatCardStyles';

/**
 * Opt-in recap story mode (L6 T4): one fact per frame, drawn in the share card's Daybreak style (lab `s2wrap`):
 * the Brand planet, a figure in its dots, and one written sentence. Tap right/left, swipe, or use the arrow keys;
 * swipe down or Escape closes it. Each frame fades in once; at `minimal` everything is simply there.
 */

export type RecapStorySurfaceProps = Readonly<{
    viewModel: UsageAnalyticsViewModel;
    filters: UsageFilterState;
    query?: import('@happier-dev/protocol/inputs/usageQuery').UsageQuery;
    cacheSavings: UsageCacheSavingsViewModel | null;
    recap?: UsageRecapComposed;
    onDismiss?: () => void;
    onShare?: (invocation: CurrentUiContextCommandInvocation) => void;
    testID?: string;
}>;

/** A frame's picture: the planet in column widths (x from the left edge, y from the top), and where its words start. */
type StoryScene = Readonly<{
    planet?: Readonly<{ size: number; x: number; y: number; rows: number; pose?: PlanetDotPose; fromBottom?: boolean }>;
    /** The figure's top as a share of the frame's height. */
    body: number;
}>;

/** Planet above, words from the middle down (lab frame 2). It stays clear of the frame's label. */
const PLANET_ABOVE: StoryScene = { planet: { size: 1, x: 0.4, y: -0.14, rows: 60 }, body: 0.44 };
const SCENES: Readonly<Record<RecapStorySlideId, StoryScene>> = {
    usage: PLANET_ABOVE,
    streak: { body: 0.24 },
    model: { planet: { size: 0.84, x: 0.48, y: -0.24, rows: 52 }, body: 0.38 },
    cache: { planet: { size: 1.24, x: 0.24, y: -0.3, rows: 72 }, body: 0.5 },
    rhythm: { body: 0.28 },
    agentMix: PLANET_ABOVE,
    work: { body: 0.26 },
    // The planet in its own shadow, whole, with the words under it (lab frame 4).
    night: { planet: { size: 1.1, x: -0.05, y: 0.2, rows: 70, pose: 'shadow' }, body: 0.66 },
    // The planet rises under the words, its horizon just above the footer (lab frame 1).
    parallel: { planet: { size: 1.4, x: -0.2, y: 0.78, rows: 84, fromBottom: true }, body: 0.16 },
    coach: PLANET_ABOVE,
};

/** The frame's inset and the largest dot, in column widths (lab: 64 and 44 of 1080). */
const PAD = 64 / 1080;
const FIGURE_PITCH = 44 / 1080;
const NAME_SIZE = 150 / 1080;
const HEADER_HEIGHT = 84;
const FOOTER_HEIGHT = 44;
/** The "Exact values" control over the footer. */
const VALUES_HEIGHT = 32;
/** A window this short (a phone on its side) keeps the figure and its sentence, and leaves the drawing out. */
const SHORT_FRAME = 480;
const SWIPE_MIN_DISTANCE = 48;
const SWIPE_DOMINANCE = 1.2;
const DAY_MS = 86_400_000;

const styles = StyleSheet.create((theme) => ({
    root: { flex: 1, minWidth: 0, overflow: 'hidden' },
    fill: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 },
    column: { position: 'absolute', top: 0, bottom: 0 },
    top: { position: 'absolute', zIndex: 3, gap: theme.space.s8 },
    // Its own ground: the planet passes behind the header.
    segments: { flexDirection: 'row', gap: 3, paddingVertical: 3, marginVertical: -3 },
    segment: { flex: 1, height: 2, borderRadius: 1 },
    eyebrowRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    eyebrow: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, flexShrink: 1 },
    eyebrowDot: { width: 5, height: 5, borderRadius: 3 },
    eyebrowText: { ...Typography.variant('label', 'regular'), flexShrink: 1 },
    iconButton: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
    closeGround: { width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
    body: { position: 'absolute' },
    facts: { gap: theme.space.s24, flexShrink: 0 },
    shortFacts: { gap: theme.space.s12 },
    sentenceGroup: { gap: theme.space.s8 },
    sentence: { ...Typography.variant('lead'), fontSize: 18, lineHeight: 26 },
    qualifier: { ...Typography.variant('lead') },
    note: { ...Typography.variant('body') },
    visual: { gap: theme.space.s8 },
    ends: { flexDirection: 'row', justifyContent: 'space-between' },
    rankRow: { gap: theme.space.s8 },
    rankRows: { gap: theme.space.s20 },
    tapZones: { flexDirection: 'row', zIndex: 1 },
    bottom: { position: 'absolute', zIndex: 3 },
    footer: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: FOOTER_HEIGHT },
    footerText: { ...Typography.variant('meta') },
    exactValues: { flexGrow: 0, paddingVertical: theme.space.s8 },
}));

/** One entrance per frame: the picture fades in, the words also settle a few points. */
function StoryEnter(props: Readonly<{ animate: boolean; travel: number; children: React.ReactNode }>) {
    const { animate, travel } = props;
    const progress = useSharedValue(animate ? 0 : 1);
    React.useEffect(() => {
        if (animate) progress.value = withTiming(1, { duration: INSTRUMENT_DURATIONS.entrance });
        // Plays once per frame: the slide is keyed by its id.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    const style = useAnimatedStyle(() => ({ opacity: progress.value, transform: [{ translateY: (1 - progress.value) * travel }] }));
    if (!animate) return <View pointerEvents="box-none" style={styles.fill}>{props.children}</View>;
    return <Animated.View pointerEvents="box-none" style={[styles.fill, style]}>{props.children}</Animated.View>;
}

/** The last `count` calendar days up to the latest recorded one: a day with no record keeps its place, unlit. */
function readRecentDays(activity: readonly UsageSummaryActivityPoint[], count: number) {
    const last = activity.at(-1)?.timestamp;
    if (last === undefined) return null;
    const byDay = new Map(activity.map(point => [point.timestamp, point.active ? point.tokens ?? 0 : 0]));
    const peak = Math.max(1, ...byDay.values());
    const first = last - (count - 1) * DAY_MS;
    return { first, last, cells: Array.from({ length: count }, (_, index) => {
        const value = byDay.get(first + index * DAY_MS) ?? 0;
        return value > 0 ? 0.6 + 0.4 * Math.sqrt(value / peak) : 0;
    }) };
}

const litCells = (count: number, lit: number) => Array.from({ length: count }, (_, index) => index < lit ? 1 : 0);

type DrawProps = Readonly<{ slide: RecapStorySlide; width: number; palette: UsageStatCardPalette; tone: UsageStatCardTone }>;

/** The slide's figure in dots, or its name (and any figure with a localized unit) in display type. */
function StoryFigure(props: DrawProps & Readonly<{ column: number }>) {
    const { slide, width, palette } = props;
    const figure = React.useMemo(() => readDotFigure(slide.value), [slide.value]);
    if (figure) {
        return <DotLattice columns={figure.columns} cells={figure.cells} tone={props.tone} field={palette.rule}
            pitch={Math.min(props.column * FIGURE_PITCH, width / figure.columns)} />;
    }
    const name = formatIdentifierLabel(slide.value);
    const size = Math.max(32, fitUsageStatFigureSize(name, props.column * NAME_SIZE, width));
    // Room for the descenders of "gpt": a display line cut to its cap height loses them.
    const style: TextStyle = { ...Typography.default('semiBold'), fontSize: size, lineHeight: Math.ceil(size * 1.2), letterSpacing: -size * 0.035, color: palette.ink };
    return <Text allowFontScaling={false} style={style}>{name}</Text>;
}

function StoryVisual(props: DrawProps & Readonly<{ mix: UsageStatCardMixGroup | undefined; timeZoneOffsetMinutes: number }>) {
    const { slide, width, palette, tone, mix } = props;
    const visual = slide.visual;
    const quiet = [styles.footerText, { color: palette.inkSecondary }];
    if (mix) return <MixBar group={mix} palette={palette} />;
    if (visual?.kind === 'activityMatrix') {
        const days = readRecentDays(visual.activity, visual.squareCount);
        if (!days) return null;
        return (
            <View style={styles.visual}>
                <DotLattice columns={visual.rowSize} cells={days.cells} pitch={width / visual.rowSize} tone={tone} field={palette.rule} />
                <View style={styles.ends}>
                    <Text style={quiet}>{formatUsageCalendarDate(days.first, props.timeZoneOffsetMinutes)}</Text>
                    <Text style={quiet}>{formatUsageCalendarDate(days.last, props.timeZoneOffsetMinutes)}</Text>
                </View>
            </View>
        );
    }
    if (visual?.kind === 'share') {
        // A hundred dots, one per percent; a measured share never reads as nothing.
        const lit = Math.min(100, Math.max(visual.ratio > 0 ? 1 : 0, Math.round(visual.ratio * 100)));
        return <DotLattice columns={20} cells={litCells(100, lit)} pitch={width / 20} tone={tone} field={palette.rule} />;
    }
    if (visual?.kind === 'count') {
        if (visual.count > 100) return null;
        const columns = Math.min(10, visual.count);
        return <DotLattice columns={columns} cells={litCells(visual.count, visual.count)} pitch={Math.min(width / columns, width / 7)} tone={tone} field={palette.rule} />;
    }
    if (visual?.kind === 'rankBars') {
        const peak = Math.max(1, ...visual.rows.map(row => row.value ?? 0));
        return (
            <View style={styles.rankRows}>
                {visual.rows.map(row => (
                    <View key={row.label} style={styles.rankRow}>
                        <View style={styles.ends}>
                            <Text style={[styles.note, { color: palette.ink }]}>{row.label}</Text>
                            <Text style={[styles.note, Typography.tabular(), { color: palette.inkSecondary }]}>
                                {row.value === null ? t('usage.board.plans.cellUnknown') : formatWithCachedNumberFormatter(row.value)}
                            </Text>
                        </View>
                        <DotLattice columns={24} cells={litCells(24, row.value ? Math.max(1, Math.round(24 * row.value / peak)) : 0)}
                            pitch={width / 24} tone={tone} field={palette.rule} />
                    </View>
                ))}
            </View>
        );
    }
    return null;
}

/** What the frame says, in reading order: its label, its figure, its sentence, its evidence and its drawn values. */
function describeSlide(slide: RecapStorySlide, mix: UsageStatCardMixGroup | undefined): string {
    const figure = [slide.qualifier, formatIdentifierLabel(slide.value), slide.sentence].filter(Boolean).join(' ');
    const rows = slide.visual?.kind === 'rankBars' ? slide.visual.rows.map(row =>
        `${row.label}: ${row.value === null ? t('usage.board.plans.cellUnknown') : formatWithCachedNumberFormatter(row.value)}`) : [];
    return [`${slide.label}: ${figure}`, slide.note, ...rows, mix ? describeMixGroup(mix).join(', ') : null].filter(Boolean).join('. ');
}

export function RecapStorySurface(props: RecapStorySurfaceProps): React.ReactElement | null {
    const { theme } = useUnistyles();
    const motion = useMotionPreferences();
    const size = useStoryFrameSize();
    const insets = useChromeSafeAreaInsets();
    const [index, setIndex] = React.useState(0);
    // The disclosure owns its open state; its height tells the frame to give the rows the whole body.
    const [valuesOpen, setValuesOpen] = React.useState(false);

    const slides = React.useMemo(
        () => buildRecapStorySlides({
            viewModel: props.viewModel,
            filters: props.filters,
            query: props.query,
            cacheSavings: props.cacheSavings,
            recap: props.recap,
        }),
        [props.cacheSavings, props.filters, props.viewModel, props.query, props.recap],
    );

    const activeIndex = Math.min(index, Math.max(0, slides.length - 1));
    const slide = slides[activeIndex];
    const tone: UsageStatCardTone = theme.dark ? 'dark' : 'light';
    const palette = React.useMemo(() => resolveUsageStatCardPalette('daybreak', tone), [tone]);

    const goForward = React.useCallback(() => {
        if (activeIndex < slides.length - 1) {
            // Keys can arrive faster than a turn renders: each one counts.
            setIndex(current => Math.min(current + 1, slides.length - 1));
            return { ok: true, result: { status: 'changed' } } as const;
        }
        if (!props.onDismiss) return { ok: true, result: { status: 'unchanged' } } as const;
        props.onDismiss();
        return { ok: true, result: { status: 'closed' } } as const;
    }, [activeIndex, props.onDismiss, slides.length]);

    const goBack = React.useCallback(() => {
        if (activeIndex === 0) return { ok: true, result: { status: 'unchanged' } } as const;
        setIndex(current => Math.max(0, current - 1));
        return { ok: true, result: { status: 'changed' } } as const;
    }, [activeIndex]);

    const share = React.useCallback((invocation: CurrentUiContextCommandInvocation) => {
        props.onShare?.(invocation);
    }, [props.onShare]);
    const commands = useCurrentUiContextLocalCommands(slide ? [
        { key: 'forward', title: t('common.continue'), invoke: goForward },
        { key: 'back', title: t('common.back'), invoke: goBack },
        ...(props.onShare ? [{ key: 'share', title: t('usage.recap.shareImage'),
            invoke: (_input: unknown, _context: unknown, invocation: CurrentUiContextCommandInvocation) => share(invocation) }] : []),
        ...(props.onDismiss ? [{ key: 'close', title: t('common.close'), invoke: props.onDismiss }] : []),
    ] : [], { foregroundOverlay: true });
    const commandsRef = React.useRef(commands);
    commandsRef.current = commands;
    const forward = React.useCallback(() => { void commandsRef.current.invoke('forward'); }, []);
    const back = React.useCallback(() => { void commandsRef.current.invoke('back'); }, []);

    // A sideways drag turns the page. On web the browser still clicks the tap zone under a mouse drag, so a drag
    // that already turned the page swallows that click.
    const swiped = React.useRef(false);
    const swipe = React.useMemo(() => PanResponder.create({
        onStartShouldSetPanResponderCapture: () => { swiped.current = false; return false; },
        onMoveShouldSetPanResponderCapture: (_event, { dx, dy }) => Math.abs(dx) >= 8 && Math.abs(dx) > Math.abs(dy) * SWIPE_DOMINANCE,
        onPanResponderRelease: (_event, { dx, dy }) => {
            if (Math.abs(dx) < SWIPE_MIN_DISTANCE || Math.abs(dx) <= Math.abs(dy) * SWIPE_DOMINANCE) return;
            swiped.current = true;
            (dx < 0 ? forward : back)();
        },
    }), [back, forward]);
    const tap = (turn: () => void) => () => {
        if (swiped.current) swiped.current = false;
        else turn();
    };

    const mix = React.useMemo(() => slide?.id === 'agentMix' && props.recap
        ? buildUsageStatCardModel(props.recap).mixGroups.find(group => group.kind === 'agentMix' && group.rows.length > 0) : undefined, [slide?.id, props.recap]);
    const spoken = slide ? describeSlide(slide, mix) : null;
    React.useEffect(() => {
        if (spoken) announceAccessibilityMessage(t('releaseNotes.storyDeck.slideAnnouncement',
            { title: spoken, current: activeIndex + 1, total: slides.length }));
    }, [spoken, activeIndex, slides.length]);

    if (!slide) {
        return null;
    }

    const animate = motion.level !== 'minimal';
    const short = size.height < SHORT_FRAME;
    const scene = SCENES[slide.id];
    // A phone on its side keeps the portrait composition in the middle of the window.
    const column = Math.min(size.width, Math.max(320, size.height * 9 / 16));
    const left = (size.width - column) / 2;
    const pad = Math.max(20, Math.round(column * PAD));
    const inset = left + pad;
    const width = column - pad * 2;
    const topInset = size.fullBleed ? insets.top : 0;
    const bottomInset = size.fullBleed ? insets.bottom : 0;
    const bodyTop = topInset + HEADER_HEIGHT;
    const horizon = bottomInset + FOOTER_HEIGHT + 16;
    const timeZoneOffsetMinutes = props.query?.timeZoneOffsetMinutes ?? props.viewModel.timeZoneOffsetMinutes ?? 0;
    const draw = { slide, width, palette, tone };
    const planet = scene.planet;
    const activity = slide.visual?.kind === 'activityMatrix' ? slide.visual : null;

    return (
        <StorySheetFrame format="story" testID={props.testID ?? 'usage-recap-story'} onDismiss={() => { void commands.invoke('close'); }}>
            <StoryDeckKeyboardShortcuts onAdvance={forward} onBack={back} />
            <View style={[styles.root, { backgroundColor: palette.background }]} {...swipe.panHandlers}>
                <View key={slide.id} collapsable={false} style={styles.fill} testID={`usage-recap-story-slide-${slide.id}`}>
                    {planet ? (
                        <StoryEnter animate={animate} travel={0}>
                            <View style={[styles.fill, { bottom: planet.fromBottom ? horizon : 0, overflow: 'hidden' }]}><PlanetDots size={Math.round(column * planet.size)} rows={planet.rows} tone={tone} warmth={0.12}
                                pose={planet.pose} x={size.width - column * (1 - planet.x)}
                                y={planet.fromBottom ? size.height - horizon - column * planet.y : column * planet.y} /></View>
                        </StoryEnter>
                    ) : null}
                    <StoryEnter animate={animate} travel={short ? 0 : 12}>
                        <View style={[styles.body, { left: inset, width, top: bodyTop, bottom: horizon + (activity ? VALUES_HEIGHT : 0) }]}>
                            {/* Gives way first, so a short frame moves its words up instead of running under the footer. */}
                            <View style={{ flexShrink: 1, height: Math.max(0, size.height * scene.body - bodyTop) }} />
                            <View testID="usage-recap-story-facts" accessible accessibilityRole="summary" accessibilityLabel={describeSlide(slide, mix)}
                                style={[styles.facts, short && styles.shortFacts]}>
                                <View style={styles.sentenceGroup}>
                                    {slide.qualifier ? <Text style={[styles.qualifier, { color: palette.inkSecondary }]}>{slide.qualifier}</Text> : null}
                                    <StoryFigure {...draw} column={column} />
                                </View>
                                <View style={styles.sentenceGroup}>
                                    <Text style={[styles.sentence, { color: palette.inkSecondary }]}>{slide.sentence}</Text>
                                    {slide.note ? <Text style={[styles.note, { color: palette.inkSecondary }]}>{slide.note}</Text> : null}
                                </View>
                                {short ? null : <StoryVisual {...draw} mix={mix} timeZoneOffsetMinutes={timeZoneOffsetMinutes} />}
                            </View>
                        </View>
                    </StoryEnter>
                </View>

                {/* Story tap zones: left third rewinds, right two-thirds advance. The frame clips them, so the focus ring sits inside. */}
                <View style={[styles.fill, styles.tapZones]}>
                    <HappierPressable testID="usage-recap-story-back" accessibilityRole="button" accessibilityLabel={t('common.back')}
                        style={state => ({ flex: 1, ...happierFocusRingStyle({ visible: state.focused, color: theme.colors.border.focus, placement: 'inset' }) })}
                        onPress={tap(back)} />
                    <HappierPressable testID="usage-recap-story-forward" accessibilityRole="button" accessibilityLabel={t('common.continue')}
                        style={state => ({ flex: 2, ...happierFocusRingStyle({ visible: state.focused, color: theme.colors.border.focus, placement: 'inset' }) })}
                        onPress={tap(forward)} />
                </View>

                <View pointerEvents="box-none" style={[styles.top, { left: inset, width, top: topInset + 16 }]}>
                    <View testID="usage-recap-story-progress" style={[styles.segments, { backgroundColor: palette.background }]} accessible accessibilityRole="progressbar"
                        accessibilityLabel={t('welcome.stepProgressAccessibilityLabel', { current: activeIndex + 1, total: slides.length })}
                        aria-valuemin={1} aria-valuemax={slides.length} aria-valuenow={activeIndex + 1}>
                        {slides.map((entry, position) => (
                            <View key={entry.id} style={[styles.segment, { backgroundColor: position <= activeIndex ? palette.ink : palette.inkFaint,
                                opacity: position <= activeIndex ? 0.9 : 0.5 }]} />
                        ))}
                    </View>
                    <View pointerEvents="box-none" style={styles.eyebrowRow}>
                        <View pointerEvents="none" style={[styles.eyebrow, { backgroundColor: palette.background }]}>
                            <View style={[styles.eyebrowDot, { backgroundColor: palette.series[0] }]} />
                            <Text numberOfLines={1} style={[styles.eyebrowText, { color: palette.inkSecondary }]}>{slide.label}</Text>
                        </View>
                        <Pressable testID="usage-recap-story-close" accessibilityRole="button" accessibilityLabel={t('common.close')}
                            style={[styles.iconButton, { marginRight: -8 }]} onPress={() => { void commands.invoke('close'); }}>
                            {/* Its own ground, so it reads over the planet. */}
                            <View style={[styles.closeGround, { backgroundColor: palette.background }]}>
                                <Icon name="x" size={16} color={palette.ink} />
                            </View>
                        </Pressable>
                    </View>
                </View>

                <View pointerEvents="box-none" style={[styles.bottom, { left: inset, width, bottom: bottomInset + 8 }]}>
                    {activity ? (
                        <ScrollView style={[styles.exactValues, { backgroundColor: palette.background,
                            maxHeight: size.height - bodyTop - horizon, minHeight: valuesOpen ? size.height - bodyTop - horizon : undefined }]}
                            onContentSizeChange={(_width, height) => setValuesOpen(height > VALUES_HEIGHT * 2)}>
                            <UsageGridValues theme={projectPluginUiTheme(theme)} label={slide.label} valueColumn={t('usage.events')}
                                cells={usageActivityGridPresentation(activity.activity, palette.ink, palette.rule, activity.squareCount, activity.rowSize, timeZoneOffsetMinutes).cells}
                                labels={usageChartValuesLabels()} testID="usage-recap-activity" />
                        </ScrollView>
                    ) : null}
                    <View pointerEvents="box-none" style={styles.footer}>
                        <Text style={[styles.footerText, { color: palette.inkSecondary }]}>{t('usage.board.recap.cardFooter')}</Text>
                        <Pressable testID="usage-recap-story-share" accessibilityRole="button" accessibilityLabel={t('usage.recap.shareImage')}
                            style={[styles.iconButton, { marginRight: -14 }]} onPress={() => { void commands.invoke('share'); }}>
                            <Icon name="share" size={18} color={palette.inkSecondary} />
                        </Pressable>
                    </View>
                </View>
            </View>
        </StorySheetFrame>
    );
}
