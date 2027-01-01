import {
  ACCOUNT_PLAN_MONTHLY_QUOTA_LIMIT_KEYS,
  SANDBOX_MILLICREDITS_PER_STANDARD_HOUR,
  type AccountLimitsV1,
  type AccountPlanQuotaV1,
  type AccountPlanResponseV1,
} from '@happier-dev/protocol/plans/accountPlanV1';
import { QUOTA_REMAINING_WARNING_THRESHOLD_PCT } from '@happier-dev/protocol/connect/accountHealth';

import { t } from '@/text';
import {
  formatWithCachedDateTimeFormatter,
  formatWithCachedNumberFormatter,
} from '@/utils/datetime/cachedIntlFormatters';

import { formatCloudComputerHours } from '@/components/settings/machines/managed/cloudComputerPresentation';
import { formatRetentionChange, formatRetentionPeriod, formatStorageBytes } from './planSurfaceCopy';

/**
 * "Your plan this month": the plan's limits beside what the person used, grouped by when a number
 * changes (running now, this month, stored). Every row is a fact the plan read carries; a quantity
 * the server does not report is left out rather than drawn empty.
 */

/** Colour is state: amber near (the shared quota warning boundary) and at a monthly cap, rose over. */
export type PlanLimitState = 'ok' | 'near' | 'full' | 'over';
export type PlanQuotaMetric = AccountPlanQuotaV1['meters'][number]['metric'];

export type PlanLimitRowModel = Readonly<{
  id: string;
  label: string;
  /**
   * What the limit covers; with a `mark`, the reset applied to it. `scheduled` is a lower limit on its way
   * ("Lowers to 20,000 on Feb 1"), which replaces the line until its day.
   */
  sub: string | Readonly<{ before: string; mark: string; after: string }> | Readonly<{ scheduled: string }>;
  /** The count ("27,900"), or null while the month's quota is read. */
  value: string | null;
  /** The quiet tail after it: " of 25,000", " · no limit", " kept". */
  tail: string;
  /** The bar's used share, 0–100. */
  fillPct: number;
  /** Where the plan's own limit sits once a reset raised the scale, or where a scheduled lower limit falls, 0–1. */
  marker?: number;
  state: PlanLimitState;
  note?: string;
  /** The meter a reset can raise, when this row is one. */
  metric?: PlanQuotaMetric;
}>;

export type PlanQuotaGroupModel = Readonly<{
  id: 'running' | 'month' | 'storage';
  title: string;
  cadence: string;
  rows: readonly PlanLimitRowModel[];
}>;

/**
 * The meters that refill each month, in the plan's order. These are the protocol's quota meters
 * (`AccountPlanQuotaV1['meters'][number]['metric']`), which are exactly the meters a reset can raise.
 */
export const PLAN_QUOTA_MONTH_METRICS: readonly PlanQuotaMetric[] = [
  'hosted_ingress_events',
  'analytics_events',
  'voice_seconds',
  'growth_crawl_pages',
  'growth_gsc_syncs',
  'growth_social_jobs',
];

export function metricCopy(
  metric: PlanQuotaMetric,
): Readonly<{ label: string; sub: string }> {
  switch (metric) {
    case 'hosted_ingress_events':
      return {
        label: t('planSurface.quota.inbound'),
        sub: t('planSurface.quota.inboundSub'),
      };
    case 'analytics_events':
      return {
        label: t('planSurface.quota.analytics'),
        sub: t('planSurface.quota.analyticsSub'),
      };
    case 'voice_seconds':
      return {
        label: t('planSurface.quota.voice'),
        sub: t('planSurface.quota.voiceSub'),
      };
    case 'growth_crawl_pages':
      return {
        label: t('planSurface.quota.crawl'),
        sub: t('planSurface.quota.crawlSub'),
      };
    case 'growth_gsc_syncs':
      return {
        label: t('planSurface.quota.searchConsole'),
        sub: t('planSurface.quota.searchConsoleSub'),
      };
    case 'growth_social_jobs':
      return {
        label: t('planSurface.quota.social'),
        sub: t('planSurface.quota.socialSub'),
      };
  }
}

