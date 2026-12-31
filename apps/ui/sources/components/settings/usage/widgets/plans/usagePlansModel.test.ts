import { normalizeUsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { resolveUsageQuotaPageAggregation } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import { describe, expect, it } from 'vitest';
import { buildProviderAccountUsageRecordId } from '@happier-dev/protocol/connect/account-usage-primitives';
import {
  ConnectedServiceQuotaGetResultV1Schema,
  projectProviderAccountUsageQuotaReadV1,
  type ConnectedServiceQuotaGetResultV1,
} from '@happier-dev/protocol/connect/providerAccountUsageHistory';
import {
  adviseUsageBankedReset,
  projectUsagePastCycles,
  projectUsagePlans,
  resolveUsageResetStartBinding,
  readUsagePlanFitVerdict,
  summarizeUsagePlanFit,
} from './usagePlansModel';
import { deriveProviderAccountUsageDayQuotaHistoryV1 } from '@happier-dev/protocol/connect/providerAccountUsageDaySummary';
import { projectUsageDailyQuotaHistory } from './usageDailyQuotaHistoryModel';

it('distinguishes a settled empty quota read from unavailable or loading plans', () => {
  expect(projectUsagePlans([], NOW, undefined, [{ source: 'quota', status: 'available' }]).noPlansConnected).toBe(true);
  for (const status of ['pending', 'error', 'partial', 'stale', 'not_loaded'] as const) {
    expect(projectUsagePlans([], NOW, undefined, [{ source: 'quota', status }]).noPlansConnected).toBe(false);
  }
  expect(projectUsagePlans(undefined, NOW, undefined, [{ source: 'quota', status: 'available' }]).noPlansConnected).toBe(false);
  expect(projectUsagePlans([quotaRead({ accountId: 'connected', meters: [] })], NOW, undefined,
    [{ source: 'quota', status: 'available' }]).noPlansConnected).toBe(false);
});

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 9, 8, 12);
const service = { pluginId: 'happier.agent.claude', localId: 'claude-subscription' };

type MeterInput = Readonly<{
  meterId: string;
  label: string;
  usedPct: number | null;
  used?: number;
  limit?: number;
  resetAtMs?: number;
  windowDurationMs?: number;
  unit?: 'count' | 'tokens';
}>;

/** Real schema-validated reads, as U3's `connectedServices.quota.get` produces them. */
function quotaRead(
  input: Readonly<{
    accountId: string;
    groupId?: string;
    planLabel?: string;
    observedAtMs?: number;
    meters: readonly MeterInput[];
    pace?: ConnectedServiceQuotaGetResultV1['pace'];
    subscription?: Readonly<{
      renewal: 'on' | 'off';
      currentPeriodEndAtMs: number;
    }>;
  }>,
): ConnectedServiceQuotaGetResultV1 {
  const recordKey = {
    providerId: 'anthropic',
    accountSubjectId: input.accountId,
    subjectKind: 'account' as const,
    quotaScope: 'account' as const,
  };
  const ref = { service, accountId: input.accountId };
  return ConnectedServiceQuotaGetResultV1Schema.parse({
    source: input.groupId
      ? { ref, bindingKind: 'group_member', groupId: input.groupId }
      : { ref, bindingKind: 'account' },
    current: {
      v: 1,
      recordId: buildProviderAccountUsageRecordId(recordKey),
      recordKey,
      providerId: 'anthropic',
      accountSubject: { kind: 'providerSubject', id: input.accountId },
      observedAtMs: input.observedAtMs ?? NOW - 60_000,
      fetchedAtMs: input.observedAtMs ?? NOW - 60_000,
      staleAfterMs: HOUR,
      source: 'providerHttp',
      confidence: 'confirmed',
      state: 'loaded_data',
      planLabel: input.planLabel ?? null,
      ...(input.subscription
        ? {
            subscription: {
              status: 'subscribed',
              observedAtMs: NOW - 60_000,
              staleAfterMs: DAY,
              ...input.subscription,
            },
          }
        : {}),
      meters: input.meters.map((meter) => ({
        meterId: meter.meterId,
        label: meter.label,
        used: meter.used ?? null,
        limit: meter.limit ?? null,
        usedPct: meter.usedPct,
        utilizationPct: meter.usedPct,
        unit: meter.unit ?? 'count',
        status: 'ok',
        resetAtMs: meter.resetAtMs ?? null,
        resetsAt: meter.resetAtMs ?? null,
        ...(meter.windowDurationMs
          ? { windowDurationMs: meter.windowDurationMs }
          : {}),
      })),
    },
    pace: input.pace ?? [],
    targets: [],
    waitingWork: { status: 'unavailable', reason: 'unsupported' },
  });
}

