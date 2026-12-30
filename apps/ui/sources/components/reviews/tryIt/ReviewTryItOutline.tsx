import * as React from 'react';
import { Image, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPressable, joinHappierFacts, type HappierPressableStyleState } from '@happier-dev/plugin-ui/presentation';
import type { ReviewTryItStepResultV1, ReviewTryItVerdictV1 } from '@happier-dev/protocol/reviews/reviewTryItV1';

import { formatRunDuration } from '@/components/projects/projectSetup/projectScriptPresentation';
import { Icon } from '@/components/ui/icons/Icon';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { Text } from '@/components/ui/text/Text';
import { formatPlaybackTime } from '@/components/workspaces/files/file/filePageMediaFacts';
import { withVideoFrameSource } from '@/components/workspaces/files/file/videoFrameAccess';
import { t } from '@/text';

import type { TryItPlayback } from './tryItPlayback';
import { readTryItMoment, sameTryItStep, TRY_IT_VERDICT_ORDER, tryItDisagrees, tryItKeyStep, type TryItExpectation, type TryItIdle, type TryItResult } from './tryItReport';
import { TryItVerdictGlyph, tryItVerdictInk } from './tryItVerdict';

/** Lab `q-tw`: a picture of the moment beside its expectation. */
const PICTURE = { width: 64, height: 40 } as const;
const GLYPH_COLUMN = 18;

const GROUP_KEYS = {
  failed: 'reviewWalkthrough.detail.tryIt.groupFailed',
  could_not_do: 'reviewWalkthrough.detail.tryIt.groupBlocked',
  not_run: 'reviewWalkthrough.detail.tryIt.groupNotRun',
  passed: 'reviewWalkthrough.detail.tryIt.groupPassed',
} as const satisfies Record<ReviewTryItVerdictV1, string>;
const SAW_KEYS = {
  failed: 'reviewWalkthrough.detail.tryIt.sawFail',
  could_not_do: 'reviewWalkthrough.detail.tryIt.sawBlocked',
  not_run: 'reviewWalkthrough.detail.tryIt.sawNotRun',
  passed: 'reviewWalkthrough.detail.tryIt.sawPass',
} as const satisfies Record<ReviewTryItVerdictV1, string>;

/** The recording's own frames at the given moments, read once by a decoder of their own. */
export function useTryItPictures(uri: string | null, timesKey: string): ReadonlyMap<number, string> {
  const [pictures, setPictures] = React.useState<ReadonlyMap<number, string>>(NO_PICTURES);
  React.useEffect(() => {
    setPictures(NO_PICTURES);
    if (!uri || !timesKey) return;
    const lifetime = new AbortController();
    void withVideoFrameSource(uri, async controls => {
      const next = new Map<number, string>();
      for (const timeMs of timesKey.split(',').map(Number)) {
        const frame = await controls.readFrame({ timeSeconds: timeMs / 1000, width: PICTURE.width * 2, signal: lifetime.signal });
        next.set(timeMs, frame.uri);
      }
      if (!lifetime.signal.aborted) setPictures(next);
    }, lifetime.signal).catch(() => undefined);
    return () => lifetime.abort();
  }, [timesKey, uri]);
  return pictures;
}
const NO_PICTURES: ReadonlyMap<number, string> = new Map();

/** The moment each expectation is pictured at, and those pictures: read once, however many outlines draw them. */
export function useTryItOutlinePictures(expectations: readonly TryItExpectation[], reviewerId: string, recordingId: string | null, mediaUri: string | null) {
  const times = React.useMemo(() => {
    const byKey = new Map<string, number>();
    for (const expectation of expectations) {
      const result = expectation.results.find(item => item.tester.rowId === reviewerId);
      const moment = result && readTryItMoment(result.tester.report, tryItKeyStep(result));
      if (moment && moment.recording.recordingId === recordingId) byKey.set(expectation.key, moment.atMs);
    }
    return byKey;
  }, [expectations, recordingId, reviewerId]);
  const pictures = useTryItPictures(mediaUri, React.useMemo(() => [...new Set(times.values())].sort((a, b) => a - b).join(','), [times]));
  return React.useMemo(() => ({ times, pictures, pictured: mediaUri !== null }), [mediaUri, pictures, times]);
}