/** The unit a month meter's limit reads in, after its figure: " min" for voice, nothing for a count. */
function metricUnit(metric: PlanQuotaMetric): string {
  return metric === 'voice_seconds' ? ` ${t('planSurface.quota.minutesUnit')}` : '';
}

/** The plan's limit as the person reads it: voice in whole minutes, everything else a count. */
export function toDisplayUnits(metric: PlanQuotaMetric, value: number): number {
  return metric === 'voice_seconds' ? Math.floor(value / 60) : value;
}

/** The meter's own unit for a figure the person typed in display units: voice minutes back to seconds. */
export function fromDisplayUnits(metric: PlanQuotaMetric, value: number): number {
  return metric === 'voice_seconds' ? value * 60 : value;
}

/** A prepaid balance an Admin can correct: voice in seconds, sandbox in integer millicredits. */
export type PrepaidCreditMeter = 'voice_seconds' | 'sandbox_credits';

/**
 * A prepaid balance as the person reads it: minutes of voice, or hours of a cloud computer to a tenth, rounded towards
 * zero as everywhere those hours stand.
 */
export function prepaidCreditToDisplay(meter: PrepaidCreditMeter, amount: number): number {
  return meter === 'voice_seconds'
    ? toDisplayUnits('voice_seconds', amount)
    : Math.trunc(amount / SANDBOX_MILLICREDITS_PER_STANDARD_HOUR * 10) / 10;
}

/** The ledger amount for a correction typed in minutes of voice or cloud computer hours. */
export function prepaidCreditFromDisplay(meter: PrepaidCreditMeter, value: number): number {
  return meter === 'voice_seconds'
    ? fromDisplayUnits('voice_seconds', value)
    : Math.round(value * SANDBOX_MILLICREDITS_PER_STANDARD_HOUR);
}

const isPlanQuotaMetric = (meter: string): meter is PlanQuotaMetric =>
  (PLAN_QUOTA_MONTH_METRICS as readonly string[]).includes(meter);

/** A meter id as a reset names it; `null` for one this client does not know. */
export function planQuotaMetricOf(meter: string): PlanQuotaMetric | null {
  return isPlanQuotaMetric(meter) ? meter : null;
}

export function resolvePlanLimitState(
  used: number,
  limit: number | null,
  atCap: 'full' | 'near',
): PlanLimitState {
  if (limit === null || limit < 0) return 'ok';
  if (used > limit) return 'over';
  if (limit === 0) return 'ok';
  if (used === limit) return atCap;
  return (1 - used / limit) * 100 <= QUOTA_REMAINING_WARNING_THRESHOLD_PCT
    ? 'near'
    : 'ok';
}

const share = (used: number, limit: number | null) =>
  limit === null || limit <= 0
    ? 0
    : Math.max(0, Math.min(100, (used / limit) * 100));

/** The last UTC day a month's allowance (and a reset applied to it) lasts: "31 Dec". */
export function formatQuotaLastDay(
  expiresAtIso: string,
  locale: string | undefined = undefined,
): string {
  return formatWithCachedDateTimeFormatter(
    Date.parse(expiresAtIso) - 1,
    locale,
    { day: 'numeric', month: 'short', timeZone: 'UTC' },
  );
}

/** The day the month's allowances start again: "Jan 1". */
export function formatQuotaResetDay(
  expiresAtIso: string,
  locale?: string,
): string {
  return formatWithCachedDateTimeFormatter(Date.parse(expiresAtIso), locale, {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });
}

export function buildMonthRow(
  meter: AccountPlanQuotaV1['meters'][number],
  expiresAtIso: string,
  locale: string | undefined = undefined,
): PlanLimitRowModel {
  const copy = metricCopy(meter.metric);
  const units = (value: number) =>
    formatWithCachedNumberFormatter(toDisplayUnits(meter.metric, value), locale);
  const unit = metricUnit(meter.metric);
  const raised =
    meter.granted > 0 &&
    meter.baseLimit !== null &&
    meter.limit !== null &&
    meter.limit > meter.baseLimit;
  const state = resolvePlanLimitState(meter.used, meter.limit, 'near');
  return {
    id: meter.metric,
    metric: meter.metric,
    label: copy.label,
    sub: raised
      ? {
          before: t('planSurface.quota.resetAppliedBefore'),
          mark: `+${units(meter.granted)}`,
          after: t('planSurface.quota.resetAppliedAfter', {
            date: formatQuotaLastDay(expiresAtIso, locale),
          }),
        }
      : copy.sub,
    value: units(meter.used),
    tail:
      meter.limit === null
        ? ` · ${t('planSurface.quota.noLimit')}`
        : ` ${t('planSurface.quota.of', { limit: `${units(raised ? meter.baseLimit! : meter.limit)}${unit}` })}`,
    fillPct: share(meter.used, meter.limit),
    ...(raised ? { marker: meter.baseLimit! / meter.limit! } : {}),
    state,
    ...(state === 'near' && meter.used >= (meter.limit ?? Infinity)
      ? { note: t('planSurface.quota.atLimit') }
      : {}),
  };
}

