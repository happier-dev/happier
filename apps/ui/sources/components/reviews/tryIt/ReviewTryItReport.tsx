import * as React from 'react';
import { ScrollView, View, type LayoutChangeEvent } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import type { ReviewTryItFeatureV1, ReviewTryItRecordingV1, ReviewTryItReportV1, ReviewTryItStepRefV1, ReviewTryItStepResultV1, ReviewTryItTargetV1 } from '@happier-dev/protocol/reviews/reviewTryItV1';

import { AgentIcon } from '@/agents/registry/AgentIcon';
import { describeRecordingEnd } from '@/components/browser/recording/describeRecordingEnd';
import { useRelativeTime } from '@/components/sessions/agents/presentation/agentActivityClock';
import { ReviewFindingDecisionControl, type ReviewFindingDecision } from '@/components/sessions/reviews/findings/ReviewFindingRow';
import { SurfaceCard } from '@/components/ui/cards/SurfaceCard';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { BareSectionContent } from '@/components/ui/lists/BareSectionContent';
import { FactStrip, type FactStripFact } from '@/components/ui/lists/FactStrip';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { PagePinned, PagePinnedBarSlotContext } from '@/components/ui/layout/PagePinnedBarSlot';
import { ItemRowActions } from '@/components/ui/lists/ItemRowActions';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { resolveItemGroupContentHorizontalInsetPx } from '@/components/ui/lists/itemGroupSpacing';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { LabelledWords } from '@/components/ui/text/LabelledWords';
import { Text } from '@/components/ui/text/Text';
import { describeMissingWorkflowTestFilm } from '@/components/workflows/run/workflowTestFilm';
import { formatPlaybackTime } from '@/components/workspaces/files/file/filePageMediaFacts';
import { Typography } from '@/constants/Typography';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { useKeyboardShortcutHandlers } from '@/keyboard/KeyboardShortcutProvider';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useMachineDisplayNamesById } from '@/sync/store/hooks';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';
import { joinList } from '@/utils/text/joinList';

import type { HowToTryOffer } from '../howToTry/useHowToTryOffer';
import { ReviewSavedTests, type ReviewSavedTestsSource, type SavedTestsByExpectation } from '../keepTest/ReviewSavedTests';
import type { SavedReviewTest } from '../keepTest/useReviewSavedTests';
import { describeTryItTarget, nudgeTryIt, ReviewTryItPlayer, ReviewTryItTurnedPlayer, tryItTargetLabel, useTryItRecordingMedia, type TryItTrackPart } from './ReviewTryItPlayer';
import { useReviewTryItAgain, type TryItAgain } from './ReviewTryItAgain';
import { FillTryItBigView, useTryItBigView } from './ReviewTryItBigView';
import { ReviewTryItFeatures, type TryItFeatureCard, type TryItFeaturePages } from './ReviewTryItFeatures';
import { AppMapReadWarning, type AppMapReadIssue } from './appMap/AppMapReadWarning';
import { ReviewTryItGrid } from './ReviewTryItGrid';
import { readAttempt, ReviewTryItOutline, tryItExpectationTitle, useTryItOutlinePictures } from './ReviewTryItOutline';
import {
  countTryIt, findTryItFinding, firstTryItSelection, groupTryItExpectations, isTryItOnlyTold, listTryItTargets, projectTryItExpectations, readTryItAddress, readTryItBefore, readTryItDuration, readTryItIdle,
  readTryItFeatureCame, readTryItMoment, readTryItPage, readTryItRecordingEnd, readTryItSelection, sameTryItStep,
  selectTryItExpectation, selectTryItFeature, TRY_IT_VERDICT_ORDER, tryItAddress, tryItDisagrees, tryItKeyStep, untriedTryItFeatures,
  type TryItBefore, type TryItEarlierRound, type TryItExpectation, type TryItFinding, type TryItResult, type TryItSelection, type TryItTester,
  type TryItIdle,
} from './tryItReport';
import { TryItVerdictGlyph, tryItVerdictInk } from './tryItVerdict';
import { createTryItPlayback } from './tryItPlayback';
import { TryItCompareButton, TryItCompareCard, TryItCompareForm } from './ReviewTryItCompare';
import { TryItCopyLink } from './TryItCopyLink';
import { useTryItBeforeAfter, useTryItComparison, type TryItCompare } from './useReviewTryItComparison';

/** Under this the outline stands below the recording (lab `q-nar`). */
const SIDE_BY_SIDE_MIN_WIDTH = 720;
const OUTLINE_WIDTH = 352;
/** Lab `q-x`: at window size the picture and the outline share the room. */
const BIG_PICTURE_SHARE = 864;
const BIG_OUTLINE_SHARE = 528;
/** The step panel keeps its height from step to step, so nothing under it moves (lab `q-step`). */
const PANEL_HEIGHT = 74;
const PANEL_HEIGHT_WITH_TOLD_LINE = 88;
const PANEL_HEIGHT_WITH_FAILURE = 159;
const PINNED_MORE_SIZE = 40;
const PHONE_SHEET = Object.freeze({});
/** The sheet is already titled with the step. */
const STEP_ACTIONS = Object.freeze({ id: 'step', title: '' });
/** What "Save as test…" adds under a step with nothing to decide. */
const PANEL_KEEP_HEIGHT = 40;

/** Turns what one tester did for an expectation, in the attempt on screen, into a saved test. */
type KeepTest = (expectationKey: string, reviewerId: string, attempt: number) => void;

export type ReviewTryItReportProps = Readonly<{
  /** What was reviewed; it heads the big view. */
  title: string;
  testers: readonly TryItTester[];
  /** Chosen features of the round, including those with no step to open. */
  features?: readonly ReviewTryItFeatureV1[];
  /** What the app's map shows of those features, for the ones the tester has no picture of. */
  featurePages?: TryItFeaturePages;
  /** The app's map, or a part of it, couldn't be read. */
  featureRead?: Readonly<{ issue?: AppMapReadIssue; retry(): void; retrying: boolean }>;
  findings: readonly TryItFinding[];
  /** The step a finding or a link names; it opens there. */
  focus: ReviewTryItStepRefV1 | null;
  isActive: boolean;
  lifetime: ServerAccountScopeLifetime | null;
  /** What the app was built from ("This session's changes", its commit). */
  code: Readonly<{ label: string; commit: string | null }> | null;
  onDecide: (findingId: string, decision: ReviewFindingDecision) => void;
  onOpenFinding: (findingId: string) => void;
  onClose: () => void;
  onKeepTest?: KeepTest;
  /** Where this round's saved tests are looked up. An expectation that has one opens it instead of saving another. */
  savedTests?: ReviewSavedTestsSource;
  onOpenTest?: (route: SavedReviewTest['openRoute']) => void;
  /** The Review's rounds up to this one; absent, only this one is known. */
  rounds?: Readonly<{ current: number; earlier: readonly TryItEarlierRound[] }>;
  /** Null for a reader, and while another round can't start. */
  again?: TryItAgain | null;
  /** The same steps on the app before the change. Null while there is nobody signed in to read it. */
  compare?: TryItCompare | null;
  /** A link asks for the comparison: it opens on it, where the round has one. */
  opensCompare?: boolean;
  /** The Review's address at a step of this round, with its comparison when that is on screen. */
  linkTo?: (selection: TryItSelection, compare: boolean) => string;
  /** Keeps everything the round tried, once nothing of it needs a decision. */
  onKeepAll?: () => void;
  /** Keeps how the app was tried as a skill of its repository, where the round has such an offer. */
  howToTry?: HowToTryOffer | null;
}>;

