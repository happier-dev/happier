import { mergeUsageSelectedCosts } from '../usage/usageAggregation.js';
import { readUsageCoverageTotalBound } from '../usage/usageAnalyticsContracts.js';
import { projectUsageCostBucket, projectUsageSelectedCostBucket, selectUsageCostBucket } from '../usage/usageCostFacts.js';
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
  /** All or part of the use has no price: that part is in no cost. */
  unpriced?: 'unpriced' | 'part_unpriced';
}>;
/** The amounts of one or more totals or breakdown rows together. */
export type TeamSharedUsageAmountsV1 = Pick<TeamSharedUsageV1['totals'], 'eventCount' | 'tokens' | 'cost'>;
type TeamSharedUsageEvidence = Pick<TeamSharedUsageV1, 'coverage'> & Readonly<{
  totals: Pick<TeamSharedUsageAmountsV1, 'eventCount'> & Partial<Pick<TeamSharedUsageAmountsV1, 'cost'>>;
}>;

/** Whether an amount holds a cost: work, or a charge that settled on a day without new work. */
export const hasTeamSharedUsageCostV1 = ({ eventCount, cost }: Pick<TeamSharedUsageAmountsV1, 'eventCount' | 'cost'>): boolean =>
  eventCount > 0 || Boolean(projectUsageCostBucket(cost, 'auto').amountUsd);

/** Adds up recorded costs. The cost kinds, currencies and "at least" follow each member's own usage page. */
export function addTeamSharedUsageCostsV1(amounts: readonly TeamSharedUsageAmountsV1[]): TeamSharedUsageFigureV1 {
  const recorded = amounts.filter(hasTeamSharedUsageCostV1);
  if (recorded.length === 0) return { value: 0, bound: 'exact', costKind: null, currency: 'USD' };
  const cost = projectUsageSelectedCostBucket(recorded.map((entry) => selectUsageCostBucket(entry.cost, 'auto'))
    .reduce((left, right) => mergeUsageSelectedCosts(left, right, 'auto')));
  const reason = cost.unavailableReason;
  return { value: cost.amountUsd, costKind: cost.basis?.kind ?? null, currency: cost.basis?.currency ?? 'USD',
    bound: cost.partial || reason !== null ? 'at_least' : 'exact',
    ...(reason === 'unpriced' || reason === 'part_unpriced' ? { unpriced: reason } : {}) };
}

/** Nothing recorded and nothing witnessed: the period is unknown. */
export const hasTeamSharedUsageEvidenceV1 = ({ totals: { eventCount, cost }, coverage }: TeamSharedUsageEvidence): boolean =>
  eventCount > 0 || coverage.status !== 'unknown' || (cost !== undefined && hasTeamSharedUsageCostV1({ eventCount, cost }));

/** Qualifies a sum of the members' recorded amounts, including sums over only part of their usage. */
export function applyTeamSharedUsageCoverageV1(
  usages: readonly TeamSharedUsageEvidence[], metric: 'tokens' | 'cost', sum: TeamSharedUsageFigureV1,
): TeamSharedUsageFigureV1 {
  return prepareTeamSharedUsageCoverageV1(usages, metric)(sum);
}

/** Reads the common coverage once when several figures come from the same members and period. */
export function prepareTeamSharedUsageCoverageV1(usages: readonly TeamSharedUsageEvidence[], metric: 'tokens' | 'cost') {
  const witnessed = usages.filter(hasTeamSharedUsageEvidenceV1);
  const bounds = witnessed.map(({ coverage }) => readUsageCoverageTotalBound(coverage, metric));
  const missing = witnessed.length < usages.length || bounds.includes('at_least');
  // Something was recorded, but nothing says how complete its source is: the sum may be off either way.
  const partial = bounds.includes('partial') || bounds.includes('unknown');
  return (sum: TeamSharedUsageFigureV1): TeamSharedUsageFigureV1 => ({ ...sum, value: witnessed.length === 0 ? null : sum.value,
    bound: partial ? 'partial' : missing || sum.bound === 'at_least' ? 'at_least' : 'exact' });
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