/** A count against its limit; `undefined` is a limit the plan does not report, drawn as the count alone. */
function countRow(
  id: string,
  label: string,
  sub: string,
  used: number,
  limit: number | null | undefined,
  locale: string | undefined,
): PlanLimitRowModel {
  const state = resolvePlanLimitState(used, limit ?? null, 'full');
  return {
    id,
    label,
    sub,
    value: formatWithCachedNumberFormatter(used, locale),
    tail:
      limit === undefined
        ? ''
        : limit === null
          ? ` · ${t('planSurface.quota.noLimit')}`
          : ` ${t('planSurface.quota.of', { limit: formatWithCachedNumberFormatter(limit, locale) })}`,
    fillPct: share(used, limit ?? null),
    state,
    ...(state === 'full' ? { note: t('planSurface.quota.allInUse') } : {}),
  };
}

/** Whether a month meter belongs to this plan: one it neither includes nor raised, and nobody used, is left out. */
function isIncluded(meter: AccountPlanQuotaV1['meters'][number]): boolean {
  return meter.limit === null || meter.limit > 0 || meter.used > 0;
}

/** Included month meter kinds in the plan's order, without formatting display rows. */
export function selectIncludedQuotaMonthMetrics(
  quota: AccountPlanQuotaV1 | null,
): PlanQuotaMetric[] {
  if (!quota) return [...PLAN_QUOTA_MONTH_METRICS];
  const byMetric = new Map<PlanQuotaMetric, AccountPlanQuotaV1['meters'][number]>();
  for (const meter of quota.meters) {
    if (!byMetric.has(meter.metric)) byMetric.set(meter.metric, meter);
  }
  const metrics: PlanQuotaMetric[] = [];
  for (const metric of PLAN_QUOTA_MONTH_METRICS) {
    const meter = byMetric.get(metric);
    if (meter && isIncluded(meter)) metrics.push(metric);
  }
  return metrics;
}

/**
 * The month meters a plan includes, in the plan's order: the person's plan, or a Team's pooled one. While the
 * quota is read (`null`) every meter keeps its place with its label, and only the figures wait.
 */
export function buildQuotaMonthRows(
  quota: AccountPlanQuotaV1 | null,
  locale: string | undefined = undefined,
): PlanLimitRowModel[] {
  if (!quota) {
    return PLAN_QUOTA_MONTH_METRICS.map((metric) => ({
      id: metric,
      metric,
      ...metricCopy(metric),
      value: null,
      tail: '',
      fillPct: 0,
      state: 'ok' as const,
    }));
  }
  return PLAN_QUOTA_MONTH_METRICS.flatMap((metric) => {
    const meter = quota.meters.find((entry) => entry.metric === metric);
    return meter && isIncluded(meter)
      ? [buildMonthRow(meter, quota.expiresAt, locale)]
      : [];
  });
}

/**
 * The cloud computer hours the month still includes. What was bought or credited on top has a row of its own. `null` where the
 * Home doesn't count them, or there are none.
 */