describe('Pooled Limits headline', () => {
  const weekly = { meterId: 'weekly', label: 'Weekly', windowDurationMs: 7 * DAY };
  const counted = { ...weekly, used: 0, limit: 20, usedPct: null, resetAtMs: NOW + DAY };
  const group = { service, groupId: 'pool' };
  const pool = (memberAccountIds: string[]) => ({
    group, memberAccountIds, activeAccountId: null, selection: { status: 'pending' as const },
  });
  const headlineOf = (reads: readonly ConnectedServiceQuotaGetResultV1[] | undefined, pools: NonNullable<Parameters<typeof projectUsagePlans>[2]>) => {
    const query = normalizeUsageQuery({ includeAccounting: false });
    return resolveUsageQuotaPageAggregation({ queries: [query], nowMs: NOW, pools: [{ query, value: pools }],
      ...(reads ? { quota: { status: 'available', value: [...reads] } } : {}) }).results[0]!.pooledHeadline;
  };
  const read = (accountId: string, ...meters: MeterInput[]) => quotaRead({ accountId, meters });

  it('projects borrowed member windows from the selector even when the recipient owns no plans', () => {
    const makeCandidate = (profileId: string, remainingPercent: number) => ({
      profileId, priority: 1, createdAtMs: 1, enabled: true, leastLimitedScore: remainingPercent,
    });
    const candidates = [makeCandidate('team:first', 100), makeCandidate('team:second', 31)];
    const observed = {
      group, observedAtMs: NOW, activeSince: null,
      selection: {
        selected: candidates[0]!, reason: 'selected' as const, excluded: [],
        decisionTrace: {
          activeProfileId: null, reason: 'selected' as const, strategy: 'least_limited' as const,
          selectionBasis: 'preference' as const, sticky: false, orderedEligibleCandidates: candidates,
          candidates: candidates.map(({ profileId }) => ({
            profileId, decision: 'eligible' as const, quotaEvidence: { status: 'fresh' as const },
          })),
        },
      },
      borrowedQuota: candidates.map(({ profileId, leastLimitedScore }) => ({
        profileId,
        freshness: { capturedAtMs: NOW - 100, staleAfterMs: 1000 },
        windows: [{ meterId: 'weekly', label: 'Weekly', remainingPct: leastLimitedScore,
          windowDurationMs: 7 * DAY, resetsAt: NOW + DAY }],
      })),
    };
    const plans = projectUsagePlans(undefined, NOW, [{
      ...pool(candidates.map(candidate => candidate.profileId)), selection: { status: 'available', value: observed },
    }], [{ source: 'quota', status: 'unsupported', errorCode: 'no_connected_accounts' }]);
    expect(plans.events).toHaveLength(2);
    expect(plans.events.map(event => event.atMs)).toEqual([NOW + DAY, NOW + DAY]);
    expect(plans.noPlansConnected).toBe(false);
    expect(plans.pools[0]?.accountKeys).toEqual(plans.accounts.map(account => account.key));
    expect(plans.accounts.map(account => account.headline)).toMatchObject([
      { label: 'Weekly', remainingFraction: 1, resetAtMs: NOW + DAY },
      { label: 'Weekly', remainingFraction: 0.31, resetAtMs: NOW + DAY },
    ]);
    expect(headlineOf(undefined, [pool(candidates.map(candidate => candidate.profileId))]))
      .toEqual({ kind: 'member_count', accountCount: 2 });
  });

  it('uses sum of remaining allowance / sum of total allowance across comparable pool members', () => {
    const daily = { ...counted, meterId: 'daily', label: 'Daily', windowDurationMs: DAY };
    const reads = [
      read('small', daily, counted),
      read('large', { ...counted, used: 60, limit: 80 }),
      read('spent', { ...counted, used: 20 }),
      read('tokens', { ...counted, unit: 'tokens' }),
      read('daily', daily),
      read('percent-only', { ...weekly, usedPct: 0 }),
      read('unknown', { ...weekly, usedPct: null }),
      read('outside', counted),
    ];
    const members = ['large', 'small', 'spent'];
    const headline = headlineOf(reads, [pool(members), {
      ...pool(['small']), group: { ...group, groupId: 'overlapping-pool' },
    }]);
    expect(headline).toMatchObject({
      kind: 'available', accountCount: 3, windowLabel: 'Weekly', remainingFraction: 40 / 120,
    });
    expect(headline?.kind === 'available' && headline.segments).toEqual(
      ['large', 'small', 'spent'].map(accountId => ({ accountId, meterId: 'weekly' })));
  });

  it('preserves a borrowed member whose window could not be read', () => {
    const plans = projectUsagePlans(undefined, NOW, [{
      ...pool(['team:first', 'team:second']),
      selection: { status: 'error' },
    }]);
    expect(plans.unreadAccounts.map(account => account.accountId)).toEqual(['team:first', 'team:second']);
    expect(plans.accounts.every(account => account.headline === null && account.source === null)).toBe(true);
  });

  it('keeps stale and elapsed windows out of the signed headline', () => {
    const roster = [pool(['small', 'old'])];
    const freshReset = { ...counted, resetAtMs: NOW + DAY };
    const pastReset = { ...counted, resetAtMs: NOW - HOUR };
    const count = { kind: 'member_count', accountCount: 2 };
    expect(headlineOf([read('small', freshReset),
      quotaRead({ accountId: 'old', observedAtMs: NOW - 2 * HOUR, meters: [freshReset] })], roster)).toEqual(count);
    expect(headlineOf([read('small', pastReset), read('old', pastReset)], roster)).toEqual(count);
  });

  it('keeps a failed borrowed member distinct from an owned account with the same profile ID in another pool', () => {
    const owned = pool(['team:shared', 'personal']);
    const shared = { ...pool(['team:shared']), group: { ...owned.group, groupId: 'shared' },
      borrowedMemberAccountIds: ['team:shared'], selection: { status: 'error' as const } };
    const reads = [read('team:shared', counted), read('personal', counted)];
    expect(headlineOf(reads, [owned, shared])).toEqual({ kind: 'member_count', accountCount: 3 });
    const plans = projectUsagePlans(reads, NOW, [owned, shared]);
    expect(plans.unreadAccounts.map(({ accountId, groupId }) => ({ accountId, groupId })))
      .toEqual([{ accountId: 'team:shared', groupId: 'shared' }]);
  });

  it('shows the full member count when only a subset can be weighted', () => {
    const headline = headlineOf([
      read('small', counted),
      read('large', { ...counted, used: 60, limit: 80 }),
      read('percent-only', { ...weekly, usedPct: 20 }),
    ], [pool(['small', 'large', 'percent-only', 'unread'])]);
    expect(headline).toEqual({ kind: 'member_count', accountCount: 4 });
  });

  it.each([
    { reason: 'single member', reads: [read('first', counted)] },
    { reason: 'mixed units', reads: [read('first', counted), read('second', { ...counted, unit: 'tokens' })] },
    { reason: 'mixed windows', reads: [read('first', counted), read('second', { ...counted, windowDurationMs: DAY })] },
    { reason: 'different limits in the same window', reads: [read('first', counted), read('second', { ...counted, meterId: 'weekly-model' })] },
    { reason: 'no reported caps', reads: [read('first', { ...weekly, usedPct: 10 }), read('second', { ...weekly, usedPct: 20 })] },
    { reason: 'no reading', reads: [] },
  ])('has no pooled percentage when there is no comparable pair ($reason)', ({ reason, reads }) => {
    expect(headlineOf(reads, [pool(reason === 'single member' ? ['first'] : ['first', 'second'])]))
      .toEqual(reason === 'single member' ? undefined : { kind: 'member_count', accountCount: 2 });
  });
});

