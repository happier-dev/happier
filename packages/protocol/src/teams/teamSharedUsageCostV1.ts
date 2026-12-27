import { mergeUsageSelectedCosts } from '../usage/usageAggregation.js';
import { readUsageCoverageTotalBound } from '../usage/usageAnalyticsContracts.js';
import { projectUsageSelectedCostBucket, selectUsageCostBucket } from '../usage/usageCostFacts.js';
import type { TeamUsageBudgetSubjectV1, TeamUsageBudgetV1 } from './teamUsageBudgetV1.js';
import type { TeamSharedUsageMemberV1, TeamSharedUsageV1 } from './teamUsageSharingV1.js';

/** One amount over one or more members' answers; `null` is unknown, never 0. */
export type TeamSharedUsageFigureV1 = Readonly<{
  value: number | null;
  /** `at_least`: something is missing, so the real amount is higher. `partial`: it may be off either way. */
  bound: 'exact' | 'at_least' | 'partial';
  /** Which kind of money a cost is. */
  costKind: string | null;
  currency: string;
}>;
/** The amounts of one or more totals or breakdown rows together. */
export type TeamSharedUsageAmountsV1 = Pick<TeamSharedUsageV1['totals'], 'eventCount' | 'tokens' | 'cost'>;

/** Adds up recorded costs. The cost kinds, currencies and "at least" follow each member's own usage page. */
export function addTeamSharedUsageCostsV1(amounts: readonly TeamSharedUsageAmountsV1[]): TeamSharedUsageFigureV1 {
  const recorded = amounts.filter((entry) => entry.eventCount > 0);
  if (recorded.length === 0) return { value: 0, bound: 'exact', costKind: null, currency: 'USD' };
  const cost = projectUsageSelectedCostBucket(recorded.map((entry) => selectUsageCostBucket(entry.cost, 'auto'))
    .reduce((left, right) => mergeUsageSelectedCosts(left, right, 'auto')));
  return { value: cost.amountUsd, costKind: cost.basis?.kind ?? null, currency: cost.basis?.currency ?? 'USD',
    bound: cost.partial || cost.unavailableReason !== null ? 'at_least' : 'exact' };
}

/** Nothing recorded and nothing witnessed: the period is unknown. */
export const hasTeamSharedUsageEvidenceV1 = (usage: TeamSharedUsageV1): boolean =>
  usage.totals.eventCount !== 0 || usage.coverage.status !== 'unknown';

/** Qualifies a sum of the members' recorded amounts, including sums over only part of their usage. */
export function applyTeamSharedUsageCoverageV1(
  usages: readonly TeamSharedUsageV1[], metric: 'tokens' | 'cost', sum: TeamSharedUsageFigureV1,
): TeamSharedUsageFigureV1 {
  const witnessed = usages.filter(hasTeamSharedUsageEvidenceV1);
  const bounds = witnessed.map(({ coverage }) => readUsageCoverageTotalBound(coverage, metric));
  const missing = witnessed.length < usages.length || bounds.includes('at_least') || sum.bound === 'at_least';
  return { ...sum, value: witnessed.length === 0 ? null : sum.value,
    bound: bounds.includes('partial') ? 'partial' : missing ? 'at_least' : 'exact' };
}

/** Adds up what these members share with `add`, and says what their records leave open. */
export function readTeamSharedUsageFigureV1(
  usages: readonly TeamSharedUsageV1[], metric: 'tokens' | 'cost', add: (amounts: readonly TeamSharedUsageAmountsV1[]) => TeamSharedUsageFigureV1,
): TeamSharedUsageFigureV1 {
  const totals = usages.filter(hasTeamSharedUsageEvidenceV1).map((usage) => usage.totals);
  return applyTeamSharedUsageCoverageV1(usages, metric, add(totals));
}

/** What the Team or one member used; null when nobody the amount is about shares, which is not the same as nothing used. */
export function readTeamUsageBudgetCostV1(
  subject: Exclude<TeamUsageBudgetSubjectV1, { kind: 'project' }>, members: readonly TeamSharedUsageMemberV1[],
): TeamSharedUsageFigureV1 | null {
  const usages = members.flatMap(({ accountId, usage }) => usage && (subject.kind === 'team' || accountId === subject.accountId) ? [usage] : []);
  return usages.length === 0 ? null : readTeamSharedUsageFigureV1(usages, 'cost', addTeamSharedUsageCostsV1);
}

/** The dollars an amount is held against. Another currency can't be. */
export const readTeamUsageBudgetUsdV1 = (figure: TeamSharedUsageFigureV1): number | null => figure.currency === 'USD' ? figure.value : null;

export const isOverTeamUsageBudgetV1 = ({ monthlyUsd }: Pick<TeamUsageBudgetV1, 'monthlyUsd'>, usedUsd: number | null): usedUsd is number =>
  usedUsd !== null && usedUsd > monthlyUsd;
