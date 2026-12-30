import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { useWidgetPresentation } from '@happier-dev/plugin-ui';
import type { UsageHowYouWork } from '@happier-dev/protocol/usage/resolveUsageHowYouWork';
import { resolveUsageCalendarInstant } from '@happier-dev/protocol/usage/usageCalendar';
import { HappierDataMetric, IntervalTimeline } from '@happier-dev/plugin-ui/presentation';
import { useWidgetFrameBodyCaption } from '@/components/widgets/frame/widgetFrameBodyCaption';
import { WidgetFrameBodyRowsContext } from '@/components/widgets/frame/widgetFrameBody';
import { resolveWidgetSummaryPictureWidths } from '@/components/widgets/frame/WidgetSummaryPicture';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useAllMachines } from '@/sync/store/hooks';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useWorkflowReferenceTitles } from '@/components/workflows/presentation/workflowReferenceOptions';
import { useSessionRecordingVisibility } from '@/hooks/session/useSessionListRecordingPrivacy';
import { useSessionContentDemand } from '@/sync/domains/session/useSessionContentDemand';
import { resolveMachineDisplayNames } from '@/utils/sessions/machineDisplayNames';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { getSessionName } from '@/utils/sessions/sessionUtils';
import { t } from '@/text';
import { useUsageAgentColor } from '../usageAccent';
import {
  UsageBodyInsufficient,
  UsageBodyReadFailed,
  isUsageReadFailed,
  UsageBodyReading,
  UsageCoverageLine,
  isUsageReadOutstanding,
  usageAgentTitle,
  useUsagePluginTheme,
  useUsagePageLayoutId,
  useUsageSessionRows,
  type UsageBodyProps,
} from './usageBodyKit';
import {
  formatUsageClockMinutes,
  formatUsageDuration,
  groupUsageTodayLanes,
  presentUsageSchedulePoint,
  readUsageWorkSessionId,
  sumUsageWaitingOnYouMs,
} from './usageHowYouWorkPresentation';
import { LATER_BESIDE_MIN_WIDTH_PX, UsageLaterCoverage, UsageTodayCard, UsageTodayStateBeside } from './UsageTodayCard';
import { useUsageLaterToday, type UsageLaterTodayRead } from './useUsageLaterToday';
import { UsageDayStyleBody } from './UsageChartStyleBodies';
import { usageChartDateLabels } from './usageChartHost';
import { projectUsageMachineTimelineDay } from './usageChartModels';
import { UsagePlanSectionHead } from './plans/UsagePlanParts';
import { useUsageReadsShown } from '../useUsageWidgetResource';

const MINUTE_MS = 60_000;
/** Axis marks every three hours of the day; the timeline drops any that would crowd a neighbour. */
const TICK_STEP_MINUTES = 180;

function hourTicks(clockStartMinutes: number, durationMinutes: number): number[] {
  const ticks: number[] = [];
  const firstTick = (Math.floor(clockStartMinutes / TICK_STEP_MINUTES) + 1) * TICK_STEP_MINUTES;
  for (let minute = firstTick; minute < clockStartMinutes + durationMinutes; minute += TICK_STEP_MINUTES) {
    ticks.push(minute - clockStartMinutes);
  }
  return ticks;
}
/** Below this body width a timeline row cannot place its clock axis; the exact rows remain. */
const PLOT_MIN_WIDTH_PX = 320;
/** One widget body: its Style own-input picks the encoding of the same question. */

function selectMachineDisplayNames(machines: readonly Machine[]): Readonly<Record<string, string>> {
  return Object.fromEntries(resolveMachineDisplayNames(machines));
}

export function UsageParallelWidget(props: UsageBodyProps) {
  const style = props.presentation?.style;
  // Lanes is the declared default at every size; Machine timeline is the retained original.
  if (style !== 'timeline') return <UsageDayStyleBody {...props} style={style === 'dial' ? 'dial' : 'lanes'} />;
  return <UsageParallelWidgetOriginal {...props} />;
}

/**
 * "Today, in parallel": every witnessed busy span and wait of today's work, by machine, on the
 * query's own clock. Agent time (summed per run) and busy clock time (their union) stay separate
 * numbers; a run with no recorded end draws only its start.
 */
