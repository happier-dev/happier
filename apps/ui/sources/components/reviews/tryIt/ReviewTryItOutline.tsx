import * as React from 'react';
import { Image, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPressable, joinHappierFacts, type HappierPressableStyleState } from '@happier-dev/plugin-ui/presentation';
import type { ReviewTryItFeatureV1, ReviewTryItRecordingV1, ReviewTryItStepResultV1, ReviewTryItVerdictV1 } from '@happier-dev/protocol/reviews/reviewTryItV1';

import { formatRunDuration } from '@/components/projects/projectSetup/projectScriptPresentation';
import { Icon } from '@/components/ui/icons/Icon';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { Text } from '@/components/ui/text/Text';
import { formatPlaybackTime } from '@/components/workspaces/files/file/filePageMediaFacts';
import { withVideoFrameSource } from '@/components/workspaces/files/file/videoFrameAccess';
import { Typography } from '@/constants/Typography';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';

import type { TryItPlayback } from './tryItPlayback';
import { useTryItRecordingMedia } from './ReviewTryItPlayer';
import { groupTryItExpectations, readTryItMoment, sameTryItStep, tryItDisagrees, tryItKeyStep, type TryItBefore, type TryItEarlierRound, type TryItExpectation, type TryItIdle,
  type TryItMoment, type TryItResult } from './tryItReport';
import { TryItVerdictGlyph, tryItVerdictInk } from './tryItVerdict';
import { TRY_IT_GROUP_KEYS, tryItGroupTitle } from './tryItWords';

/** Lab `q-tw`: a picture of the moment beside its expectation. */
const PICTURE = { width: 64, height: 40 } as const;
/** One read serves this and the feature above the recording (lab `qm-res small`, 104 wide), on a dense screen. */
const PICTURE_READ_WIDTH = 208;
const GLYPH_COLUMN = 18;
const HISTORY_GLYPH = 13;

const SAW_KEYS = {
  failed: 'reviewWalkthrough.detail.tryIt.sawFail',
  could_not_do: 'reviewWalkthrough.detail.tryIt.sawBlocked',
  not_run: 'reviewWalkthrough.detail.tryIt.sawNotRun',
  passed: 'reviewWalkthrough.detail.tryIt.sawPass',
} as const satisfies Record<ReviewTryItVerdictV1, string>;

/** Reads the requested stills with one decoder of the kept recording. */
export function readTryItPictures(uri: string, times: readonly number[], signal: AbortSignal, width: number = PICTURE_READ_WIDTH,
  onPicture?: (timeMs: number, uri: string) => void): Promise<ReadonlyMap<number, string>> {
  return withVideoFrameSource(uri, async controls => {
    const pictures = new Map<number, string>();
    for (const timeMs of times) {
      const frame = await controls.readFrame({ timeSeconds: timeMs / 1000, width, signal });
      pictures.set(timeMs, frame.uri);
      onPicture?.(timeMs, frame.uri);
    }
    return pictures;
  }, signal);
}

/** The recording's own frames at the given moments, read once by a decoder of their own. */
export function useTryItPictures(uri: string | null, timesKey: string, width: number = PICTURE_READ_WIDTH): ReadonlyMap<number, string> {
  const [pictures, setPictures] = React.useState<ReadonlyMap<number, string>>(NO_PICTURES);
  React.useEffect(() => {
    setPictures(NO_PICTURES);
    if (!uri || !timesKey) return;
    const lifetime = new AbortController();
    void readTryItPictures(uri, timesKey.split(',').map(Number), lifetime.signal, width).then(next => {
      if (!lifetime.signal.aborted) setPictures(next);
    }).catch(() => undefined);
    return () => lifetime.abort();
  }, [timesKey, uri, width]);
  return pictures;
}
const NO_PICTURES: ReadonlyMap<number, string> = new Map();

type RecordingPictures = Readonly<{ recording: ReviewTryItRecordingV1; timesKey: string }>;
const pictureKey = (recordingId: string, timesKey: string) => `${recordingId}|${timesKey}`;

