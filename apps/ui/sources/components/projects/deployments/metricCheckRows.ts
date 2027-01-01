import * as React from 'react';

import type { MetricCheckLimit, MetricCheckReading, MetricCheckReadingState, MetricCheckRow, MetricCheckStopResult } from '@/components/workflows/checks/monitoringMetricChecks';
import { formatCheckNumber } from '@/components/workflows/checks/checkFormat';
import { describeKnownWorkflowRunFailure } from '@/components/workflows/presentation/workflowProblemPresentation';
import { formatTriggerSummary } from '@/components/workflows/triggers/formatTriggerSummary';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { findLast } from '@/utils/findLast';

import { formatServiceCheckMoment } from './formatServiceCheckMoment';
import { SERVICE_CHECK_ROW_BARS, serviceCheckStatusWord, type ServiceCheckListFacts, type ServiceCheckStatus } from './serviceCheckPresentation';

const n = 'projects.deployments.monitoring.metric' as const;

/** What became of a crossing: an Agent that looks into it, an experiment, or a Workflow of the person's own; and where its work is. */
export type MetricCheckLook = Readonly<{ state: 'looking' | 'looked' | 'failed'; words: string; route: string; improves?: true;
  /** A Workflow of the person's own ran, with what it returned where that is words. */
  own?: Readonly<{ returned: string | null }> }>;

/** Leads to what came of it. */
export const metricCheckLookAction = (look: MetricCheckLook): string =>
  t(look.state !== 'looked' ? 'common.open' : look.own ? 'viewChecks.seeReturned' : 'viewChecks.seeFound');

/** A check of a number in the Checks list, with its last looks once the page has read them. */
export type MetricCheckListRow = Readonly<{
  kind: 'metricCheck';
  key: string;
  scope: ServerAccountScope;
  automationId: string;
  triggerId: string;
  metric: MetricCheckRow;
  readings: readonly MetricCheckReading[];
  /** Only for a present crossing somebody asked an Agent about. */
  look?: MetricCheckLook;
}>;

/** What a row's menu and its press do; the page binds them to the Account it shows. */
export type MetricCheckRowActions = Readonly<{
  openDetails: (row: MetricCheckRow) => void;
  /** Open the editor for an explicit Change action. */
  open: (row: MetricCheckRow) => Promise<void>;
  /** Left out while a check can only be stopped: the menu then offers no pause. */
  pause?: (row: MetricCheckRow, until: number) => Promise<void>;
  resume: (row: MetricCheckRow) => Promise<void>;
  stop: (row: MetricCheckRow) => Promise<MetricCheckStopResult>;
  /** Looks once, between its own times. `look` ends when that look did, and throws why there was none. */
  checkNow?: Readonly<{
    accountLifetime: ServerAccountScopeLifetime;
    canAsk: (row: MetricCheckRow) => boolean;
    look: (row: MetricCheckRow) => Promise<void>;
  }>;
}>;
export const MetricCheckActionsContext = React.createContext<MetricCheckRowActions | null>(null);

const NO_READINGS: readonly MetricCheckReading[] = Object.freeze([]);
/** What the last looks say of the number, where the check itself doesn't carry it. */
function withLastLooks(metric: MetricCheckRow, readings: readonly MetricCheckReading[]): MetricCheckRow {
  const last = readings.at(-1);
  if (!last) return metric;
  const reached = findLast(readings, (reading) => reading.state !== 'source_not_reachable');
  return { ...metric,
    lastValue: metric.lastValue.kind === 'available' ? metric.lastValue
      : findLast(readings, (reading) => reading.value.kind === 'available')?.value ?? metric.lastValue,
    lastReadingAt: metric.lastReadingAt ?? reached?.at ?? null,
    state: metric.state.kind === 'unavailable' ? { kind: last.state } : metric.state };
}
export function metricCheckListRows(scope: ServerAccountScope, metrics: readonly MetricCheckRow[],
  history: ReadonlyMap<string, readonly MetricCheckReading[]>, looks?: ReadonlyMap<string, MetricCheckLook>): readonly MetricCheckListRow[] {
  return metrics.map((metric) => {
    const readings = history.get(metric.key) ?? NO_READINGS;
    const read = withLastLooks(metric, readings);
    const look = isCrossed(read.state.kind) ? looks?.get(metric.key) : undefined;
    return { kind: 'metricCheck', key: `metric:${metric.key}`, scope, automationId: metric.automationId,
      triggerId: metric.triggerId, metric: read, readings, ...(look ? { look } : {}) };
  });
}