/**
 * What the round's testers did in the running app (lab `report`): one sentence, the recording standing where it broke,
 * what was tried beside it, and under it what happened at this moment. The step the person stands at is the only state;
 * the recording, the tester, the target and the words all follow from it.
 */
export const ReviewTryItReport = React.memo(function ReviewTryItReport(props: ReviewTryItReportProps) {
  const { findings, focus, testers: reported } = props;
  // A tester without a step has nothing to stand at; it only says what it couldn't cover.
  const testers = React.useMemo(() => reported.filter(tester => tester.report.steps.length > 0), [reported]);
  const expectations = React.useMemo(() => projectTryItExpectations(reported), [reported]);
  const [selection, setSelection] = React.useState<TryItSelection | null>(() => focus && asSelection(focus));
  const first = React.useMemo(() => readTryItSelection(testers, expectations, firstTryItSelection(expectations)), [expectations, testers]);
  const current = React.useMemo(() => readTryItSelection(testers, expectations, selection) ?? first, [expectations, first, selection, testers]);
  const again = useReviewTryItAgain(props.again ?? null, reported, expectations);
  const { features = NO_FEATURES } = props;
  const reachedNone = features.length > 0 && expectations.every(item => features.some(feature => !feature.reached && feature.scenarioId === item.scenarioId));
  const warning = <AppMapReadWarning testID="review-try-it:map-unread" issue={props.featureRead?.issue} onRetry={props.featureRead?.retry} retrying={props.featureRead?.retrying} othersHidden />;
  if (reachedNone && reported[0]) return <>{warning}<ReachedNoFeature {...props} features={features} tester={reported[0]} tryAgain={again} /></>;
  if (!current) return <>{warning}{again.openFailed ? <View ref={again.anchor} collapsable={false}>{again.button}</View> : null}
    {again.panel}<TryItNotCovered testers={reported} /></>;
  return <>{warning}<OpenedTryItReport {...props} tryAgain={again} testers={testers} reported={reported} expectations={expectations} current={current} findings={findings} onSelect={setSelection} /></>;
});

const NO_FEATURES: readonly ReviewTryItFeatureV1[] = [];

/** Who should have tried a feature. */
function testersOfFeature(testers: readonly TryItTester[], scenarioId: string): string {
  return joinList(testers.flatMap(tester => tester.report.scenarios.some(scenario => scenario.scenarioId === scenarioId) ? [tester.name] : []));
}

/** Lab `none`: every feature is still named, and there is nothing to play or to open. */
function ReachedNoFeature(props: ReviewTryItReportProps & Readonly<{ features: readonly ReviewTryItFeatureV1[]; tester: TryItTester; tryAgain: ReturnType<typeof useReviewTryItAgain> }>) {
  const { featurePages, features, tester, testers, tryAgain } = props;
  const cards = React.useMemo(() => features.map((feature): TryItFeatureCard => ({ id: feature.scenarioId, title: feature.title, reason: feature.reason,
    came: 'not_reached', face: featurePages?.get(feature.scenarioId) })), [featurePages, features]);
  return <View style={styles.report} testID="review-try-it">
    <View style={[styles.lead, styles.leadRow]}>
      <Text variant="heading" accessibilityRole="header" testID="review-try-it:lead" style={[styles.primary, styles.fill]}>{t('reviewWalkthrough.detail.tryIt.leadNotRun', { count: features.length, total: features.length })}</Text>
      <View ref={tryAgain.anchor} collapsable={false}>{tryAgain.button}</View>
    </View>
    {tryAgain.panel}
    <View style={styles.lead}><ReviewTryItFeatures features={cards} size="big" /></View>
    <TryItFacts tester={tester} testers={testers} target={tester.report.targets[0]} targets={tester.report.targets} host={null} code={props.code} finishedAt={tester.finishedAt}
      serverId={props.lifetime?.scope.serverId} narrow={useDeviceType() === 'phone'} />
    <TryItNotCovered testers={testers} />
  </View>;
}

function ownRecordings(report: ReviewTryItReportV1, step: ReviewTryItStepResultV1): readonly ReviewTryItRecordingV1[] {
  if (step.carriedFrom) return [];
  // An earlier round's recording never stands in for this one's.
  const kept = new Set(report.steps.flatMap(item => item.carriedFrom ? item.moments.map(moment => moment.recordingId) : []));
  return report.recordings.filter(item => item.targetId === step.targetId && !kept.has(item.recordingId));
}

function keptRecording(report: ReviewTryItReportV1, step: ReviewTryItStepResultV1): ReviewTryItRecordingV1 | null {
  if (step.verification === 'checked') return null;
  return ownRecordings(report, step).find(item => item.mediaRef) ?? null;
}

/** Why there is nothing to play, in the words a missing test recording has; the plain line for a reason nobody can use. */
function describeMissingRecording(report: ReviewTryItReportV1, step: ReviewTryItStepResultV1): Readonly<{ title: string; reason?: string }> {
  const plain = t('reviewWalkthrough.detail.tryIt.noRecording');
  const reason = ownRecordings(report, step).at(-1)?.outcomeReason;
  if (reason === undefined) return { title: plain };
  if (reason === 'policy_revoked') return { title: plain, reason: describeRecordingEnd(reason) };
  const words = describeMissingWorkflowTestFilm({ status: 'not_kept', reason });
  return { title: words === null || words === 'workflowSuites.recording.notRecorded' ? plain : t(words) };
}

function asSelection(step: ReviewTryItStepRefV1): TryItSelection {
  const { reviewId: _review, roundOrdinal: _round, reviewerId, ...address } = step;
  return { reviewerId, address };
}

