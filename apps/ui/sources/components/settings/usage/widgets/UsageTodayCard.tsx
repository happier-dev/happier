import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { useWidgetPresentation } from '@happier-dev/plugin-ui';
import {
  UsageChartKey,
  UsageDayHorizon,
  UsageLaterHorizon,
  usageDayHorizonCapacity,
  usageLaterHorizonCapacity,
  type UsageDayHorizonRow,
} from '@happier-dev/plugin-ui/presentation';
import { resolveUsageCalendarInstant } from '@happier-dev/protocol/usage/usageCalendar';
import { summarizeUsageConcurrency } from '@happier-dev/protocol/usage/usageWorkIntervals';
import type { UsageHowYouWork } from '@happier-dev/protocol/usage/resolveUsageHowYouWork';

import { useWorkingSessions } from '@/activity/source/useWorkingSessions';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { WidgetGlanceRow } from '@/components/widgets/glance/WidgetGlanceRow';
import { useWidgetBodyRowHeight } from '@/components/widgets/frame/widgetFrameBody';
import { WidgetSummaryPicture, type WidgetPictureRoom } from '@/components/widgets/frame/WidgetSummaryPicture';
import { useWorkflowReferenceTitles } from '@/components/workflows/presentation/workflowReferenceOptions';
import { Typography } from '@/constants/Typography';
import { useSessionRecordingVisibility } from '@/hooks/session/useSessionListRecordingPrivacy';
import { useSessionContentDemand } from '@/sync/domains/session/useSessionContentDemand';
import { t } from '@/text';
import { UsageBodyInsufficient, usageAgentTitle } from './usageBodyKit';
import { useUsageChartHost } from './usageChartHost';
import {
  formatUsageClockMinutes,
  formatUsageDuration,
  groupUsageTodaySessions,
  presentUsageSchedulePoint,
  type UsageTodaySession,
} from './usageHowYouWorkPresentation';
import type { UsageLaterTodayRead } from './useUsageLaterToday';

const HOUR_MS = 3_600_000;
/** From this picture width (its owner reads the schedule only then) Later today stands beside the day, about a quarter of it; a narrower card is the day so far. */
export const LATER_BESIDE_MIN_WIDTH_PX = 560;
const LATER_COLUMN_SHARE = 0.27;
/** Below this card width the Agents' key would push the day out of the card. */
const KEY_MIN_WIDTH_PX = 406;
/** A card with no declared room (a side area) draws the day at this height. */
const PICTURE_HEIGHT_PX = 180;
/** In a tall card the Sessions are listed under the day, which keeps at least this height; two columns from this width. */
const LIST_PICTURE_MIN_HEIGHT_PX = 220;
const LIST_TWO_COLUMNS_MIN_WIDTH_PX = 720;

const clock = (hour: number) => formatUsageClockMinutes(hour * 60);
const moreLabel = (count: number) => t('homeWidgets.yourHomeMore', { count });
const laterLabel = (count: number) => t('usage.board.howYouWork.laterCount', { count });
const lastEnd = (session: UsageTodaySession) => Math.max(...[...session.spans, ...session.waits].map(span => span.to));

type LaterProps = Readonly<{ later: UsageLaterTodayRead; timeZoneOffsetMinutes: number; testID: string }>;

/** Later today while its schedule is being read, or could not be. */
export function UsageLaterCoverage(props: Readonly<{ later: UsageLaterTodayRead; testID: string }>) {
  const { read } = props.later;
  return <SurfaceStateCard testID={props.testID} size="line" title={t('usage.board.howYouWork.laterToday')}
    kind={read.status === 'loading' ? 'loading' : 'unavailable'}
    {...(read.status === 'failed' ? { action: { label: t('common.retry'), onPress: read.retry } } : {})} />;
}

