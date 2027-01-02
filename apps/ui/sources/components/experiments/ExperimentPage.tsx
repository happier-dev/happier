import * as React from 'react';
import { type LayoutChangeEvent, ScrollView, View } from 'react-native';
import { HappierBreadcrumb } from '@happier-dev/plugin-ui/presentation';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { DetailsPaneHost } from '@/components/appShell/panes/details/DetailsPaneHost';
import { useDetailsPaneAvailable } from '@/components/appShell/panes/details/detailsPaneAvailability';
import { PaneHeader } from '@/components/appShell/panes/PaneHeader';
import { Stack } from '@/components/appShell/workspace/destinationRoute';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { StoryDeckKeyboardShortcuts } from '@/components/ui/storyDeck/StoryDeckKeyboardShortcuts';
import { t } from '@/text';
import { Text } from '@/components/ui/text/Text';

import { capitalizeExperimentWords, describeExperimentHeadline, describeExperimentIdeas } from './experimentCopy';
import { ExperimentIdeaBoard } from './ExperimentIdeaBoard';
import { ExperimentLadder } from './ExperimentLadder';
import { ExperimentNow, type ExperimentOpenChat } from './ExperimentNow';
import { ExperimentPath } from './ExperimentPath';
import { describeExperimentTryQuestion, describeExperimentVisitorQuestion } from './experimentQuestionTitles';
import { ExperimentReviewButton, type ExperimentReviewAction } from './ExperimentReviewButton';
import { ExperimentTargetButton, type ExperimentTargetChange } from './ExperimentTargetButton';
import { ExperimentTold } from './ExperimentTold';
import { ExperimentTryDetails, describeExperimentTryHeader, type ExperimentNotAgain } from './ExperimentTryDetails';
import { ExperimentTryList } from './ExperimentTryList';
import type { ExperimentAnswering } from './useExperimentAnswer';
import type { ExperimentReviewByTry, ExperimentReviewHref } from './useExperimentReviews';
import type { ExperimentGoBack } from './experimentVisitorView';
import type { ExperimentVisitorAnswering } from './ExperimentVisitorQuestion';
import type { ExperimentTryEvidenceContext } from './useExperimentTryDetail';
import { isExperimentStartUnmeasured, isExperimentVersionKept, listExperimentOpenIds, readExperimentBestValue, readExperimentIdeaBoard, resolveExperimentOpenId, type ExperimentEnd, type ExperimentView } from './experimentView';

/** A phone's page has its own bar: the route's bar above it would be a second Back. */
const OWN_BAR = Object.freeze({ headerShown: false });

export type ExperimentPageView = 'path' | 'list' | 'steps';
/** It ended before it was good enough, and could go on. */
const MORE_ENDS: ReadonlySet<ExperimentEnd> = new Set(['tries', 'money', 'time', 'stuck', 'nothing_better', 'fell_short', 'stopped', 'failed']);
const MAIN_MINIMUM_PX = 620;
const DETAILS_WIDTH_PX = 400;
/** Beside the title there is room for the whole toolbar, and in the dock for the message beside what happens now. */
const ROOMY_PX = 820;
/** From here the buttons beside the title say what they do; narrower, their words would take the title's place. */
const WORDED_PX = 700;

/**
 * One experiment: where it is, what brought it there, what was tried and what happens now. It is a view of an
 * ordinary Workflow Run; `steps` is that Run's own page.
 */
