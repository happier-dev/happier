import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { DetailsPaneHost } from '@/components/appShell/panes/details/DetailsPaneHost';
import { useDetailsPaneAvailable } from '@/components/appShell/panes/details/detailsPaneAvailability';
import { PaneHeader } from '@/components/appShell/panes/PaneHeader';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { StoryDeckKeyboardShortcuts } from '@/components/ui/storyDeck/StoryDeckKeyboardShortcuts';
import { t } from '@/text';
import { Text } from '@/components/ui/text/Text';

import { describeExperimentConfirmation, describeExperimentEnd, describeExperimentHeadline, describeExperimentStage } from './experimentCopy';
import { ExperimentLadder } from './ExperimentLadder';
import { ExperimentPath } from './ExperimentPath';
import { ExperimentTryDetails, describeExperimentTryHeader } from './ExperimentTryDetails';
import { ExperimentTryList } from './ExperimentTryList';
import { listExperimentOpenIds, readExperimentBestValue, resolveExperimentOpenId, type ExperimentView } from './experimentView';

export type ExperimentPageView = 'path' | 'list' | 'steps';
const MAIN_MINIMUM_PX = 620;
const DETAILS_WIDTH_PX = 400;

/**
 * One experiment: where it is, what brought it there, what was tried and what happens now. It is a view of an
 * ordinary Workflow Run; `steps` is that Run's own page.
 */