function OpenedTryItReport(props: ReviewTryItReportProps & Readonly<{
  tryAgain: ReturnType<typeof useReviewTryItAgain>;
  /** Everybody who reported, also without a step. */
  reported: readonly TryItTester[];
  expectations: readonly TryItExpectation[];
  current: NonNullable<ReturnType<typeof readTryItSelection>>;
  onSelect: (selection: TryItSelection) => void;
}>) {
  const { current, expectations, findings, onSelect, testers } = props;
  const { expectation, step, tester } = current;
  const report = tester.report;
  const reducedMotion = useReducedMotionPreference();
  const [width, setWidth] = React.useState(0);
  const measure = React.useCallback((event: LayoutChangeEvent) => setWidth(Math.round(event.nativeEvent.layout.width)), []);
  const stacked = width > 0 && width < SIDE_BY_SIDE_MIN_WIDTH;
  const player = React.useRef<View>(null);

  const moment = React.useMemo(() => readTryItMoment(report, step), [report, step]);
  // An unchecked step without a moment leaves the target's recording where it stands.
  const recording = moment?.recording ?? keptRecording(report, step);
  const [playback] = React.useState(() => {
    const created = createTryItPlayback();
    const standMs = moment?.atMs ?? readTryItRecordingEnd(report, step, recording);
    if (standMs !== null) created.open(standMs, { play: false });
    return created;
  });
  // Lab `q-view`: with several sizes the same report also reads as a grid, which has no player and loads nothing for one.
  const targets = React.useMemo(() => listTryItTargets(testers, expectations), [expectations, testers]);
  const several = targets.length > 1;
  const [gridChosen, setGridChosen] = React.useState(false);
  const inGrid = several && gridChosen;
  const media = useTryItRecordingMedia(recording, props.lifetime, props.isActive && !inGrid);
  const idle = React.useMemo(() => recording ? readTryItIdle(recording) : [], [recording]);
  React.useEffect(() => playback.setIdle(idle), [idle, playback]);
  const big = useTryItBigView({ title: props.title, playback });
  const phone = useDeviceType() === 'phone';
  const { compare = null } = props;
  const [compareChosen, setCompareChosen] = React.useState(false);
  const comparing = compareChosen && big.state !== 'closed';
  const comparison = useTryItComparison({ compare, tester, lifetime: props.lifetime, active: props.isActive && comparing });
  const beforeAfter = useTryItBeforeAfter({ comparison, compare, lifetime: props.lifetime, active: props.isActive && comparing, step, moment, media });
  const openCompare = useEventCallback(() => { setGridChosen(false); setCompareChosen(true); void big.open({ flies: false }); });
  const asksForCompare = Boolean(props.opensCompare && props.isActive && comparison.link);
  const answeredLink = React.useRef(false);
  React.useEffect(() => {
    if (!asksForCompare || answeredLink.current) return;
    answeredLink.current = true;
    openCompare();
  }, [asksForCompare, openCompare]);
  const expand = useEventCallback(() => { setCompareChosen(false); void big.open(); });
  // Without a recording there is no player to go back to.
  const closeCompare = useEventCallback(() => { if (recording && !phone) setCompareChosen(false); else big.close(); });
  const targetExpectations = React.useMemo(() => expectations.filter(item => item.targetId === step.targetId), [expectations, step.targetId]);

  const showPlayer = useEventCallback(() => (player.current as unknown as { scrollIntoView?: (options: object) => void } | null)?.scrollIntoView?.({ block: 'nearest', behavior: reducedMotion ? 'auto' : 'smooth' }));
  const leftGrid = React.useRef(false);
  /** Move to a step because the person asked for it: the recording goes there too. */
  const go = useEventCallback((selection: TryItSelection, play: boolean) => {
    onSelect(selection);
    if (inGrid) { leftGrid.current = true; setGridChosen(false); setCompareChosen(false); }
    const next = readTryItSelection(testers, expectations, selection);
    const nextMoment = next && readTryItMoment(next.tester.report, next.step);
    if (nextMoment) playback.open(nextMoment.atMs, { play: play && !reducedMotion && (inGrid ? 'when_ready' : nextMoment.recording.recordingId === recording?.recordingId) });
    else {
      const endMs = next && readTryItRecordingEnd(next.tester.report, next.step, keptRecording(next.tester.report, next.step));
      if (endMs === null) playback.pause(); else playback.open(endMs, { play: false });
    }
    if (stacked && play && !inGrid) showPlayer();
  });
  // A pressed result leaves with the grid; the keyboard goes on where it plays.
  React.useEffect(() => {
    if (inGrid || !leftGrid.current) return;
    leftGrid.current = false;
    (player.current as unknown as { focus?: (options: object) => void } | null)?.focus?.({ preventScroll: true });
    showPlayer();
  }, [inGrid, showPlayer]);
  const openFromGrid = useEventCallback((selection: TryItSelection) => go(selection, true));
  const goToStep = useEventCallback((next: ReviewTryItStepResultV1) => go({ reviewerId: tester.rowId, address: tryItAddress(next) }, !comparing));
  const goToExpectation = useEventCallback((key: string) => {
    const next = expectations.find(item => item.key === key);
    if (next) go(selectTryItExpectation(next, tester.rowId), !comparing);
  });
  const goToFeature = useEventCallback((scenarioId: string) => {
    const next = selectTryItFeature(expectations, scenarioId, { targetId: step.targetId, reviewerId: tester.rowId });
    if (next) go(next, !comparing);
  });
  const goToTester = useEventCallback((reviewerId: string) => {
    const same = expectation.results.some(result => result.tester.rowId === reviewerId) ? expectation
      : targetExpectations.find(item => item.results.some(result => result.tester.rowId === reviewerId))
        ?? expectations.find(item => item.results.some(result => result.tester.rowId === reviewerId));
    if (same) go(selectTryItExpectation(same, reviewerId), false);
  });
  const goToTarget = useEventCallback((targetId: string) => {
    const there = expectations.filter(item => item.targetId === targetId);
    const same = there.find(item => item.scenarioId === expectation.scenarioId && item.title === expectation.title && item.row === expectation.row);
    const next = same ? selectTryItExpectation(same, tester.rowId) : firstTryItSelection(there);
    if (next) go(next, false);
  });
  const goToAttempt = useEventCallback((attempt: number) => {
    const steps = readAttempt(current.result, attempt);
    if (steps.length > 0) go({ reviewerId: tester.rowId, address: tryItAddress(tryItKeyStep({ ...current.result, steps,
      verdict: TRY_IT_VERDICT_ORDER.find(verdict => steps.some(item => item.verdict === verdict)) ?? 'passed' })) }, false);
  });
  /** The next step; past an expectation's last, the next expectation's first. */
  const move = useEventCallback((direction: 1 | -1) => {
    const steps = groupTryItExpectations(targetExpectations).flatMap(group => group.expectations).flatMap(item => {
      const result = item.results.find(entry => entry.tester.rowId === tester.rowId);
      return !result ? [] : item.key === expectation.key ? readAttempt(result, step.attempt) : result.steps;
    });
    const next = steps[steps.findIndex(item => sameTryItStep(item, step)) + direction];
    if (next) goToStep(next);
  });
  const finding = React.useMemo(() => findTryItFinding(findings, { reviewerId: tester.rowId, address: tryItAddress(step) }), [findings, step, tester.rowId]);
  const durationMs = recording ? readTryItDuration(recording) : 0;
  const { onClose } = props;
  const onOpenFinding = useEventCallback((findingId: string) => { big.leave(); props.onOpenFinding(findingId); });
  const [savedTests, setSavedTests] = React.useState<SavedTestsByExpectation | null>(null);
  const openTest = useEventCallback((test: SavedReviewTest) => { big.leave(); props.onOpenTest?.(test.openRoute); });
  useKeyboardShortcutHandlers(props.isActive ? {
    // The grid has no step to move from.
    ...(inGrid ? {} : { 'review.change.next': () => move(1), 'review.change.previous': () => move(-1) }),
    ...(big.state === 'closed' ? { 'inbox.item.close': onClose } : {}),
    ...(finding && !inGrid ? { 'inbox.item.open': () => onOpenFinding(finding.rowId) } : {}),
    ...(recording && !comparing && !inGrid ? {
      'media.playPause': playback.toggle,
      'media.previous': () => nudgeTryIt(playback, durationMs, -1),
      'media.next': () => nudgeTryIt(playback, durationMs, 1),
    } : {}),
  } : NO_KEYS);

  // Playing or scrubbing on, the step under the playhead is the current one.
  const follow = useEventCallback((timeMs: number) => {
    if (!playback.isFollowing() || !recording) return;
    let under: ReviewTryItStepResultV1 | null = null;
    let startedAt = -1;
    for (const item of report.steps) {
      const at = item.targetId === step.targetId ? readTryItMoment(report, item) : null;
      if (at && at.recording.recordingId === recording.recordingId && at.startMs <= timeMs && at.startMs > startedAt) { under = item; startedAt = at.startMs; }
    }
    if (under && !sameTryItStep(under, step)) onSelect({ reviewerId: tester.rowId, address: tryItAddress(under) });
  });
  React.useEffect(() => playback.clock.subscribe(follow), [follow, playback]);
  // A link to another step while this page is open.
  const focused = React.useRef(props.focus);
  React.useEffect(() => {
    if (focused.current === props.focus) return;
    focused.current = props.focus;
    if (props.focus) go(asSelection(props.focus), false);
  }, [go, props.focus]);

  const recordingId = recording?.recordingId ?? null;
  const parts = React.useMemo(() => joinTryItParts(targetExpectations.flatMap((item): TryItTrackPart[] => {
    const result = item.results.find(entry => entry.tester.rowId === tester.rowId);
    const moments = result?.steps.flatMap(entry => {
      const at = readTryItMoment(report, entry);
      return at && at.recording.recordingId === recordingId ? [{ ...at, step: entry }] : [];
    }) ?? [];
    if (!result || moments.length === 0) return [];
    return [{ key: item.key, startMs: Math.min(...moments.map(at => at.startMs)), endMs: Math.max(...moments.map(at => at.atMs)), verdict: result.verdict,
      breakMs: moments.find(at => at.step.verdict === 'failed')?.atMs ?? null }];
  }), idle, durationMs), [durationMs, idle, recordingId, report, targetExpectations, tester.rowId]);

  const target = report.targets.find(item => item.targetId === step.targetId);
  const page = readTryItPage(step);
  const opened = readTryItAddress(report, step.targetId);
  const host = opened ?? page?.host ?? null;
  // A run that kept its pages says nothing where one is missing; an older one shows the app it opened.
  const address = page?.address ?? (report.steps.some(item => item.pageUrl !== undefined) ? null : opened);
  const hasToldStep = expectations.some(item => item.results.some(result => result.steps.some(isTryItOnlyTold)));
  const canDecide = React.useMemo(() => findings.some(item => item.decision !== null && item.steps.length > 0), [findings]);
  const pictures = useTryItOutlinePictures(targetExpectations, tester.rowId, recordingId, media.uri, props.lifetime, props.isActive && !inGrid);
  const { featurePages, features = NO_FEATURES, reported } = props;
  const cards = React.useMemo(() => features.map((feature): TryItFeatureCard => {
    const { reason, scenarioId, title } = feature;
    const own = expectations.filter(item => item.scenarioId === scenarioId);
    const came = readTryItFeatureCame(feature, own);
    const stopped = own.find(item => item.verdict === 'could_not_do')?.results.find(result => result.verdict === 'could_not_do');
    const stop = stopped && tryItKeyStep(stopped);
    const here = own.find(item => item.targetId === step.targetId);
    const seen = here ? pictures.pictureOf(here.key) : null;
    return { id: scenarioId, title, reason, came, face: seen?.uri ? { kind: 'fresh', uri: seen.uri } : featurePages?.get(scenarioId) ?? (seen?.pictured ? null : undefined),
      cause: came === 'not_reached' ? t('reviewWalkthrough.detail.tryIt.featureNotGotTo', { name: testersOfFeature(reported, scenarioId) }) : came === 'not_checked' ? stop?.reason ?? stop?.observed : undefined };
  }), [expectations, featurePages, features, pictures.pictureOf, reported, step.targetId]);
  const untried = React.useMemo(() => untriedTryItFeatures(features, expectations, step.targetId).map(({ scenarioId, title }) =>
    ({ id: scenarioId, title, names: testersOfFeature(reported, scenarioId) })), [expectations, features, reported, step.targetId]);
  const untriedAnywhere = React.useMemo(() => untriedTryItFeatures(features, expectations), [expectations, features]);
  const missing = untriedAnywhere.length;
  // Of a chosen feature only what was looked at to its end, in the recording, makes a test.
  const keepable = !features.some(feature => feature.scenarioId === expectation.scenarioId)
    || expectation.verdict !== 'could_not_do' && current.result.steps.every(item => readTryItMoment(report, item) !== null);
  const before = React.useMemo(() => readTryItBefore(props.rounds?.earlier ?? []), [props.rounds]);
  const rounds = React.useMemo(() => props.rounds ? { ...props.rounds, before } : null, [before, props.rounds]);
  // A kept result has the code and the time of the round it was tried in.
  const triedIn = step.carriedFrom ? props.rounds?.earlier.find(round => round.ordinal === step.carriedFrom?.roundOrdinal) ?? null : null;
  const code = React.useMemo(() => props.code && step.carriedFrom ? { ...props.code, commit: triedIn?.commit ?? null } : props.code, [props.code, step.carriedFrom, triedIn]);
  const { tryAgain } = props;
  const [asksCompare, setAsksCompare] = React.useState(false);
  const comparable = comparison.link !== null || comparison.start !== null;
  const phoneCompare = React.useCallback(() => { if (comparison.link) openCompare(); else setAsksCompare(true); }, [comparison.link, openCompare]);
  // A step that comes after the end of what was recorded.
  const endedAtMs = moment ? null : readTryItRecordingEnd(report, step, recording);
  const outline = <ReviewTryItOutline expectations={targetExpectations} reviewerId={tester.rowId} openKey={expectation.key} step={step}
    pictureOf={pictures.pictureOf} rounds={rounds} recordingId={recordingId} idle={idle} playback={playback} onSelectExpectation={goToExpectation} onSelectStep={goToStep} onSelectAttempt={goToAttempt}
    stacked={stacked} reveals={!stacked && recording !== null} stepsOnly={comparing && phone} untried={untried} />;
  const compareButton = (testID: string) => <TryItCompareButton testID={testID} comparison={comparison} comparing={comparing} onOpen={openCompare} onClose={closeCompare} />;
  const card = (view: 'page' | 'big') => {
    const inPage = view === 'page';
    return <SurfaceCard padding="none" tone={stacked ? 'flat' : 'surface'} style={stacked ? styles.frameless : inPage ? styles.frame : styles.frameBig}>
      <View style={stacked ? null : styles.card}>
        <View ref={inPage ? player : undefined} {...(inPage && several ? PROGRAM_FOCUS : {})} style={[styles.main, stacked ? null : inPage ? styles.mainBeside : styles.mainBig]}>
          <TryItSwitches testers={testers} targets={targets} expectations={expectations} testerId={tester.rowId} targetId={step.targetId} onTester={goToTester} onTarget={goToTarget} />
          {recording ? <ReviewTryItPlayer recording={recording} target={target} address={address} title={step.title} media={media}
            playback={playback} parts={parts} idle={idle} isActive={props.isActive} leads={inPage ? big.state !== 'open' : big.state === 'open'} endedAtMs={endedAtMs} narrow={stacked}
            screenRef={inPage ? big.from : big.to} {...(inPage ? { onExpand: expand } : { maxStageHeight: big.maxStageHeight })} />
            : <View style={[styles.note, styles.noteAlone]}><SurfaceStateCard kind="empty" size="line" iconName="image" testID="review-try-it:no-recording" {...describeMissingRecording(report, step)} /></View>}
          {recording?.coverage === 'partial' && endedAtMs === null ? <View style={styles.note}><SurfaceStateCard kind="warning" size="line" testID="review-try-it:partial-recording"
            title={t('reviewWalkthrough.detail.tryIt.partialRecording', { time: formatPlaybackTime(durationMs / 1000) })} reason={describeRecordingEnd(recording.outcomeReason)} /></View> : null}
          <TryItStepPanel result={current.result} expectation={expectation} step={step} finding={finding} stacked={stacked} onKeepTest={keepable ? props.onKeepTest : undefined}
            saved={savedTests?.get(expectation.key)} onOpenTest={openTest}
            onCompare={phone && comparable ? phoneCompare : undefined} onTryAgain={phone ? tryAgain.openFailed : undefined}
            minHeight={stacked ? 0 : canDecide ? PANEL_HEIGHT_WITH_FAILURE : (hasToldStep ? PANEL_HEIGHT_WITH_TOLD_LINE : PANEL_HEIGHT) + (props.onKeepTest ? PANEL_KEEP_HEIGHT : 0)}
            onDecide={props.onDecide} onOpenFinding={onOpenFinding} />
        </View>
        <View style={stacked ? styles.outlineBelow : inPage ? styles.outlineBeside : styles.outlineBig}>
          {stacked || !recording ? outline : <ScrollView style={StyleSheet.absoluteFill} showsVerticalScrollIndicator={false}>{outline}</ScrollView>}
        </View>
      </View>
    </SurfaceCard>;
  };
  const place = current.result.steps.findIndex(item => sameTryItStep(item, step));
  const viewSwitch = !several ? null : <SegmentedTabBar role="radiogroup" compact={!stacked} segmentSizing={stacked ? 'equal' : 'content'} testIDPrefix="review-try-it:view"
    accessibilityLabel={t('reviewWalkthrough.detail.tryIt.sizes.view')} activeTabId={inGrid ? 'grid' : 'replay'} onSelectTab={id => setGridChosen(id === 'grid')}
    tabs={[{ id: 'grid', label: t('reviewWalkthrough.detail.tryIt.sizes.grid') }, { id: 'replay', label: t('reviewWalkthrough.detail.tryIt.sizes.replay') }]} />;
  return <View onLayout={measure} style={styles.report} testID="review-try-it">
    <View style={[styles.lead, styles.leadRow]}>
      <Text variant="heading" accessibilityRole="header" testID="review-try-it:lead" style={[styles.primary, styles.fill]}>{tryItLead(testers, expectations, findings, before, missing)}</Text>
      {stacked ? null : viewSwitch}
      {phone || !comparable ? null : compareButton('review-try-it:compare')}
      <View ref={tryAgain.anchor} collapsable={false}>{phone ? null : tryAgain.button}</View>
    </View>
    {stacked && viewSwitch ? <View style={styles.lead}>{viewSwitch}</View> : null}
    {tryAgain.panel}
    {asksCompare && phone ? <TryItCompareForm comparison={comparison} anchor={tryAgain.anchor} onClose={() => setAsksCompare(false)} onStarted={openCompare} /> : null}
    {pictures.readers}
    {props.savedTests && props.lifetime ? <ReviewSavedTests source={props.savedTests} lifetime={props.lifetime} expectations={expectations} isActive={props.isActive} onChange={setSavedTests} /> : null}
    {cards.length === 0 || inGrid ? null : <View style={[styles.lead, styles.featuresOver]}><ReviewTryItFeatures features={cards} size="small" currentId={expectation.scenarioId} onOpen={goToFeature} /></View>}
    {inGrid ? <View style={stacked ? styles.lead : styles.grid}>
      <ReviewTryItGrid expectations={expectations} targets={targets} untried={untriedAnywhere} stacked={stacked} lifetime={props.lifetime} onOpen={openFromGrid} />
    </View> : card('page')}
    {big.state === 'closed' || phone ? null : <FillTryItBigView slot={big.actions}>
      {comparable ? compareButton('review-try-it:big:compare') : null}
      {props.linkTo && props.lifetime ? <TryItCopyLink path={props.linkTo({ reviewerId: tester.rowId, address: tryItAddress(step) }, comparing)} scope={props.lifetime.scope} /> : null}
    </FillTryItBigView>}
    {big.state === 'closed' ? null : comparing ? <FillTryItBigView slot={big.slot}>
      <TryItCompareCard comparison={comparison} pictures={beforeAfter} step={step} expectationTitle={tryItExpectationTitle(expectation)} target={target} address={address} commit={code?.commit ?? null}
        maxPictureHeight={big.maxStageHeight} outline={outline} onClose={closeCompare} />
    </FillTryItBigView> : phone && !recording ? null : <FillTryItBigView slot={big.slot}>
      {phone && recording ? <ReviewTryItTurnedPlayer recording={recording} viewport={target?.viewport} media={media} playback={playback} parts={parts} isActive={props.isActive}
        leads={big.state === 'open'} title={step.title} caption={place < 0 ? step.title : `${place + 1}. ${step.title}`} screenRef={big.to} onClose={big.close} /> : card('big')}
    </FillTryItBigView>}
    <TryItFacts tester={tester} testers={testers} target={target} targets={targets} host={host} code={code} finishedAt={step.carriedFrom ? triedIn?.finishedAt ?? null : tester.finishedAt} serverId={props.lifetime?.scope.serverId} narrow={stacked} />
    <TryItNotCovered testers={props.reported} />
    {missing === 0 && expectations.every(item => item.verdict === 'passed') ? <TryItKeep onKeepAll={expectations.length > 1 ? props.onKeepAll : undefined} howToTry={props.howToTry ?? null} /> : null}
  </View>;
}

