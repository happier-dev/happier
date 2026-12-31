import { formatHappierDataValue, type HeatmapProps, type IntervalTimelineInterval, type UsagePortraitLabels } from '@happier-dev/plugin-ui/presentation';
import { formatUsageClockLabel, formatUsageHourLabel } from '@/sync/api/account/formatUsageRhythmLabel';
import { isUsageNightHour } from '@happier-dev/protocol/usage/usageWorkIntervals';
import { withUsageAccentAlpha } from '../usageAccent';
import type { UsageHowYouWork } from '@happier-dev/protocol/usage/resolveUsageHowYouWork';
import { getAppFormattingLocale, formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { t } from '@/text';
import { resolveUsageCalendarInstant } from '@happier-dev/protocol/usage/usageCalendar';
import { workflowTriggerDisplayNameV1 } from '@happier-dev/protocol/workflows/workflowStepLabel';
import type { ScheduledWorkflowRow } from '@/components/workflows/triggers/scheduledWorkflowRows';
import { describeTriggerTarget } from '@/components/workflows/triggers/sessionTriggerGroups';
import { formatUsageDuration as formatSharedUsageDuration, formatUsageDurationCompact as formatSharedUsageDurationCompact,
  formatUsageUtcOffset, type UsageDurationLabels } from '@happier-dev/protocol/usage/usageFormatting';
export { formatUsageUtcOffset } from '@happier-dev/protocol/usage/usageFormatting';

/**
 * Presentation-only shaping of the How-you-work projection (Protocol `resolveUsageHowYouWork` owns
 * every number). Nothing here infers presence, fills a gap or turns unknown into zero.
 */

const MINUTE_MS = 60_000;

const COMPLETED_WAIT_LABELS = {
  permission_wait: 'usage.board.howYouWork.completedWaitApproval',
  child_wait: 'usage.board.howYouWork.completedWaitChild',
  user_wait: 'usage.board.howYouWork.completedWaitReply',
} as const;

export function formatUsageCompletedWait(span: Readonly<{
  kind: keyof typeof COMPLETED_WAIT_LABELS;
  startMs: number;
  endMs: number;
}>): string {
  return t(COMPLETED_WAIT_LABELS[span.kind], { duration: formatUsageDuration(span.endMs - span.startMs) });
}

/** "2:40 AM" for minutes from the start of the query's own calendar day (its fixed offset already applied), on the person's clock. */
export function formatUsageClockMinutes(minutes: number): string {
  if (!Number.isFinite(minutes)) return t('usage.board.howYouWork.notRecorded');
  return formatUsageClockLabel(Math.round(minutes) / 60);
}

/** Use the calendar day shown by Usage and the Workflow owner's admitted next occurrences. */
export function selectUsageLaterToday(rows: readonly ScheduledWorkflowRow[], nowMs: number, timeZoneOffsetMinutes: number) {
  const { bucketStartMs, bucketEndMs } = resolveUsageCalendarInstant(nowMs, timeZoneOffsetMinutes);
  return rows.flatMap(({ key, set, trigger }) => {
    const at = trigger.nextRunAt;
    if (at === null || at <= nowMs || at >= bucketEndMs) return [];
    const start = (at - bucketStartMs) / MINUTE_MS;
    return [{ id: key, set, start }];
  }).reverse();
}

export function presentUsageSchedulePoint(point: ReturnType<typeof selectUsageLaterToday>[number],
  resolveWorkflowTitle: (ref: string) => string | null): IntervalTimelineInterval {
  const { id, set, start } = point;
  const label = workflowTriggerDisplayNameV1({ name: set.name }) ?? describeTriggerTarget(set.target, resolveWorkflowTitle);
  const timeLabel = formatUsageClockMinutes(Math.floor(start));
  return { id, label, kind: 'point', start, end: null, startLabel: timeLabel, datum: { label, value: timeLabel } };
}

/** "3 h 12 min", "18 min", "40 s": a measured duration. A measured nothing reads "0 s", never blank. */
const durationLabels: UsageDurationLabels = {
  seconds: seconds => t('usage.board.howYouWork.durationSeconds', { seconds }),
  minutes: minutes => t('usage.board.howYouWork.durationMinutes', { minutes }),
  hours: (hours, minutes) => t('usage.board.howYouWork.durationHours', { hours, minutes }),
};

export function formatUsageDuration(ms: number): string {
  return formatSharedUsageDuration(ms, durationLabels);
}

/**
 * The exact reading behind a compact duration (Details and its accessible name): hours, minutes and the seconds with
 * the milliseconds the compact figure rounds away ("6 h 7 min 29.004 s"), never a bare count of seconds
 * ("22,049.004 s", sweep 1110 N7).
 */
export function formatUsageDurationExact(ms: number): string {
  const totalSeconds = ms / 1000;
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds - hours * 3600) / 60);
  const seconds = Math.round((totalSeconds - hours * 3600 - minutes * 60) * 1000) / 1000;
  const secondsText = t('usage.board.howYouWork.durationSeconds', { seconds: formatHappierDataValue(seconds, getAppFormattingLocale()) });
  if (hours > 0) return `${t('usage.board.howYouWork.durationHours', { hours, minutes })} ${secondsText}`;
  if (minutes > 0) return `${t('usage.board.howYouWork.durationMinutes', { minutes })} ${secondsText}`;
  return secondsText;
}