/**
 * The moment each expectation is pictured at, and those pictures: read once, however many outlines draw them. What an
 * earlier round's recording shows is read after the recording on screen has arrived; `readers` does that.
 */
export function useTryItOutlinePictures(expectations: readonly TryItExpectation[], reviewerId: string, recordingId: string | null, mediaUri: string | null,
  lifetime: ServerAccountScopeLifetime | null, isActive: boolean) {
  const { moments, recordings } = React.useMemo(() => {
    const moments = new Map<string, TryItMoment>();
    for (const expectation of expectations) {
      const result = expectation.results.find(item => item.tester.rowId === reviewerId);
      const moment = result && readTryItMoment(result.tester.report, tryItKeyStep(result));
      if (moment) moments.set(expectation.key, moment);
    }
    const byId = new Map([...moments.values()].flatMap(({ recording, stillAtMs }) => stillAtMs === null ? [] : [[recording.recordingId, recording] as const]));
    return { moments, recordings: [...byId.values()].map((recording): RecordingPictures => ({ recording, timesKey: [...new Set([...moments.values()]
      .flatMap(moment => moment.recording.recordingId === recording.recordingId && moment.stillAtMs !== null ? [moment.stillAtMs] : []))].sort((a, b) => a - b).join(',') })) };
  }, [expectations, reviewerId]);
  const [read, setRead] = React.useState<ReadonlyMap<string, ReadonlyMap<number, string>>>(NOTHING_READ);
  const keep = React.useCallback((key: string, pictures: ReadonlyMap<number, string>) => setRead(previous => new Map(previous).set(key, pictures)), []);
  const onScreen = recordings.find(item => item.recording.recordingId === recordingId);
  const onScreenKey = onScreen ? pictureKey(onScreen.recording.recordingId, onScreen.timesKey) : null;
  const pictures = useTryItPictures(onScreenKey !== null && read.has(onScreenKey) ? null : mediaUri, onScreen?.timesKey ?? '');
  React.useEffect(() => { if (onScreenKey !== null && pictures.size > 0) keep(onScreenKey, pictures); }, [keep, onScreenKey, pictures]);
  const readers = !isActive || recordingId !== null && mediaUri === null ? null : recordings.map(item => {
    const key = pictureKey(item.recording.recordingId, item.timesKey);
    return key === onScreenKey || read.has(key) ? null : <TryItPictureReader key={key} id={key} {...item} lifetime={lifetime} onRead={keep} />;
  });
  const pictureOf = React.useCallback((key: string): Readonly<{ timeMs: number; pictured: boolean; uri: string | undefined }> | null => {
    const moment = moments.get(key);
    if (!moment) return null;
    // Its deciding check wasn't recorded: the time leads into the film, and no other picture stands for the result.
    if (moment.stillAtMs === null) return { timeMs: moment.atMs, pictured: false, uri: undefined };
    const id = moment.recording.recordingId;
    const kept = read.get(pictureKey(id, recordings.find(item => item.recording.recordingId === id)!.timesKey));
    return { timeMs: moment.atMs, pictured: kept !== undefined || id === recordingId && mediaUri !== null, uri: kept?.get(moment.stillAtMs) };
  }, [mediaUri, moments, read, recordingId, recordings]);
  return { pictureOf, readers };
}
const NOTHING_READ: ReadonlyMap<string, ReadonlyMap<number, string>> = new Map();

/** Reads the pictures of a recording that isn't on screen. */
function TryItPictureReader(props: RecordingPictures & Readonly<{ id: string; lifetime: ServerAccountScopeLifetime | null; onRead: (id: string, pictures: ReadonlyMap<number, string>) => void }>) {
  const { id, onRead } = props;
  const { uri } = useTryItRecordingMedia(props.recording, props.lifetime, true);
  const pictures = useTryItPictures(uri, props.timesKey);
  React.useEffect(() => { if (pictures.size > 0) onRead(id, pictures); }, [id, onRead, pictures]);
  return null;
}

