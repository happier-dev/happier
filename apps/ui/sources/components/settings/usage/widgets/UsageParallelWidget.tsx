import * as React from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { fitWidgetBodyRows, useWidgetPresentation } from '@happier-dev/plugin-ui';
import { resolveUsageCalendarInstant } from '@happier-dev/protocol/usage/usageCalendar';
import {
  HAPPIER_DATA_METRICS,
  HappierDataMetric,
  IntervalTimeline,
  UsageChartKey,
} from '@happier-dev/plugin-ui/presentation';
import { useWidgetFrameBodyCaption } from '@/components/widgets/frame/widgetFrameBodyCaption';
import { useWidgetBodyRowHeight, WidgetFrameBodyRowsContext } from '@/components/widgets/frame/widgetFrameBody';
import { useWidgetSummaryHeightPx, WidgetSummary } from '@/components/widgets/frame/WidgetSummary';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useActiveServerAccountScopeLifetime, useAllMachines } from '@/sync/store/hooks';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useWorkflowTriggerSets } from '@/components/workflows/triggers/useWorkflowTriggerSets';
import { projectScheduledWorkflowRows } from '@/components/workflows/triggers/scheduledWorkflowRows';
import { useWorkflowReferenceTitles } from '@/components/workflows/presentation/workflowReferenceOptions';
import { useSessionListRuntimeDeadlineNowMs } from '@/hooks/session/sessionListRuntimeClock';
import { useHostActivelyViewed } from '@/utils/runtime/useHostActivelyViewed';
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
  UsageShowAllRows,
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
  selectUsageLaterToday,
  readUsageWorkSessionId,
  sumUsageWaitingOnYouMs,
} from './usageHowYouWorkPresentation';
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
/** Today b: on a wide card Later today is a column beside the day, about a quarter of the body (lab widgets2 todayB). */
const LATER_COLUMN_SHARE = 0.27;
/** Below this column width a run's name and time cannot stand in Later today; the card is the day so far. */
const LATER_COLUMN_MIN_WIDTH_PX = 150;

/** At this card width the Agents' key stands beside the figure; below it, under it (lab Home widgets, Today). */
const KEY_BESIDE_MIN_WIDTH_PX = 640;