function UsageParallelWidgetOriginal(props: UsageBodyProps) {
  const { theme } = useUnistyles();
  const agentColor = useUsageAgentColor();
  const chartTheme = useUsagePluginTheme();
  const presentation = useWidgetPresentation();
  const width = presentation?.geometry?.width;
  const isSessionVisible = useSessionRecordingVisibility();
  // Lanes consume display names, never daemon runtime/presence: select the names so
  // live resource publications cannot re-render the chart.
  const readsShown = useUsageReadsShown();
  const selectedMachineNames = useAllMachines(selectMachineDisplayNames, readsShown);
  const machineNames = React.useMemo(() => new Map(Object.entries(selectedMachineNames)), [selectedMachineNames]);
  const howYouWork = props.slice.howYouWork ?? null;
  const { day, historicalDate } = React.useMemo(() => projectUsageMachineTimelineDay(props.slice), [props.slice]);
  const showsToday = historicalDate === null;
  const dayLabel = historicalDate === null ? null : usageChartDateLabels(props.query).day(historicalDate);
  const runsLabel = dayLabel ?? t('usage.board.howYouWork.parallelRunsLabel');
  const lanes = howYouWork?.intervals?.lanes;
  const sessionIds = React.useMemo(() => day ? (lanes ?? []).flatMap(lane => {
    const id = readUsageWorkSessionId(lane.workId);
    return id === null ? [] : [id];
  }) : [], [lanes, day]);
  const sessions = useUsageSessionRows(props.serverId, sessionIds);
  const sessionTitle = React.useCallback((workId: string) => {
    const sessionId = readUsageWorkSessionId(workId);
    const renderable = sessionId && isSessionVisible({ sessionId, serverId: props.serverId }) ? sessions?.[sessionId] : undefined;
    return renderable ? getSessionName(renderable, props.serverId) : t('usage.board.howYouWork.unnamedRun');
  }, [sessions, isSessionVisible, props.serverId]);
  const layoutId = useUsagePageLayoutId();
  // In a card (plan 07 Today b) the day is one bar per Session on one horizon; the Usage page keeps its Machine lanes.
  const card = React.useContext(WidgetFrameBodyRowsContext) !== null && layoutId === null;
  const groups = React.useMemo(
    () =>
      day && lanes && !card
        ? groupUsageTodayLanes(lanes, day, {
            session: sessionTitle,
            machine: (machineId) =>
              (machineId ? machineNames.get(machineId) : undefined) ??
              t('usage.board.howYouWork.unknownMachine'),
            agent: (agentId) => usageAgentTitle(agentId),
            agentColor,
            waitColor: theme.colors.state.warning.foreground,
          })
        : [],
    [card, day, lanes, sessionTitle, machineNames, theme, agentColor],
  );
  const intervals = React.useMemo(
    () => groups.flatMap((group) => group.intervals),
    [groups],
  );
  const timeZoneOffsetMinutes = props.slice.shownQuery?.timeZoneOffsetMinutes ?? props.query.timeZoneOffsetMinutes;
  // A card reads the schedule only where its picture has the width to draw it.
  const laterShown = showsToday && props.query.session === null && layoutId !== 'overview' && layoutId !== 'coach'
    && (!card || (resolveWidgetSummaryPictureWidths(presentation, theme.space.s16).picture ?? 0) >= LATER_BESIDE_MIN_WIDTH_PX);
  const later = useUsageLaterToday(props.serverId, timeZoneOffsetMinutes, laterShown);
  const { serverId } = props;
  const { query } = props;
  const askedSessions = React.useMemo(() => query.session === null ? null : [query.session].flat(), [query.session]);
  const presentationActive = useLayoutPresentationActive();
  const shownSessions = React.useMemo(() => {
    const ids = new Set<string>();
    // A card draws no lanes here: it names the Sessions it draws itself.
    for (const interval of intervals) {
      if (!interval.track) continue;
      const sessionId = readUsageWorkSessionId(interval.track);
      if (sessionId !== null && isSessionVisible({ sessionId, serverId })) ids.add(sessionId);
    }
    return [...ids].map(sessionId => ({ sessionId, serverId }));
  }, [intervals, isSessionVisible, serverId]);
  useSessionContentDemand(shownSessions, {
    tag: 'usage.parallel.sessionNames', hydrate: 'unsettled', contentDemand: 'list-display', active: presentationActive,
  });
  // On the Usage page Later today stands above the day; a card sets it beside the day where there is room.
  const laterToday = laterShown && !card ? <UsageLaterToday later={later} testID={`${props.testID}.laterToday`} /> : null;
  const withLater = (dayBody: React.ReactNode) => card
    ? <UsageTodayStateBeside later={later} timeZoneOffsetMinutes={timeZoneOffsetMinutes} testID={`${props.testID}.laterToday`}>{dayBody}</UsageTodayStateBeside>
    : <>{laterToday}{dayBody}</>;
  // The card is titled Today, so its caption says only the peak; the Usage page says it in its metrics.
  useWidgetFrameBodyCaption(!card && day && day.maxParallel > 1
    ? t('usage.board.howYouWork.peakAtOnce', { count: day.maxParallel }) : null);
  const emptyTitle = showsToday ? t('usage.board.howYouWork.noRunsToday') : t('usage.board.charts.dayEmptyTitle');
  const emptyReason = showsToday ? t('usage.board.howYouWork.noRunsTodayReason') : t('usage.board.charts.dayEmptyReason');
  // A quiet day in a card is the empty scene (lab: "Nothing has run today"); the Usage page says it in one line.
  const nothingRan = card
    ? <SurfaceStateCard testID={`${props.testID}.nothingRan`} kind="empty" replacesContent
      title={emptyTitle} reason={emptyReason} />
    : <UsageBodyInsufficient testID={`${props.testID}.nothingRan`} title={emptyTitle} />;
  if (!day) {
    // Pending reads keep the timeline in its existing loading state.
    if (isUsageReadOutstanding(props.slice, ['how_you_work']) || isUsageReadOutstanding(props.slice, ['accounting']))
      return <View style={styles.body}>{withLater(
        <UsageBodyReading testID={`${props.testID}.loading`} waitingOn={{ slice: props.slice, sources: ['how_you_work'] }} />)}
      </View>;
    if (isUsageReadFailed(props.slice, ['how_you_work', 'accounting']))
      return <View style={styles.body}>{withLater(
        <UsageBodyReadFailed slice={props.slice} sources={['how_you_work', 'accounting']} testID={props.testID} onRetry={props.model.refresh} />)}
      </View>;
    // The day's usage says nothing ran: a quiet day, not a day this device cannot read (U7b D-1).
    if (props.slice.accounting?.totals.eventCount === 0)
      return <View style={styles.body}>{withLater(nothingRan)}</View>;
    return <View style={styles.body}>
      {withLater(<UsageBodyInsufficient
        testID={`${props.testID}.empty`}
        title={showsToday ? t('usage.board.howYouWork.parallelUnknownTitle') : t('usage.board.charts.needsDataTitle')}
        reason={showsToday ? t('usage.board.howYouWork.parallelUnknownReason') : emptyReason}
      />)}
    </View>;
  }
  const unknownEnds = howYouWork?.intervals?.unknownEndCount ?? 0;
  // A Session that has not been recorded yet says which Session it is, not what else the card is filtered to.
  const unfiltered = [query.agents, query.machines, query.projects, query.sources, query.modelIds, query.workspaceIds, query.backendModes]
    .every(values => values.length === 0) && !query.execution;
  if (card) return <View style={styles.body} testID={`${props.testID}.parallel`}>
    <UsageTodayCard day={day} dayLabel={dayLabel} lanes={lanes ?? NO_LANES} workingSessionIds={unfiltered ? askedSessions : sessionIds} countsWorking={unfiltered} serverId={serverId}
      timeZoneOffsetMinutes={timeZoneOffsetMinutes} sessionTitle={sessionTitle} later={later} unknownEnds={unknownEnds}
      empty={nothingRan} beside={withLater} testID={props.testID} />
    <UsageCoverageLine testID={`${props.testID}.coverage`} slice={props.slice} sources={['how_you_work']} onRetry={props.model.refresh} />
  </View>;
  const dayStartMs = resolveUsageCalendarInstant(day.startMs, timeZoneOffsetMinutes).bucketStartMs;
  const clockStartMinutes = (day.startMs - dayStartMs) / MINUTE_MS;
  const domain = { start: 0, end: (day.endMs - day.startMs) / MINUTE_MS };
  const timeline = <>
    {groups.length === 0 ? (
      <UsageBodyInsufficient
        testID={`${props.testID}.idle`}
        replacesContent={false}
        title={emptyTitle}
      />
    ) : (
      <IntervalTimeline
          testID={`${props.testID}.lanes`}
          theme={chartTheme}
          layout="lanes"
          label={runsLabel}
          laneLabel={t('usage.board.howYouWork.machineLabel')}
          intervals={intervals}
          domain={domain}
          ticks={hourTicks(clockStartMinutes, domain.end)}
          startLabel={t('usage.board.howYouWork.started')}
          endLabel={t('usage.board.howYouWork.ended')}
          unknownLabel={t('usage.board.howYouWork.notRecorded')}
          formatValue={(minutes) => formatUsageClockMinutes(clockStartMinutes + minutes)}
          size={
            width !== undefined && width < PLOT_MIN_WIDTH_PX ? 'tile' : 'full'
          }
        />
    )}
  </>;
  return (
    <View style={styles.body} testID={`${props.testID}.parallel`}>
      <View style={styles.metrics}>
        <HappierDataMetric
          theme={chartTheme}
          label={dayLabel ?? t('usage.board.howYouWork.agentTimeToday')}
          value={formatUsageDuration(day.agentTimeMs)}
          testID={`${props.testID}.agentTime`}
          size="stat"
          showLabel
          comparison={{
            value: formatUsageDuration(day.elapsedBusyMs),
            label: t('usage.board.howYouWork.ofClockTime'),
            meaning: 'neutral',
          }}
        />
        <HappierDataMetric
          theme={chartTheme}
          label={t('usage.board.howYouWork.waitingOnYou')}
          value={formatUsageDuration(sumUsageWaitingOnYouMs(groups))}
          testID={`${props.testID}.waiting`}
          size="stat"
          showLabel
        />
        <HappierDataMetric
          theme={chartTheme}
          label={t('usage.board.howYouWork.peakParallel')}
          value={day.maxParallel}
          testID={`${props.testID}.peak`}
          size="stat"
          showLabel
          comparison={{
            value: formatUsageDuration(day.parallelBusyMs),
            label: t('usage.board.howYouWork.withTwoOrMore'),
            meaning: 'neutral',
          }}
        />
      </View>
      {withLater(timeline)}
      {unknownEnds > 0 ? (
        <UsageBodyInsufficient
          testID={`${props.testID}.unknownEnds`}
          replacesContent={false}
          title={t('usage.board.howYouWork.unknownEnds', {
            count: unknownEnds,
          })}
          reason={t('usage.board.howYouWork.unknownEndsReason')}
        />
      ) : null}
      <UsageCoverageLine
        testID={`${props.testID}.coverage`}
        slice={props.slice}
        sources={['how_you_work']}
        onRetry={props.model.refresh}
      />
    </View>
  );
}