/** Lab `report/passed`: with nothing left to decide, the steps are worth keeping. */
function TryItKeep({ howToTry, onKeepAll }: Readonly<{ onKeepAll: (() => void) | undefined; howToTry: HowToTryOffer | null }>) {
  const { theme } = useUnistyles();
  if (!onKeepAll && !howToTry) return null;
  return <ItemGroup surface="sheet" title={t('reviewTests.keep')} testID="review-try-it:keep">
    {onKeepAll ? <Item mode="info" title={t('reviewTests.title', { count: 2 })} subtitle={t('reviewTests.openAllLine')} subtitleLines={0} showDivider={howToTry !== null}
      icon={<Icon name="file-code" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />}
      rightElement={<RoundButton size="small" display="secondary" testID="review-try-it:keep-all" title={t('reviewTests.openAll')} onPress={onKeepAll} />} /> : null}
    {howToTry ? <Item mode="info" title={t('reviewTests.howToTry.title')} subtitleLines={0} showDivider={false} testID="review-try-it:how-to-try"
      subtitle={howToTry.reason ?? <>{t('reviewTests.howToTry.offer', { app: howToTry.app })}{howToTry.folder ? <> · <Text variant="meta" style={styles.keepPath}>{howToTry.folder}</Text></> : null}</>}
      icon={<Icon name="books" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />}
      rightElement={howToTry.open ? <RoundButton size="small" display="secondary" testID="review-try-it:how-to-try:open" title={t('reviewTests.howToTry.review')} onPress={howToTry.open} /> : undefined} /> : null}
  </ItemGroup>;
}