export function ExperimentPage(props: Readonly<{
    view: ExperimentView;
    openingConcurrency?: number;
    tryEvidence?: ExperimentTryEvidenceContext | undefined;
    /** The Run's own steps page. On a phone it scrolls under what stands above every view of this page, with the question asked there. */
    steps: (lead?: React.ReactNode, asks?: Readonly<{ title?: string }>) => React.ReactNode;
    /** The field to say something to the Session the experiment came from. */
    messageField?: React.ReactNode;
    onOpenExperiments?: () => void;
    /** The Session it came from. */
    onOpenSession?: () => void;
    /** The chat in which a version is being made. */
    openChat?: ExperimentOpenChat | undefined;
    onPause?: () => void;
    onResume?: () => void;
    /** It goes on from its steps: Resume opens them. */
    resumeInSteps?: boolean;
    onStop?: () => void;
    onTryAgain?: () => void;
    /** After visitors decided: whether the old version can come back. */
    goBack?: ExperimentGoBack;
    /** Offered at the end: measure the best one again and keep it, or let somebody read it. */
    onKeep?: () => void;
    onReview?: () => void;
    /** Under what was kept, where no conversation offers it: a check that tells when it gets worse again. */
    tellMe?: React.ReactNode;
    reviewByTry?: ExperimentReviewByTry;
    onOpenReviewHref?: (href: ExperimentReviewHref, tryId: string) => void;
    /** Offered where a limit came before it was good enough: another round with the same agreement. */
    more?: Readonly<{ tries: number; time: string; onStart: () => void }>;
    /** Said once above it: this round runs on another computer. */
    note?: React.ReactNode;
    /** The answer to the question between two tries. */
    question?: ExperimentAnswering;
    /** The answer to the question after a round with visitors. */
    visitorQuestion?: ExperimentVisitorAnswering;
    /** What the Run waits for the person to approve: it stands where the page says what happens now. */
    approval?: React.ReactNode;
    /** The question after a try or a round is open beside the steps, with its answers. */
    questionInSteps?: boolean;
    /** Today has no number: measure it once more, or have an agent repair the measurement. */
    onMeasureToday?: () => void;
    onRepair?: () => void;
    onRunAgain?: () => void;
    onKeepVersion?: (id: string) => void;
    /** For a version that broke something or didn't hold: kept only when the person says so. */
    onKeepAnyway?: (id: string) => void;
    onSeeChange?: (id: string) => void;
    onTryDifferently?: (id: string) => void;
    onDontTryAgain?: (id: string) => void;
    notAgain?: ExperimentNotAgain | undefined;
    /** What counts as good enough, and how long it goes on, can still be changed for the next try. */
    target?: ExperimentTargetChange | undefined;
    /** Said for a moment over the field: what was just taken, and from when it counts. */
    told?: string | null;
    onToldClose?: () => void;
    onBack: () => void;
    initialView?: ExperimentPageView;
    initialOpenId?: string;
}>) {
    const { view } = props;
    const { theme } = useUnistyles();
    const [roomy, setRoomy] = React.useState(false);
    const [worded, setWorded] = React.useState(true);
    const onMainLayout = React.useCallback((event: LayoutChangeEvent) => {
        const { width } = event.nativeEvent.layout;
        setRoomy(width >= ROOMY_PX);
        setWorded(width >= WORDED_PX);
    }, []);
    const beside = useDetailsPaneAvailable();
    const [pageView, setPageView] = React.useState<ExperimentPageView>(props.initialView ?? 'path');
    const [chosenId, setChosenId] = React.useState<string | null>(props.initialOpenId ?? null);
    const [closed, setClosed] = React.useState(false);
    const open = React.useCallback((id: string) => { setChosenId(id); setClosed(false); }, []);
    const ids = listExperimentOpenIds(view);
    const ideas = readExperimentIdeaBoard(view);
    const chosen = chosenId !== null && ids.includes(chosenId) ? chosenId : null;
    const openId = chosen ?? (beside && !closed && !ideas && (view.before.value !== null || view.visitors?.rounds.some((round) => round.shown.length > 0)) ? resolveExperimentOpenId(view) : null);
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

    // While ideas are looked for they are all there is to see.
    const tabs = ideas && view.end === null && pageView === 'path' ? null : (
        <SegmentedTabBar compact={beside && !roomy} segmentSizing="content" accessibilityLabel={t('experiments.viewLabel')} activeTabId={pageView} onSelectTab={setPageView}
            tabs={[{ id: 'path', label: t('experiments.viewPath') }, { id: 'list', label: t('experiments.viewList') }, { id: 'steps', label: t('experiments.viewSteps') }]} />
    );
    const control = (id: 'resume' | 'pause' | 'stop', icon: 'play' | 'pause' | 'stop', onPress: () => void) => beside && !worded
        ? <IconButton key={id} testID={`experiment-${id}`} iconName={icon} accessibilityLabel={t(`experiments.${id}`)} onPress={onPress} />
        : <RoundButton key={id} testID={`experiment-${id}`} size="small" display="secondary" title={t(`experiments.${id}`)} onPress={onPress}
            leading={<Icon name={icon} size={ICON_SIZE.xs} color={theme.colors.text.primary} />} />;
    const resume = props.onResume ?? (props.resumeInSteps && pageView !== 'steps' ? () => setPageView('steps') : undefined);
    const controls = (
        <View style={styles.controls}>
            {view.resuming ? null : view.paused && resume ? control('resume', 'play', resume) : !view.paused && props.onPause ? control('pause', 'pause', props.onPause) : null}
            {props.onStop ? control('stop', 'stop', props.onStop) : null}
        </View>
    );
    const session = props.onOpenSession ? <IconButton testID="experiment-session" iconName="chat-circle-dots" variant="plain" accessibilityLabel={t('experiments.openSession')} onPress={props.onOpenSession} /> : null;
    const goal = view.measure.target === null ? '' : capitalizeExperimentWords(view.measure.formatTarget(view.measure.target));
    const spending = props.target ? <ExperimentTargetButton measure={view.measure} title={view.spending ?? (goal || t('experiments.atMostTries', { tries: String(view.maxTries) }))} target={props.target} />
        : view.spending ? <Text variant="body" emphasis="medium" style={styles.quiet} numberOfLines={1}>{view.spending}</Text> : null;

    const best = readExperimentBestValue(view);
    const keptAnyway = view.tries.some((item) => item.id === view.bestId && item.outcome === 'not_confirmed');
    const more = props.more && view.end !== null && (MORE_ENDS.has(view.end) || isExperimentStartUnmeasured(view)) && !view.compared && view.confirmed !== 'did_not_hold' && view.before.problem === undefined ? props.more : null;
    /** What was best didn’t hold: it goes on from what is left. */
    const goOn = props.more && view.end !== null && view.confirmed === 'did_not_hold' && !view.compared && view.before.problem === undefined ? props.more : null;
    // The ways on share the width of a phone.
    const grow = !beside && (more || goOn) ? styles.grow : undefined;
    /** A Review that is there stands in place of asking for one. */
    const readReview = (id: string | null): ExperimentReviewAction | undefined => {
        const review = id === null ? undefined : props.reviewByTry?.get(id)?.review;
        return review?.kind === 'available' && props.onOpenReviewHref ? { state: review.state, onPress: () => props.onOpenReviewHref!(review.href, id!) } : undefined;
    };
    // The version that held is sent to a Review from the page itself; versions side by side also from their own page.
    const bestReview = view.confirmed !== 'held' ? undefined : readReview(view.bestId) ?? (props.onReview ? { state: null, onPress: props.onReview } : undefined);
    const comparison = openId === null || !view.compared ? undefined : props.reviewByTry?.get(openId)?.comparisonHref;
    const openReview = readReview(openId) ?? (comparison && props.onOpenReviewHref && !(bestReview && openId === view.bestId)
        ? { state: null, onPress: () => props.onOpenReviewHref!(comparison, openId!) } : undefined);
    const goOnFrom = goOn && best !== null ? <RoundButton testID="experiment-go-on" size="normal" style={grow} title={t('experiments.goOnFrom', { value: view.measure.format(best) })} onPress={goOn.onStart} /> : null;
    const keepRemaining = view.confirmed === 'did_not_hold' && view.bestId !== null && best !== null && !keptAnyway && props.onKeepVersion
        ? <RoundButton testID="experiment-keep-remaining" size="normal" style={grow} {...(goOn ? { display: 'secondary' as const } : {})} title={t('experiments.keepValue', { value: view.measure.format(best) })} onPress={() => props.onKeepVersion!(view.bestId!)} /> : null;
    const ended = view.end === null ? null : view.before.problem !== undefined
        ? <View style={styles.controls}>
            {props.onMeasureToday ? <RoundButton testID="experiment-measure-today" size="normal" display="secondary" title={t('experiments.measureAgain')} onPress={props.onMeasureToday} /> : null}
            {props.onRepair ? <RoundButton testID="experiment-repair" size="normal" title={t('experiments.repair')} onPress={props.onRepair} /> : null}
        </View>
        : view.confirmed === 'did_not_hold' ? goOnFrom || keepRemaining ? <>{goOnFrom}{keepRemaining}</> : null
        : view.bestId === null ? null
        : view.confirmed === 'held' ? bestReview ? <ExperimentReviewButton action={bestReview} size="normal" style={grow} /> : null
        : props.onKeep && !view.chosen ? <RoundButton testID="experiment-keep" size="normal" style={grow} title={t('experiments.keep')} onPress={props.onKeep} /> : null;

    const runAgain = view.visitors && view.end === 'failed' ? props.onRunAgain : undefined;
    const ending = ended === null && more === null && !runAgain ? null : (
        <View style={grow ? [styles.controls, styles.share] : styles.controls}>
            {ended}
            {runAgain ? <RoundButton testID="experiment-run-again" size="normal" style={grow} display="secondary" title={t('experimentVisitors.runAgain')} onPress={runAgain} /> : null}
            {more ? <RoundButton testID="experiment-more" size="normal" style={grow} display="secondary" title={t('experiments.rounds.more', { count: more.tries })} onPress={more.onStart} /> : null}
        </View>
    );
    const tellMe = props.tellMe && isExperimentVersionKept(view) ? <View style={beside ? styles.tellMe : null}>{props.tellMe}</View> : null;
    const limit = more ? (
        <View style={beside ? styles.limit : [styles.limit, styles.limitNear]}>
            <Icon name="clock" size={ICON_SIZE.xs} color={theme.colors.text.secondary} />
            <Text variant="body" style={[styles.quiet, styles.limitWords]}>{t('experiments.rounds.moreLimit', { time: more.time })}</Text>
        </View>
    ) : null;
    const asking = view.asksAfterId !== undefined && view.end === null && view.hold === undefined;
    // A question, and the days of a round, need the whole width of the dock.
    const wideNow = asking || props.approval !== undefined || view.visitors !== undefined;

    // Its step asks beside the steps already: once is enough.
    const askedBeside = beside && pageView === 'steps' && props.questionInSteps === true && !props.approval
        && (asking || (view.end === null && view.visitors?.now?.kind === 'question' && view.hold === undefined));

    const told = props.told ? <ExperimentTold text={props.told} onClose={() => props.onToldClose?.()} /> : null;

    if (!beside) {
        if (openId !== null && header) {
            // What a person says is written in the one field of the page this try was opened from.
            const say = (begin: ((id: string) => void) | undefined) => begin && ((id: string) => { close(); begin(id); });
            return (
                <View testID="experiment-page" style={styles.root}>
                    <Stack.Screen options={OWN_BAR} />
                    <PaneHeader title={header.title} subtitle={header.subtitle} navigation={{ onBack: close, includeTopInset: true }} actions={move} />
                    <ExperimentTryDetails view={view} openId={openId} tryEvidence={props.tryEvidence} onTryDifferently={say(props.onTryDifferently)} onDontTryAgain={say(props.onDontTryAgain)} notAgain={props.notAgain} onKeepVersion={props.onKeepVersion} onKeepAnyway={props.onKeepAnyway} onSeeChange={props.onSeeChange} review={openReview} openChat={props.openChat} />
                </View>
            );
        }
        const lead = <>
            <Headline view={view} openingConcurrency={props.openingConcurrency} phone />
            {props.note}
            {asking && !props.approval ? <ExperimentNow view={view} question={props.question} /> : <View style={styles.nowCard}><ExperimentNow view={view} approval={props.approval} visitorQuestion={props.visitorQuestion} goBack={props.goBack} onTryAgain={props.onTryAgain} openChat={props.openChat} />{ending ? <View style={styles.phoneEnding}>{ending}</View> : null}{limit}</View>}
            {tellMe}
            <View style={[styles.phoneTools, tabs ? null : styles.toolsAtEnd]}>{tabs}{controls}</View>
        </>;
        const askedAfter = asking ? view.tries.find((item) => item.id === view.asksAfterId) : undefined;
        const visitorsNow = view.end === null && view.hold === undefined ? view.visitors?.now : undefined;
        const asks = props.approval ? {} : askedAfter ? { title: describeExperimentTryQuestion(view, askedAfter) }
            : visitorsNow?.kind === 'question' ? { title: describeExperimentVisitorQuestion(visitorsNow) } : undefined;
        return (
            <View testID="experiment-page" style={styles.root}>
                <Stack.Screen options={OWN_BAR} />
                <PaneHeader title={view.title} subtitle={t('experiments.kind')} navigation={{ onBack: props.onBack, includeTopInset: true }} actions={<View style={styles.controls}>{spending}{session}</View>} />
                {pageView === 'steps' ? <View style={styles.fill}>{props.steps(<View style={styles.phoneLead}>{lead}</View>, asks)}</View> : (
                    <ScrollView contentContainerStyle={styles.phoneBody}>
                        {lead}
                        {pageView === 'path' ? ideas ? <ExperimentIdeaBoard ideas={ideas.found} columns={1} /> : <ExperimentLadder view={view} onOpen={open} pictureLifetime={props.tryEvidence?.accountLifetime} />
                            : <ExperimentTryList view={view} openId={null} compact onOpen={open} />}
                    </ScrollView>
                )}
                {told ? <View style={styles.phoneTold}>{told}</View> : null}
                {props.messageField ? <View style={styles.phoneField}>{props.messageField}</View> : null}
            </View>
        );
    }

    const crumb = props.onOpenExperiments ? (
        <View style={styles.crumb}>
            <HappierBreadcrumb items={[{ key: 'experiments', testID: 'experiment-crumb', label: t('experiments.crumb'), onPress: props.onOpenExperiments }]} linkStyle={styles.crumbLink}
                colors={{ focus: theme.colors.border.focus, hover: theme.colors.surface.selected }}
                renderLabel={(item) => <Text variant="body" numberOfLines={1} style={styles.crumbWords}>{item.label}</Text>} />
            <Icon name="caret-right" size={ICON_SIZE.xxs} color={theme.colors.text.tertiary} />
        </View>
    ) : undefined;
    const main = (
        <View testID="experiment-page" style={styles.root} onLayout={onMainLayout}>
            <PaneHeader toolbarKeepsWidth title={view.title} leading={crumb}
                toolbar={<View style={[styles.toolbar, roomy ? null : styles.toolbarTight]}>{tabs}{spending}{controls}{session}</View>} />
            {props.note ? <View style={styles.note}>{props.note}</View> : null}
            <View style={styles.body}>
                {pageView === 'steps' ? props.steps() : pageView === 'list' ? <ExperimentTryList view={view} openId={openId} compact={false} onOpen={open} /> : ideas ? (
                    <ScrollView style={styles.ideasScroll} contentContainerStyle={styles.ideas}><Headline view={view} openingConcurrency={props.openingConcurrency} /><ExperimentIdeaBoard ideas={ideas.found} columns={roomy ? 4 : 2} /></ScrollView>
                ) : (
                    <ExperimentPath testID="experiment-path" view={view} openId={openId} onOpen={open} pictureLifetime={props.tryEvidence?.accountLifetime} header={<Headline view={view} />} />
                )}
            </View>
            <View style={styles.dockRoot}>
            {told ? <View style={styles.told}>{told}</View> : null}
            <View style={[styles.dock, askedBeside && !props.onOpenSession ? styles.dockEmpty : null]}>
                {askedBeside ? null : <View style={[styles.dockLine, view.visitors && view.end === 'failed' ? styles.dockLineTall : null]}>
                    <View style={styles.dockNow}><ExperimentNow view={view} approval={props.approval} beside={roomy} dock question={props.question} visitorQuestion={props.visitorQuestion} goBack={props.goBack} onTryAgain={props.onTryAgain} openChat={props.openChat} /></View>{ending}
                    {view.end === null && !wideNow && props.messageField ? <View style={styles.dockField}>{props.messageField}</View> : null}
                </View>}
                {limit}
                {tellMe}
                {view.end === null && !wideNow ? null : props.messageField}
            </View>
            </View>
        </View>
    );
    return (
        <DetailsPaneHost main={main} mainMinWidthPx={MAIN_MINIMUM_PX} detailsPreferredWidthPx={DETAILS_WIDTH_PX} onCloseDetails={close}
            details={openId === null || header === null || pageView === 'steps' ? null
                : { header: { title: header.title, subtitle: header.subtitle, actions: move }, content: <ExperimentTryDetails key={openId} view={view} openId={openId} tryEvidence={props.tryEvidence} onTryDifferently={props.onTryDifferently} onDontTryAgain={props.onDontTryAgain} notAgain={props.notAgain} onKeepVersion={props.onKeepVersion} onKeepAnyway={props.onKeepAnyway} onSeeChange={props.onSeeChange} review={openReview} openChat={props.openChat} /> }} />
    );
}