describe('Plans projection of admitted allowance reads', () => {
  const day1 = Date.UTC(2026, 9, 3);
  const day3 = Date.UTC(2026, 9, 5);
  const day6 = Date.UTC(2026, 9, 8);
  const weeklyReset = Date.UTC(2026, 9, 10);
  const resetBetweenReadings = Date.UTC(2026, 9, 6);
  const nextWeeklyReset = Date.UTC(2026, 9, 13);

  it.each([
    { scenario: 'three equal observations in one weekly window', firstReset: weeklyReset, day6Reset: weeklyReset, retainedDays: [day1, day3, day6] },
    { scenario: 'three equal observations across a reset', firstReset: resetBetweenReadings, day6Reset: nextWeeklyReset, retainedDays: [day1, day3, day6] },
    { scenario: 'the middle observation missing', firstReset: weeklyReset, day6Reset: weeklyReset, retainedDays: [day1, day6] },
    { scenario: 'the last observation missing from history despite a current reading', firstReset: weeklyReset, day6Reset: weeklyReset, retainedDays: [day1, day3] },
  ])('charts only the observed quota days with $scenario', ({ firstReset, day6Reset, retainedDays }) => {
    const quotaAt = (day: number) => quotaRead({
      accountId: 'sparse-weekly', observedAtMs: day + 12 * HOUR,
      meters: [{ meterId: 'week', label: 'Weekly', usedPct: 20,
        resetAtMs: day === day6 ? day6Reset : firstReset, windowDurationMs: 7 * DAY }],
    });
    const latest = quotaAt(day6);
    const current = latest.current!;
    const daySummaries = deriveProviderAccountUsageDayQuotaHistoryV1({
      recordId: current.recordId, snapshots: retainedDays.map(day => day === day6 ? current : quotaAt(day).current!),
    });
    const read = projectProviderAccountUsageQuotaReadV1({
      input: { source: latest.source, projection: {
        range: { startAtMs: day1, endAtMs: NOW + 1 }, resolution: 'accepted_observations',
      } },
      current, daySummaries, recentHistory: { entries: [], nextCursor: null }, nowMs: NOW,
    });

    expect(projectUsageDailyQuotaHistory(projectUsagePlans([read], NOW).accounts)).toMatchObject([
      { meterId: 'week', measure: 'percent', days: retainedDays.map(dayStartAtMs => {
        const resetAtMs = dayStartAtMs === day6 ? day6Reset : firstReset;
        return { dayStartAtMs, last: 20, peak: null, windows: [
          { windowStartAtMs: resetAtMs - 7 * DAY, resetAtMs, lastObservedAtMs: dayStartAtMs + 12 * HOUR },
        ] };
      }) },
    ]);
  });

  it('keeps daily amount and percentage axes separate and leaves an unreported peak unknown', () => {
    const first = quotaRead({ accountId: 'percentage-only', observedAtMs: NOW - DAY,
      meters: [{ meterId: 'week', label: 'Weekly', usedPct: 70 }] });
    const latest = quotaRead({ accountId: 'percentage-only', observedAtMs: NOW,
      meters: [{ meterId: 'week', label: 'Weekly', usedPct: 50 }] });
    const days = deriveProviderAccountUsageDayQuotaHistoryV1({ recordId: latest.current!.recordId,
      snapshots: [first.current!, latest.current!] });
    const read = ConnectedServiceQuotaGetResultV1Schema.parse({ ...latest, pageFacts: {
      dayQuotaHistory: days, historyStatus: 'complete', resetWitness: null, witnessedResets: [], earlierCurves: [],
    } });
    const history = projectUsageDailyQuotaHistory(projectUsagePlans([read], NOW).accounts);
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ measure: 'percent', days: [
      { last: 70, peak: null }, { last: 50, peak: null },
    ] });
    first.current!.meters[0]!.used = 7;
    first.current!.meters[0]!.limit = 10;
    const mixed = ConnectedServiceQuotaGetResultV1Schema.parse({ ...read, pageFacts: { ...read.pageFacts,
      dayQuotaHistory: deriveProviderAccountUsageDayQuotaHistoryV1({ recordId: latest.current!.recordId,
        snapshots: [first.current!, latest.current!] }),
    } });
    expect(projectUsageDailyQuotaHistory(projectUsagePlans([mixed], NOW).accounts)[0]).toMatchObject({
      measure: 'amount', days: [{ last: 7, peak: 7 }, { last: null, peak: null }],
    });
  });
  it('separates admitted observations from pending qualified sources', () => {
    const observed = quotaRead({ accountId: 'observed', meters: [] });
    const unread = { bindingKind: 'account' as const, ref: { service, accountId: 'unread' } };
    const external = { bindingKind: 'account' as const, ref: { service: { pluginId: 'acme.sleeping', localId: 'usage' }, accountId: 'external' } };
    const projection = projectUsagePlans([observed], NOW, undefined,
      [unread, external].map(source => ({ source: `quota:${JSON.stringify(source)}`, status: 'pending' as const })));
    expect(projection.accounts.map(account => account.accountId)).toEqual(['unread', 'external', 'observed']);
    expect(projection.readAccounts.map(account => account.accountId)).toEqual(['observed']);
    expect(projection.unreadAccounts.map(account => account.accountId)).toEqual(['unread', 'external']);
    expect(projection.readAccountCount).toBe(1);
  });
  it('compares every retained observation while refresh and history reads are outstanding', () => {
    const reads = [
      quotaRead({ accountId: 'roomy', meters: [{ meterId: 'week', label: 'Weekly', usedPct: 40 }] }),
      quotaRead({ accountId: 'tight', observedAtMs: NOW - 2 * HOUR, meters: [{ meterId: 'week', label: 'Weekly', usedPct: 91 }] }),
    ];
    const states = reads.map(read => ({ source: `quota:${JSON.stringify(read.source)}`, status: 'pending' as const }));
    const projection = projectUsagePlans(reads, NOW, undefined, states);
    expect(projection.tightest?.account.accountId).toBe('tight');
    expect(projection.tightest?.window.remainingFraction).toBe(0.09);
    expect(projection.tightest?.account.stale).toBe(true);
    expect(projection.tightest?.stale).toBe(true);
    const freshTightest = projectUsagePlans(reads.map((read, index) => ({ ...read,
      current: { ...read.current!, observedAtMs: index === 0 ? NOW - 2 * HOUR : NOW },
    })), NOW, undefined, states.map(state => ({ ...state, status: 'available' })));
    expect(freshTightest.tightest?.account.stale).toBe(false);
    expect(freshTightest.tightest?.stale).toBe(true);
    expect(projection.tightest?.provisional).toBe(false);
    // First-read siblings qualify the known minimum; they do not hide it.
    const partial = projectUsagePlans(reads.slice(0, 1), NOW, undefined, states);
    expect(partial.tightest).toMatchObject({ account: { accountId: 'roomy' }, provisional: true, stale: true });
    const freshPartial = projectUsagePlans(reads.slice(0, 1), NOW, undefined, states.map((state, index) => ({
      ...state, status: index === 0 ? 'available' : 'not_loaded',
    })));
    expect(freshPartial.tightest?.provisional).toBe(true);
    expect(projectUsagePlans([], NOW, undefined, states).tightest).toBeNull();
    const complete = projectUsagePlans(reads, NOW, undefined, states.map(state => ({ ...state, status: 'available' })));
    expect(complete.tightest).toMatchObject({ account: { accountId: 'tight' }, provisional: false, stale: true });
  });
  it('keeps qualified unanswered and failed accounts beside ready facts without inventing readings', () => {
    const read = quotaRead({ accountId: 'ready', meters: [{ meterId: 'week', label: 'Weekly', usedPct: 40 }] });
    const states = [
      { source: `quota:${JSON.stringify(read.source)}`, status: 'available' as const },
      { source: `quota:${JSON.stringify({ bindingKind: 'account', ref: { service, accountId: 'held' } })}`, status: 'pending' as const },
      { source: `quota:${JSON.stringify({ bindingKind: 'account', ref: { service, accountId: 'failed' } })}`, status: 'error' as const, errorCode: 'snapshot_read_failed' },
      { source: 'quota:not-json', status: 'error' as const },
    ];
    const projection = projectUsagePlans([read], NOW, undefined, states);
    expect(projection.accounts.map(account => account.accountId)).toEqual(['ready', 'held', 'failed']);
    expect(projection.accounts[0]?.headline?.remainingFraction).toBe(0.6);
    expect(projection.accounts[1]).toMatchObject({ read: null, source: { ref: { service, accountId: 'held' } },
      state: { status: 'pending' }, windows: [], headline: null });
    expect(projection.accounts[2]).toMatchObject({ read: null, state: { status: 'error', errorCode: 'snapshot_read_failed' } });
    expect(projection.tightest).toMatchObject({ account: { accountId: 'ready' }, provisional: true });
    const settled = projectUsagePlans([read], NOW, undefined, states.map(state => state.status === 'pending'
      ? { ...state, status: 'available' as const } : state));
    expect(settled.tightest?.account.accountId).toBe('ready');
    expect(settled.tightest?.provisional).toBe(false);
    const retained = projectUsagePlans([read], NOW, undefined, [{ ...states[0]!, status: 'stale', errorCode: 'snapshot_read_failed' }]);
    expect(retained.accounts[0]).toMatchObject({ stale: true, state: { status: 'stale', errorCode: 'snapshot_read_failed' } });
    expect(retained.accounts[0]?.headline?.remainingFraction).toBe(0.6);
  });
  it.each(['not_loaded', 'loaded_empty'] as const)('gives a %s epoch placeholder no observation instant', (state) => {
    const read = quotaRead({ accountId: 'unread', meters: [] });
    const neverRead = ConnectedServiceQuotaGetResultV1Schema.parse({
      ...read,
      current: { ...read.current, state, confidence: 'unknown', observedAtMs: 0, fetchedAtMs: 0 },
    });
    expect(projectUsagePlans([neverRead], NOW).accounts[0]).toMatchObject({ observedAtMs: null });
  });
  it('keeps each Account fact unique while showing every qualified overlapping pool and standalone account', () => {
    const reads = ['work', 'personal', 'standalone'].map(accountId => quotaRead({ accountId, meters: [] }));
    const pools = [
      { group: { service, groupId: 'first' }, memberAccountIds: ['work', 'personal'], activeAccountId: 'work', selection: { status: 'pending' as const } },
      { group: { service, groupId: 'second' }, memberAccountIds: ['work'], activeAccountId: null, selection: { status: 'unsupported' as const } },
    ];
    const projection = projectUsagePlans(reads, NOW, pools);
    expect(projection.accounts.map(account => account.accountId)).toEqual(['work', 'personal', 'standalone']);
    expect(projection.pools).toEqual([
      { key: 'happier.agent.claude/claude-subscription:first', service, groupId: 'first',
        accountKeys: ['happier.agent.claude/claude-subscription:work', 'happier.agent.claude/claude-subscription:personal'] },
      { key: 'happier.agent.claude/claude-subscription:second', service, groupId: 'second',
        accountKeys: ['happier.agent.claude/claude-subscription:work'] },
    ]);
  });
  it('shows what is left, the even-pace point and the paced projection exactly as the B pace owner derived them', () => {
    const resetAtMs = NOW + 3 * DAY;
    const read = quotaRead({
      accountId: 'max',
      planLabel: 'Max 20×',
      meters: [
        {
          meterId: 'five-hour',
          label: '5-hour',
          usedPct: 40,
          resetAtMs: NOW + 2 * HOUR,
          windowDurationMs: 5 * HOUR,
        },
        {
          meterId: 'weekly',
          label: 'Weekly',
          usedPct: 64,
          resetAtMs,
          windowDurationMs: 7 * DAY,
        },
      ],
      pace: [
        {
          meterId: 'weekly',
          value: {
            status: 'available',
            window: {
              recordId: buildProviderAccountUsageRecordId({
                providerId: 'anthropic',
                accountSubjectId: 'max',
                subjectKind: 'account',
                quotaScope: 'account',
              }),
              meterId: 'weekly',
              resetAtMs,
              windowStartAtMs: resetAtMs - 7 * DAY,
              windowDurationMs: 7 * DAY,
            },
            usedFraction: 0.64,
            elapsedFraction: 4 / 7,
            evenPaceFraction: 4 / 7,
            pace: 1.12,
            projectedResetUtilizationFraction: 1.12,
            qualification: 'estimated',
            sampleCount: 3,
            depletesAtMs: Math.round(resetAtMs - 7 * DAY + (7 * DAY) / 1.12),
            observedCurve: [],
          },
        },
      ],
    });
    const plans = projectUsagePlans([read], NOW);
    const account = plans.accounts[0]!;
    // The headline answers "this week": the account's longest comparable window.
    expect(account.headline?.meterId).toBe('weekly');
    expect(account.headline?.remainingFraction).toBeCloseTo(0.36);
    expect(account.headline?.pace?.evenPaceRemainingFraction).toBeCloseTo(
      3 / 7,
    );
    expect(account.headline?.pace?.projectedRemainingFraction).toBe(0);
    // Over-pace runs out before the reset, at the instant the owner's rate reaches the limit.
    expect(account.headline?.pace?.depletesAtMs).toBe(
      Math.round(resetAtMs - 7 * DAY + (7 * DAY) / 1.12),
    );
    const fiveHour = account.windows.find(
      (window) => window.meterId === 'five-hour',
    )!;
    expect(fiveHour.remainingFraction).toBeCloseTo(0.6);
    expect(fiveHour.pace).toBeNull();
    expect(fiveHour.paceUnavailable).toBe('not_derived');
  });

  it('never invents a projection when the pace owner refused one, and keeps an unknown meter unknown, not empty', () => {
    const read = quotaRead({
      accountId: 'pro',
      meters: [
        {
          meterId: 'weekly',
          label: 'Weekly',
          usedPct: 10,
          resetAtMs: NOW + DAY,
          windowDurationMs: 7 * DAY,
        },
        {
          meterId: 'opus',
          label: 'Opus',
          usedPct: null,
          resetAtMs: NOW + DAY,
          windowDurationMs: 7 * DAY,
        },
      ],
      pace: [
        {
          meterId: 'weekly',
          value: { status: 'unavailable', reason: 'denominator_changed' },
        },
      ],
    });
    const account = projectUsagePlans([read], NOW).accounts[0]!;
    const weekly = account.windows.find(
      (window) => window.meterId === 'weekly',
    )!;
    expect(weekly.pace).toBeNull();
    expect(weekly.paceUnavailable).toBe('denominator_changed');
    expect(
      account.windows.find((window) => window.meterId === 'opus')!
        .remainingFraction,
    ).toBeNull();
  });

  it('reports the shared reading and unavailability for stale projection rows', () => {
    const account = projectUsagePlans([quotaRead({ accountId: 'stale', meters: [
      { meterId: 'short', label: 'Short', usedPct: 20 },
      { meterId: 'long', label: 'Long', usedPct: 40 },
    ] })], NOW + 2 * DAY).accounts[0]!;
    expect(account.windows.map(window => window.paceUnavailable)).toEqual(['stale', 'stale']);
    expect(projectUsagePlans([account.read!], NOW + 2 * DAY)).toMatchObject({ projectionReading: {
      status: 'unavailable', sharedObservedAtMs: account.observedAtMs, staleByWindow: {},
    } });
  });

  it('keeps pool membership and display order, with no rank across pools or accounts', () => {
    const reads = [
      quotaRead({
        accountId: 'b',
        groupId: 'claude-pool',
        meters: [{ meterId: 'w', label: 'Weekly', usedPct: 90 }],
      }),
      quotaRead({
        accountId: 'solo',
        meters: [{ meterId: 'w', label: 'Weekly', usedPct: 5 }],
      }),
      quotaRead({
        accountId: 'a',
        groupId: 'claude-pool',
        meters: [{ meterId: 'w', label: 'Weekly', usedPct: 20 }],
      }),
    ];
    const plans = projectUsagePlans(reads, NOW);
    expect(plans.accounts.map((account) => account.accountId)).toEqual([
      'b',
      'solo',
      'a',
    ]);
    expect(plans.pools).toHaveLength(1);
    expect(plans.pools[0]!.accountKeys).toEqual([
      plans.accounts[0]!.key,
      plans.accounts[2]!.key,
    ]);
    expect(plans.tightest?.account.accountId).toBe('b');
  });

  it('marks a read past its freshness window stale instead of presenting it as current', () => {
    const read = quotaRead({
      accountId: 'old',
      observedAtMs: NOW - 2 * HOUR,
      meters: [{ meterId: 'w', label: 'Weekly', usedPct: 50 }],
    });
    expect(projectUsagePlans([read], NOW).accounts[0]!.stale).toBe(true);
  });

  it('lists every known reset, renewal and ending in time order without a horizon of its own', () => {
    const read = quotaRead({
      accountId: 'pro',
      planLabel: 'Claude Pro',
      meters: [
        {
          meterId: 'w',
          label: 'Weekly',
          usedPct: 50,
          resetAtMs: NOW + 5 * DAY,
          windowDurationMs: 7 * DAY,
        },
        {
          meterId: 'h',
          label: '5-hour',
          usedPct: 50,
          resetAtMs: NOW + HOUR,
          windowDurationMs: 5 * HOUR,
        },
      ],
      subscription: { renewal: 'off', currentPeriodEndAtMs: NOW + 30 * DAY },
    });
    const events = projectUsagePlans([read], NOW).events;
    expect(events.map((event) => [event.kind, event.atMs - NOW])).toEqual([
      ['reset', HOUR],
      ['reset', 5 * DAY],
      ['ends', 30 * DAY],
    ]);
  });

  it('updates subscription price and ending without moving the quota window or pool membership', () => {
    const read = quotaRead({ accountId: 'work', groupId: 'pool',
      meters: [{ meterId: 'week', label: 'Weekly', usedPct: 20, resetAtMs: NOW + DAY, windowDurationMs: 7 * DAY }] });
    const startAtMs = NOW - DAY;
    const oldEnd = NOW + 10 * DAY;
    const newEnd = NOW + 17 * DAY;
    const project = (renewal: 'on' | 'off', amount: number, observedAtMs: number, endAtMs: number) => {
      const revised = ConnectedServiceQuotaGetResultV1Schema.parse({ ...read, current: { ...read.current,
        subscription: { status: 'subscribed', renewal, observedAtMs, staleAfterMs: HOUR,
          currentPeriodStartAtMs: startAtMs, currentPeriodEndAtMs: endAtMs,
          monetaryFacts: [{ kind: 'paid', amount, currency: 'USD', period: { startAtMs, endAtMs },
            source: { kind: 'provider', id: 'provider-invoice', version: '1' }, effectiveAtMs: observedAtMs, asOfMs: observedAtMs }],
        },
      } });
      return projectUsagePlans([revised], NOW);
    };

    const before = project('on', 20, NOW - 30_000, oldEnd);
    const after = project('off', 35, NOW - 10_000, newEnd);
    expect(before.accounts[0]?.prices.paid).toMatchObject({ amount: 20, currency: 'USD' });
    expect(after.accounts[0]?.prices.paid).toMatchObject({ amount: 35, currency: 'USD' });
    expect(before.events.map(({ kind, atMs }) => [kind, atMs])).toEqual([['reset', NOW + DAY], ['renews', oldEnd]]);
    expect(after.events.map(({ kind, atMs }) => [kind, atMs])).toEqual([['reset', NOW + DAY], ['ends', newEnd]]);
    expect(after.accounts[0]).toMatchObject({ accountId: 'work', groupId: 'pool', observedAtMs: NOW - 60_000,
      windows: before.accounts[0]!.windows });
    expect(after.pools).toEqual(before.pools);
    expect(after.pools).toMatchObject([{ groupId: 'pool', accountKeys: ['happier.agent.claude/claude-subscription:work'] }]);
  });
});