/** What follows an expectation's last step still belongs to it, until nothing happens or the next one starts. */
function joinTryItParts(parts: readonly TryItTrackPart[], idle: readonly TryItIdle[], durationMs: number): readonly TryItTrackPart[] {
  const inOrder = [...parts].sort((a, b) => a.startMs - b.startMs);
  return inOrder.map((part, index) => {
    const nextMs = inOrder[index + 1]?.startMs;
    return { ...part, endMs: idle.find(gap => gap.toMs === nextMs)?.fromMs ?? nextMs ?? Math.max(durationMs, part.endMs) };
  });
}

const NO_KEYS = Object.freeze({});
/** It takes the focus only when the page hands it over. */
const PROGRAM_FOCUS = Object.freeze({ tabIndex: -1 as const });

/** The one sentence, about what the report opens on: what is wrong, in the finding's own words when one says it. */
function tryItLead(testers: readonly TryItTester[], expectations: readonly TryItExpectation[], findings: readonly TryItFinding[],
  before: ReadonlyMap<string, TryItBefore>, untried: number): string {
  const tried = countTryIt(expectations);
  const counts = { ...tried, not_run: tried.not_run + untried, total: tried.total + untried };
  const only = (verdict: TryItExpectation['verdict']) => expectations.find(item => item.verdict === verdict)!;
  if (counts.could_not_do > 1) return t('reviewWalkthrough.detail.tryIt.leadBlockedCount', { count: counts.could_not_do, total: counts.total });
  if (counts.could_not_do === 1) return t('reviewWalkthrough.detail.tryIt.leadBlocked', { title: tryItExpectationTitle(only('could_not_do')) });
  if (counts.failed > 1) return t('reviewWalkthrough.detail.tryIt.leadFailedCount', { failed: counts.failed, total: counts.total });
  if (counts.failed === 1) {
    const expectation = only('failed');
    const title = tryItExpectationTitle(expectation);
    const saw = expectation.results.filter(result => result.verdict === 'failed' || result.verdict === 'passed');
    if (tryItDisagrees(expectation) && saw.length === 2 && saw[0]!.verdict !== saw[1]!.verdict) {
      return t('reviewWalkthrough.detail.tryIt.leadDisagree', { first: saw[0]!.tester.name, second: saw[1]!.tester.name, title });
    }
    const failed = expectation.results.find(result => result.verdict === 'failed')!;
    return findTryItFinding(findings, { reviewerId: failed.tester.rowId, address: tryItAddress(tryItKeyStep(failed)) })?.title
      ?? t('reviewWalkthrough.detail.tryIt.leadFailed', { title });
  }
  if (counts.not_run > 0) return t('reviewWalkthrough.detail.tryIt.leadNotRun', { count: counts.not_run, total: counts.total });
  const names = joinList(testers.map(tester => tester.name));
  const steps = expectations.flatMap(expectation => expectation.results.flatMap(result => result.steps));
  const told = steps.filter(isTryItOnlyTold).length;
  // Resting on the tester's word alone comes before saying that anything is fixed.
  const fixed = told > 0 ? [] : expectations.filter(item => item.verdict === 'passed' && before.get(item.key)?.verdict === 'failed');
  if (fixed.length > 1) return t('reviewWalkthrough.detail.tryIt.leadFixedCount', { count: fixed.length });
  if (fixed.length === 1) return t('reviewWalkthrough.detail.tryIt.leadFixed', { title: tryItExpectationTitle(fixed[0]!).replace(/[.。]+$/u, '') });
  return told > 0 ? t('reviewWalkthrough.detail.tryIt.leadPassedUnchecked', { names, count: told, total: steps.length })
    : t('reviewWalkthrough.detail.tryIt.leadPassed', { names });
}