/** Ask the duration formatter which measured amount its visible units retain, without parsing localized text. */
export function isUsageDurationFullyVisible(ms: number): boolean {
  return formatSharedUsageDuration(ms, {
    seconds: seconds => String(seconds * 1000),
    minutes: minutes => String(minutes * MINUTE_MS),
    hours: (hours, minutes) => String((hours * 60 + minutes) * MINUTE_MS),
  }) === String(ms);
}

const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/**
 * "7 days", "14 hours": how far back a rolling window reaches, said in the whole calendar units a person picks a
 * period by ("Last 7 days") rather than as the exact measured span ("153 h 59 min") that period resolves to
 * partway through a day. Rounds up to the unit, so the window is never claimed shorter than it is.
 */
export function formatUsageLookbackPeriod(ms: number): string {
  const unit = (value: number, name: 'day' | 'hour') =>
    formatWithCachedNumberFormatter(value, undefined, { style: 'unit', unit: name, unitDisplay: 'long' });
  return ms >= DAY_MS ? unit(Math.ceil(ms / DAY_MS), 'day') : unit(Math.max(1, Math.ceil(ms / HOUR_MS)), 'hour');
}

/**
 * "6 d", "9 h", "38 min": how long a pull request stayed open, in its largest whole unit (lab d2work). The exact time
 * is the opened row's to say. A figure of its own may keep a part of a day ("1.6 d").
 */
export function formatUsageOpenTime(ms: number, dayDigits = 0): string {
  if (ms >= DAY_MS) return t('usage.board.howYouWork.durationDaysShort', { days: formatWithCachedNumberFormatter(ms / DAY_MS, undefined, { maximumFractionDigits: dayDigits }) });
  return ms >= HOUR_MS ? t('usage.board.howYouWork.durationHoursShort', { hours: Math.min(23, Math.round(ms / HOUR_MS)) }) : formatUsageDuration(ms);
}

/** "6 days", "9 hours", "38 minutes": the same largest whole unit written out, for a sentence (lab d2work "6 days to merge"). */
export function formatUsageElapsedLong(ms: number): string {
  const [value, unit] = ms >= DAY_MS ? [ms / DAY_MS, 'day'] : ms >= HOUR_MS ? [Math.min(23, ms / HOUR_MS), 'hour'] : [Math.max(1, ms / MINUTE_MS), 'minute'];
  return formatWithCachedNumberFormatter(Math.round(value), undefined, { style: 'unit', unit, unitDisplay: 'long' });
}

/**
 * "3h 12m", "18m", "40s": the same measured duration at a width that never wraps inside a statistic cell, from
 * the platform's own narrow unit names for the reader's language. A measured nothing reads "0m", never blank.
 */
export function formatUsageDurationCompact(ms: number): string {
  return formatSharedUsageDurationCompact(ms, getAppFormattingLocale());
}

/** Work ids are the canonical `[sessionId, turnId]` key; anything else names no Session. */
export function readUsageWorkSessionId(workId: string): string | null {
  try {
    const value: unknown = JSON.parse(workId);
    return Array.isArray(value) &&
      typeof value[0] === 'string' &&
      value[0].length > 0
      ? value[0]
      : null;
  } catch {
    return null;
  }
}