/** The round on screen among the Review's rounds: what its kept results come from, and how the rest ended before. */
export type TryItRounds = Readonly<{ current: number; earlier: readonly TryItEarlierRound[]; before: ReadonlyMap<string, TryItBefore> }>;

/** A chosen feature without a single step: it has a name and nothing to open. */
export type TryItUntried = Readonly<{ id: string; title: string; names: string }>;
const NOTHING_UNTRIED: readonly TryItUntried[] = [];

/** What was tried and where the person stands: expectations, what needs them first; the open one shows its steps. */
export const ReviewTryItOutline = React.memo(function ReviewTryItOutline(props: Readonly<{
  expectations: readonly TryItExpectation[];
  /** The tester whose recording is on screen. */
  reviewerId: string;
  openKey: string;
  step: ReviewTryItStepResultV1;
  pictureOf: ReturnType<typeof useTryItOutlinePictures>['pictureOf'];
  rounds: TryItRounds | null;
  /** The recording on screen, and where nothing was tried in it. */
  recordingId: string | null;
  idle: readonly TryItIdle[];
  playback: TryItPlayback;
  onSelectExpectation: (key: string) => void;
  onSelectStep: (step: ReviewTryItStepResultV1) => void;
  onSelectAttempt: (attempt: number) => void;
  /** The outline stands under the recording, where a finger presses its rows. */
  stacked: boolean;
  /** The outline scrolls on its own, so the current step is brought into view. */
  reveals: boolean;
  /** The chosen features nobody tried on this target, and who should have. */
  untried?: readonly TryItUntried[];
  /** Only the steps of the open expectation, where its title stands above them already. */
  stepsOnly?: boolean;
}>) {
  const { expectations, openKey, pictureOf, reviewerId, rounds, untried = NOTHING_UNTRIED } = props;
  const groups = React.useMemo(() => groupTryItExpectations(expectations, untried.length > 0), [expectations, untried]);
  const keepsEarlier = groups.some(group => group.carriedRound !== null);
  const steps = (expectation: TryItExpectation) => <Steps expectation={expectation} reviewerId={reviewerId} step={props.step} onSelectStep={props.onSelectStep}
    onSelectAttempt={props.onSelectAttempt} recordingId={props.recordingId} idle={props.idle} playback={props.playback} stacked={props.stacked} reveals={props.reveals} />;
  if (props.stepsOnly) {
    const opened = expectations.find(item => item.key === openKey);
    return <View style={styles.outline} testID="review-try-it:outline">{opened ? steps(opened) : null}</View>;
  }
  return <View style={styles.outline} testID="review-try-it:outline">
    {groups.map(({ carriedRound, expectations: group, key, verdict }) => {
      const without = verdict === 'not_run' && carriedRound === null ? untried : NOTHING_UNTRIED;
      const carried = carriedRound === null ? null : { round: carriedRound, from: rounds?.earlier.find(round => round.ordinal === carriedRound) ?? null };
      return <View key={key} style={styles.group} testID={`review-try-it:group:${key}`}>
        <Text variant="meta" emphasis="medium" accessibilityRole="header" style={styles.groupTitle}>{tryItGroupTitle(verdict, group.length + without.length, carriedRound, keepsEarlier)}</Text>
        {group.map(expectation => {
          const open = expectation.key === openKey;
          const picture = pictureOf(expectation.key);
          const before = carried ? undefined : rounds?.before.get(expectation.key);
          return <React.Fragment key={expectation.key}>
            <ExpectationRow expectation={expectation} open={open} timeMs={picture?.timeMs} picture={picture?.uri} pictured={picture?.pictured ?? false}
              carried={carried} before={before} round={rounds?.current} stacked={props.stacked} onPress={props.onSelectExpectation} />
            {open ? steps(expectation) : null}
          </React.Fragment>;
        })}
        {without.map(feature => <View key={feature.id} testID={`review-try-it:untried:${feature.id}`} style={[styles.row, styles.expectation, props.stacked ? styles.touchRow : null]}>
          <View style={styles.glyph}><TryItVerdictGlyph verdict="not_run" /></View>
          <View style={styles.words}>
            <Text variant="body" style={styles.title}>{feature.title}</Text>
            <Text variant="meta" style={styles.quiet}>{t(SAW_KEYS.not_run, { name: feature.names })}</Text>
          </View>
        </View>)}
      </View>;
    })}
  </View>;
});