/** What is scheduled for the rest of today, beside a card's day. */
function UsageTodayLater(props: LaterProps & Readonly<{ width: number; height: number }>) {
  const { read, points, nowMs, enabled } = props.later;
  const { theme } = useUsageChartHost(null);
  // The owner lists the latest first; the drawing stands the soonest at the foot and counts what it has no room for.
  const soonest = React.useMemo(() => [...points].reverse(), [points]);
  const capacity = usageLaterHorizonCapacity(props.height);
  const workflowRefs = React.useMemo(() => soonest.slice(0, capacity).flatMap(({ set }) => set.name === null && set.target?.kind === 'workflow'
    ? [set.target.ref] : []), [soonest, capacity]);
  const resolveWorkflowTitle = useWorkflowReferenceTitles(workflowRefs, enabled && read.status === 'ready');
  const runs = React.useMemo(() => soonest.map(point => ({ id: point.id, at: point.start / 60,
    name: presentUsageSchedulePoint(point, resolveWorkflowTitle).label })), [soonest, resolveWorkflowTitle]);
  if (read.status !== 'ready') return <UsageLaterCoverage later={props.later} testID={`${props.testID}.coverage`} />;
  return <UsageLaterHorizon theme={theme} label={t('usage.board.howYouWork.laterToday')} runs={runs}
    now={(nowMs - resolveUsageCalendarInstant(nowMs, props.timeZoneOffsetMinutes).bucketStartMs) / HOUR_MS}
    width={props.width} height={props.height} clock={clock} laterLabel={laterLabel} testID={props.testID} />;
}

/** A card with no day to draw keeps what is scheduled beside its state where there is room. */
export function UsageTodayStateBeside(props: LaterProps & Readonly<{ children: React.ReactNode }>) {
  const { children, ...later } = props;
  const geometry = useWidgetPresentation()?.geometry;
  const width = geometry?.width ?? 0;
  const beside = props.later.draws;
  const laterWidth = Math.round(width * LATER_COLUMN_SHARE);
  return <View style={styles.pictures}>
    <View style={styles.fill}>{children}</View>
    {beside ? <View style={{ width: laterWidth }}><UsageTodayLater {...later} width={laterWidth} height={geometry?.height ?? PICTURE_HEIGHT_PX} /></View> : null}
  </View>;
}

/**
 * Today in a card (Home widgets, Today b): the day's agent work, who works now and when most worked at once, over the
 * day drawn on one horizon with what is still scheduled beside it. The recorded facts are the Usage day's own; "working
 * now" is the Activity owner's, also for a Session whose first turn has no record yet, and is left out when none works.
 */