/** The turn half of the same canonical `[sessionId, turnId]` key; null when it names none. */
export function readUsageWorkTurnId(workId: string): string | null {
  try {
    const value: unknown = JSON.parse(workId);
    return Array.isArray(value) && typeof value[1] === 'string' && value[1].length > 0
      ? value[1]
      : null;
  } catch {
    return null;
  }
}

type Lanes = NonNullable<UsageHowYouWork['intervals']>['lanes'];
type WaitKind = Lanes[number]['waits'][number]['kind'];
/** A drawn row; `waitKind` stays presentation metadata and is never shown as a raw value. */
export type UsageTodayInterval = IntervalTimelineInterval &
  Readonly<{ waitKind?: WaitKind }>;
export type UsageTodayMachineGroup = Readonly<{
  id: string;
  label: string;
  intervals: readonly UsageTodayInterval[];
}>;

/**
 * Today's slice of each witnessed lane, in minutes from the day's start, grouped by machine. Each busy
 * span and wait is its own interval (a run's gaps are not busy; waits are hatched), and one run's
 * intervals share a track so the machine's lane packs them onto one line.
 */
export function groupUsageTodayLanes(
  lanes: Lanes,
  today: Readonly<{ startMs: number; endMs: number }>,
  labels: Readonly<{
    session(workId: string): string;
    machine(machineId: string | null): string;
    agent(agentId: string): string;
    /** The Agent's identity hue (the Agent dimension's governed palette). */
    agentColor(agentId: string): string;
    waitColor: string;
  }>,
): UsageTodayMachineGroup[] {
  const groups = new Map<
    string,
    {
      id: string;
      label: string;
      intervals: (UsageTodayInterval & { order: number })[];
    }
  >();
  const clip = (startMs: number, endMs: number) => {
    const start = Math.max(startMs, today.startMs);
    const end = Math.min(endMs, today.endMs);
    return start < end
      ? {
          start: (start - today.startMs) / MINUTE_MS,
          end: (end - today.startMs) / MINUTE_MS,
        }
      : null;
  };
  for (const lane of lanes) {
    const key = lane.machineId ?? '';
    const group = groups.get(key) ?? {
      id: key || 'unknown',
      label: labels.machine(lane.machineId),
      intervals: [],
    };
    const title = labels.session(lane.workId);
    const agent = lane.agentId ? labels.agent(lane.agentId) : undefined;
    lane.busy.forEach((span, index) => {
      const clipped = clip(span.startMs, span.endMs);
      if (clipped)
        group.intervals.push({
          id: `${lane.workId}:busy:${index}`,
          label: title,
          lane: group.label,
          track: lane.workId,
          ...clipped,
          order: clipped.start,
          color: labels.agentColor(lane.agentId ?? ''),
          ...(agent ? { annotation: agent } : {}),
        });
    });
    lane.waits.forEach((span) => {
      const clipped = clip(span.startMs, span.endMs);
      if (clipped)
        group.intervals.push({
          id: `${lane.workId}:wait:${span.evidenceId}`,
          ...clipped,
          lane: group.label,
          track: lane.workId,
          order: clipped.start,
          label: `${title} · ${formatUsageCompletedWait(span)}`,
          color: labels.waitColor,
          pattern: 'hatched',
          waitKind: span.kind,
        });
    });
    if (group.intervals.length > 0) groups.set(key, group);
  }
  return [...groups.values()]
    .sort((a, b) => a.label.localeCompare(b.label))
    .map((group) => ({
      id: group.id,
      label: group.label,
      intervals: group.intervals
        .sort((a, b) => a.order - b.order)
        .map(({ order: _order, ...interval }) => interval),
    }));
}

/** One Session's part of a day, on the day's own clock in hours. */
export type UsageTodaySession = Readonly<{
  sessionId: string; workId: string; agentId: string | null;
  spans: readonly Readonly<{ from: number; to: number }>[];
  waits: readonly Readonly<{ from: number; to: number }>[];
  /** Recorded work only: a turn still running adds nothing until it ends. */
  workedMs: number;
  live: boolean;
}>;

/**
 * The day by Session, the earliest start first (Home's Today). `working` names the Sessions at work at this moment and
 * when their running turn started: that turn is drawn from its start to the day's end, or as a mark there when its start
 * is unknown. A Session with nothing recorded and nothing running is left out.
 */