describe('Plans detail projections', () => {
  const weekly = { meterId: 'weekly', label: 'Weekly', usedPct: 40, resetAtMs: NOW + 2 * DAY, windowDurationMs: 7 * DAY };
  const base = quotaRead({ accountId: 'work', planLabel: 'Max', meters: [weekly] });
  const recordId = base.current!.recordId;
  const ended = (weeksAgo: number, unusedFraction: number | null) => ({
    window: { recordId, meterId: 'weekly', resetAtMs: NOW + 2 * DAY - weeksAgo * 7 * DAY,
      windowStartAtMs: NOW + 2 * DAY - (weeksAgo + 1) * 7 * DAY, windowDurationMs: 7 * DAY },
    value: unusedFraction === null
      ? { status: 'insufficient_basis' as const, reason: 'no_terminal_observation' }
      : { status: 'available' as const, unusedAmount: unusedFraction * 100, unusedFraction, unit: 'percent',
          observedAtMs: NOW - weeksAgo * 7 * DAY, sampleCount: 4, qualification: 'confirmed' as const, method: 'terminal_observation' as const },
  });
  const withHistory = (read: ConnectedServiceQuotaGetResultV1, fractions: readonly (number | null)[]) =>
    ConnectedServiceQuotaGetResultV1Schema.parse({ ...read,
      unusedCapacity: { historyStatus: 'returned_page', windows: fractions.map((fraction, index) => ended(index + 1, fraction)) } });
  const accountOf = (read: ConnectedServiceQuotaGetResultV1) => projectUsagePlans([read], NOW).accounts[0]!;

  it('reads each ended window as its recorded used share and keeps an unmeasured one as its reason', () => {
    const cycles = projectUsagePastCycles(accountOf(withHistory(base, [0.2, null])), 'weekly');
    expect(cycles.cycles.map((cycle) => cycle.value.status === 'available' ? cycle.value.usedFraction : cycle.value.reason))
      .toEqual([0.8, 'no_terminal_observation']);
    expect(projectUsagePastCycles(accountOf(base), 'weekly')).toMatchObject({ cycles: [], reason: 'not_loaded' });
  });

  it('counts plan fit only over witnessed ended windows and shows the count it used', () => {
    const fit = summarizeUsagePlanFit(accountOf(withHistory(base, [0, 0.5, 0.1, null])), 0.8);
    expect(fit).toMatchObject({ observed: 3, usedUp: 1, leftUnused: 2, aboveTarget: 2 });
    expect(summarizeUsagePlanFit(accountOf(withHistory(base, [0.5])), null).aboveTarget).toBeNull();
    expect(summarizeUsagePlanFit(accountOf(base), 0.8).observed).toBe(0);
  });

  it('judges a plan by its last ten ended weeks, even when a shorter window leads it', () => {
    const verdict = (unused: readonly (number | null)[]) => readUsagePlanFitVerdict(summarizeUsagePlanFit(accountOf(withHistory(base, unused)), null).peaks);
    // Oldest first, and an unmeasured window is left out.
    expect(summarizeUsagePlanFit(accountOf(withHistory(base, [0, 0.5, null, 0.75])), null)).toMatchObject({ weekly: true, peaks: [0.25, 0.5, 1] });
    expect(summarizeUsagePlanFit(accountOf(withHistory(base, Array.from({ length: 12 }, () => 0.5))), null)).toMatchObject({ observed: 12, peaks: Array.from({ length: 10 }, () => 0.5) });
    expect(verdict([0.75, 0.9])).toMatchObject({ size: 'too_big', peak: 0.25 });
    expect(verdict([0.75, 0.5, 0.75])).toMatchObject({ size: 'roomy', peak: 0.5, usedUp: 0 });
    expect(verdict([0, 0.25, 0.25])).toMatchObject({ size: 'right', usedUp: 1, total: 3 });
    // A plan that mostly ran out, and a single week, support no advice: only the fact is said.
    expect(verdict([0, 0, 0.5])).toMatchObject({ size: null, usedUp: 2, total: 3 });
    expect(verdict([0.75])).toMatchObject({ size: null, peak: 0.25, total: 1 });
    expect(verdict([])).toBeNull();
    const withShort = quotaRead({ accountId: 'work', planLabel: 'Max', meters: [
      { meterId: 'five_hour', label: '5-hour', usedPct: 90, resetAtMs: NOW + HOUR, windowDurationMs: 5 * HOUR }, weekly] });
    expect(summarizeUsagePlanFit(accountOf(withHistory(withShort, [0.5])), null).window?.meterId).toBe('weekly');
  });

  it('binds a reset start to the latest accepted entry of the current record, or says why it cannot', () => {
    expect(resolveUsageResetStartBinding(accountOf(base), 'weekly', NOW)).toEqual({ status: 'unavailable', reason: 'no_witness' });
    const other = quotaRead({ accountId: 'other', meters: [weekly] });
    const read = ConnectedServiceQuotaGetResultV1Schema.parse({ ...base, history: { nextCursor: null, entries: [
      { id: 'old', observedAtMs: NOW - 3 * HOUR, snapshot: { ...base.current!, fetchedAtMs: NOW - 3 * HOUR } },
      { id: 'latest', observedAtMs: NOW - HOUR, snapshot: { ...base.current!, fetchedAtMs: NOW - HOUR } },
      { id: 'foreign', observedAtMs: NOW - 60_000, snapshot: other.current },
    ] } });
    expect(resolveUsageResetStartBinding(accountOf(read), 'weekly', NOW)).toEqual({ status: 'available',
      reset: { source: read.source, recordId, meterId: 'weekly', witness: { id: 'latest', observedAtMs: NOW - HOUR } } });
    expect(resolveUsageResetStartBinding(accountOf(read), 'missing', NOW)).toEqual({ status: 'unavailable', reason: 'no_reset' });
  });

  it('withholds reset binding when the displayed observation is stale even if it has a historical witness', () => {
    const current = { ...base.current!, staleAfterMs: 1 };
    const read = ConnectedServiceQuotaGetResultV1Schema.parse({ ...base, current, history: { nextCursor: null,
      entries: [{ id: 'accepted', observedAtMs: current.fetchedAtMs, snapshot: current }] } });
    expect(resolveUsageResetStartBinding(accountOf(read), 'weekly', NOW)).toMatchObject({ status: 'unavailable' });
  });

  it('advises a banked reset only by comparing its expiry with the natural reset it would replace', () => {
    const credits = (expiresAtMs: number | null) => ConnectedServiceQuotaGetResultV1Schema.parse({ ...base,
      current: { ...base.current!, recoveryCredits: { availableCount: 1, nextExpiresAtMs: expiresAtMs,
        credits: [{ kind: 'usage_limit_reset', status: 'available', expiresAtMs }] } } });
    expect(adviseUsageBankedReset(accountOf(credits(NOW + DAY)))).toMatchObject({ kind: 'expires_before_reset', resetAtMs: NOW + 2 * DAY });
    expect(adviseUsageBankedReset(accountOf(credits(NOW + 5 * DAY)))).toMatchObject({ kind: 'outlasts_reset' });
    expect(adviseUsageBankedReset(accountOf(credits(null)))).toBeNull();
  });

  it('uses the reset of the provider limit named on the banked credit', () => {
    const expiresAtMs = NOW + DAY;
    const namedMeter = { ...base.current!.meters[0]!, meterId: 'short', providerLimitId: 'short-limit',
      label: 'Short window', resetAtMs: NOW + HOUR, resetsAt: NOW + HOUR, windowDurationMs: 2 * HOUR };
    const scopedCredit = ConnectedServiceQuotaGetResultV1Schema.parse({ ...base,
      current: { ...base.current!, meters: [...base.current!.meters, namedMeter],
        recoveryCredits: { availableCount: 1, nextExpiresAtMs: expiresAtMs,
          credits: [{ kind: 'usage_limit_reset', status: 'available', expiresAtMs, appliesToProviderLimitId: 'short-limit' }] } } });
    expect(adviseUsageBankedReset(accountOf(scopedCredit))).toMatchObject({ kind: 'outlasts_reset', resetAtMs: NOW + HOUR });
    const missingReset = { ...scopedCredit, current: { ...scopedCredit.current!,
      meters: [...base.current!.meters, { ...namedMeter, resetAtMs: null, resetsAt: null }] } };
    expect(adviseUsageBankedReset(accountOf(missingReset))).toBeNull();
    expect(adviseUsageBankedReset(accountOf({ ...scopedCredit, current: { ...scopedCredit.current!, meters: base.current!.meters } }))).toBeNull();
  });
});