function cloudComputerHoursRow(left: number | null | undefined, includedHours: number, held: boolean): PlanLimitRowModel | null {
  if (left == null || (includedHours <= 0 && left <= 0)) return null;
  const row = { id: 'cloudComputerHours', label: t('cloudComputers.titlePlural'), sub: t('cloudComputers.preview'),
    value: t('cloudComputers.hoursLeft', { hours: formatCloudComputerHours(left) }), tail: '', ...(held ? { note: t('cloudComputers.heldWhileOn') } : {}) };
  if (includedHours <= 0) return { ...row, fillPct: 0, state: 'ok' };
  const included = includedHours * SANDBOX_MILLICREDITS_PER_STANDARD_HOUR;
  const used = Math.max(0, included - left);
  const state = resolvePlanLimitState(used, included, 'near');
  return { ...row, value: t('cloudComputers.hoursLeftOfIncluded', { left: formatCloudComputerHours(left), total: formatCloudComputerHours(included) }),
    fillPct: share(used, included), state, ...(used >= included && !held ? { note: t('planSurface.quota.atLimit') } : {}) };
}

/** The hours bought or credited on top of the month's. */
function addedCloudHoursRows(added: number): PlanLimitRowModel[] {
  if (added <= 0) return [];
  return [{
    id: 'addedCloudHours',
    label: t('cloudComputers.addedHours'),
    sub: t('cloudComputers.addedHoursSub'),
    value: t('cloudComputers.hoursLeftShort', { hours: formatCloudComputerHours(added) }),
    tail: '',
    fillPct: 0,
    state: 'ok',
  }];
}

/** The Backup Vault's last measured size: an estimate, never a live balance. */
function backupVaultRows(live: AccountPlanQuotaV1['live'], locale: string | undefined): PlanLimitRowModel[] {
  if (live?.backupVaultBytesEstimate === undefined || live.backupVaultMeasuredDay === undefined) return [];
  return [{
    id: 'backupVault',
    label: t('planSurface.quotaLive.backupVault'),
    sub: t('planSurface.quotaLive.backupVaultSub', {
      // The measured UTC day, as the month's reset day reads.
      date: formatQuotaResetDay(`${live.backupVaultMeasuredDay}T00:00:00.000Z`, locale),
    }),
    value: formatStorageBytes(live.backupVaultBytesEstimate, locale),
    tail: '',
    fillPct: 0,
    state: 'ok',
  }];
}

/** The Vault's own sheet: the same measured size against the size bought; null where the Home hasn't measured it. */
export function buildBackupVaultUsageRow(
  live: AccountPlanQuotaV1['live'],
  storageBytes: number,
  locale: string | undefined = undefined,
): PlanLimitRowModel | null {
  const [row] = backupVaultRows(live, locale);
  const used = live?.backupVaultBytesEstimate;
  if (!row || used === undefined) return null;
  return {
    ...row,
    label: t('planSurface.vaultSheet.used'),
    tail: ` ${t('planSurface.quota.of', { limit: formatStorageBytes(storageBytes, locale) })}`,
    fillPct: share(used, storageBytes),
    state: resolvePlanLimitState(used, storageBytes, 'near'),
  };
}

/**
 * The balances a quota read carries beside its month meters, for a Home owner's view of a person: the Backup Vault, the
 * cloud computer hours the month still includes, and those added on top. A balance the read does not carry is left out.
 */
export function buildQuotaBalanceRows(
  quota: AccountPlanQuotaV1 | null,
  locale: string | undefined = undefined,
  includedCloudHours = 0,
): PlanLimitRowModel[] {
  const live = quota?.live;
  const rows = backupVaultRows(live, locale);
  const included = cloudComputerHoursRow(live?.sandboxIncludedMillicredits, includedCloudHours, false);
  if (included) rows.push(included);
  // The settled balance, the one a correction changes and names again.
  rows.push(...addedCloudHoursRows(live?.sandboxPurchasedMillicredits ?? 0));
  return rows;
}

type PlanLimitChange = NonNullable<AccountPlanResponseV1['upcomingChange']>['changes'][number];
type PlanLowering = Readonly<{
  /** The day it takes effect, where the reader is: "Feb 1". */
  day: string;
  /** Each reduction by the limit it lowers: a plan limit's key, or `graceDays`. */
  byLimit: ReadonlyMap<string, PlanLimitChange & { to: number }>;
}>;

/**
 * The reductions the Home scheduled for this person's plan, as the plan read sends them. The server alone decides
 * what is a reduction and until when it is upcoming; a path this client has no place for is never asked for.
 */