const READING_TONE = { fine: 'up', crossed: 'degraded', crossed_second_limit: 'down', not_enough_data: 'unobserved',
  source_not_reachable: 'unobserved' } as const satisfies Record<MetricCheckReadingState, string>;
const STATUS: Readonly<Record<MetricCheckRow['state']['kind'], ServiceCheckStatus>> = { fine: 'up', crossed: 'degraded',
  crossed_second_limit: 'down', source_not_reachable: 'degraded', not_enough_data: 'unknown', unavailable: 'unknown',
  not_looked_yet: 'notChecked', paused: 'unknown', stopped: 'unknown' };

const isCrossed = (state: MetricCheckRow['state']['kind']) => state === 'crossed' || state === 'crossed_second_limit';
export const metricCheckTitle = (metric: MetricCheckRow): string => metric.name ?? t(`${n}.unnamed`);

function limitText(limit: MetricCheckLimit): string {
  const value = formatCheckNumber(limit.value);
  const text = limit.direction === 'above' ? t(`${n}.above`, { limit: value })
    : limit.direction === 'below' ? t(`${n}.below`, { limit: value }) : t(`${n}.around`, { limit: value });
  // The number never stands alone on the next line.
  return text.replaceAll(' ', '\u00A0');
}

/** The limit a read-only history surface can show with this reading. */
export function metricCheckReadingLimits(
  { limits }: Pick<MetricCheckRow, 'limits'>, reading?: MetricCheckReading,
): MetricCheckRow['limits'] {
  return reading?.value.kind === 'unavailable' ? { kind: 'unavailable' } : limits;
}

/** The check as it stood at one of its looks: what that found, against the limit it was compared with then. */
export function metricCheckAtReading(metric: MetricCheckRow, reading: MetricCheckReading): MetricCheckRow {
  const { limits } = metric;
  const then = reading.limits;
  return { ...metric, state: { kind: reading.state }, limits: limits.kind === 'available' && then?.length === limits.value.length
    ? { kind: 'available', value: limits.value.map((limit, index) => ({ ...limit, value: then[index]! })) } : limits };
}

/** The limit a crossed check is past, not always the first one. */
export function metricCheckCrossedLimit({ state }: MetricCheckRow, limits: MetricCheckRow['limits']): MetricCheckLimit | undefined {
  return limits.kind !== 'available' ? undefined
    : (state.kind === 'crossed_second_limit' ? limits.value[1] : undefined) ?? limits.value[0];
}
/** "Below 50" says it is past its limit and which; a limit on both sides can't say which one. */
function pastLimitText(metric: MetricCheckRow, limits: MetricCheckRow['limits']): string | null {
  const limit = metricCheckCrossedLimit(metric, limits);
  return limit && limit.direction !== 'either' ? limitText(limit) : null;
}