/** Whose recording, and on which target, when there is more than one of either. */
const TryItSwitches = React.memo(function TryItSwitches(props: Readonly<{
  testers: readonly TryItTester[]; targets: readonly ReviewTryItTargetV1[]; expectations: readonly TryItExpectation[]; testerId: string; targetId: string;
  onTester: (reviewerId: string) => void; onTarget: (targetId: string) => void;
}>) {
  const { expectations, targets, testers } = props;
  const { theme } = useUnistyles();
  const verdictOf = (matches: (item: TryItExpectation) => readonly TryItExpectation['verdict'][]) => {
    const verdicts = expectations.flatMap(matches);
    return TRY_IT_VERDICT_ORDER.find(verdict => verdicts.includes(verdict)) ?? 'not_run';
  };
  if (testers.length < 2 && targets.length < 2) return null;
  return <View style={styles.switches}>
    {testers.length > 1 ? <SegmentedTabBar role="radiogroup" presentation="plain" segmentSizing="content" iconPlacement="leading" testIDPrefix="review-try-it:tester"
      accessibilityLabel={t('reviewWalkthrough.detail.tryIt.triedBy')} activeTabId={props.testerId} onSelectTab={props.onTester}
      tabs={testers.map(tester => ({ id: tester.rowId, label: tester.name, icon: <View style={styles.tabMark}>
        <TryItVerdictGlyph verdict={verdictOf(item => item.results.filter(result => result.tester.rowId === tester.rowId).map(result => result.verdict))} />
        {tester.agentId ? <AgentIcon agentId={tester.agentId} size={ICON_SIZE.sm} /> : null}
      </View> }))} /> : null}
    {targets.length > 1 ? <SegmentedTabBar role="radiogroup" presentation="plain" segmentSizing="content" iconPlacement="leading" overflow="scroll" testIDPrefix="review-try-it:target"
      accessibilityLabel={t('reviewWalkthrough.detail.tryIt.triedOn')} activeTabId={props.targetId} onSelectTab={props.onTarget}
      tabs={targets.map(target => {
        const { icon, name } = describeTryItTarget(target);
        return { id: target.targetId, label: name, icon: <View style={styles.tabMark}>
          <TryItVerdictGlyph verdict={verdictOf(item => item.targetId === target.targetId ? [item.verdict] : [])} />
          <Icon name={icon} size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
        </View> };
      })} /> : null}
  </View>;
});