function readPlanLowering(
  upcoming: AccountPlanResponseV1['upcomingChange'],
  locale: string | undefined,
): PlanLowering | null {
  if (!upcoming) return null;
  const byLimit = new Map<string, PlanLimitChange & { to: number }>();
  for (const change of upcoming.changes) {
    const limit =
      change.path === 'graceDays'
        ? change.path
        : /^plans\..+\.limits\.([^.]+)$/.exec(change.path)?.[1];
    if (limit && change.to !== null) byLimit.set(limit, { ...change, to: change.to });
  }
  return {
    day: formatWithCachedDateTimeFormatter(Date.parse(upcoming.effectiveAt), locale, {
      day: 'numeric',
      month: 'short',
    }),
    byLimit,
  };
}

/** Where a new limit falls on a bar scaled to today's; a limit that is none today has no bar to tick. */
function loweredShare(next: number, limit: number | null | undefined): Readonly<{ share?: number }> {
  return typeof limit === 'number' && limit > 0 ? { share: next / limit } : {};
}

/**
 * A row whose limit is lowered: its sub line says the new limit and the day in the row's own unit, and its bar takes
 * the tick where the new limit falls. Today's limit stays the row's value, because it is the one in force.
 */
function lowered(
  row: PlanLimitRowModel,
  lowering: PlanLowering | null,
  limit: keyof AccountLimitsV1,
  read: (to: number) => Readonly<{ to: string; share?: number }>,
): PlanLimitRowModel {
  const change = lowering?.byLimit.get(limit);
  if (!lowering || !change) return row;
  const { to, share } = read(change.to);
  const copy = { to, date: lowering.day };
  return {
    ...row,
    sub: {
      scheduled:
        change.from === null
          ? t('planSurface.lowering.limited', copy)
          : t('planSurface.lowering.lowers', copy),
    },
    ...(share === undefined ? {} : { marker: share }),
  };
}

/**
 * The scheduled reductions to limits that have no row on the page (subagent transcripts, tool outputs, the days
 * history is kept after a plan ends), in one sentence for the foot of the limits sheet. Null when there is none.
 */
export function buildPlanQuotaNote(
  upcoming: AccountPlanResponseV1['upcomingChange'],
  locale: string | undefined = undefined,
): string | null {
  const lowering = readPlanLowering(upcoming, locale);
  if (!lowering) return null;
  const kept = (limit: string, say: (period: string) => string): string[] => {
    const change = lowering.byLimit.get(limit);
    if (!change) return [];
    const period = formatRetentionChange(change.from, change.to, locale);
    const clause = say(period.to);
    return [period.from === null ? clause : t('planSurface.lowering.downFrom', { change: clause, from: period.from })];
  };
  const changes = [
    ...kept('subagentRetentionDays', (period) => t('planSurface.lowering.subagentsKept', { period })),
    ...kept('toolOutputRetentionDays', (period) => t('planSurface.lowering.toolOutputsKept', { period })),
    ...kept('graceDays', (period) => t('planSurface.lowering.graceKept', { period })),
  ];
  return changes.length
    ? t('planSurface.lowering.note', {
        date: lowering.day,
        changes: changes.join(t('planSurface.lowering.noteSeparator')),
      })
    : null;
}