export function tryItExpectationTitle(expectation: Readonly<{ title: string; row?: string }>): string {
  return joinHappierFacts(expectation.title, expectation.row);
}

const ExpectationRow = React.memo(function ExpectationRow(props: Readonly<{
  expectation: TryItExpectation; open: boolean; timeMs: number | undefined; picture: string | undefined; pictured: boolean; stacked: boolean; onPress: (key: string) => void;
  /** The round its result was kept from. */
  carried: Readonly<{ round: number; from: TryItEarlierRound | null }> | null;
  before: TryItBefore | undefined; round: number | undefined;
}>) {
  const { before, carried, expectation, open, round, stacked, timeMs } = props;
  // Worth a line only where a round changed something, or didn't although it should have.
  const history = before && round !== undefined && !(before.verdict === 'passed' && expectation.verdict === 'passed') ? before : null;
  const rowStyle = useRowStyle();
  return <HappierPressable testID={`review-try-it:expectation:${expectation.scenarioId}`} expanded={open}
    accessibilityLabel={joinHappierFacts(tryItExpectationTitle(expectation), tryItGroupTitle(expectation.verdict, 1, carried?.round ?? null, false),
      history ? t('reviewWalkthrough.detail.tryIt.beforeInRound', { result: t(TRY_IT_GROUP_KEYS[history.verdict], { count: 1 }), round: history.round }) : undefined)}
    onPress={() => props.onPress(expectation.key)} style={state => [rowStyle(state, false), styles.expectation, open ? styles.expectationOpen : null, stacked ? styles.touchRow : null]}>
    <View style={styles.glyph}><TryItVerdictGlyph verdict={expectation.verdict} /></View>
    <View style={styles.words}>
      <Text variant="body" emphasis={open ? 'semiBold' : undefined} style={styles.title}>{tryItExpectationTitle(expectation)}</Text>
      {tryItDisagrees(expectation) ? <Text variant="meta" style={styles.quiet}>{expectation.results.map(result =>
        t(SAW_KEYS[result.verdict], { name: result.tester.name })).join(', ')}</Text> : null}
      {carried?.from && (carried.from.finishedAt !== null || carried.from.commit) ? <Text variant="meta" testID="review-try-it:carried" style={styles.quiet}>
        {carried.from.finishedAt === null ? null : t('reviewWalkthrough.detail.tryIt.carriedFrom', { time: formatAsOfTime(carried.from.finishedAt) })}
        {carried.from.finishedAt !== null && carried.from.commit ? ' · ' : null}
        {carried.from.commit ? <Text variant="meta" style={styles.commit}>{carried.from.commit}</Text> : null}
      </Text> : null}
      {history ? <View style={styles.history} testID="review-try-it:history">
        <View style={styles.historyGlyph}><TryItVerdictGlyph verdict={history.verdict} size={HISTORY_GLYPH} /></View><Text variant="meta" style={styles.quiet}>{t('reviewWalkthrough.detail.round', { round: history.round })}</Text>
        <Text variant="meta" style={styles.arrow}>→</Text>
        <View style={styles.historyGlyph}><TryItVerdictGlyph verdict={expectation.verdict} size={HISTORY_GLYPH} /></View><Text variant="meta" style={styles.quiet}>{t('reviewWalkthrough.detail.round', { round: round! })}</Text>
      </View> : null}
    </View>
    {open || timeMs === undefined ? null : props.pictured ? <View style={styles.picture}>
      {props.picture ? <Image source={{ uri: props.picture }} style={[StyleSheet.absoluteFill, carried ? styles.pictureKept : null]} resizeMode="cover" accessible={false} /> : null}
      <Text variant="micro" style={styles.pictureTime}>{formatPlaybackTime(timeMs / 1000)}</Text>
    </View> : <Text variant="meta" style={styles.time}>{formatPlaybackTime(timeMs / 1000)}</Text>}
  </HappierPressable>;
});