/** The state in words, with its tone. A passing result without a measurement still has a status. */
export function metricCheckState(metric: MetricCheckRow, reading?: MetricCheckReading): Readonly<{ tone: 'warning' | 'danger' | null; label: string }> | null {
  const limits = metricCheckReadingLimits(metric, reading);
  switch (metric.state.kind) {
    case 'fine': return reading?.value.kind === 'unavailable' ? { tone: null, label: serviceCheckStatusWord('up') } : null;
    case 'crossed': return { tone: 'warning', label: pastLimitText(metric, limits) ?? t(`${n}.pastLimit`) };
    case 'crossed_second_limit': return { tone: 'danger', label: pastLimitText(metric, limits) ?? t(`${n}.pastSecond`) };
    case 'source_not_reachable': return { tone: 'warning', label: t(`${n}.cantRead`) };
    case 'not_enough_data': return { tone: null, label: t(`${n}.tooFew`) };
    case 'not_looked_yet': return { tone: null, label: t('projects.deployments.monitoring.waiting') };
    // A list has no number that could be missing.
    case 'unavailable': return metric.sourceKind === 'list' ? null : { tone: null, label: t(`${n}.notHere`) };
    case 'paused': return { tone: null, label: t('projects.deployments.services.paused') };
    case 'stopped': return { tone: null, label: t(`${n}.stopped`) };
  }
}

/** Nobody looks: the person paused or stopped it, so what it says of itself is what it would look for. */
export const metricCheckRests = ({ state }: MetricCheckRow): boolean => state.kind === 'paused' || state.kind === 'stopped';

/** The day a paused check goes on, for its menu; null while it isn't paused until one. */
export function metricCheckPausedUntil({ state }: MetricCheckRow): string | null {
  return state.kind !== 'paused' || state.until === null ? null : t(`${n}.pausedUntil`, {
    time: formatWithCachedDateTimeFormatter(new Date(state.until), undefined, { weekday: 'short', day: 'numeric', month: 'long' }) });
}

/** The look that began the present crossing, when the last looks reach back to a normal one. */
export function metricCheckCrossing(readings: readonly MetricCheckReading[]): MetricCheckReading | null {
  let first: MetricCheckReading | null = null;
  for (const reading of [...readings].reverse()) {
    if (reading.state === 'fine') return first;
    if (isCrossed(reading.state)) first = reading;
  }
  return null;
}

const DAY_MS = 86_400_000;
const MONTH_DAYS = 30;
/**
 * The share of the last 30 days its number kept within the limit, by the reader's own days; a day it couldn't be read
 * counts for nothing. A check that looks several times a day keeps fewer days than that: then nothing is said.
 */
function daysWithinLimit(readings: readonly MetricCheckReading[], nowMs = Date.now()): number | null {
  const oldest = readings[0];
  if (!oldest || (readings.length >= SERVICE_CHECK_ROW_BARS && nowMs - oldest.at < (MONTH_DAYS - 1) * DAY_MS)) return null;
  const days = new Map<string, boolean>();
  for (const { at, state } of readings) {
    if (at < nowMs - MONTH_DAYS * DAY_MS || (state !== 'fine' && !isCrossed(state))) continue;
    const day = new Date(at).toDateString();
    days.set(day, state === 'fine' && days.get(day) !== false);
  }
  return days.size === 0 ? null : Math.round([...days.values()].filter(Boolean).length / days.size * 100);
}

/**
 * Line 2: why it can't be read, since when it is past its limit, else its limit and how often it looks. `now` is what
 * a look asked for just now has to say; it stands in place of everything but the limit.
 */