/** What was tried and where the person stands: expectations, what needs them first; the open one shows its steps. */
export const ReviewTryItOutline = React.memo(function ReviewTryItOutline(props: Readonly<{
  expectations: readonly TryItExpectation[];
  /** The tester whose recording is on screen. */
  reviewerId: string;
  openKey: string;
  step: ReviewTryItStepResultV1;
  pictures: ReturnType<typeof useTryItOutlinePictures>;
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
}>) {
  const { expectations, openKey, reviewerId } = props;
  const { pictured, pictures, times } = props.pictures;
  return <View style={styles.outline} testID="review-try-it:outline">
    {TRY_IT_VERDICT_ORDER.map(verdict => {
      const group = expectations.filter(expectation => expectation.verdict === verdict);
      return group.length === 0 ? null : <View key={verdict} style={styles.group} testID={`review-try-it:group:${verdict}`}>
        <Text variant="meta" emphasis="medium" accessibilityRole="header" style={styles.groupTitle}>{t(GROUP_KEYS[verdict], { count: group.length })}</Text>
        {group.map(expectation => {
          const open = expectation.key === openKey;
          const timeMs = times.get(expectation.key);
          return <React.Fragment key={expectation.key}>
            <ExpectationRow expectation={expectation} open={open} timeMs={timeMs} picture={timeMs === undefined ? undefined : pictures.get(timeMs)}
              pictured={pictured} stacked={props.stacked} onPress={props.onSelectExpectation} />
            {open ? <Steps expectation={expectation} reviewerId={reviewerId} step={props.step} onSelectStep={props.onSelectStep}
              onSelectAttempt={props.onSelectAttempt} recordingId={props.recordingId} idle={props.idle} playback={props.playback} stacked={props.stacked} reveals={props.reveals} /> : null}
          </React.Fragment>;
        })}
      </View>;
    })}
  </View>;
});

export function tryItExpectationTitle(expectation: Pick<TryItExpectation, 'title' | 'row'>): string {
  return joinHappierFacts(expectation.title, expectation.row);
}

const ExpectationRow = React.memo(function ExpectationRow(props: Readonly<{
  expectation: TryItExpectation; open: boolean; timeMs: number | undefined; picture: string | undefined; pictured: boolean; stacked: boolean; onPress: (key: string) => void;
}>) {
  const { expectation, open, stacked, timeMs } = props;
  const rowStyle = useRowStyle();
  return <HappierPressable testID={`review-try-it:expectation:${expectation.scenarioId}`} expanded={open}
    accessibilityLabel={joinHappierFacts(tryItExpectationTitle(expectation), t(GROUP_KEYS[expectation.verdict], { count: 1 }))}
    onPress={() => props.onPress(expectation.key)} style={state => [rowStyle(state, false), styles.expectation, open ? styles.expectationOpen : null, stacked ? styles.touchRow : null]}>
    <View style={styles.glyph}><TryItVerdictGlyph verdict={expectation.verdict} /></View>
    <View style={styles.words}>
      <Text variant="body" emphasis={open ? 'semiBold' : undefined} style={styles.title}>{tryItExpectationTitle(expectation)}</Text>
      {tryItDisagrees(expectation) ? <Text variant="meta" style={styles.quiet}>{expectation.results.map(result =>
        t(SAW_KEYS[result.verdict], { name: result.tester.name })).join(', ')}</Text> : null}
    </View>
    {open || timeMs === undefined ? null : props.pictured ? <View style={styles.picture}>
      {props.picture ? <Image source={{ uri: props.picture }} style={StyleSheet.absoluteFill} resizeMode="cover" accessible={false} /> : null}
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