/** What happened at this moment, and what can be done about it. */
const TryItStepPanel = React.memo(function TryItStepPanel(props: Readonly<{
  result: TryItResult; expectation: TryItExpectation; step: ReviewTryItStepResultV1; finding: TryItFinding | null; stacked: boolean; minHeight: number;
  onKeepTest?: KeepTest; onDecide: (findingId: string, decision: ReviewFindingDecision) => void; onOpenFinding: (findingId: string) => void;
  /** Only a phone holds it here, at its bottom. */
  onTryAgain?: () => void;
  onCompare?: () => void;
  /** The test this expectation is already saved as, whichever step or tester is open. */
  saved?: SavedReviewTest; onOpenTest: (test: SavedReviewTest) => void;
}>) {
  const { expectation, finding, onCompare, onDecide, onKeepTest, onTryAgain, result, step } = props;
  const { tester } = result;
  const { theme } = useUnistyles();
  const findingId = finding?.rowId;
  const decide = React.useCallback((decision: ReviewFindingDecision) => { if (findingId) onDecide(findingId, decision); }, [findingId, onDecide]);
  const words = step.observed ?? step.reason ?? null;
  // Each tester has their own latest attempt. An older view compares the same attempt number.
  const latest = step.attempt === result.attempts.at(-1);
  const others = expectation.results.flatMap(otherResult => {
    if (otherResult.tester.rowId === tester.rowId) return [];
    const steps = latest ? otherResult.steps : readAttempt(otherResult, step.attempt);
    const other = steps.find(item => item.stepId === step.stepId && item.title === step.title && item.occurrence === step.occurrence);
    const seen = other && other.verdict !== step.verdict ? other.observed ?? other.reason : undefined;
    return other && seen ? [{ key: otherResult.tester.rowId, name: otherResult.tester.name, verdict: other.verdict, words: seen, told: isTryItOnlyTold(other) }] : [];
  });
  const passed = step.verdict === 'passed' && others.length === 0;
  const toldBy = [...(isTryItOnlyTold(step) ? [tester.name] : []), ...others.flatMap(other => other.told ? [other.name] : [])];
  const label = others.length > 0 ? t('reviewWalkthrough.detail.tryIt.personSaw', { name: tester.name })
    : t('reviewWalkthrough.detail.tryIt.whatHappened');
  const openFinding = finding ? <TextLinkButton testID="review-try-it:open-finding" size="row" tone="strong" trailingIcon="caret-right"
    label={t('reviewWalkthrough.detail.tryIt.openFinding')} onPress={() => props.onOpenFinding(finding.rowId)} /> : null;
  const decidable = finding && finding.decision !== null;
  // Lab `qsave/from`: under the picture. Where a decision leads, it stays a quiet link beside it.
  const keepLabel = t('reviewTests.open', { count: 1 });
  const keepName = `${keepLabel} ${tryItExpectationTitle(expectation)}`;
  const keep = () => onKeepTest?.(expectation.key, tester.rowId, step.attempt);
  // Lab `qsave/step`: once saved, the same place says so and opens the test.
  const { onOpenTest, saved } = props;
  const savedLabel = t('reviewTests.saved', { count: 1 });
  const openLabel = t('reviewTests.openTest');
  const openName = saved ? `${openLabel}: ${saved.title}` : openLabel;
  const openSaved = () => { if (saved) onOpenTest(saved); };
  // A phone holds these at its bottom: the decision (lab `rv-pdec`), or else the first of them, with the rest behind "…".
  // What works leads with its test (lab `qsave/from`, `qsave/saved`), saved or not; anything else with trying again.
  const test = saved ? [{ id: 'review-try-it:open-test', group: STEP_ACTIONS, title: openLabel, accessibilityLabel: openName, icon: 'file-code' as const, onPress: openSaved }]
    : onKeepTest ? [{ id: 'review-try-it:keep-test', group: STEP_ACTIONS, title: keepLabel, accessibilityLabel: keepName, icon: 'file-code' as const, onPress: keep }] : [];
  const repeat = [
    ...(onTryAgain ? [{ id: 'review-try-it:again', group: STEP_ACTIONS, title: t('reviewWalkthrough.detail.tryIt.tryAgain'), icon: 'arrow-clockwise' as const, onPress: onTryAgain }] : []),
    ...(onCompare ? [{ id: 'review-try-it:compare', group: STEP_ACTIONS, title: t('reviewWalkthrough.detail.tryIt.compare.open'), icon: 'square-split-horizontal' as const, onPress: onCompare }] : []),
  ];
  const actions = expectation.verdict === 'passed' && !decidable ? [...test, ...repeat] : [...repeat, ...test];
  const lead = decidable ? undefined : actions[0];
  const more = lead ? actions.slice(1) : actions;
  const pinned = React.useContext(PagePinnedBarSlotContext) !== null && (decidable || lead !== undefined);
  return <View style={[styles.panel, props.stacked ? styles.panelStacked : null, { minHeight: props.minHeight }]} testID="review-try-it:step-panel">
    <View style={styles.panelHead}>
      <View style={styles.panelGlyph}><TryItVerdictGlyph verdict={step.verdict} /></View>
      <Text variant="label" emphasis={passed ? 'medium' : 'semiBold'} style={[styles.primary, styles.fill]}>{step.title}</Text>
      {decidable && !pinned && !props.stacked ? null : openFinding}
    </View>
    <View style={styles.panelBody}>
      {passed ? <Text variant="body" selectable style={styles.secondary}>{words ?? t('reviewWalkthrough.detail.tryIt.asExpected')}</Text> : <>
        <View style={[styles.answers, props.stacked ? styles.answersStacked : null]}>
          {step.expected ? <Answer label={t('reviewWalkthrough.detail.tryIt.expected')} words={step.expected} wide={others.length > 0} stacked={props.stacked} /> : null}
          {words ? <Answer label={label} words={words} verdict={step.verdict} stacked={props.stacked} /> : null}
          {others.map(other => <Answer key={other.key} label={t('reviewWalkthrough.detail.tryIt.personSaw', { name: other.name })} words={other.words}
            verdict={other.verdict} stacked={props.stacked} />)}
        </View>
      </>}
      {toldBy.length > 0 ? <Text variant="meta" testID="review-try-it:only-told" style={styles.told}>{t('reviewWalkthrough.detail.tryIt.seenUnchecked', { names: joinList(toldBy) })}</Text> : null}
      {pinned ? <PagePinned><View style={styles.pinned}>
        <View style={styles.fill}>{decidable ? <ReviewFindingDecisionControl testIDPrefix="review-try-it:decision" fill decision={finding.decision ?? 'undecided'} disabled={!finding.decidable} onDecide={decide} />
          : lead ? <RoundButton size="normal" display="secondary" testID={lead.id} title={lead.title} accessibilityLabel={'accessibilityLabel' in lead ? lead.accessibilityLabel : undefined} onPress={lead.onPress} /> : null}</View>
        {more.length > 0 ? <ItemRowActions title={step.title} overflowOnly overflowPhoneSheet={PHONE_SHEET}
          actions={more}
          renderOverflowTrigger={trigger => <IconButton size={PINNED_MORE_SIZE} surfaceRadius={theme.borderRadius.lg} iconName="dots-three" testID="review-try-it:more"
            accessibilityLabel={trigger.accessibilityLabel} expanded={trigger.open} onPress={trigger.toggle} />} /> : null}
      </View></PagePinned> : decidable ? <View style={styles.decision}>
        <View style={styles.decisionControl}><ReviewFindingDecisionControl testIDPrefix="review-try-it:decision" decision={finding.decision ?? 'undecided'} disabled={!finding.decidable} onDecide={decide} /></View>
        <View style={styles.decisionLinks}>
          {saved ? <TextLinkButton testID="review-try-it:open-test" size="row" label={openLabel} accessibilityLabel={joinHappierFacts(openName, savedLabel)} onPress={openSaved} />
            : onKeepTest ? <TextLinkButton testID="review-try-it:keep-test" size="row" label={keepLabel} accessibilityLabel={keepName} onPress={keep} /> : null}
          {props.stacked ? null : openFinding}
        </View>
      </View> : saved ? <View style={styles.saved}>
        <View testID="review-try-it:saved" style={styles.savedFact}>
          <Icon name="check" size={ICON_SIZE.xs} color={theme.colors.text.secondary} />
          <Text variant="body" style={styles.secondary}>{savedLabel}</Text>
        </View>
        <TextLinkButton testID="review-try-it:open-test" size="row" tone="strong" trailingIcon="caret-right" label={openLabel} accessibilityLabel={openName} onPress={openSaved} />
      </View> : onKeepTest ? <View style={styles.keep}>
        <RoundButton size="small" display="secondary" testID="review-try-it:keep-test" title={keepLabel} accessibilityLabel={keepName} onPress={keep} />
      </View> : null}
    </View>
  </View>;
});

function Answer(props: Readonly<{ label: string; words: string; verdict?: ReviewTryItStepResultV1['verdict']; wide?: boolean; stacked: boolean }>) {
  const ink = props.verdict ? tryItVerdictInk(props.verdict) : null;
  return <LabelledWords label={props.label} words={props.words} labelStyle={ink} emphasized={props.verdict === 'failed'}
    style={props.stacked ? null : props.wide ? styles.answerWide : styles.answer} />;
}