export function buildPlanQuotaGroups(
  data: AccountPlanResponseV1,
  locale: string | undefined = undefined,
  /** One of the person's cloud computers runs, so some of their hours are set aside. */
  cloudComputerRunning = false,
): PlanQuotaGroupModel[] {
  const { limits, usage, quota } = data;
  const live = quota?.live;
  const formatNumber = (value: number) => formatWithCachedNumberFormatter(value, locale);
  const lowering = readPlanLowering(data.upcomingChange, locale);
  /** A count lowered to `to`. */
  const count = (limit: number | null | undefined) => (to: number) => ({
    to: formatNumber(to),
    ...loweredShare(to, limit),
  });
  /** A limit made of what the plan includes plus what was bought: the plan's part drops, the bought part stays. */
  const included = (limit: number, planPart: number | null | undefined) => (to: number) => {
    const next = to + (typeof planPart === 'number' ? Math.max(0, limit - planPart) : 0);
    return { to: formatNumber(next), ...loweredShare(next, limit) };
  };
  const running: PlanLimitRowModel[] = [];
  // What runs right now, counted by the server for this read; it keeps its places while the quota arrives.
  const liveRow = (
    id: string,
    label: string,
    sub: string,
    used: number | undefined,
    limit: number | null | undefined,
  ): PlanLimitRowModel =>
    used === undefined
      ? { id, label, sub, value: null, tail: '', fillPct: 0, state: 'ok' }
      : countRow(id, label, sub, used, limit, locale);
  if (live || !quota) {
    running.push(
      lowered(
        liveRow(
          'connectedMachines',
          t('planSurface.quotaLive.machines'),
          t('planSurface.quotaLive.machinesSub'),
          live?.connectedMachines,
          limits.registeredPersistentMachinesMax,
        ),
        lowering,
        'registeredPersistentMachinesMax',
        count(limits.registeredPersistentMachinesMax),
      ),
      lowered(
        liveRow(
          'concurrentAgents',
          t('planSurface.quotaLive.agents'),
          t('planSurface.quotaLive.agentsSub'),
          live?.concurrentAgents,
          limits.concurrentInteractiveRuns,
        ),
        lowering,
        'concurrentInteractiveRuns',
        count(limits.concurrentInteractiveRuns),
      ),
      lowered(
        liveRow(
          'workflowRuns',
          t('planSurface.quotaLive.workflows'),
          t('planSurface.quotaLive.workflowsSub'),
          live?.workflowRuns,
          limits.automationConcurrentRuns,
        ),
        lowering,
        'automationConcurrentRuns',
        count(limits.automationConcurrentRuns),
      ),
    );
  }
  if (usage.managedServers !== undefined && limits.managedServers) {
    running.push(
      lowered(
        countRow(
          'managedServers',
          t('planSurface.quota.managedServers'),
          // The limit in force can hold servers bought beside the plan's own: the line names each share.
          typeof limits.includedManagedServers === 'number' && limits.managedServers > limits.includedManagedServers
            ? t('planSurface.quota.managedServersSubAdded', {
                included: formatNumber(limits.includedManagedServers),
                added: formatNumber(limits.managedServers - limits.includedManagedServers),
              })
            : t('planSurface.quota.managedServersSub'),
          usage.managedServers,
          limits.managedServers,
          locale,
        ),
        lowering,
        'includedManagedServers',
        included(limits.managedServers, limits.includedManagedServers),
      ),
    );
  }
  if (usage.serverMonitors !== undefined && limits.serverMonitors) {
    running.push(
      lowered(
        countRow(
          'serverMonitors',
          t('planSurface.quota.uptimeChecks'),
          t('planSurface.quota.uptimeChecksSub'),
          usage.serverMonitors,
          limits.serverMonitors,
          locale,
        ),
        lowering,
        'includedServerMonitors',
        included(limits.serverMonitors, limits.includedServerMonitors),
      ),
    );
  }
  // Hosted voice runs one conversation at a time where the plan includes it; a plan without it shows nothing.
  if (live && (limits.voiceConcurrentSessions || live.activeVoiceSessions > 0)) {
    running.push(
      lowered(
        countRow(
          'voiceAtOnce',
          t('planSurface.quotaLive.voiceAtOnce'),
          t('planSurface.quotaLive.voiceAtOnceSub'),
          live.activeVoiceSessions,
          limits.voiceConcurrentSessions,
          locale,
        ),
        lowering,
        'voiceConcurrentSessions',
        count(limits.voiceConcurrentSessions),
      ),
    );
  }
  // Read on demand: the rows keep their places while it arrives. The plan names a month limit in the unit the
  // person reads (voice in minutes); the meter counts in its own (seconds), and the bar is scaled to the meter.
  const month = buildQuotaMonthRows(quota ?? null, locale).map((row) => {
    const metric = row.metric;
    if (!metric) return row;
    const limitKey = ACCOUNT_PLAN_MONTHLY_QUOTA_LIMIT_KEYS[metric].find(key => lowering?.byLimit.has(key));
    if (!limitKey) return row;
    return lowered(row, lowering, limitKey, (to) => ({
      to: `${formatNumber(to)}${metricUnit(metric)}`,
      ...loweredShare(
        fromDisplayUnits(metric, to),
        quota?.meters.find((entry) => entry.metric === metric)?.limit,
      ),
    }));
  });
  const cloudHours = cloudComputerHoursRow(live?.sandboxIncludedMillicredits, limits.cloudComputerHoursPerMonth ?? 0, cloudComputerRunning);
  if (cloudHours) {
    month.push(lowered(cloudHours, lowering, 'cloudComputerHoursPerMonth', (to) => ({
      to: t('cloudComputers.hours', { hours: formatWithCachedNumberFormatter(to, locale) }),
    })));
  }
  const storage: PlanLimitRowModel[] = [];
  if (usage.artifactStorageBytes !== null) {
    const used = usage.artifactStorageBytes;
    const limit = limits.artifactStorageBytes;
    const state = resolvePlanLimitState(used, limit, 'full');
    storage.push(
      lowered(
        {
          id: 'cloudFiles',
          label: t('planSurface.quota.cloudFiles'),
          sub: t('planSurface.quota.cloudFilesSub'),
          value: formatStorageBytes(used, locale),
          tail:
            limit === null
              ? ` · ${t('planSurface.quota.noLimit')}`
              : ` ${t('planSurface.quota.of', { limit: formatStorageBytes(limit, locale) })}`,
          fillPct: share(used, limit),
          state,
        },
        lowering,
        'artifactStorageBytes',
        (to) => ({ to: formatStorageBytes(to, locale), ...loweredShare(to, limit) }),
      ),
    );
  }
  storage.push(
    lowered(
      countRow(
        'pinnedSessions',
        t('planSurface.quota.pinnedSessions'),
        t('planSurface.quota.pinnedSessionsSub'),
        usage.pinnedSessions,
        limits.pinnedSessions,
        locale,
      ),
      lowering,
      'pinnedSessions',
      count(limits.pinnedSessions),
    ),
  );
  // A period has no bar to tick: the line alone says the shorter one.
  storage.push(
    lowered(
      {
        id: 'sessionHistory',
        label: t('planSurface.quota.sessionHistory'),
        sub: t('planSurface.quota.sessionHistorySub'),
        value: formatRetentionPeriod(limits.sessionRetentionDays),
        tail:
          limits.sessionRetentionDays === null
            ? ''
            : ` ${t('planSurface.quota.kept')}`,
        fillPct: 0,
        state: 'ok',
      },
      lowering,
      'sessionRetentionDays',
      (to) => ({ to: formatRetentionPeriod(to) }),
    ),
  );
  // Rows after these are add-ons the person bought or was credited, which the group's title then names.
  const includedStorageRows = storage.length;
  if (live?.extraAlwaysOnServers) {
    storage.push({
      id: 'extraManagedServers',
      label: t('planSurface.quotaLive.extraServers'),
      sub:
        limits.includedManagedServers
          ? t('planSurface.quotaLive.extraServersSub', {
              count: formatNumber(limits.includedManagedServers),
            })
          : t('planSurface.quotaLive.extraServersSubNone'),
      value: formatNumber(live.extraAlwaysOnServers),
      tail: '',
      fillPct: 0,
      state: 'ok',
    });
  }
  // What is left of them now: a computer that is on holds some.
  if (live?.sandboxAvailableMillicredits != null
      && (live.sandboxIncludedMillicredits != null || live.sandboxPurchasedMillicredits !== undefined)) {
    storage.push(...addedCloudHoursRows(live.sandboxAvailableMillicredits - (live.sandboxIncludedMillicredits ?? 0)));
  }
  storage.push(...backupVaultRows(live, locale));
  return [
    ...(running.length
      ? [
          {
            id: 'running' as const,
            title: t('planSurface.quota.runningTitle'),
            cadence: t('planSurface.quota.runningCadence'),
            rows: running,
          },
        ]
      : []),
    ...(month.length
      ? [
          {
            id: 'month' as const,
            title: t('planSurface.quota.monthTitle'),
            cadence: quota
              ? t('planSurface.quota.monthCadence', {
                  date: formatQuotaResetDay(quota.expiresAt, locale),
                })
              : '',
            rows: month,
          },
        ]
      : []),
    {
      id: 'storage' as const,
      title:
        storage.length > includedStorageRows
          ? t('planSurface.quotaLive.storageAddOnsTitle')
          : t('planSurface.quota.storageTitle'),
      cadence: t('planSurface.quota.storageCadence'),
      rows: storage,
    },
  ];
}