function Steps(props: Readonly<{
  expectation: TryItExpectation; reviewerId: string; step: ReviewTryItStepResultV1;
  onSelectStep: (step: ReviewTryItStepResultV1) => void; onSelectAttempt: (attempt: number) => void;
  recordingId: string | null; idle: readonly TryItIdle[]; playback: TryItPlayback;
  stacked: boolean; reveals: boolean;
}>) {
  const result = props.expectation.results.find(item => item.tester.rowId === props.reviewerId);
  const attempt = props.step.attempt;
  const steps = React.useMemo(() => result ? attempt === result.attempts.at(-1) ? result.steps : readAttempt(result, attempt) : [], [attempt, result]);
  const skipsIdle = React.useSyncExternalStore(props.playback.subscribe, () => props.playback.read().skipsIdle, () => true);
  if (!result) return null;
  return <View style={styles.steps}>
    {result.attempts.length > 1 ? <View style={styles.attempts}><SegmentedTabBar role="radiogroup" compact segmentSizing="content" testIDPrefix="review-try-it:attempt"
      accessibilityLabel={tryItExpectationTitle(props.expectation)} activeTabId={String(attempt)} onSelectTab={id => props.onSelectAttempt(Number(id))}
      tabs={result.attempts.map(number => ({ id: String(number), label: t('reviewWalkthrough.detail.tryIt.attempt', { number }) }))} /></View> : null}
    {steps.map((step, index) => {
      const moment = readTryItMoment(result.tester.report, step);
      const skipped = index > 0 && skipsIdle && moment?.recording.recordingId === props.recordingId ? props.idle.find(part => part.toMs === moment.startMs) : undefined;
      return <React.Fragment key={`${step.stepId}:${step.occurrence}`}>
        {skipped ? <IdleLine idle={skipped} stacked={props.stacked} /> : null}
        <StepRow step={step} current={sameTryItStep(step, props.step)} atMs={moment?.atMs} stacked={props.stacked} reveals={props.reveals} onPress={props.onSelectStep} />
      </React.Fragment>;
    })}
  </View>;
}

/** Lab `q-cut`: playing passes over this stretch; the recording keeps it. */
function IdleLine(props: Readonly<{ idle: TryItIdle; stacked: boolean }>) {
  const { theme } = useUnistyles();
  return <View style={[styles.idle, props.stacked ? styles.idleStacked : null]} testID="review-try-it:idle-skipped">
    <Icon name="scissors" size={11} color={theme.colors.text.tertiary} />
    <Text variant="meta" style={styles.time}>{t('reviewWalkthrough.detail.tryIt.idleSkipped', { duration: formatRunDuration(props.idle.toMs - props.idle.fromMs) })}</Text>
  </View>;
}

export function readAttempt(result: TryItResult, attempt: number): readonly ReviewTryItStepResultV1[] {
  const first = result.steps[0]!;
  return result.tester.report.steps.filter(step => step.scenarioId === first.scenarioId && step.targetId === first.targetId
    && step.row === first.row && step.attempt === attempt);
}