export function ExperimentPage(props: Readonly<{
    view: ExperimentView;
    /** The Run's own steps page. */
    steps: React.ReactNode;
    /** The field to say something to the Session the experiment came from. */
    messageField?: React.ReactNode;
    onOpenExperiments?: () => void;
    onPause?: () => void;
    onResume?: () => void;
    onStop?: () => void;
    /** Offered at the end: measure the best one again and keep it, or let somebody read it. */
    onKeep?: () => void;
    onReview?: () => void;
    onMeasureAgain?: () => void;
    /** Today has no number: measure it once more, or have an agent repair the measurement. */
    onMeasureToday?: () => void;
    onRepair?: () => void;
    onKeepVersion?: (id: string) => void;
    /** For a version that broke something or didn't hold: kept only when the person says so. */
    onKeepAnyway?: (id: string) => void;
    onSeeChange?: (revision: string) => void;
    onTryDifferently?: (id: string) => void;
    onDontTryAgain?: (id: string) => void;
    onBack: () => void;
    initialView?: ExperimentPageView;
    initialOpenId?: string;
}>) {
    const { view } = props;
    const beside = useDetailsPaneAvailable();
    const [pageView, setPageView] = React.useState<ExperimentPageView>(props.initialView ?? 'path');
    const [chosenId, setChosenId] = React.useState<string | null>(props.initialOpenId ?? null);
    const [closed, setClosed] = React.useState(false);
    const open = React.useCallback((id: string) => { setChosenId(id); setClosed(false); }, []);
    const ids = listExperimentOpenIds(view);
    const chosen = chosenId !== null && ids.includes(chosenId) ? chosenId : null;
    const openId = chosen ?? (beside && !closed && view.before.value !== null ? resolveExperimentOpenId(view) : null);
    const close = React.useCallback(() => { setChosenId(null); setClosed(true); }, []);

    const position = openId === null ? -1 : ids.indexOf(openId);
    const header = openId === null ? null : describeExperimentTryHeader(view, openId);
    const move = position < 0 ? null : (
        <View style={styles.inline}>
            {beside && pageView !== 'steps' ? <StoryDeckKeyboardShortcuts onBack={() => { if (position > 0) open(ids[position - 1]!); }} onAdvance={() => { if (position < ids.length - 1) open(ids[position + 1]!); }} /> : null}
            <IconButton iconName="caret-left" variant="plain" accessibilityLabel={t('experiments.previousTry')} disabled={position === 0} onPress={() => open(ids[position - 1]!)} />
            <IconButton iconName="caret-right" variant="plain" accessibilityLabel={t('experiments.nextTry')} disabled={position === ids.length - 1} onPress={() => open(ids[position + 1]!)} />
        </View>
    );

    const tabs = (
        <SegmentedTabBar compact segmentSizing="content" accessibilityLabel={t('experiments.viewLabel')} activeTabId={pageView} onSelectTab={setPageView}
            tabs={[{ id: 'path', label: t('experiments.viewPath') }, { id: 'list', label: t('experiments.viewList') }, { id: 'steps', label: t('experiments.viewSteps') }]} />
    );
    const controls = (
        <View style={styles.controls}>
            {view.paused && props.onResume ? <RoundButton testID="experiment-resume" size="small" display="secondary" title={t('experiments.resume')} onPress={props.onResume} />
                : !view.paused && props.onPause ? <RoundButton testID="experiment-pause" size="small" display="secondary" title={t('experiments.pause')} onPress={props.onPause} /> : null}
            {props.onStop ? <RoundButton testID="experiment-stop" size="small" display="secondary" title={t('experiments.stop')} onPress={props.onStop} /> : null}
        </View>
    );
    const spending = view.spending ? <Text variant="body" emphasis="medium" style={styles.quiet} numberOfLines={1}>{view.spending}</Text> : null;

    const best = readExperimentBestValue(view);
    const ending = view.end === null ? null : view.before.problem !== undefined
        ? <View style={styles.controls}>
            {props.onMeasureToday ? <RoundButton testID="experiment-measure-today" size="normal" display="secondary" title={t('experiments.measureAgain')} onPress={props.onMeasureToday} /> : null}
            {props.onRepair ? <RoundButton testID="experiment-repair" size="normal" title={t('experiments.repair')} onPress={props.onRepair} /> : null}
        </View>
        : view.confirmed === 'did_not_hold'
        ? <View style={styles.controls}>
            {props.onMeasureAgain ? <RoundButton testID="experiment-measure-again" size="normal" display="secondary" title={t('experiments.measureAgain')} onPress={props.onMeasureAgain} /> : null}
            {view.bestId !== null && best !== null && props.onKeepVersion ? <RoundButton testID="experiment-keep-remaining" size="normal" title={t('experiments.keepValue', { value: view.measure.format(best) })} onPress={() => props.onKeepVersion!(view.bestId!)} /> : null}
        </View>
        : view.bestId === null ? null
        : view.confirmed === 'held' ? props.onReview ? <RoundButton testID="experiment-review" size="normal" title={t('experiments.review')} onPress={props.onReview} /> : null
        : props.onKeep ? <RoundButton testID="experiment-keep" size="normal" title={t('experiments.keep')} onPress={props.onKeep} /> : null;

    if (!beside) {
        if (openId !== null && header) {
            return (
                <View testID="experiment-page" style={styles.root}>
                    <PaneHeader title={header.title} subtitle={header.subtitle} navigation={{ onBack: close, includeTopInset: true }} actions={move} />
                    <ExperimentTryDetails view={view} openId={openId} onTryDifferently={props.onTryDifferently} onDontTryAgain={props.onDontTryAgain} onKeepVersion={props.onKeepVersion} onKeepAnyway={props.onKeepAnyway} onSeeChange={props.onSeeChange} />
                </View>
            );
        }
        return (
            <View testID="experiment-page" style={styles.root}>
                <PaneHeader title={view.title} navigation={{ onBack: props.onBack, includeTopInset: true }} actions={spending} />
                {pageView === 'steps' ? <><View style={styles.phoneBar}>{tabs}</View><View style={styles.fill}>{props.steps}</View></> : (
                    <ScrollView contentContainerStyle={styles.phoneBody}>
                        <Headline view={view} />
                        <View style={styles.nowCard}><Now view={view} />{ending ? <View style={styles.phoneEnding}>{ending}</View> : null}</View>
                        <View style={styles.phoneTools}>{tabs}{controls}</View>
                        {pageView === 'path' ? <ExperimentLadder view={view} onOpen={open} />
                            : <ExperimentTryList view={view} openId={null} compact onOpen={open} />}
                    </ScrollView>
                )}
                {props.messageField ? <View style={styles.phoneField}>{props.messageField}</View> : null}
            </View>
        );
    }

    const main = (
        <View testID="experiment-page" style={styles.root}>
            <PaneHeader title={view.title} onBack={props.onOpenExperiments} backLabel={props.onOpenExperiments ? t('experiments.crumb') : undefined}
                toolbar={<View style={styles.toolbar}>{tabs}{spending}{controls}</View>} />
            <View style={styles.body}>
                {pageView === 'steps' ? props.steps : pageView === 'list' ? <ExperimentTryList view={view} openId={openId} compact={false} onOpen={open} /> : (
                    <>
                        <Headline view={view} />
                        <ExperimentPath testID="experiment-path" view={view} openId={openId} onOpen={open} />
                    </>
                )}
            </View>
            <View style={styles.dock}>
                <View style={styles.dockLine}><View style={styles.dockNow}><Now view={view} /></View>{ending}</View>
                {props.messageField}
            </View>
        </View>
    );
    return (
        <DetailsPaneHost main={main} mainMinWidthPx={MAIN_MINIMUM_PX} detailsPreferredWidthPx={DETAILS_WIDTH_PX} onCloseDetails={close}
            details={openId === null || header === null || pageView === 'steps' ? null
                : { header: { title: header.title, subtitle: header.subtitle, actions: move }, content: <ExperimentTryDetails key={openId} view={view} openId={openId} onTryDifferently={props.onTryDifferently} onDontTryAgain={props.onDontTryAgain} onKeepVersion={props.onKeepVersion} onKeepAnyway={props.onKeepAnyway} onSeeChange={props.onSeeChange} /> }} />
    );
}