export function groupUsageTodaySessions(lanes: Lanes, day: Readonly<{ startMs: number; endMs: number }>, dayStartMs: number,
  working: ReadonlyMap<string, number | null>): UsageTodaySession[] {
  const HOUR_MS = 60 * MINUTE_MS;
  const hours = (startMs: number, endMs: number) => ({ from: (startMs - dayStartMs) / HOUR_MS, to: (endMs - dayStartMs) / HOUR_MS });
  const clip = (span: Readonly<{ startMs: number; endMs: number }>) => {
    const startMs = Math.max(span.startMs, day.startMs), endMs = Math.min(span.endMs, day.endMs);
    return startMs < endMs ? { startMs, endMs } : null;
  };
  type Entry = { workId: string; spans: { from: number; to: number }[]; waits: { from: number; to: number }[];
    workedMs: number; byAgent: Map<string | null, number> };
  const sessions = new Map<string, Entry>();
  for (const lane of lanes) {
    const sessionId = readUsageWorkSessionId(lane.workId) ?? lane.workId;
    const session: Entry = sessions.get(sessionId) ?? { workId: lane.workId, spans: [], waits: [], workedMs: 0, byAgent: new Map() };
    sessions.set(sessionId, session);
    let workedMs = 0;
    for (const busy of lane.busy) {
      const span = clip(busy);
      if (!span) continue;
      session.spans.push(hours(span.startMs, span.endMs));
      workedMs += span.endMs - span.startMs;
    }
    for (const wait of lane.waits) {
      const span = wait.kind === 'child_wait' ? null : clip(wait);
      if (span) session.waits.push(hours(span.startMs, span.endMs));
    }
    session.workedMs += workedMs;
    session.byAgent.set(lane.agentId, (session.byAgent.get(lane.agentId) ?? 0) + workedMs);
  }
  const first = (session: UsageTodaySession) => Math.min(...[...session.spans, ...session.waits].map(span => span.from));
  return [...sessions].flatMap(([sessionId, { byAgent, ...session }]): UsageTodaySession[] => {
    const live = working.has(sessionId);
    const startedAtMs = working.get(sessionId) ?? null;
    if (live) session.spans.push(hours(startedAtMs === null ? day.endMs : Math.min(day.endMs, Math.max(startedAtMs, day.startMs)), day.endMs));
    if (session.spans.length === 0 && session.waits.length === 0) return [];
    const [agentId] = [...byAgent].sort((a, b) => b[1] - a[1])[0]!;
    return [{ sessionId, ...session, agentId, live }];
  }).sort((a, b) => first(a) - first(b));
}

/** Time spent waiting on the person (approvals and replies), today; sub-agent waits are the agent's own. */
export function sumUsageWaitingOnYouMs(
  groups: readonly UsageTodayMachineGroup[],
): number {
  return groups.reduce(
    (sum, group) =>
      sum +
      group.intervals.reduce(
        (inner, interval) =>
          interval.waitKind !== undefined &&
          interval.waitKind !== 'child_wait' &&
          interval.start !== null &&
          interval.end !== null
            ? inner + (interval.end - interval.start) * MINUTE_MS
            : inner,
        0,
      ),
    0,
  );
}

export type UsageAnsweringClient = keyof NonNullable<
  UsageHowYouWork['permissions']
>['byAnsweringClient'];
export const USAGE_ANSWERING_CLIENTS: readonly Exclude<
  UsageAnsweringClient,
  'unknown'
>[] = ['desktop', 'web', 'ios', 'android'];

/** Answering-device shares only over witnessed categories; unknown stays its own count, never spread. */
export function readUsageAnsweringShares(
  permissions: NonNullable<UsageHowYouWork['permissions']>,
): Readonly<{
  witnessed: number;
  unknown: number;
  shares: readonly Readonly<{
    client: Exclude<UsageAnsweringClient, 'unknown'>;
    count: number;
  }>[];
}> {
  const counts = permissions.byAnsweringClient;
  const shares = USAGE_ANSWERING_CLIENTS.map((client) => ({
    client,
    count: counts[client],
  })).filter((row) => row.count > 0);
  return {
    witnessed: shares.reduce((sum, row) => sum + row.count, 0),
    unknown: counts.unknown,
    shares,
  };
}

