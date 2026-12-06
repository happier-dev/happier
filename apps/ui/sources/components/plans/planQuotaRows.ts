import {
  SANDBOX_MILLICREDITS_PER_STANDARD_HOUR,
  type AccountPlanQuotaV1,
  type AccountPlanResponseV1,
} from '@happier-dev/protocol/plans/accountPlanV1';
import { QUOTA_REMAINING_WARNING_THRESHOLD_PCT } from '@happier-dev/protocol/connect/accountHealth';

import { getPreferredLanguage, t } from '@/text';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';

import { formatRetentionPeriod, formatStorageBytes } from './planSurfaceCopy';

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
  sub: string | Readonly<{ before: string; mark: string; after: string }>;
  /** The count ("27,900"), or null while the month's quota is read. */
  value: string | null;
  /** The quiet tail after it: " of 25,000", " · no limit", " kept". */
  tail: string;
  /** The bar's used share, 0–100. */
  fillPct: number;
  /** Where the plan's own limit sits once a reset raised the scale, 0–1. */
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

/** A prepaid balance as the person reads it: whole voice minutes, sandbox hours. */
export function prepaidCreditToDisplay(meter: PrepaidCreditMeter, amount: number): number {
  return meter === 'voice_seconds'
    ? toDisplayUnits('voice_seconds', amount)
    : amount / SANDBOX_MILLICREDITS_PER_STANDARD_HOUR;
}

/** The ledger amount for a correction typed in display units (minutes, hours). */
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
  if (limit === null || limit <= 0) return 'ok';
  if (used > limit) return 'over';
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
  locale = getPreferredLanguage(),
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
  locale = getPreferredLanguage(),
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
  locale = getPreferredLanguage(),
): PlanLimitRowModel {
  const number = new Intl.NumberFormat(locale);
  const copy = metricCopy(meter.metric);
  const units = (value: number) =>
    number.format(toDisplayUnits(meter.metric, value));
  const unit =
    meter.metric === 'voice_seconds'
      ? ` ${t('planSurface.quota.minutesUnit')}`
      : '';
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
  locale: string,
): PlanLimitRowModel {
  const number = new Intl.NumberFormat(locale);
  const state = resolvePlanLimitState(used, limit ?? null, 'full');
  return {
    id,
    label,
    sub,
    value: number.format(used),
    tail:
      limit === undefined
        ? ''
        : limit === null
          ? ` · ${t('planSurface.quota.noLimit')}`
          : ` ${t('planSurface.quota.of', { limit: number.format(limit) })}`,
    fillPct: share(used, limit ?? null),
    state,
    ...(state === 'full' ? { note: t('planSurface.quota.allInUse') } : {}),
  };
}

/** Whether a month meter belongs to this plan: one it neither includes nor raised, and nobody used, is left out. */
function isIncluded(meter: AccountPlanQuotaV1['meters'][number]): boolean {
  return meter.limit === null || meter.limit > 0 || meter.used > 0;
}

/**
 * The month meters a plan includes, in the plan's order: the person's plan, or a Team's pooled one. While the
 * quota is read (`null`) every meter keeps its place with its label, and only the figures wait.
 */