/** What was tried, labelled. A fact nobody recorded isn't drawn. */
const TryItFacts = React.memo(function TryItFacts(props: Readonly<{
  tester: TryItTester; testers: readonly TryItTester[]; target: ReviewTryItTargetV1 | undefined; targets: readonly ReviewTryItTargetV1[]; host: string | null;
  finishedAt: number | null; code: ReviewTryItReportProps['code']; serverId: string | undefined; narrow: boolean;
}>) {
  const { code, finishedAt, host, target, targets, tester, testers } = props;
  const { appName, machineName: recordedMachine, signInName } = tester.report;
  const machineId = target?.machineId;
  const machineIds = React.useMemo(() => [machineId], [machineId]);
  const machineNames = useMachineDisplayNamesById(machineIds, { serverId: props.serverId });
  const machineName = recordedMachine ?? (machineId ? machineNames[machineId] : undefined);
  const facts = React.useMemo((): readonly FactStripFact[] => [
    ...(appName || host ? [{ key: 'app', label: t('reviewWalkthrough.detail.tryIt.app'), value: appName ?? host!, name: true,
      ...(appName && host ? { detail: <Text variant="meta" style={styles.commit}>{host}</Text> } : {}) }] : []),
    ...(code ? [{ key: 'code', label: t('reviewWalkthrough.detail.tryIt.code'), value: code.label, name: true,
      ...(code.commit ? { detail: commitLine(code.commit) } : {}) }] : []),
    ...(signInName ? [{ key: 'signed-in', label: t('reviewWalkthrough.detail.tryIt.signedInAs'), value: signInName, name: true, detail: t('reviewWalkthrough.detail.tryIt.savedSignIn') }] : []),
    ...(target ? [{ key: 'on', label: t('reviewWalkthrough.detail.tryIt.triedOn'), value: targets.length > 1 && targets.every(item => item.kind === 'browser')
      ? t('reviewWalkthrough.detail.tryIt.sizes.browserAt', { count: targets.length }) : tryItTargetLabel(target, 'phrase'), name: true, ...(machineName ? { detail: machineName } : {}) }] : []),
    { key: 'by', label: t('reviewWalkthrough.detail.tryIt.triedBy'), value: joinList(testers.map(item => item.name)), name: true,
      ...(finishedAt !== null ? { detail: triedLine(tester.model, finishedAt) } : tester.model ? { detail: tester.model } : {}) },
  ], [appName, code, finishedAt, host, machineName, signInName, target, targets, tester.model, testers]);
  return <View style={props.narrow ? styles.factsNarrow : [styles.lead, styles.facts]}><FactStrip facts={facts} layout="columns" narrow={props.narrow} testID="review-try-it:facts" /></View>;
});

/** The commit reads as an identifier, in its sentence. An element, not a component: the strip reads its words aloud. */
function commitLine(sha: string) {
  const [before, after] = t('reviewWalkthrough.detail.tryIt.commit', { sha: '\u0000' }).split('\u0000');
  return <>{before}<Text variant="meta" style={styles.commit}>{sha}</Text>{after}</>;
}

/** The model that tried it, and when. */
function triedLine(model: string | null, at: number) {
  return <>{model ? `${model} · ` : null}<TriedAt at={at} /></>;
}

function TriedAt(props: Readonly<{ at: number }>) {
  return <>{useRelativeTime(props.at)}</>;
}

/** What the check couldn't see, in the testers' own words. */
const TryItNotCovered = React.memo(function TryItNotCovered(props: Readonly<{ testers: readonly TryItTester[] }>) {
  const lines = React.useMemo(() => [...new Set(props.testers.flatMap(tester => tester.report.notCovered))], [props.testers]);
  return lines.length === 0 ? null : <ItemGroup testID="review-try-it:not-covered" surface="none" title={t('reviewWalkthrough.detail.tryIt.notCovered')}>
    <BareSectionContent><View style={styles.lines}>{lines.map(line => <Text key={line} variant="body" selectable style={styles.secondary}>{line}</Text>)}</View></BareSectionContent>
  </ItemGroup>;
});

const styles = StyleSheet.create(theme => ({
  report: { gap: theme.space.s12 },
  keepPath: { ...Typography.mono(), color: theme.colors.text.secondary },
  leadRow: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s12 },
  lead: { paddingHorizontal: resolveItemGroupContentHorizontalInsetPx() + PAGE_LIST_METRICS.headingOpticalInsetPx },
  featuresOver: { paddingBottom: theme.space.s4 },
  facts: { paddingTop: theme.space.s8 },
  // A phone rules the facts off from the list above them, inside the page's edges.
  factsNarrow: { marginTop: theme.space.s8, marginHorizontal: theme.space.s16, paddingHorizontal: theme.space.s4, paddingTop: 18,
    borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.default },
  commit: { ...Typography.mono(), color: theme.colors.text.secondary },
  primary: { color: theme.colors.text.primary },
  secondary: { color: theme.colors.text.secondary },
  fill: { flex: 1, minWidth: 0 },
  // The card stands on the page's section edge; a phone draws the same parts edge to edge.
  frame: { width: 'auto', marginHorizontal: resolveItemGroupContentHorizontalInsetPx(), overflow: 'hidden' },
  frameless: { borderBottomWidth: 0 },
  grid: { marginHorizontal: resolveItemGroupContentHorizontalInsetPx() },
  frameBig: { width: 'auto', overflow: 'hidden' },
  card: { flexDirection: 'row' },
  main: { minWidth: 0, outlineWidth: 0 },
  mainBeside: { flex: 1 },
  mainBig: { flex: BIG_PICTURE_SHARE },
  outlineBig: { flex: BIG_OUTLINE_SHARE, minWidth: 0, borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: theme.colors.border.default },
  outlineBeside: { width: OUTLINE_WIDTH, borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: theme.colors.border.default },
  outlineBelow: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.default },
  switches: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s8, padding: theme.space.s8,
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.colors.border.default },
  tabMark: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6 },
  note: { paddingVertical: theme.space.s10, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.default },
  noteAlone: { borderTopWidth: 0 },
  panel: { paddingHorizontal: theme.space.s16, paddingTop: theme.space.s12, paddingBottom: theme.space.s14, borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border.default },
  // One line down the page: the sentence, the panel, what was tried and the facts.
  panelStacked: { paddingHorizontal: theme.space.s20 },
  panelHead: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s10 },
  panelGlyph: { width: 18, height: 22, alignItems: 'center', justifyContent: 'center' },
  panelBody: { paddingLeft: 28, paddingTop: theme.space.s2, gap: theme.space.s12 },
  // Belongs to the words above it, not to the section gap.
  told: { color: theme.colors.text.tertiary, marginTop: -theme.space.s8 },
  answers: { flexDirection: 'row', flexWrap: 'wrap', columnGap: theme.space.s20, rowGap: theme.space.s8, minHeight: 57 },
  answersStacked: { flexDirection: 'column', flexWrap: 'nowrap', minHeight: 0 },
  answer: { flexGrow: 1, flexShrink: 1, flexBasis: '40%', minWidth: 0 },
  answerWide: { flexBasis: '100%', minWidth: 0 },
  decision: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: theme.space.s8 },
  decisionControl: { flexShrink: 1 },
  pinned: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
  decisionLinks: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s16 },
  keep: { alignSelf: 'flex-start' },
  // As high as the button it stands in for, so nothing under it moves.
  saved: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: theme.space.s16, minHeight: PAGE_LIST_METRICS.smallControlHeightPx },
  savedFact: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6 },
  lines: { gap: theme.space.s4 },
}));