/** The night window as the Night shift hero names it ("23:00–07:00 UTC+1"), on the query's own clock. */
export function formatUsageNightWindow(night: Readonly<{ startHour: number; endHour: number }>, timeZoneOffsetMinutes: number): string {
    return t('usage.board.howYouWork.nightWindow', { start: formatUsageClockHour(night.startHour), end: formatUsageClockHour(night.endHour),
        offset: formatUsageUtcOffset(timeZoneOffsetMinutes) });
}
export function formatUsageClockHour(hour: number): string {
    return formatUsageHourLabel(hour);
}

/** Your planet's row names and figure wording, shared by its body and its first read. */
export function usagePlanetLabels(streakLowerBound = false): UsagePortraitLabels {
  return { rows: { light: t('usage.board.charts.planetLight'), halo: t('usage.board.charts.planetHalo'), trail: t('usage.board.charts.planetTrail') },
    activeDays: (active, of) => t('usage.board.charts.daysOf', { count: active, total: of }), peak: (count) => t('usage.board.charts.upToAtOnce', { count }),
    streak: (days) => streakLowerBound
      ? days === 0 ? t('usage.board.charts.notRecorded')
        : `${t('usage.board.page.atLeast')} ${t('usage.board.charts.daysCount', { count: days })}`
      : t('usage.board.charts.dayStreak', { count: days }), notShared: t('usage.board.charts.notRecorded'),
    lightNote: t('usage.board.charts.planetLightNote'), lightRest: t('usage.board.charts.planetLightRest'), haloNote: t('usage.board.charts.planetHaloNote'),
    haloRest: t('usage.board.charts.planetHaloRest'), trailNote: (best) => best === null ? t('usage.board.charts.planetTrailNoteNoBest')
      : streakLowerBound ? `${t('usage.board.charts.recordStreak')} · ${t('usage.board.page.atLeast')} ${t('usage.board.charts.daysCount', { count: best })}`
      : t('usage.board.charts.planetTrailNote', { count: best }),
    trailRest: t('usage.board.charts.planetTrailRest') };
}

/** The night window's hours in clock order from its start ("23, 0, 1 … 6"). */
export function listUsageNightHours(night: Readonly<{ startHour: number; endHour: number }>): number[] {
    const hours: number[] = [];
    for (let hour = night.startHour; hours.length < 24; hour = (hour + 1) % 24) {
        if (!isUsageNightHour(hour, night)) break;
        hours.push(hour);
    }
    return hours;
}

/**
 * Weekday × night-hour cells from the admitted activity buckets: positioning only, the counts are the
 * producer's. A night hour with no bucket is a recorded nothing for that hour, shown as an empty dot.
 */
export function usageNightGridPresentation(input: Readonly<{
    buckets: readonly Readonly<{ weekday: number; hour: number; eventCount: number }>[];
    night: Readonly<{ startHour: number; endHour: number }>;
    accentColor: string;
    emptyColor: string;
    weekdayLabel(weekday: number): string;
    eventsLabel(count: number): string;
}>): Pick<HeatmapProps, 'label' | 'rows' | 'columns' | 'cells'> {
    const hours = listUsageNightHours(input.night);
    const counts = new Map<string, number>();
    for (const bucket of input.buckets) {
        if (!isUsageNightHour(bucket.hour, input.night)) continue;
        const key = `${bucket.weekday}:${bucket.hour}`;
        counts.set(key, (counts.get(key) ?? 0) + bucket.eventCount);
    }
    const peak = Math.max(1, ...counts.values());
    return {
        label: t('usage.board.howYouWork.nightGrid'),
        // Monday-first, as the Rhythm punch card reads.
        rows: [1, 2, 3, 4, 5, 6, 0].map((weekday) => ({ id: String(weekday), label: input.weekdayLabel(weekday) })),
        columns: hours.map((hour) => ({ id: String(hour), label: formatUsageHourLabel(hour) })),
        cells: Array.from({ length: 7 }, (_, weekday) => hours.map((hour) => {
            const value = counts.get(`${weekday}:${hour}`) ?? 0;
            return { id: `${weekday}:${hour}`, row: String(weekday), column: String(hour),
                label: `${input.weekdayLabel(weekday)} · ${formatUsageHourLabel(hour)}`, value, valueLabel: input.eventsLabel(value),
                color: value > 0 ? withUsageAccentAlpha(input.accentColor, 0.2 + 0.8 * value / peak) : input.emptyColor };
        })).flat(),
    };
}