export function UsageTodayCard(props: Readonly<{
  day: Readonly<{ startMs: number; endMs: number; agentTimeMs: number; maxParallel: number }>;
  /** Names a day that is over; null is today. */
  dayLabel: string | null;
  lanes: NonNullable<UsageHowYouWork['intervals']>['lanes'];
  /** Whose work the card may call working now: every Session of this Home (null), or these. */
  workingSessionIds: readonly string[] | null;
  /** False when the card's filters cannot be asked of a Session without a record: only the drawn ones say they work. */
  countsWorking: boolean;
  serverId: string;
  timeZoneOffsetMinutes: number;
  sessionTitle: (workId: string) => string;
  later: UsageLaterTodayRead;
  unknownEnds: number;
  /** Nothing ran and nothing runs. */
  empty: React.ReactNode;
  /** Sets a day with nothing to draw beside what is scheduled. */
  beside: (dayBody: React.ReactNode) => React.ReactNode;
  testID: string;
}>) {
  const { day, lanes } = props;
  const today = props.dayLabel === null;
  const { theme, paint, agent, renderPlanet } = useUsageChartHost(props.serverId);
  const waitColor = useUnistyles().theme.colors.state.warning.foreground;
  const presentationActive = useLayoutPresentationActive();
  const presentation = useWidgetPresentation();
  const working = useWorkingSessions(props.serverId, props.workingSessionIds, presentationActive && today);
  const dayStartMs = resolveUsageCalendarInstant(day.startMs, props.timeZoneOffsetMinutes).bucketStartMs;
  const sessions = React.useMemo(() => groupUsageTodaySessions(lanes, day, dayStartMs, today ? working : NONE_WORKING),
    [lanes, day, dayStartMs, today, working]);
  const peakAtMs = React.useMemo(() => summarizeUsageConcurrency(lanes.flatMap(lane => lane.busy)).peakAtMs, [lanes]);
  // Whose work the day was: each Agent's own time, in its colour, the longest first.
  const agents = React.useMemo(() => {
    const byAgent = new Map<string, number>();
    for (const lane of lanes) {
      if (lane.agentId === null) continue;
      const workedMs = lane.busy.reduce((sum, span) => sum + Math.max(0, Math.min(span.endMs, day.endMs) - Math.max(span.startMs, day.startMs)), 0);
      if (workedMs > 0) byAgent.set(lane.agentId, (byAgent.get(lane.agentId) ?? 0) + workedMs);
    }
    return [...byAgent].sort((a, b) => b[1] - a[1]).map(([id, workedMs]) => ({ id, label: usageAgentTitle(id),
      value: formatUsageDuration(workedMs), swatch: { kind: 'dot' as const, color: agent(id).color } }));
  }, [lanes, day, agent]);
  const liveCount = today && props.countsWorking ? working.size : 0;
  const { unknownEnds } = props;
  if (sessions.length === 0 && liveCount === 0) return <>{props.beside(props.empty)}</>;
  const compact = presentation?.footprint.height === 'compact';
  const width = presentation?.geometry?.width;
  const sentence = [
    liveCount > 0 ? t('usage.board.howYouWork.workingNowCount', { count: liveCount }) : null,
    day.maxParallel > 1 && peakAtMs !== null
      ? t('usage.board.howYouWork.peakAround', { count: day.maxParallel, time: clock((peakAtMs - dayStartMs) / HOUR_MS) }) : null,
  ].filter(Boolean).join(' ');
  const now = today ? (day.endMs - dayStartMs) / HOUR_MS : null;
  const summary = { figure: formatUsageDuration(day.agentTimeMs), unit: props.dayLabel ?? t('usage.board.howYouWork.agentWorkToday'),
    sentenceWraps: compact, ...(sentence ? { sentence } : {}) };
  // The first turn of the day has no record to draw yet: the card says that it works.
  if (sessions.length === 0) return <>{props.beside(<WidgetSummaryPicture testID={props.testID} summary={summary} picture={null} />)}</>;
  return <>
    <WidgetSummaryPicture testID={props.testID} summary={summary}
      {...(agents.length > 0 && width !== undefined && width >= KEY_MIN_WIDTH_PX
        ? { aside: <UsageChartKey theme={theme} items={agents} testID={`${props.testID}.agents`} /> } : {})}
      picture={room => <TodayPicture room={room} sessions={sessions} now={now} serverId={props.serverId} sessionTitle={props.sessionTitle}
        listed={presentation?.footprint.height === 'tall'} later={props.later} timeZoneOffsetMinutes={props.timeZoneOffsetMinutes}
        chart={{ theme, paint, waitColor, renderPlanet, label: props.dayLabel ?? t('usage.board.howYouWork.parallelRunsLabel') }}
        colorOf={id => id === null ? theme.colors.mutedText : agent(id).color} testID={props.testID} />} />
    {unknownEnds > 0 ? <UsageBodyInsufficient testID={`${props.testID}.unknownEnds`} replacesContent={false}
      title={t('usage.board.howYouWork.unknownEnds', { count: unknownEnds })} reason={t('usage.board.howYouWork.unknownEndsReason')} /> : null}
  </>;
}

const NONE_WORKING: ReadonlyMap<string, number | null> = new Map();

function readTodaySession(session: UsageTodaySession): string {
  const spans = [...session.spans, ...session.waits];
  const waitedMs = session.waits.reduce((sum, wait) => sum + (wait.to - wait.from) * HOUR_MS, 0);
  const from = Math.min(...spans.map(span => span.from));
  return [
    session.live ? `${clock(from)} · ${t('usage.board.howYouWork.workingNow')}` : `${clock(from)}–${clock(lastEnd(session))}`,
    session.workedMs > 0 ? formatUsageDuration(session.workedMs) : null,
    session.agentId === null ? null : usageAgentTitle(session.agentId),
    waitedMs > 0 ? `${t('usage.board.howYouWork.waitingOnYou')} ${formatUsageDuration(waitedMs)}` : null,
  ].filter(Boolean).join(' · ');
}