/** One body per widget: its Style own-input picks the encoding of the same question. */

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
  const width = useWidgetPresentation()?.geometry?.width;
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
  const groups = React.useMemo(
    () =>
      day && lanes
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
    [day, lanes, sessionTitle, machineNames, theme, agentColor],
  );
  const intervals = React.useMemo(
    () => groups.flatMap((group) => group.intervals),
    [groups],
  );
  const timeZoneOffsetMinutes = props.slice.shownQuery?.timeZoneOffsetMinutes ?? props.query.timeZoneOffsetMinutes;
  const layoutId = useUsagePageLayoutId();
  // In a card (plan 07 Today b) the day is one bar per Session, named beside it, the latest start on top; the
  // Usage page keeps its Machine lanes.
  const rows = React.useContext(WidgetFrameBodyRowsContext);
  const card = rows !== null && layoutId !== 'overview' && layoutId !== 'coach';
  const [expanded, setExpanded] = React.useState(false);
  const bySession = React.useMemo(() => {
    if (!card) return null;
    const firstStart = new Map<string, number>();
    // A lane is named by its Session; two Sessions with one name ("Untitled session") take an ordinal, never one bar.
    const laneBySession = new Map<string, string>();
    const named = new Map<string, number>();
    const laneOf = (track: string) => {
      const session = readUsageWorkSessionId(track) ?? track;
      let lane = laneBySession.get(session);
      if (lane === undefined) {
        const title = sessionTitle(track);
        const ordinal = (named.get(title) ?? 0) + 1;
        named.set(title, ordinal);
        lane = ordinal === 1 ? title : `${title} ${ordinal}`;
        laneBySession.set(session, lane);
      }
      return lane;
    };
    const drawn = intervals.map((interval) => {
      const lane = laneOf(interval.track ?? interval.id);
      firstStart.set(lane, Math.min(firstStart.get(lane) ?? Infinity, interval.start ?? Infinity));
      return { ...interval, lane };
    });
    const order = [...firstStart.entries()].sort((a, b) => b[1] - a[1]).map(([lane]) => lane);
    const rank = new Map(order.map((lane, index) => [lane, index]));
    return { order, intervals: drawn.sort((a, b) => rank.get(a.lane)! - rank.get(b.lane)!) };
  }, [card, intervals, sessionTitle]);
  // A bar is one caption line, not a list row: the card fits bars, the summary above them and the axis and Details
  // under them in its body rows, measured in those rows.
  const rowPx = useWidgetBodyRowHeight();
  const summaryPx = useWidgetSummaryHeightPx(card ? { unit: true, sentence: (day?.maxParallel ?? 0) > 1, hairline: false } : null);
  // Whose work the day was: each Agent's own time, in its colour, the longest first.
  const agentKey = React.useMemo(() => {
    if (!card) return [];
    const byAgent = new Map<string, { minutes: number; color: string }>();
    for (const interval of intervals) {
      if (interval.pattern === 'hatched' || !interval.annotation || interval.start === null || interval.end === null) continue;
      const held = byAgent.get(interval.annotation);
      byAgent.set(interval.annotation, { minutes: (held?.minutes ?? 0) + interval.end - interval.start, color: interval.color ?? '' });
    }
    return [...byAgent].sort((a, b) => b[1].minutes - a[1].minutes).map(([label, { minutes, color }]) => ({
      id: label, label, value: formatUsageDuration(minutes * MINUTE_MS), swatch: { kind: 'dot' as const, color } }));
  }, [card, intervals]);
  const keyBeside = width !== undefined && width >= KEY_BESIDE_MIN_WIDTH_PX;
  const captionStepPx = chartTheme.typography.caption.lineHeight + HAPPIER_DATA_METRICS.blockGapPx;
  // In a card, the bars and Later today share the card's rows (review 10.8), measured in caption lines (a run is its name
  // over its time); the Usage page has the rest.
  const laterUnits = { head: (BODY_GAP_PX + captionStepPx) / rowPx, run: 2 * captionStepPx / rowPx, fold: captionStepPx / rowPx };
  // A wide card keeps Later today in a column beside the day, however busy the day is (U7b D-8). A narrow card keeps its
  // compact fold under the day (plan 07 Today b): the bars leave it its head and fold, and its runs take what the bars leave.
  const laterBeside = card && width !== undefined && width * LATER_COLUMN_SHARE >= LATER_COLUMN_MIN_WIDTH_PX
    && width * (1 - LATER_COLUMN_SHARE) >= PLOT_MIN_WIDTH_PX;
  const laterShown = showsToday && props.query.session === null && layoutId !== 'overview' && layoutId !== 'coach';
  const later = useUsageLaterToday(props.serverId, timeZoneOffsetMinutes, laterShown);
  const laterUnder = card && !laterBeside && later.draws ? laterUnits.head + laterUnits.fold : 0;
  const fit = bySession === null || rows === null ? null
    : fitWidgetBodyRows({ count: bySession.order.length, allowance: rows - laterUnder,
      rowHeight: (chartTheme.typography.caption.lineHeight + HAPPIER_DATA_METRICS.laneTrackGapPx) / rowPx,
      leadingHeight: (summaryPx + (agentKey.length === 0 || keyBeside ? 2 : 3) * captionStepPx) / rowPx, overflowHeight: captionStepPx / rowPx });
  const shownIntervals = React.useMemo(() => {
    if (bySession === null || fit === null || expanded || fit.count >= bySession.order.length) return bySession?.intervals ?? intervals;
    const shown = new Set(bySession.order.slice(0, fit.count));
    return bySession.intervals.filter((interval) => shown.has(interval.lane));
  }, [bySession, fit?.count, expanded, intervals]);
  const { serverId } = props;
  const presentationActive = useLayoutPresentationActive();
  const shownSessions = React.useMemo(() => {
    const ids = new Set<string>();
    for (const interval of shownIntervals) {
      if (!interval.track) continue;
      const sessionId = readUsageWorkSessionId(interval.track);
      if (sessionId !== null && isSessionVisible({ sessionId, serverId })) ids.add(sessionId);
    }
    return [...ids].map(sessionId => ({ sessionId, serverId }));
  }, [shownIntervals, isSessionVisible, serverId]);
  useSessionContentDemand(shownSessions, {
    tag: 'usage.parallel.sessionNames', hydrate: 'unsettled', contentDemand: 'list-display', active: presentationActive,
  });
  // Under the bars Later today has the rows they leave; under a state scene, only its head and fold.
  const laterToday = laterShown
    ? <UsageLaterToday later={later} timeZoneOffsetMinutes={timeZoneOffsetMinutes} units={laterUnits}
      allowance={!card ? null : laterBeside ? rows : laterUnder + (day && groups.length > 0 ? fit?.remaining ?? 0 : 0)}
      fromNow={card} {...(laterBeside ? { style: styles.splitLater } : {})} testID={`${props.testID}.laterToday`} /> : null;
  // What the day says, with Later today beside it in a wide card (with nothing scheduled the day has the whole width),
  // under it in a narrow one, and above it on the Usage page.
  const withLater = (dayBody: React.ReactNode) => laterBeside
    ? <View style={styles.split}><View style={styles.splitDay}>{dayBody}</View>{laterToday}</View>
    : card ? <>{dayBody}{laterToday}</> : <>{laterToday}{dayBody}</>;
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
  if (card && groups.length === 0) return <View style={styles.body}>{withLater(nothingRan)}</View>;
  const dayStartMs = resolveUsageCalendarInstant(day.startMs, timeZoneOffsetMinutes).bucketStartMs;
  const clockStartMinutes = (day.startMs - dayStartMs) / MINUTE_MS;
  // A card's day starts at the hour of its first run, so a morning's work is not a sliver at the right of an empty night.
  const firstMinute = card ? Math.min(...shownIntervals.map(interval => interval.start ?? Infinity)) : 0;
  const domain = { start: Number.isFinite(firstMinute) ? Math.max(0, Math.floor((clockStartMinutes + firstMinute) / 60) * 60 - clockStartMinutes) : 0,
    end: (day.endMs - day.startMs) / MINUTE_MS };
  const unknownEnds = howYouWork?.intervals?.unknownEndCount ?? 0;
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
          laneLabel={card ? t('usage.board.howYouWork.sessionLabel') : t('usage.board.howYouWork.machineLabel')}
          intervals={shownIntervals}
          domain={domain}
          ticks={hourTicks(clockStartMinutes, domain.end).filter(tick => tick > domain.start)}
          {...(card ? { laneLabelPlacement: 'beside' as const } : {})}
          startLabel={t('usage.board.howYouWork.started')}
          endLabel={t('usage.board.howYouWork.ended')}
          unknownLabel={t('usage.board.howYouWork.notRecorded')}
          formatValue={(minutes) => formatUsageClockMinutes(clockStartMinutes + minutes)}
          size={
            width !== undefined && width * (laterBeside ? 1 - LATER_COLUMN_SHARE : 1) < PLOT_MIN_WIDTH_PX ? 'tile' : 'full'
          }
        />
    )}
    {bySession !== null && fit !== null ? <UsageShowAllRows label={runsLabel}
      total={bySession.order.length} hidden={bySession.order.length - fit.count} expanded={expanded}
      onToggle={() => setExpanded(current => !current)} testID={`${props.testID}.overflow`} /> : null}
  </>;
  return (
    <View style={styles.body} testID={`${props.testID}.parallel`}>
      {card ? <View style={keyBeside ? styles.lead : styles.leadStacked}>
        <View style={keyBeside ? styles.leadFigure : null}><WidgetSummary testID={`${props.testID}.summary`} figure={formatUsageDuration(day.agentTimeMs)}
          unit={dayLabel ?? t('usage.board.howYouWork.agentWorkToday')} hairline={false}
          {...(day.maxParallel > 1 ? { sentence: t('usage.board.howYouWork.peakAtOnce', { count: day.maxParallel }) } : {})} /></View>
        {agentKey.length > 0 ? <UsageChartKey theme={chartTheme} items={agentKey} testID={`${props.testID}.agents`} /> : null}
      </View>
      : <View style={styles.metrics}>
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
      </View>}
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

const ACCOUNT_SCHEDULE = { scope: 'account_all' } as const;
/** The body's gap between its parts. */
const BODY_GAP_PX = 16;
const DAY_CLOCK = { start: 0, end: 24 * 60 };

/** The Account's scheduled runs still ahead today on the Usage clock, read once for the day and its Later today. */
function useUsageLaterToday(serverId: string, timeZoneOffsetMinutes: number, shown: boolean) {
  const presented = useLayoutPresentationActive();
  const viewed = useHostActivelyViewed();
  const active = useActiveServerAccountScopeLifetime();
  const enabled = shown && presented && active !== null && areServerProfileIdentifiersEquivalent(active.scope.serverId, serverId);
  const read = useWorkflowTriggerSets(enabled ? ACCOUNT_SCHEDULE : null);
  const schedule = React.useMemo(() => projectScheduledWorkflowRows(read.sets), [read.sets]);
  const deadline = React.useCallback((nowMs: number) => {
    const next = schedule.find(({ trigger }) => trigger.nextRunAt !== null && trigger.nextRunAt > nowMs)?.trigger.nextRunAt;
    if (next == null) return null;
    const nextDaybreak = resolveUsageCalendarInstant(next, timeZoneOffsetMinutes).bucketStartMs;
    return nextDaybreak > nowMs ? nextDaybreak : next;
  }, [schedule, timeZoneOffsetMinutes]);
  const nowMs = useSessionListRuntimeDeadlineNowMs(deadline, enabled && viewed && read.status === 'ready');
  const points = React.useMemo(() => selectUsageLaterToday(schedule, nowMs, timeZoneOffsetMinutes),
    [schedule, nowMs, timeZoneOffsetMinutes]);
  // It draws its coverage until the read settles, then only when a run is still ahead today.
  return { enabled, read, nowMs, points, draws: enabled && (read.status !== 'ready' || points.length > 0) };
}

/** `allowance` is the body rows a card leaves Later today, `units` its parts in those rows; the Usage page shows every run. */
function UsageLaterToday(props: Readonly<{ later: ReturnType<typeof useUsageLaterToday>; timeZoneOffsetMinutes: number;
  allowance: number | null; units: Readonly<{ head: number; run: number; fold: number }>; fromNow: boolean;
  /** Its column beside a card's day. Later today draws it, so a day with nothing scheduled leaves no empty column. */
  style?: StyleProp<ViewStyle>; testID: string }>) {
  const { enabled, read, nowMs, points } = props.later;
  const [expanded, setExpanded] = React.useState(false);
  const fit = props.allowance === null ? points.length : fitWidgetBodyRows({ count: points.length, allowance: props.allowance,
    rowHeight: props.units.run, leadingHeight: props.units.head, overflowHeight: props.units.fold }).count;
  const hidden = points.length - fit;
  const shown = React.useMemo(() => expanded ? points : points.slice(hidden), [expanded, points, hidden]);
  const workflowRefs = React.useMemo(() => shown.flatMap(({ set }) => set.name === null && set.target?.kind === 'workflow'
    ? [set.target.ref] : []), [shown]);
  const resolveWorkflowTitle = useWorkflowReferenceTitles(workflowRefs, enabled && read.status === 'ready');
  const intervals = React.useMemo(() => shown.map(point => presentUsageSchedulePoint(point, resolveWorkflowTitle)), [shown, resolveWorkflowTitle]);
  const chartTheme = useUsagePluginTheme();
  // Beside a card's day, Later today keeps its own clock from now to midnight (Today b); the Usage page draws the whole day.
  const domain = props.fromNow
    ? { start: Math.floor((nowMs - resolveUsageCalendarInstant(nowMs, props.timeZoneOffsetMinutes).bucketStartMs) / MINUTE_MS), end: DAY_CLOCK.end }
    : DAY_CLOCK;
  const title = t('usage.board.howYouWork.laterToday');
  // A card with no room left for the head and its fold leaves Later today to the Usage page.
  if (!enabled || (props.allowance !== null && props.allowance < props.units.head + props.units.fold)) return null;
  if (read.status !== 'ready') return <View style={props.style}><SurfaceStateCard testID={`${props.testID}.coverage`} size="line"
    title={title} kind={read.status === 'loading' ? 'loading' : 'unavailable'}
    {...(read.status === 'failed' ? { action: { label: t('common.retry'), onPress: read.retry } } : {})} /></View>;
  if (points.length === 0) return null;
  return <View testID={props.testID} style={props.style}>
    <UsagePlanSectionHead title={title} />
    {intervals.length > 0 ? <IntervalTimeline theme={chartTheme} label={title} size="inline" intervals={intervals}
      domain={domain} formatValue={minutes => formatUsageClockMinutes(Math.floor(minutes))} testID={`${props.testID}.marks`} /> : null}
    <UsageShowAllRows label={title} total={points.length} hidden={hidden} expanded={expanded}
      onToggle={() => setExpanded(current => !current)} testID={`${props.testID}.overflow`} />
  </View>;
}

const styles = StyleSheet.create(() => ({
  body: { gap: BODY_GAP_PX, minWidth: 0 },
  lead: { flexDirection: 'row', alignItems: 'center', gap: BODY_GAP_PX, minWidth: 0 },
  leadStacked: { gap: 6, minWidth: 0 },
  leadFigure: { flex: 1, minWidth: 0 },
  split: { flexDirection: 'row', gap: BODY_GAP_PX, minWidth: 0 },
  splitDay: { flex: 1, minWidth: 0, gap: BODY_GAP_PX },
  splitLater: { flex: LATER_COLUMN_SHARE / (1 - LATER_COLUMN_SHARE), minWidth: 0 },
  metrics: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    columnGap: 32,
    rowGap: 12,
  },
}));