export function buildQuotaMonthRows(
  quota: AccountPlanQuotaV1 | null,
  locale = getPreferredLanguage(),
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
 * The balances a quota read carries beside its month meters, in one place for the person's Plan page and a Home
 * owner's view of that person: the Backup Vault's last measured size (an estimate, never a live balance) and the
 * prepaid sandbox hours left. A balance the read does not carry is left out.
 */
export function buildQuotaBalanceRows(
  quota: AccountPlanQuotaV1 | null,
  locale = getPreferredLanguage(),
): PlanLimitRowModel[] {
  const live = quota?.live;
  const rows: PlanLimitRowModel[] = [];
  if (
    live?.backupVaultBytesEstimate !== undefined &&
    live.backupVaultMeasuredDay !== undefined
  ) {
    rows.push({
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
    });
  }
  if (live && live.sandboxAvailableMillicredits > 0) {
    rows.push({
      id: 'sandboxHours',
      label: t('planSurface.quotaLive.sandbox'),
      sub: t('planSurface.quotaLive.sandboxSub'),
      value: new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(
        live.sandboxAvailableMillicredits / SANDBOX_MILLICREDITS_PER_STANDARD_HOUR,
      ),
      tail: ` ${t('planSurface.quotaLive.hoursLeft')}`,
      fillPct: 0,
      state: 'ok',
    });
  }
  return rows;
}

/** The resets held, as one balance: how many are left, what each does, and when unused ones lapse. */
export function buildQuotaResetsRow(
  quota: AccountPlanQuotaV1 | null,
  locale = getPreferredLanguage(),
): PlanLimitRowModel | null {
  const resets = quota?.resets ?? [];
  if (resets.length === 0) return null;
  return {
    id: 'resets',
    label: t('planSurface.reset.resetsTitle'),
    // The server lists them by when they lapse, soonest first.
    sub: t('planSurface.reset.resetsSub', {
      date: formatQuotaLastDay(resets[0]!.claimExpiresAt, locale),
    }),
    value: new Intl.NumberFormat(locale).format(resets.length),
    tail: ` ${t('planSurface.reset.leftShort')}`,
    fillPct: 0,
    state: 'ok',
  };
}

export function buildPlanQuotaGroups(
  data: AccountPlanResponseV1,
  locale = getPreferredLanguage(),
): PlanQuotaGroupModel[] {
  const { limits, usage, quota } = data;
  const live = quota?.live;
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
      liveRow(
        'connectedMachines',
        t('planSurface.quotaLive.machines'),
        t('planSurface.quotaLive.machinesSub'),
        live?.connectedMachines,
        limits.registeredPersistentMachinesMax,
      ),
      liveRow(
        'concurrentAgents',
        t('planSurface.quotaLive.agents'),
        t('planSurface.quotaLive.agentsSub'),
        live?.concurrentAgents,
        limits.concurrentInteractiveRuns,
      ),
      liveRow(
        'workflowRuns',
        t('planSurface.quotaLive.workflows'),
        t('planSurface.quotaLive.workflowsSub'),
        live?.workflowRuns,
        limits.automationConcurrentRuns,
      ),
    );
  }
  if (usage.managedServers !== undefined && limits.managedServers) {
    running.push(
      countRow(
        'managedServers',
        t('planSurface.quota.managedServers'),
        t('planSurface.quota.managedServersSub'),
        usage.managedServers,
        limits.managedServers,
        locale,
      ),
    );
  }
  if (usage.serverMonitors !== undefined && limits.serverMonitors) {
    running.push(
      countRow(
        'serverMonitors',
        t('planSurface.quota.uptimeChecks'),
        t('planSurface.quota.uptimeChecksSub'),
        usage.serverMonitors,
        limits.serverMonitors,
        locale,
      ),
    );
  }
  // Hosted voice runs one conversation at a time where the plan includes it; a plan without it shows nothing.
  if (live && (limits.voiceConcurrentSessions || live.activeVoiceSessions > 0)) {
    running.push(
      countRow(
        'voiceAtOnce',
        t('planSurface.quotaLive.voiceAtOnce'),
        t('planSurface.quotaLive.voiceAtOnceSub'),
        live.activeVoiceSessions,
        limits.voiceConcurrentSessions,
        locale,
      ),
    );
  }
  // Read on demand: the rows keep their places while it arrives.
  const month = buildQuotaMonthRows(quota ?? null, locale);
  const storage: PlanLimitRowModel[] = [];
  if (usage.artifactStorageBytes !== null) {
    const used = usage.artifactStorageBytes;
    const limit = limits.artifactStorageBytes;
    const state = resolvePlanLimitState(used, limit, 'full');
    storage.push({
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
    });
  }
  storage.push(
    countRow(
      'pinnedSessions',
      t('planSurface.quota.pinnedSessions'),
      t('planSurface.quota.pinnedSessionsSub'),
      usage.pinnedSessions,
      limits.pinnedSessions,
      locale,
    ),
  );
  storage.push({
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
  });
  // Rows after these are add-ons the person bought or was credited, which the group's title then names.
  const includedStorageRows = storage.length;
  if (live?.extraAlwaysOnServers) {
    storage.push({
      id: 'extraManagedServers',
      label: t('planSurface.quotaLive.extraServers'),
      sub:
        limits.includedManagedServers
          ? t('planSurface.quotaLive.extraServersSub', {
              count: new Intl.NumberFormat(locale).format(
                limits.includedManagedServers,
              ),
            })
          : t('planSurface.quotaLive.extraServersSubNone'),
      value: new Intl.NumberFormat(locale).format(live.extraAlwaysOnServers),
      tail: '',
      fillPct: 0,
      state: 'ok',
    });
  }
  storage.push(...buildQuotaBalanceRows(quota ?? null, locale));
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