/** One sentence with the numbers: where it stands, and what it took. */
function Headline(props: Readonly<{ view: ExperimentView; phone?: boolean; openingConcurrency?: number }>) {
    const { view } = props;
    const ideas = readExperimentIdeaBoard(view);
    const { sentence, tally } = ideas ? describeExperimentIdeas(view, ideas, props.openingConcurrency) : describeExperimentHeadline(view);
    return (
        <View accessibilityRole="header">
            {sentence === null ? null : <Text variant={props.phone ? 'title' : 'display'}>{sentence}</Text>}
            {tally === null ? null : <Text variant={props.phone ? 'title' : 'display'} style={sentence === null ? undefined : styles.quiet}>{tally}</Text>}
        </View>
    );
}

const TOLD_ABOVE_DOCK_PX = 88;

const styles = StyleSheet.create((theme) => ({
    root: { flex: 1, minHeight: 0, backgroundColor: theme.colors.surface.base },
    fill: { flex: 1, minHeight: 0 },
    inline: { flexDirection: 'row', alignItems: 'center' },
    toolbar: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s16 },
    toolbarTight: { gap: theme.space.s8 },
    crumb: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6 },
    crumbLink: { minHeight: 28, justifyContent: 'center', paddingHorizontal: theme.space.s6, marginLeft: -theme.space.s6, borderRadius: 7 },
    crumbWords: { color: theme.colors.text.secondary },
    controls: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    note: { paddingHorizontal: theme.space.s32, paddingBottom: theme.space.s8 },
    body: { flex: 1, minHeight: 0, paddingHorizontal: theme.space.s32, paddingTop: theme.space.s12, gap: theme.space.s8 },
    /** Room for the ring around a card at the edge. */
    ideasScroll: { marginHorizontal: -2 },
    ideas: { paddingHorizontal: 2, gap: 29, paddingBottom: theme.space.s32 },
    quiet: { color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
    dockLine: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s24 },
    /** What is online stands under the words of a failed round; its button stays beside those words. */
    dockLineTall: { alignItems: 'flex-start' },
    dock: { gap: theme.space.s12, minHeight: 76, justifyContent: 'center', paddingVertical: theme.space.s12, paddingHorizontal: theme.space.s32, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.default },
    /** Without a Session to write to, nothing stands here while the question is asked beside the steps. */
    dockEmpty: { minHeight: 0, paddingVertical: 0, borderTopWidth: 0 },
    dockRoot: { position: 'relative' },
    /** Over the foot of the path, clear of the names of the tries: nothing moves when it comes or goes. */
    told: { position: 'absolute', right: theme.space.s24, bottom: '100%', maxWidth: '100%', marginBottom: TOLD_ABOVE_DOCK_PX, paddingLeft: theme.space.s24, zIndex: 5 },
    dockNow: { flex: 1, minWidth: 0 },
    dockField: { flexGrow: 0, flexShrink: 1, flexBasis: 342 },
    limit: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, marginLeft: ICON_SIZE.sm + theme.space.s12 },
    limitNear: { marginLeft: 0, marginTop: theme.space.s12 },
    share: { flexGrow: 1, flexShrink: 1, flexWrap: 'wrap' },
    grow: { flexGrow: 1 },
    limitWords: { flexShrink: 1 },
    phoneEnding: { flexDirection: 'row', justifyContent: 'flex-end', marginTop: theme.space.s12 },
    phoneLead: { paddingHorizontal: theme.space.s16, paddingTop: theme.space.s12, gap: theme.space.s16 },
    phoneBody: { paddingHorizontal: theme.space.s16, paddingTop: theme.space.s12, paddingBottom: theme.space.s32, gap: theme.space.s16 },
    phoneTools: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: theme.space.s8, flexWrap: 'wrap' },
    toolsAtEnd: { justifyContent: 'flex-end' },
    phoneTold: { alignItems: 'center', paddingHorizontal: theme.space.s8, paddingBottom: theme.space.s8 },
    phoneField: { paddingHorizontal: theme.space.s8, paddingBottom: theme.space.s8 },
    tellMe: { paddingTop: theme.space.s8 },
    nowCard: { padding: theme.space.s12, borderRadius: 12, borderWidth: 1, borderColor: theme.colors.border.default },
}));