/** The body's gap between its parts. */
const BODY_GAP_PX = 16;
const NO_LANES: NonNullable<UsageHowYouWork['intervals']>['lanes'] = [];
const DAY_CLOCK = { start: 0, end: 24 * 60 };

/** The Usage page's Later today: every run still ahead, on the whole day's clock. */
function UsageLaterToday(props: Readonly<{ later: UsageLaterTodayRead; testID: string }>) {
  const { enabled, read, points } = props.later;
  const workflowRefs = React.useMemo(() => points.flatMap(({ set }) => set.name === null && set.target?.kind === 'workflow'
    ? [set.target.ref] : []), [points]);
  const resolveWorkflowTitle = useWorkflowReferenceTitles(workflowRefs, enabled && read.status === 'ready');
  const intervals = React.useMemo(() => points.map(point => presentUsageSchedulePoint(point, resolveWorkflowTitle)), [points, resolveWorkflowTitle]);
  const chartTheme = useUsagePluginTheme();
  const title = t('usage.board.howYouWork.laterToday');
  if (!enabled) return null;
  if (read.status !== 'ready') return <UsageLaterCoverage later={props.later} testID={`${props.testID}.coverage`} />;
  if (points.length === 0) return null;
  return <View testID={props.testID}>
    <UsagePlanSectionHead title={title} />
    <IntervalTimeline theme={chartTheme} label={title} size="inline" intervals={intervals}
      domain={DAY_CLOCK} formatValue={minutes => formatUsageClockMinutes(Math.floor(minutes))} testID={`${props.testID}.marks`} />
  </View>;
}

const styles = StyleSheet.create(() => ({
  body: { gap: BODY_GAP_PX, minWidth: 0 },
  metrics: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    columnGap: 32,
    rowGap: 12,
  },
}));