/** The day's drawing in the room the card leaves, its Sessions listed under it in a tall card. It names only what it draws. */
function TodayPicture(props: Readonly<{
  room: WidgetPictureRoom;
  /** Earliest start first. */
  sessions: readonly UsageTodaySession[];
  now: number | null;
  listed: boolean;
  serverId: string;
  sessionTitle: (workId: string) => string;
  colorOf: (agentId: string | null) => string;
  later: UsageLaterTodayRead;
  timeZoneOffsetMinutes: number;
  chart: Pick<React.ComponentProps<typeof UsageDayHorizon>, 'theme' | 'paint' | 'waitColor' | 'renderPlanet' | 'label'>;
  testID: string;
}>) {
  const { sessions, serverId, now, room } = props;
  const rowPx = useWidgetBodyRowHeight();
  const width = room.width;
  const roomPx = room.height > 0 ? room.height : PICTURE_HEIGHT_PX;
  const columns = width !== undefined && width >= LIST_TWO_COLUMNS_MIN_WIDTH_PX ? 2 : 1;
  const listLines = props.listed ? Math.max(0, Math.min(Math.ceil(sessions.length / columns),
    Math.floor((roomPx - LIST_PICTURE_MIN_HEIGHT_PX - LIST_GAP_PX) / rowPx))) : 0;
  const height = listLines > 0 ? roomPx - listLines * rowPx - LIST_GAP_PX : roomPx;
  const drawn = React.useMemo(() => sessions.slice(-usageDayHorizonCapacity(height)), [sessions, height]);
  const listed = React.useMemo(() => [...sessions].reverse().slice(0, listLines * columns), [sessions, listLines, columns]);
  const isSessionVisible = useSessionRecordingVisibility();
  const presentationActive = useLayoutPresentationActive();
  const named = React.useMemo(() => [...new Set([...drawn, ...listed].map(session => session.sessionId))]
    .filter(sessionId => isSessionVisible({ sessionId, serverId })).map(sessionId => ({ sessionId, serverId })),
  [drawn, listed, isSessionVisible, serverId]);
  useSessionContentDemand(named, {
    tag: 'usage.today.sessionNames', hydrate: 'unsettled', contentDemand: 'list-display', active: presentationActive,
  });
  const rows = sessions.map((session): UsageDayHorizonRow => ({ id: session.sessionId, name: props.sessionTitle(session.workId),
    color: props.colorOf(session.agentId), reading: readTodaySession(session), live: session.live, spans: session.spans, waits: session.waits }));
  const from = Math.floor(Math.min(...sessions[0]!.spans.concat(sessions[0]!.waits).map(span => span.from)));
  // A little of what is ahead, so the planet stands whole beside the last bar.
  const domain = { from, to: now === null ? 24 : now + Math.max(0.32, (now - from) * 0.05) };
  const laterWidth = props.later.draws && width !== undefined ? Math.round(width * LATER_COLUMN_SHARE) : 0;
  return <View style={styles.listed}>
    <View style={styles.pictures}>
      <View style={styles.fill}>
        <UsageDayHorizon {...props.chart} rows={rows} domain={domain} now={now} height={height} clock={clock} moreLabel={moreLabel}
          {...(width === undefined ? {} : { width: width - laterWidth })} testID={`${props.testID}.day`} />
      </View>
      {laterWidth > 0 ? <View style={{ width: laterWidth }}><UsageTodayLater later={props.later} width={laterWidth} height={height}
        timeZoneOffsetMinutes={props.timeZoneOffsetMinutes} testID={`${props.testID}.laterToday`} /></View> : null}
    </View>
    {listed.length > 0 ? <View style={styles.list}>
      {listed.map(session => <View key={session.sessionId} style={[styles.listRow, { height: rowPx, width: columns === 2 ? '50%' : '100%' }]}>
        <WidgetGlanceRow testID={`${props.testID}.session.${session.sessionId}`} title={props.sessionTitle(session.workId)}
          mark={<View style={[styles.dot, { backgroundColor: props.colorOf(session.agentId) }]} />}
          fact={session.live ? t('usage.board.howYouWork.workingNow') : t('usage.board.howYouWork.finishedAt', { time: clock(lastEnd(session)) })}
          trailing={session.workedMs > 0 ? <Text style={styles.duration}>{formatUsageDuration(session.workedMs)}</Text> : null} />
      </View>)}
    </View> : null}
  </View>;
}

const LIST_GAP_PX = 16;

const styles = StyleSheet.create((theme) => ({
  pictures: { flexDirection: 'row', minWidth: 0 },
  fill: { flex: 1, minWidth: 0 },
  listed: { gap: LIST_GAP_PX, minWidth: 0 },
  list: { flexDirection: 'row', flexWrap: 'wrap' },
  listRow: { justifyContent: 'center', paddingRight: theme.space.s16 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  duration: { ...Typography.variant('meta'), color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
}));