/** One sentence with the numbers: where it stands, and what it took. */
function Headline(props: Readonly<{ view: ExperimentView }>) {
    const { view } = props;
    const { sentence, tally } = describeExperimentHeadline(view);
    return (
        <View accessibilityRole="header">
            <Text variant="display">{sentence}.</Text>
            <Text variant="display" style={styles.quiet}>{tally}</Text>
        </View>
    );
}

/** What happens now: the running try, the pause, or why it ended. */
function Now(props: Readonly<{ view: ExperimentView }>) {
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
                        best && best.value !== null ? t('experiments.fellBest', { name: best.name, value: view.measure.format(best.value) }) : t('experiments.endStays')].filter(Boolean).join(' ')} />
            );
        }
        const again = view.confirmed === null ? null : describeExperimentConfirmation(view.confirmed, view.confirmedByOwnCheck === true);
        if (view.compared && end !== 'stopped' && end !== 'failed') {
            return <NowLine icon={<Icon name={best && view.confirmed !== 'not_known' ? 'check-circle' : 'minus-circle'} size={ICON_SIZE.sm} color={best && view.confirmed !== 'not_known' ? theme.colors.state.success.foreground : theme.colors.text.secondary} />}
                title={best ? view.chosen ? t('experiments.chosenTally', { name: best.name }) : t('experiments.compareEnd', { name: best.name }) : t('experiments.compareEndNone')} line={best ? again ?? undefined : t('experiments.endStays')} />;
        }
        const sure = end === 'reached' && view.confirmed !== 'not_known';
        return (
            <NowLine icon={<Icon name={sure ? 'check-circle' : 'minus-circle'} size={ICON_SIZE.sm} color={sure ? theme.colors.state.success.foreground : theme.colors.text.secondary} />}
                title={describeExperimentEnd(end)} line={best && best.value !== null ? [t('experiments.endBest', { value: view.measure.format(best.value), name: best.name }), ...(again === null ? [] : [again])].join(' ') : t('experiments.endStays')} />
        );
    }
    const current = view.current ?? readConfirming(view);
    const still = view.paused ? 'pause' : current?.stage === 'queued' ? 'clock' : current?.stage === 'needs_you' ? 'warning-circle' : null;
    const mark = still ? <Icon name={still} size={ICON_SIZE.sm} color={theme.colors.text.secondary} /> : <ActivitySpinner size={ICON_SIZE.xs} color={theme.colors.text.secondary} />;
    if (!current) return <NowLine icon={mark} title={view.paused ? t('experiments.paused') : t('experiments.headlineMeasuring')} />;
    const measuring = current.stage === 'measuring' || current.stage === 'measuring_again';
    return (
        <NowLine icon={mark} title={current.name} line={view.paused ? t('experiments.paused') : describeExperimentStage(current)}>
            {measuring ? (
                <View style={styles.pips} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
                    {Array.from({ length: current.readingsTotal }, (_, index) => <View key={index} style={[styles.pip, index < current.readingsDone ? styles.pipDone : null]} />)}
                </View>
            ) : null}
        </NowLine>
    );
}