export function metricCheckByline(row: MetricCheckListRow, now: string | null = null): string {
  const { metric } = row;
  const { state, lastReadingAt } = metric;
  const latest = row.readings.at(-1);
  const limits = metricCheckReadingLimits(metric, latest);
  // A crossed state names the recorded limit when the reading carries one.
  const limit = state.kind === 'source_not_reachable' || (isCrossed(state.kind) && pastLimitText(metric, limits)) ? undefined : metricCheckCrossedLimit(metric, limits);
  if (now) return [limit ? limitText(limit) : null, now].filter(Boolean).join(' · ');
  const reason = state.kind === 'source_not_reachable' ? latest?.reason : undefined;
  const since = isCrossed(state.kind) ? metricCheckCrossing(row.readings)?.at ?? null : null;
  const readAt = lastReadingAt === null ? null : formatServiceCheckMoment(lastReadingAt);
  const parts = [
    (reason ? describeKnownWorkflowRunFailure(reason)?.message : null)
      ?? (state.kind === 'source_not_reachable' && readAt ? t(`${n}.lastRead`, { time: readAt }) : null),
    state.kind === 'unavailable' && !limit && metric.sourceKind !== 'list' ? t(`${n}.notHereWhy`) : null,
    limit ? limitText(limit) : null,
    since !== null ? t(`${n}.since`, { time: formatServiceCheckMoment(since) })
      : (isCrossed(state.kind) || (state.kind === 'fine' && latest?.value.kind === 'unavailable')) && readAt
        ? t('projects.deployments.monitoring.checkedAt', { time: readAt }) : null,
    row.look?.words ?? null,
    state.kind === 'fine' || metricCheckRests(metric) || (state.kind === 'unavailable' && (limit || metric.sourceKind === 'list')) || state.kind === 'not_looked_yet' || state.kind === 'not_enough_data' ? formatTriggerSummary(metric.trigger) : null,
    metric.canChange ? null
      : metric.setUpBy ? t('projects.deployments.monitoring.setUpBy', { name: metric.setUpBy }) : t(`${n}.somebodyElse`),
  ];
  return parts.filter(Boolean).join(' · ');
}

/** A check of a number as the Checks list draws any check: its bars, its line, its last value and its state. */
export function metricCheckListFacts(row: MetricCheckListRow): ServiceCheckListFacts {
  const { metric } = row;
  const { lastValue, unit } = metric;
  const window = row.readings.slice(-SERVICE_CHECK_ROW_BARS);
  const status = STATUS[metric.state.kind];
  const limits = metricCheckReadingLimits(metric, row.readings.at(-1));
  const crossed = isCrossed(metric.state.kind);
  const unread = metric.state.kind === 'source_not_reachable';
  return {
    title: metricCheckTitle(metric), titleIdentifier: false, targetLabel: null, targetMeta: null, kind: null, every: null, lastResult: null,
    lastTone: metric.state.kind === 'crossed_second_limit' ? 'danger' : crossed || unread ? 'warning' : null,
    status,
    recent: { partialLead: false, bars: [
      ...Array.from({ length: SERVICE_CHECK_ROW_BARS - window.length }, (_, index) => ({ key: `empty:${index}`, tone: 'unobserved' as const, observedAt: null, status: null })),
      ...window.map((reading) => ({ key: String(reading.at), tone: READING_TONE[reading.state], observedAt: reading.at, status: STATUS[reading.state] })),
    ] },
    readings: [], limit: null, latencyMs: null,
    // The line of the last looks: a look without a number stays a gap, never a zero.
    response24h: window.map(({ at, value }) => ({ observedAt: at, latencyMs: value.kind === 'available' ? value.value : null })),
    historyLabel: t(`${n}.history`, { count: window.length }),
    collectorTrend: null, usualMs: null,
    // The number it can't read now is not stated as if it were today's; the line beside it keeps the last ones.
    valueText: unread ? '—' : lastValue.kind === 'available'
      ? [formatCheckNumber(lastValue.value), unit.kind === 'available' ? unit.value : null].filter(Boolean).join(' ') : null,
    valueLabel: null,
    ruleText: limits.kind === 'available' && limits.value[0] ? limitText(limits.value[0]) : null,
    uptimePercent: daysWithinLimit(row.readings), failingSince: null, causeText: null, observationDisclosure: null, observerMachineId: null,
  };
}

/** What the numbers add to the glance line and to Needs you; a colleague's check is not the person's to fix. */
export function metricCheckSummary(rows: readonly MetricCheckListRow[]) {
  let passing = 0; let paused = 0;
  const needsYou = new Set<string>();
  for (const { key, metric } of rows) {
    const { kind } = metric.state;
    if (kind === 'fine') passing += 1;
    else if (kind === 'paused') paused += 1;
    if (metric.canChange && (isCrossed(kind) || kind === 'source_not_reachable')) needsYou.add(key);
  }
  return { passing, paused, needsYou };
}
