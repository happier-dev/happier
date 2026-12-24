import { TeamSharedUsageMemberV1Schema, type TeamSharedUsageMemberV1, type TeamSharedUsageV1 } from '@happier-dev/protocol/teams/teamUsageSharingV1';

const DAY_MS = 86_400_000;

/** The made-up period every row below covers: ten whole UTC days up to 24 December 2026. */
export const TEAM_SHARED_USAGE_FIXTURE_RANGE = {
  startMs: Date.UTC(2026, 11, 15), endMs: Date.UTC(2026, 11, 25) - 1, granularity: 'day', timeZoneOffsetMinutes: 0,
} as const;

const tokens = (total: number) => ({ input: total, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total });
const NO_PRICE = { reportedUsd: null, estimatedUsd: null, billingContext: 'unknown', currency: 'USD', costSource: 'none' };
const cost = (amount: number, kind: 'estimated' | 'api_equivalent') => kind === 'estimated'
  ? { reportedUsd: null, estimatedUsd: amount, currency: 'USD', costSource: 'pricing_estimate' }
  : { reportedUsd: null, estimatedUsd: null, apiEquivalentUsd: amount, billingContext: 'subscription_included', currency: 'USD', costSource: 'provider_reported_api_equivalent' };

/** One member's row as the Home answers it; without `days` it is somebody who shares nothing. */
export function teamSharedUsageMemberFixture(input: Readonly<{
  accountId: string;
  /** Dollars per day from the first day on; `null` is a day without usage. */
  days?: readonly (number | null)[];
  agents?: Readonly<Record<string, number>>;
  /** Agents whose models have no price: with every Agent here, the whole cost is unknown. */
  unpricedAgents?: readonly string[];
  /** Each Project key's part of the total; giving any makes this somebody who shares Projects. `unknown` is use without one. */
  projects?: Readonly<Record<string, number>>;
  /** Each Session's part of the total, as the Home answers when this one member is asked for. */
  sessions?: Readonly<Record<string, number>>;
  level?: TeamSharedUsageMemberV1['sharing']['level'];
  includeOutside?: boolean;
  costKind?: 'estimated' | 'api_equivalent';
  coverage?: Partial<TeamSharedUsageV1['coverage']>;
}>): TeamSharedUsageMemberV1 {
  const { days, costKind = 'estimated' } = input;
  if (!days) return TeamSharedUsageMemberV1Schema.parse({ accountId: input.accountId, sharing: { level: 'none', includeOutside: false }, usage: null });
  const used = days.flatMap((amount, index) => amount === null ? [] : [{ amount, startMs: TEAM_SHARED_USAGE_FIXTURE_RANGE.startMs + index * DAY_MS }]);
  const total = used.reduce((sum, day) => sum + day.amount, 0);
  const agents = Object.entries(input.agents ?? { codex: 1 });
  const unpriced = (agentId: string) => input.unpricedAgents?.includes(agentId) ?? false;
  const measured = (amount: number, noPrice = agents.every(([agentId]) => unpriced(agentId))) => ({ eventCount: 1,
    tokens: tokens(Math.round(amount * 100_000)), cost: noPrice ? NO_PRICE : cost(amount, costKind) });
  const parts = (shares: Readonly<Record<string, number>>) => Object.entries(shares).map(([key, share]) => ({ key, ...measured(total * share) }));
  return TeamSharedUsageMemberV1Schema.parse({
    accountId: input.accountId,
    sharing: { level: input.level ?? (input.sessions ? 'sessions' : input.projects ? 'projects' : 'totals'), includeOutside: input.includeOutside ?? false },
    usage: {
      totals: { ...measured(total), eventCount: used.length },
      days: used.map((day) => ({ ...measured(day.amount), bucketStartMs: day.startMs, bucketEndMs: day.startMs + DAY_MS })),
      agents: agents.map(([key, share]) => ({ key, ...measured(total * share, unpriced(key)) })),
      ...(input.projects ? { projects: parts(input.projects) } : {}),
      ...(input.sessions ? { sessions: parts(input.sessions) } : {}),
      coverage: { status: 'complete', reasons: [], ...input.coverage,
        range: { startMs: TEAM_SHARED_USAGE_FIXTURE_RANGE.startMs, endMs: TEAM_SHARED_USAGE_FIXTURE_RANGE.endMs, complete: true, ...input.coverage?.range } },
    },
  });
}