/** Between the last try and the end, the best one is measured again; versions side by side go there at once. */
function readConfirming(view: ExperimentView) {
    const best = view.tries.find((item) => item.id === view.bestId);
    if (!best || (view.confirmed === null && !view.compared)) return null;
    const count = (label: 'with' | 'again') => best.readings.find((entry) => entry.label === label)?.values.length ?? 0;
    return { name: best.name, order: best.order, stage: view.chosen ? 'measuring' as const : 'measuring_again' as const, readingsDone: count('again'), readingsTotal: Math.max(count('with'), count('again'), 1) };
}

function NowLine(props: Readonly<{ icon: React.ReactNode; title: string; line?: string; children?: React.ReactNode }>) {
    return (
        <View style={styles.now}>
            <View style={styles.nowMark}>{props.icon}</View>
            <View style={styles.nowWords}>
                <Text variant="label" emphasis="semiBold" numberOfLines={2}>{props.title}</Text>
                {props.line ? <Text variant="body" accessibilityLiveRegion="polite" style={styles.quiet}>{props.line}</Text> : null}
                {props.children}
            </View>
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    root: { flex: 1, minHeight: 0, backgroundColor: theme.colors.surface.base },
    fill: { flex: 1, minHeight: 0 },
    inline: { flexDirection: 'row', alignItems: 'center' },
    toolbar: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s16 },
    controls: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    body: { flex: 1, minHeight: 0, paddingHorizontal: theme.space.s32, paddingTop: theme.space.s12, gap: theme.space.s8 },
    quiet: { color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
    dockLine: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s24 },
    dock: { gap: theme.space.s12, minHeight: 76, justifyContent: 'center', paddingVertical: theme.space.s12, paddingHorizontal: theme.space.s32, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.default },
    dockNow: { flex: 1, minWidth: 0 },
    phoneEnding: { flexDirection: 'row', justifyContent: 'flex-end', marginTop: theme.space.s12 },
    now: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s12 },
    nowMark: { width: ICON_SIZE.sm, minHeight: 20, alignItems: 'center', justifyContent: 'center' },
    nowWords: { flex: 1, minWidth: 0 },
    pips: { flexDirection: 'row', gap: theme.space.s4, marginTop: theme.space.s8, maxWidth: 160 },
    pip: { flex: 1, height: 4, borderRadius: 2, backgroundColor: theme.colors.border.default },
    pipDone: { backgroundColor: theme.colors.text.primary },
    phoneBar: { paddingHorizontal: theme.space.s16, paddingVertical: theme.space.s8 },
    phoneBody: { paddingHorizontal: theme.space.s16, paddingTop: theme.space.s12, paddingBottom: theme.space.s32, gap: theme.space.s16 },
    phoneTools: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: theme.space.s8, flexWrap: 'wrap' },
    phoneField: { paddingHorizontal: theme.space.s8, paddingBottom: theme.space.s8 },
    nowCard: { padding: theme.space.s12, borderRadius: 12, borderWidth: 1, borderColor: theme.colors.border.default },
}));
