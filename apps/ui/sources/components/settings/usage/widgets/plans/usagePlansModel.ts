import { isQuotaReadingExpired, resolveQuotaReadingExpiry } from '@/sync/domains/connectedServices/accountUsage/quotaReadingExpiry';
import { projectBorrowedPoolQuotaMeter } from '@happier-dev/protocol/connect/connectedServicePoolSelection';
import { isConnectedServiceQuotaObservationFresh, wasConnectedServiceQuotaObserved } from '@happier-dev/protocol/connect/quotaObservationTime';
import type { ConnectedServiceQuotaGetResultV1 } from '@happier-dev/protocol/connect/providerAccountUsageHistory';
import { getProviderAccountUsageQuotaPageFactsV1 } from '@happier-dev/protocol/connect/providerAccountUsageHistory';
import {
  type ProviderAccountUsageEarlierWindowCurvesV1,
  type ProviderAccountUsagePaceV1,
} from '@happier-dev/protocol/connect/deriveProviderAccountUsagePace';
import type { ConnectedServiceQuotaMeterV1 } from '@happier-dev/protocol/connect/connected-service-schemas';
import { projectUsageScheduledEvents } from '@happier-dev/protocol/usage/usageCalendarExport';
import { USAGE_SHARED_QUOTA_READ_SOURCE, type UsagePlanInsights, type UsageQueryPoolSnapshot, type UsageQuerySourceState, type UsageSharedQuota } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import { QualifiedConnectedServiceUsageSourceV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import type { PendingResetStartBindingV1 } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { evaluatePendingResetStartAdmissionV1 } from '@happier-dev/protocol/sessions/pending/pendingResetStartReadinessV1';
import type { MeterTone } from '@/components/ui/lists/MeterBar';
import { presentConnectedServiceQuotaReportedAmount, type ConnectedServiceQuotaReportedAmount } from '@/sync/domains/connectedServices/accountUsage/presentProviderConnectionUsage';
import { deriveQuotaUtilizationPct } from '@/sync/domains/connectedServices/deriveQuotaUtilizationPct';
import { resolveQuotaMeterTone } from '@/sync/domains/connectedServices/resolveQuotaTone';
import { readConnectedServiceQuotaExhaustion } from '@/sync/domains/connectedServices/connectedServiceQuotaBadges';
import { pickConnectedServiceQuotaHeadlineWindow } from '@happier-dev/protocol/connect/connectedServiceComparableQuota';
import { isConnectedServiceQuotaMeterPercentRankable } from '@/sync/domains/connectedServices/connectedServiceQuotaGauge';
import { projectProviderAccountSubscriptionMonetaryFacts } from '@happier-dev/protocol/connect/accountSubscription';
import { isUsageCoverageFailure } from '@/sync/api/account/usageReadFailure';

type QuotaRead = ConnectedServiceQuotaGetResultV1;
type Snapshot = NonNullable<QuotaRead['current']>;
type UnavailableReason = Extract<
  ProviderAccountUsagePaceV1,
  { status: 'unavailable' }
>['reason'];

/** The B pace owner's numbers in the meter's own "what is left" axis; nothing is re-derived here. */
export type UsagePlanPace = Readonly<{
  /** Where an even pace through the window would leave it now (1 − elapsed fraction). */
  evenPaceRemainingFraction: number;
  /** What this pace leaves at the reset; 0 when it runs out first. */
  projectedRemainingFraction: number;
  projectedUsedFraction: number;
  /** When this pace reaches the limit, only when that is before the reset. */
  depletesAtMs: number | null;
  observedCurve: NonNullable<Extract<ProviderAccountUsagePaceV1, { status: 'available' }>['observedCurve']>;
  qualification: 'confirmed' | 'estimated';
  sampleCount: number;
  empiricalRange: Readonly<{ min: number; max: number }> | null;
  windowStartAtMs: number;
}>;

export type UsagePlanWindow = Readonly<{
  key: string;
  meterId: string;
  label: string;
  /** 0–1 of the window still available; null when the provider reported no comparable value. */
  remainingFraction: number | null;
  reportedAmount?: ConnectedServiceQuotaReportedAmount;
  resetAtMs: number | null;
  windowDurationMs: number | null;
  tone: MeterTone;
  estimated: boolean;
  /** Only a percent-rankable meter (usage/rate limit) can be compared across accounts. */
  comparable: boolean;
  pace: UsagePlanPace | null;
  /** The owner's reason, or `not_derived` when the read carries no pace for this meter. */
  paceUnavailable: UnavailableReason | 'not_derived' | null;
}>;

/**
 * The tone a capacity meter speaks in, wherever quota left is drawn (Limits, the picker's routing hint). Low quota and
 * a blocked pool are said in amber; healthy quota and a spent allowance with another route stay in ink.
 */
export function capacityMeterTone(
  window: Pick<UsagePlanWindow, 'tone' | 'remainingFraction'> | null,
  quotaBlocked: boolean,
): MeterTone {
  if (!window || window.tone === 'success') return 'neutral';
  if (window.tone !== 'danger') return window.tone;
  return window.remainingFraction !== 0 || quotaBlocked ? 'warning' : 'neutral';
}

export type UsagePlanAccount = Readonly<{
  key: string;
  shared?: true;
  /** Borrowed windows carry no owned-quota Action target. */
  source: QuotaRead['source'] | null;
  state: UsageQuerySourceState;
  read: QuotaRead | null;
  service: QuotaRead['source']['ref']['service'];
  accountId: string;
  groupId: string | null;
  planLabel: string | null;
  accountLabel: string | null;
  windows: readonly UsagePlanWindow[];
  /** The longest comparable window: "this week" in the lab's every-plan question. */
  headline: UsagePlanWindow | null;
  /** What the quota read proves about the whole account, before consulting a pool's selector trace. */
  quotaExhausted: boolean;
  stale: boolean;
  observedAtMs: number | null;
  subscription: Snapshot['subscription'] | null;
  prices: ReturnType<typeof projectProviderAccountSubscriptionMonetaryFacts>;
  recoveryCredits: Snapshot['recoveryCredits'] | null;
}>;

export type UsagePlanPool = Readonly<{
  key: string;
  /** The Account group's own presented name, independent of selector-read arrival. */
  name?: string;
  service: UsagePlanAccount['service'];
  groupId: string;
  accountKeys: readonly string[];
  /** The machine that supplied this pool's selector read; no consumer chooses a substitute. */
  selectorMachineId?: string;
}>;

export type UsagePlanEvent = Readonly<{
  key: string;
  accountKey: string;
  kind: 'reset' | 'renews' | 'ends' | 'credit_expires';
  atMs: number;
  /** The window's name for a reset; absent for account-level facts. */
  label?: string;
  window?: UsagePlanWindow;
}>;

export type UsageProjectionReading = Readonly<{
  status: 'reading' | 'available' | 'unavailable';
  sharedObservedAtMs: number | null;
  staleByWindow: Readonly<Record<string, number>>;
}>;

type UsagePlanWindowSelection = Readonly<{ account: UsagePlanAccount; window: UsagePlanWindow }>;

export type UsagePlansProjection = Readonly<{
  projectionReading: UsageProjectionReading;
  accounts: readonly UsagePlanAccount[];
  readAccounts: readonly UsagePlanAccount[];
  unreadAccounts: readonly UsagePlanAccount[];
  readAccountCount: number;
  noPlansConnected: boolean;
  pools: readonly UsagePlanPool[];
  /** The least room left among the accounts' headline windows. A fact, not a rank or a weighting. */
  tightest: Readonly<UsagePlanWindowSelection & {
    /** Any older account qualifies the comparison, even when the tightest account is fresh. */
    stale: boolean;
    /** An account still on its first read may change which observed allowance is tightest. */
    provisional: boolean;
  }> | null;
  /** The existing chart focus candidate, before the pool selector adds borrowed readings without pace. */
  projectionFocus: UsagePlanWindowSelection | null;
  events: readonly UsagePlanEvent[];
  hasSettledEmptySchedule: boolean;
}>;

/** Whether the quota source has answered with an empty connected-plan inventory. */
export function hasUsageNoPlansAnswer(
  quota: readonly QuotaRead[] | undefined,
  sourceStates: readonly UsageQuerySourceState[] | undefined,
): boolean {
  return sourceStates?.some(state => state.source === 'quota'
    && (state.errorCode === 'no_connected_accounts' || (state.status === 'available' && quota?.length === 0))) === true;
}

const serviceKey = (service: UsagePlanAccount['service']) =>
  `${service.pluginId}/${service.localId}`;

function readPace(
  value: ProviderAccountUsagePaceV1 | undefined,
): Pick<UsagePlanWindow, 'pace' | 'paceUnavailable'> {
  if (!value) return { pace: null, paceUnavailable: 'not_derived' };
  if (value.status === 'unavailable')
    return { pace: null, paceUnavailable: value.reason };
  const { window } = value;
  const projected = value.projectedResetUtilizationFraction;
  return {
    paceUnavailable: null,
    pace: {
      evenPaceRemainingFraction: Math.max(0, 1 - value.evenPaceFraction),
      projectedRemainingFraction: Math.max(0, 1 - projected),
      projectedUsedFraction: projected,
      depletesAtMs: value.depletesAtMs ?? null,
      observedCurve: value.observedCurve ?? [],
      qualification: value.qualification,
      sampleCount: value.sampleCount,
      empiricalRange: value.empiricalRange ?? null,
      windowStartAtMs: window.windowStartAtMs,
    },
  };
}

function projectWindow(
  accountKey: string,
  meter: ConnectedServiceQuotaMeterV1,
  pace: ProviderAccountUsagePaceV1 | undefined,
): UsagePlanWindow {
  const used = deriveQuotaUtilizationPct(meter);
  const remainingPct = used === null ? null : 100 - used;
  return {
    key: `${accountKey}:${meter.meterId}`,
    meterId: meter.meterId,
    label: meter.label,
    remainingFraction: remainingPct === null ? null : remainingPct / 100,
    reportedAmount: presentConnectedServiceQuotaReportedAmount(meter),
    resetAtMs: meter.resetAtMs ?? meter.resetsAt ?? null,
    windowDurationMs: meter.windowDurationMs ?? null,
    tone: resolveQuotaMeterTone({ remainingPct, status: meter.status }),
    estimated: meter.status === 'estimated',
    comparable: isConnectedServiceQuotaMeterPercentRankable(meter),
    ...readPace(pace),
  };
}

/**
 * Projects admitted `connectedServices.quota.get` reads for the Plans bodies. The read order is the
 * Account's own connected-account order; pools keep their members in that order. Nothing here ranks
 * accounts, weights plans or recomputes a pace.
 */
export function projectUsagePlans(
  quota: readonly QuotaRead[] | undefined,
  nowMs: number,
  memberships?: readonly UsageQueryPoolSnapshot[],
  sourceStates?: readonly UsageQuerySourceState[],
  sharedQuota?: readonly UsageSharedQuota[],
): UsagePlansProjection {
  const accounts: UsagePlanAccount[] = [];
  const pools = new Map<
    string,
    {
      key: string;
      service: UsagePlanAccount['service'];
      groupId: string;
      accountKeys: string[];
    }
  >();
  const events: UsagePlanEvent[] = [];
  const accountKey = (source: QuotaRead['source']) => `${serviceKey(source.ref.service)}:${source.ref.accountId}`;
  const reads = new Map((quota ?? []).map(read => [accountKey(read.source), read]));
  const states = new Map<string, Readonly<{ source: QuotaRead['source']; state: UsageQuerySourceState }>>();
  // The Resource already publishes the complete qualified source as canonical JSON in this key.
  // Decode only that admitted identity; there is no second inventory or allowance read here.
  for (const state of sourceStates ?? []) {
    if (!state.source.startsWith('quota:') || state.source === USAGE_SHARED_QUOTA_READ_SOURCE) continue;
    try {
      const parsed = QualifiedConnectedServiceUsageSourceV4Schema.safeParse(JSON.parse(state.source.slice('quota:'.length)));
      if (parsed.success) states.set(accountKey(parsed.data), { source: parsed.data, state });
    } catch { /* An unrecognized source key cannot establish an account identity. */ }
  }
  const sources = new Map([...states].map(([key, entry]) => [key, entry.source]));
  for (const [key, read] of reads) if (!sources.has(key)) sources.set(key, read.source);
  for (const [key, source] of sources) {
    const read = reads.get(key) ?? null;
    const ref = source.ref;
    const groupId =
      source.bindingKind === 'group_member' ? source.groupId : null;
    const snapshot = read?.current;
    const expired = isQuotaReadingExpired(readUsagePlanReadingExpiry(snapshot), nowMs);
    const paceByMeter = expired ? null : new Map(
      (read?.pace ?? []).map(({ meterId, value }) => [
        meterId,
        value.status === 'available' && value.window.resetAtMs <= nowMs
          ? { status: 'unavailable', reason: 'outside_window' } as const
          : value,
      ] as const),
    );
    const stale = snapshot?.state !== 'loaded_data' || expired;
    const state: UsageQuerySourceState = states.get(key)?.state ?? { source: 'quota', status: !snapshot ? 'not_loaded' : stale ? 'stale' : 'available' };
    const windows = (snapshot?.meters ?? []).map((meter) =>
      projectWindow(key, meter, paceByMeter ? paceByMeter.get(meter.meterId) : { status: 'unavailable', reason: 'stale' }),
    );
    const account: UsagePlanAccount = {
      key,
      source,
      state,
      read,
      service: ref.service,
      accountId: ref.accountId,
      groupId,
      planLabel: snapshot?.planLabel ?? null,
      accountLabel: snapshot?.accountLabel ?? null,
      windows,
      headline: pickConnectedServiceQuotaHeadlineWindow(windows),
      quotaExhausted: readConnectedServiceQuotaExhaustion(snapshot?.meters ?? []) === true,
      stale: stale || state.status !== 'available',
      observedAtMs: snapshot && wasConnectedServiceQuotaObserved(snapshot) ? snapshot.observedAtMs : null,
      subscription: snapshot?.subscription ?? null,
      prices: projectProviderAccountSubscriptionMonetaryFacts({ subscription: snapshot?.subscription, nowMs, tier: snapshot?.planLabel }),
      recoveryCredits: snapshot?.recoveryCredits ?? null,
    };
    accounts.push(account);
    if (groupId) {
      const poolKey = `${serviceKey(ref.service)}:${groupId}`;
      const pool = pools.get(poolKey) ?? {
        key: poolKey,
        service: ref.service,
        groupId,
        accountKeys: [],
      };
      pool.accountKeys.push(key);
      pools.set(poolKey, pool);
    }
    for (const event of projectUsageScheduledEvents(read ? [read] : [])) {
      if (event.atMs <= nowMs) continue;
      const window = event.kind === 'reset' ? windows.find(window => window.meterId === event.meterId) : undefined;
      events.push({ key: event.key, accountKey: key, atMs: event.atMs,
        kind: event.kind === 'renewal' ? 'renews' : event.kind === 'ending' ? 'ends' : event.kind === 'credit_expiry' ? 'credit_expires' : 'reset',
        ...(event.label ? { label: event.label } : {}), ...(window ? { window } : {}) });
    }
  }
  function appendSharedWindows(input: Readonly<{
    key: string;
    accountId: string;
    groupId: string | null;
    service: UsagePlanAccount['service'];
    windows: UsageSharedQuota['windows'];
    freshness: UsageSharedQuota['freshness'];
    observedAtMs: number | null;
    stale: boolean;
    shared?: true;
  }>) {
    const { key, accountId, groupId, service, freshness, observedAtMs, stale, shared } = input;
    const meters = input.windows.map(projectBorrowedPoolQuotaMeter);
    const windows = meters.map(meter => projectWindow(key, meter, undefined));
    accounts.push({
      key, accountId, groupId, service, source: null, read: null,
      ...(shared ? { shared } : {}),
      state: { source: 'quota', status: windows.length === 0 ? 'unknown' : stale ? 'stale' : 'available' },
      planLabel: null, accountLabel: null, windows, headline: pickConnectedServiceQuotaHeadlineWindow(windows),
      stale, quotaExhausted: readConnectedServiceQuotaExhaustion(meters) === true,
      observedAtMs: windows.length > 0 ? observedAtMs : null,
      subscription: null, prices: projectProviderAccountSubscriptionMonetaryFacts({ subscription: null, nowMs }),
      recoveryCredits: null,
    });
    if (!stale && freshness) {
      for (const event of projectUsageScheduledEvents([], { account: { service, accountId }, groupId: groupId ?? key,
        meters, observedAtMs: freshness.capturedAtMs })) {
        if (event.atMs <= nowMs) continue;
        const window = windows.find(window => window.meterId === event.meterId);
        if (window) events.push({ key: event.key, accountKey: key, kind: 'reset', atMs: event.atMs, label: window.label, window });
      }
    }
  }
  for (const { resourceId, service, windows, freshness } of sharedQuota ?? []) {
    appendSharedWindows({
      key: JSON.stringify(['team_quota', resourceId]), accountId: resourceId, groupId: null, service,
      windows, freshness, observedAtMs: freshness?.capturedAtMs ?? null, shared: true,
      stale: !freshness || !isConnectedServiceQuotaObservationFresh({
        observedAtMs: freshness.capturedAtMs, maxAgeMs: freshness.staleAfterMs,
        nowMs: Math.max(nowMs, freshness.capturedAtMs),
      }),
    });
  }
  const countBeforeBorrowed = accounts.length;
  const qualifiedPools = memberships?.map(pool => {
    const { service, groupId } = pool.group;
    const key = `${serviceKey(service)}:${groupId}`;
    const observed = pool.selection.value;
    const admitted = new Map((observed && 'selection' in observed ? observed.borrowedQuota : undefined)
      ?.map(row => [row.profileId, row]));
    const borrowed = new Set(pool.borrowedMemberAccountIds ?? admitted.keys());
    const accountKeys = pool.memberAccountIds.map(profileId => {
      const row = admitted.get(profileId);
      const ownedKey = `${serviceKey(service)}:${profileId}`;
      if (!borrowed.has(profileId) && sources.has(ownedKey)) return ownedKey;
      const windows = row?.windows ?? [];
      const freshness = row?.freshness;
      const selectedAt = observed && 'selection' in observed ? observed.observedAtMs : nowMs;
      const accountKey = JSON.stringify([key, profileId]);
      const stale = pool.selection.status !== 'available' || !freshness || !isConnectedServiceQuotaObservationFresh({
        observedAtMs: freshness.capturedAtMs, maxAgeMs: freshness.staleAfterMs,
        nowMs: Math.max(nowMs, selectedAt),
      });
      appendSharedWindows({
        key: accountKey, accountId: profileId, groupId, service, windows, freshness, stale,
        observedAtMs: freshness?.capturedAtMs ?? selectedAt,
      });
      return accountKey;
    });
    return { key, service, groupId, accountKeys,
      ...(pool.selection.machineId ? { selectorMachineId: pool.selection.machineId } : {}) };
  });
  // Compare the full set of observed allowances while first reads continue.
  const provisional = accounts.some(account => account.observedAtMs === null
    && (account.state.status === 'pending' || account.state.status === 'not_loaded'));
  const stale = accounts.some(account => account.stale);
  let tightestWindow: UsagePlanWindowSelection | null = null;
  let projectionFocus: UsagePlanWindowSelection | null = null;
  for (const [index, account] of accounts.entries()) {
    const window = account.headline;
    if (window?.remainingFraction == null) continue;
    if (!tightestWindow || window.remainingFraction < tightestWindow.window.remainingFraction!) {
      tightestWindow = { account, window };
      if (index < countBeforeBorrowed) projectionFocus = tightestWindow;
    }
  }
  const tightest = tightestWindow && { ...tightestWindow, stale, provisional };
  events.sort((left, right) => left.atMs - right.atMs || left.key.localeCompare(right.key));
  const readAccounts = accounts.filter(isUsagePlanAccountDrawn);
  const unreadAccounts = accounts.filter(account => !isUsagePlanAccountDrawn(account));
  const noPlansConnected = accounts.length === 0 && !qualifiedPools?.some(pool => pool.accountKeys.length > 0) && hasUsageNoPlansAnswer(quota, sourceStates);
  const hasSettledEmptySchedule = events.length === 0 && accounts.length > 0
    && accounts.every(account => account.source === null
      ? account.state.status === 'available'
      : account.read?.current?.state === 'loaded_data');
  return { accounts, readAccounts, unreadAccounts, readAccountCount: readAccounts.length, noPlansConnected, hasSettledEmptySchedule,
    projectionReading: projectUsageProjectionReading(accounts),
    pools: qualifiedPools ?? [...pools.values()], tightest, projectionFocus, events };
}

export function readUsagePlanFitAccountInsight(account: UsagePlanAccount, insights: UsagePlanInsights | undefined) {
  if (account.shared) return undefined;
  return insights?.accounts.find(entry => entry.source.ref.accountId === account.accountId
    && entry.source.ref.service.pluginId === account.service.pluginId && entry.source.ref.service.localId === account.service.localId);
}

/** The collapsed price disclosure has no plan money when every drawn account lacks its own money fact. */
export function usagePlanFitHasOnlyPriceDisclosure(drawn: readonly UsagePlanAccount[], insights: UsagePlanInsights | undefined): boolean {
  return drawn.length > 1 && drawn.every(account => {
    const value = readUsagePlanFitAccountInsight(account, insights)?.value;
    return !(value?.status === 'available' && value.priceMultiple.status === 'available')
      && !account.subscription?.enteredMonthlyPrice && !account.prices.paid && !account.prices.list;
  });
}

export function isUsagePlanAccountFirstReading(account: UsagePlanAccount): boolean {
  return account.observedAtMs === null && account.state.status === 'pending';
}

export function isUsagePlanAccountDrawn(account: UsagePlanAccount): boolean {
  return account.observedAtMs !== null || (account.shared === true && account.windows.length > 0);
}

export type UsagePlanFitRow =
  | Readonly<{ kind: 'quota'; account: UsagePlanAccount }>
  | Readonly<{ kind: 'price'; account: UsagePlanAccount & { source: Extract<QuotaRead['source'], { bindingKind: 'account' }> } }>;

/** An accepted personal read can identify the price target before its first quota observation. */
export function projectUsagePlanFitRows(accounts: readonly UsagePlanAccount[]): readonly UsagePlanFitRow[] {
  return accounts.flatMap<UsagePlanFitRow>(account => {
    if (isUsagePlanAccountDrawn(account)) return [{ kind: 'quota', account }];
    const read = account.read;
    if (read?.source.bindingKind !== 'account' || isUsagePlanAccountFirstReading(account)
      || isUsageCoverageFailure(account.state) || (read.current !== null && read.current.state !== 'not_loaded')) return [];
    return [{ kind: 'price', account: { ...account, source: read.source } }];
  });
}

/** Project the freshness of the measured windows after the quota owner's expiry decision. */
export function projectUsageProjectionReading(accounts: readonly UsagePlanAccount[]): UsageProjectionReading {
  const measured = accounts.filter(account => account.observedAtMs !== null && account.windows.length > 0);
  const firstTime = measured[0]?.observedAtMs ?? null;
  const sharedObservedAtMs = measured.every(account => account.observedAtMs === firstTime) ? firstTime : null;
  const staleByWindow = sharedObservedAtMs === null ? Object.fromEntries(measured.flatMap(({ observedAtMs, windows }) =>
    observedAtMs === null ? [] : windows.filter(window => window.paceUnavailable === 'stale')
      .map(window => [window.key, observedAtMs]),
  )) : {};
  const status = accounts.some(isUsagePlanAccountFirstReading) ? 'reading'
    : selectUsagePacedWindows(accounts).some(({ window }) => (window.remainingFraction ?? 0) > 0)
      ? 'available' : 'unavailable';
  return { status, sharedObservedAtMs, staleByWindow };
}

export function readUsagePlanReadingExpiry(snapshot: QuotaRead['current'] | undefined): number | null {
  return snapshot?.state === 'loaded_data' ? resolveQuotaReadingExpiry(snapshot.observedAtMs, snapshot.staleAfterMs) : null;
}

/** Keep the measured facts when the reading's projection lapses. */
export function expireUsagePlanAccount(account: UsagePlanAccount): UsagePlanAccount {
  const windows = account.windows.map(window => window.paceUnavailable === 'stale'
    ? window : { ...window, pace: null, paceUnavailable: 'stale' as const });
  return { ...account, stale: true, windows, headline: pickConnectedServiceQuotaHeadlineWindow(windows) };
}

/** Every window the B pace owner derived a pace for, in the Account's own order. */
export function selectUsagePacedWindows(
  accounts: readonly UsagePlanAccount[],
): ReadonlyArray<Readonly<{ account: UsagePlanAccount; window: UsagePlanWindow }>> {
  return accounts.flatMap((account) =>
    account.windows.filter((window) => window.pace !== null).map((window) => ({ account, window })),
  );
}

export type UsagePlanPastCycle = Readonly<{
  key: string;
  meterId: string;
  /** The current window of the same meter names it; an ended meter the read no longer lists has none. */
  label: string | null;
  resetAtMs: number;
  value:
    | Readonly<{
        status: 'available';
        /** 1 − the recorded unused fraction: the same row said the other way round. */
        usedFraction: number;
        unusedFraction: number;
        unusedAmount: number;
        unit: string;
        qualification: 'confirmed' | 'estimated';
        method: 'terminal_observation' | 'linear_pace_at_last_observation';
        sampleCount: number;
      }>
    | Readonly<{ status: 'insufficient'; reason: string }>;
}>;

export type UsagePlanPastCycles = Readonly<{
  cycles: readonly UsagePlanPastCycle[];
  /** Why there are no rows; null when the read returned some. */
  reason: 'not_loaded' | 'unavailable' | 'none_ended' | null;
  /** The read returned one page of a longer history. */
  partial: boolean;
}>;

/** The B owner's ended windows for one account (optionally one meter), newest first. Rows only; nothing is averaged. */
export function projectUsagePastCycles(account: UsagePlanAccount, meterId?: string): UsagePlanPastCycles {
  const history = account.read?.unusedCapacity;
  if (!history || history.historyStatus === 'not_loaded') return { cycles: [], reason: 'not_loaded', partial: false };
  if (history.historyStatus === 'unavailable') return { cycles: [], reason: 'unavailable', partial: false };
  const cycles = history.windows
    .filter((entry) => meterId === undefined || entry.window.meterId === meterId)
    .map((entry): UsagePlanPastCycle => ({
      key: `${account.key}:${entry.window.meterId}:${entry.window.resetAtMs}`,
      meterId: entry.window.meterId,
      label: account.windows.find((window) => window.meterId === entry.window.meterId)?.label ?? null,
      resetAtMs: entry.window.resetAtMs,
      value: entry.value.status === 'available'
        ? {
            status: 'available',
            usedFraction: 1 - entry.value.unusedFraction,
            unusedFraction: entry.value.unusedFraction,
            unusedAmount: entry.value.unusedAmount,
            unit: entry.value.unit,
            qualification: entry.value.qualification,
            method: entry.value.method,
            sampleCount: entry.value.sampleCount,
          }
        : { status: 'insufficient', reason: entry.value.reason },
    }))
    .sort((left, right) => right.resetAtMs - left.resetAtMs);
  return { cycles, reason: cycles.length === 0 ? 'none_ended' : null, partial: history.historyStatus === 'partial' };
}

export type UsagePlanFit = Readonly<{
  /** The window the counts are about: the plan's headline window when it has one. */
  window: UsagePlanWindow | null;
  /** Ended windows with a recorded result. Every other number is a count of these rows. */
  observed: number;
  usedUp: number;
  leftUnused: number;
  /** Ended above the viewer's own target; null when they set none. */
  aboveTarget: number | null;
  reason: UsagePlanPastCycles['reason'];
  partial: boolean;
  /** How full the latest ended windows were, oldest first; an estimated one is what its last reading pointed to. */
  peaks: readonly number[];
  /** Whether `window` is a week, so its ended windows are said as weeks. */
  weekly: boolean;
}>;

/** How many ended windows Plan fit draws and judges (lab `p2fit` "last 10 weeks"). */
const PLAN_FIT_PEAKS = 10;
/** The track's zones (lab `p2fit`): a peak under 40% leaves the plan roomy, up to 90% fits it, above it nears the limit. */
export const USAGE_PLAN_FIT_ZONES = Object.freeze({ roomyBelow: 0.4, fullFrom: 0.9 });
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export type UsagePlanFitVerdict = Readonly<{
  /** The advice in one word pair; null when one window, or a plan that mostly ran out, supports none. */
  size: 'too_big' | 'roomy' | 'right' | null;
  peak: number;
  usedUp: number;
  total: number;
}>;

/** The lab's advice from the zones the drawn peaks fall in, by their middle one; the figures beside it are plain counts. */
export function readUsagePlanFitVerdict(peaks: readonly number[]): UsagePlanFitVerdict | null {
  if (peaks.length === 0) return null;
  const sorted = [...peaks].sort((left, right) => left - right);
  const middle = sorted[Math.floor((sorted.length - 1) / 2)]!;
  const peak = sorted[sorted.length - 1]!;
  const usedUp = peaks.filter(value => value >= 1).length;
  const size = peaks.length < 2 || middle >= 1 ? null
    : peak < USAGE_PLAN_FIT_ZONES.roomyBelow ? 'too_big' : middle < USAGE_PLAN_FIT_ZONES.roomyBelow ? 'roomy' : 'right';
  return { size, peak, usedUp, total: peaks.length };
}

/**
 * Plain counts of witnessed ended windows; no average is made here. A plan is judged by its weeks where any have ended
 * (lab `p2fit`), otherwise by its headline window.
 */
export function summarizeUsagePlanFit(account: UsagePlanAccount, targetFraction: number | null): UsagePlanFit {
  const measuredIn = (past: UsagePlanPastCycles) => past.cycles.flatMap((cycle) => (cycle.value.status === 'available' ? [cycle.value] : []));
  const week = account.windows.find((candidate) => candidate.windowDurationMs === WEEK_MS
    && measuredIn(projectUsagePastCycles(account, candidate.meterId)).length > 0);
  const window = week ?? account.headline;
  const past = projectUsagePastCycles(account, window?.meterId);
  const measured = measuredIn(past);
  return {
    window,
    observed: measured.length,
    usedUp: measured.filter((value) => value.unusedFraction === 0).length,
    leftUnused: measured.filter((value) => value.unusedFraction > 0).length,
    aboveTarget: targetFraction === null ? null : measured.filter((value) => value.usedFraction > targetFraction).length,
    reason: measured.length === 0 ? (past.reason ?? 'none_ended') : null,
    partial: past.partial,
    peaks: measured.slice(0, PLAN_FIT_PEAKS).map((value) => value.usedFraction).reverse(),
    weekly: window?.windowDurationMs === WEEK_MS,
  };
}

export type UsageResetStartBinding =
  | Readonly<{ status: 'available'; reset: PendingResetStartBindingV1 }>
  | Readonly<{ status: 'unavailable'; reason: 'no_reading' | 'no_reset' | 'no_witness' }>;

/**
 * The pending owner's reset binding for one window: the read's own source and record, witnessed by the
 * latest accepted witness projected by B. Without such an entry there is nothing to bind to.
 */
export function resolveUsageResetStartBinding(account: UsagePlanAccount, meterId: string, nowMs = Date.now()): UsageResetStartBinding {
  const read = account.read;
  const current = read?.current;
  if (!read || !current) return { status: 'unavailable', reason: 'no_reading' };
  const window = account.windows.find((candidate) => candidate.meterId === meterId);
  if (!window || window.resetAtMs === null) return { status: 'unavailable', reason: 'no_reset' };
  let witness: Readonly<{ id: string; observedAtMs: number }> | null = null;
  const accepted = getProviderAccountUsageQuotaPageFactsV1(read)?.resetWitness;
  if (accepted) witness = { id: accepted.id, observedAtMs: accepted.observedAtMs };
  if (!witness) return { status: 'unavailable', reason: 'no_witness' };
  const reset = { source: read.source, recordId: current.recordId, meterId, witness };
  const snapshot = accepted?.snapshot ?? null;
  const admission = evaluatePendingResetStartAdmissionV1({ reset, witness: snapshot, current, nowMs, authorityCurrent: true });
  if (admission.status !== 'available') return { status: 'unavailable', reason: admission.reason === 'witness_unavailable'
    ? 'no_witness' : admission.reason === 'unknown_window' || admission.reason === 'window_changed' ? 'no_reset' : 'no_reading' };
  return { status: 'available', reset };
}

export type UsageBankedResetAdvice = Readonly<{
  kind: 'expires_before_reset' | 'outlasts_reset';
  expiresAtMs: number;
  resetAtMs: number;
  window: UsagePlanWindow;
}>;

/**
 * Two shown facts side by side: when the next banked reset expires and when the window it applies to
 * (the provider limit it names, else the plan's headline window) resets on its own.
 */
export function adviseUsageBankedReset(account: UsagePlanAccount): UsageBankedResetAdvice | null {
  const credits = account.recoveryCredits;
  const expiresAtMs = credits?.nextExpiresAtMs ?? null;
  if (!credits || credits.availableCount === 0 || expiresAtMs === null) return null;
  const limitId = credits.credits.find((credit) => credit.status === 'available' && credit.expiresAtMs === expiresAtMs)
    ?.appliesToProviderLimitId ?? null;
  const window = limitId === null ? account.headline : account.windows.find((candidate) =>
    candidate.resetAtMs !== null && account.read?.current?.meters.some((meter) =>
      meter.meterId === candidate.meterId && meter.providerLimitId === limitId));
  if (!window || window.resetAtMs === null) return null;
  return { kind: expiresAtMs < window.resetAtMs ? 'expires_before_reset' : 'outlasts_reset', expiresAtMs, resetAtMs: window.resetAtMs, window };
}

/**
 * Earlier ended windows of one meter as curves. B's pace owner has already
 * decided comparability and preserved every point before Resource publication.
 */
export function projectUsageEarlierCurves(account: UsagePlanAccount, meterId: string): ProviderAccountUsageEarlierWindowCurvesV1 {
  const current = account.read?.current;
  if (!current) return { status: 'unavailable', reason: 'unknown_window' };
  return (account.read && getProviderAccountUsageQuotaPageFactsV1(account.read)?.earlierCurves.find(row => row.meterId === meterId)?.value)
    || { status: 'unavailable', reason: 'not_loaded' };
}