const StepRow = React.memo(function StepRow(props: Readonly<{ step: ReviewTryItStepResultV1; current: boolean; atMs: number | undefined; stacked: boolean; reveals: boolean;
  onPress: (step: ReviewTryItStepResultV1) => void }>) {
  const { current, step } = props;
  const ink = tryItVerdictInk(step.verdict);
  const rowStyle = useRowStyle();
  const row = React.useRef<{ scrollIntoView?: (options: Readonly<{ block: 'nearest' }>) => void } | null>(null);
  const revealed = current && props.reveals;
  React.useEffect(() => { if (revealed) row.current?.scrollIntoView?.({ block: 'nearest' }); }, [revealed]);
  return <HappierPressable testID={`review-try-it:step:${step.stepId}`} selected={current} current={current ? true : undefined}
    controlRef={node => { row.current = node as typeof row.current; }} onPress={() => props.onPress(step)} style={state => [rowStyle(state, current), props.stacked ? styles.touchStep : null]}>
    <View style={styles.glyph}>{ink ? <View style={[styles.dot, step.verdict === 'failed' ? styles.dotFailed : styles.dotBlocked]} /> : null}</View>
    <Text variant="body" emphasis={current ? ink ? 'semiBold' : 'medium' : undefined} style={[styles.words, current ? styles.title : styles.quiet, ink]}>{step.title}</Text>
    {props.atMs === undefined ? null : <Text variant="meta" style={styles.time}>{formatPlaybackTime(props.atMs / 1000)}</Text>}
  </HappierPressable>;
});

function useRowStyle() {
  const { theme } = useUnistyles();
  return (state: HappierPressableStyleState, current: boolean) => [styles.row,
    current ? styles.current : state.pressed || state.hovered ? styles.hovered : null,
    focusRingStyle({ focused: state.focused, color: theme.colors.border.focus })];
}

const styles = StyleSheet.create(theme => ({
  outline: { padding: theme.space.s10, gap: theme.space.s8 },
  group: { gap: theme.space.s2 },
  groupTitle: { color: theme.colors.text.secondary, paddingHorizontal: theme.space.s10, paddingTop: theme.space.s8, paddingBottom: theme.space.s4 },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s10, paddingHorizontal: theme.space.s10, paddingVertical: theme.space.s4,
    borderRadius: theme.borderRadius.md },
  expectation: { paddingVertical: theme.space.s8 },
  // Its steps follow close under it.
  expectationOpen: { paddingBottom: theme.space.s4 },
  touchRow: { paddingVertical: theme.space.s10 },
  touchStep: { paddingVertical: 9 },
  hovered: { backgroundColor: theme.colors.surface.hover },
  current: { backgroundColor: theme.colors.surface.selected },
  glyph: { width: GLYPH_COLUMN, height: 20, alignItems: 'center', justifyContent: 'center' },
  words: { flex: 1, minWidth: 0 },
  title: { color: theme.colors.text.primary },
  quiet: { color: theme.colors.text.secondary },
  commit: { ...Typography.mono(), color: theme.colors.text.secondary },
  history: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4, minHeight: 20 },
  historyGlyph: { width: 18, alignItems: 'center' },
  arrow: { color: theme.colors.text.tertiary, marginHorizontal: theme.space.s2 },
  // Lab `rt-thumb old`.
  pictureKept: { opacity: 0.5 },
  time: { color: theme.colors.text.tertiary, fontVariant: ['tabular-nums'], lineHeight: 20 },
  steps: { paddingBottom: theme.space.s8 },
  idle: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6, paddingLeft: GLYPH_COLUMN + theme.space.s20, paddingRight: theme.space.s10, paddingVertical: 1 },
  idleStacked: { paddingVertical: 5 },
  attempts: { paddingLeft: GLYPH_COLUMN + theme.space.s20, paddingBottom: theme.space.s4 },
  dot: { width: 6, height: 6, borderRadius: 3 },
  dotFailed: { backgroundColor: theme.colors.state.danger.foreground },
  dotBlocked: { backgroundColor: theme.colors.state.attention.foreground },
  picture: { ...PICTURE, borderRadius: theme.borderRadius.sm, overflow: 'hidden', backgroundColor: theme.colors.surface.inset,
    borderWidth: StyleSheet.hairlineWidth, borderColor: theme.colors.border.default },
  pictureTime: { position: 'absolute', right: 3, bottom: 3, paddingHorizontal: theme.space.s4, borderRadius: 4, overflow: 'hidden',
    color: theme.colors.overlay.foreground, backgroundColor: theme.colors.overlay.scrim, fontVariant: ['tabular-nums'] },
}));
