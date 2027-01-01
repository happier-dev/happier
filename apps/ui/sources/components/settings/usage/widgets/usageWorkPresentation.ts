import { addUsageMeasuredTokens, aggregateUsageContributionCosts, compareUsageMeasurementsDescending, createEmptyUsageCost, createEmptyUsageTokens, createUsageCostPartitionAccumulator, createUsageSelectedCostFold, readUsageSelectedCostOperand, resolveUsageContributionCosts } from '@happier-dev/protocol/usage/usageAggregation';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';
import type { UsageAnalyticsTokens } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { projectUsageCostBucket, projectUsageSelectedCostBucket, readUsageCostTotalBound, resolveUsageCostBasis, type UsagePageCostProjection } from '@happier-dev/protocol/usage/usageCostFacts';
import { readUsageContributionCount } from '@happier-dev/protocol/usage/usageJoinedContributions';
import type { RepositoryCheckpointCommitEvidence } from '@happier-dev/protocol/sessions/changes/types';
import type { UsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import type { UsageQueryResultSlice, UsageQuerySourceState, UsageWorkCheckoutFact } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import { SCM_OPERATION_ERROR_CODES, type ScmPullRequestSummary } from '@happier-dev/protocol/scm';
import { getScmUserFacingError } from '@/scm/operations/userFacingErrors';
import { resolveUsageMeasuredTokens } from '@/sync/api/account/usageMeasuredTokens';
import { usageSourceTitle } from '@/sync/domains/usage/usageLabels';
import { t } from '@/text';
import {
  UsageWorkProjectionSchema,
  type UsageWorkAllocation as UsageWorkAllocationRef,
  type UsageWorkContribution,
  type UsageWorkProjection as UsageWorkAllocationGraph,
} from '@happier-dev/protocol/usage/usageOutcomeAllocation';

type UsageWorkAllocation = UsageWorkAllocationRef & { contribution: UsageWorkContribution };
type UsageWorkOutcome = NonNullable<UsageWorkAllocation['outcome']>;
type UsageWorkBranchAllocation = UsageWorkAllocationGraph['branchAllocations'][number];
type UsageWorkBranch = NonNullable<UsageWorkBranchAllocation['branch']>;
type SelectedCostOperand = ReturnType<typeof readUsageSelectedCostOperand>;

/**
 * Display grouping of U7's canonical allocation. It never reallocates: every row sums the exact
 * per-contribution amounts the projection already assigned (or left unallocated), so the
 * allocated and unallocated parts always add back to the admitted total, per metric and basis.
 */
export type UsageWorkAmount = Readonly<{
  metric: UsageQuery['metric'];
  costBasis: UsageQuery['costBasis'];
}>;
export type UsageWorkUnallocatedReason = Exclude<
  UsageWorkAllocation['reason'],
  'allocated'
>;

export const USAGE_WORK_UNALLOCATED_REASONS = UsageWorkProjectionSchema.shape.allocations._zod.def.element
  .shape.reason.options.filter(reason => reason !== 'allocated');

export function usageWorkAllocationReasonLabel(reason: UsageWorkUnallocatedReason | 'missing_pr'): string {
  return t(`usage.board.work.reason_${reason}`);
}

/** A Work figure that waits only on offline Machines says when it fills, in the header's terms (design clarity 1203 #25). */
/**
 * The one line a Work card keeps when the page header already says its read was partial or failed (82B B2): what the
 * card shows once it can, never the header's state word again ("Partial", "Not read").
 */
export function usageWorkPageEmptyLine(machinesOffline: boolean): string {
  return t(machinesOffline ? 'usage.board.page.workAppearsWhenOnline' : 'usage.board.page.workAppearsWhenRead');
}

export function usageWorkPageReadLabel(state: 'partial' | 'unavailable', machinesOffline = false): string {
  return t(state === 'partial' ? 'usage.board.charts.coveragePartialShort'
    : machinesOffline ? 'usage.board.page.workAppearsWhenOnline' : 'usage.board.page.notReadTitle');
}

export function usageWorkContributionAmount(
  allocation: Pick<UsageWorkAllocation, 'contribution'>,
  basis: UsageWorkAmount,
): number | null {
  const contribution = allocation.contribution;
  return basis.metric === 'cost'
    ? projectUsageCostBucket(contribution.cost, basis.costBasis).amountUsd
    : resolveUsageMeasuredTokens(contribution.tokens).total;
}

export type UsageWorkProvider = Readonly<{ providerId: string; machineId: string | null }>;
export type UsageWorkMoneyBasis = Pick<NonNullable<ReturnType<typeof resolveUsageCostBasis>>, 'kind' | 'currency'>;
type MoneyDisplay = Readonly<{ moneyBasis: UsageWorkMoneyBasis | null; tokensFromParts?: boolean }>;
/** One Session's exact part of a row: the sum of only the contributions that row counts. */
export type UsageWorkSessionPart = MoneyDisplay & Readonly<{ sessionId: string; amount: number | null }>;
/** Who a row's contributions were witnessed with. An Agent never implies a Provider. */
export type UsageWorkIdentities = Readonly<{
  agentIds: readonly string[];
  providers: readonly UsageWorkProvider[];
  /** At least one contribution carries no admitted Provider binding. */
}>;

/**
 * A merged PR's open-to-merged time, from the host's own two timestamps; null when either was not reported. The
 * Outcomes rows ("merged in 38 min") and the Recap's fastest merge read the same figure.
 */
export function usageWorkMergeDurationMs(pullRequest: Pick<ScmPullRequestSummary, 'state' | 'createdAtMs' | 'mergedAtMs'>): number | null {
  const { state, createdAtMs, mergedAtMs } = pullRequest;
  return state === 'merged' && createdAtMs !== undefined && mergedAtMs !== undefined && mergedAtMs >= createdAtMs
    ? mergedAtMs - createdAtMs : null;
}

export type UsageWorkOutcomeRow = UsageWorkIdentities & MoneyDisplay & Readonly<{
  key: string;
  outcome: UsageWorkOutcome;
  amount: number | null;
  sessionIds: readonly string[];
  sessions: readonly UsageWorkSessionPart[];
  projectKeys: readonly (string | null)[];
}>;

export type UsageWorkBranchRow = UsageWorkIdentities & MoneyDisplay & Readonly<{
  branch: UsageWorkBranch;
  amount: number | null;
  sessionIds: readonly string[];
  sessions: readonly UsageWorkSessionPart[];
  projectKeys: readonly (string | null)[];
  /** Distinct witnessed commits, in first-witnessed order. */
  commits: readonly string[];
  /** The plain mean of this row's exact amount over its Sessions; unknown stays unknown. */
  perSession: number | null;
  retainedChanges: readonly UsageWorkRetainedChange[];
  linkedPullRequests: readonly ScmPullRequestSummary[];
}>;

export type UsageWorkProjectRow = MoneyDisplay & Readonly<{
  projectKey: string | null;
  /** Distinct unnamed folders represented by the single null-key display row. */
  unnamedProjectCount: number;
  amount: number | null;
  allocated: number | null;
  unallocated: number | null;
  allocatedBasis: UsageWorkMoneyBasis | null;
  unallocatedBasis: UsageWorkMoneyBasis | null;
  /** Why this project's unlinked part is not linked, largest first; reasons nothing carries are left out. */
  unallocatedReasons: readonly (MoneyDisplay & Readonly<{ reason: UsageWorkUnallocatedReason; amount: number | null }>)[];
  sessionIds: readonly string[];
  /** Machines that contributed to this project, in id order; what tells same-named folders on two machines apart. */
  machineIds: readonly string[];
  agentIds: readonly string[];
  providers: readonly UsageWorkProvider[];
  outcomes: readonly UsageWorkOutcomeRow[];
  /** Each Session's part of this project, largest first. */
  sessions: readonly UsageWorkSessionPart[];
  /** Branches witnessed for this project's contributions, counting only those contributions. */
  branches: readonly UsageWorkBranchRow[];
}>;

export type UsageWorkSessionRow = MoneyDisplay & Readonly<{
  sessionId: string;
  /** Machines the Session's usage came from, in id order, and when it was last observed: what tells untitled Sessions apart. */
  machineIds: readonly string[];
  lastObservedAtMs: number;
  amount: number | null;
  agentIds: readonly string[];
  providers: readonly UsageWorkProvider[];
  /** Distinct exactly-allocated outcomes; ambiguous or missing links are not counted as outcomes. */
  outcomes: readonly UsageWorkOutcome[];
  /** Any witnessed PR evidence, even when the amount stayed unallocated. */
  witnessed: boolean;
  unallocatedReasons: readonly UsageWorkUnallocatedReason[];
  /**
   * Lines this Session's witnessed commits added that the branch or PR they are on still holds; null when nothing was
   * compared. Commits are added up only against one comparison target, and the Session's fullest target is the count, so
   * a commit that sits on two branches never counts twice. `partial`: files changed since are left out, so it is a least.
   */
  linesKept: Readonly<{ lines: number; partial: boolean }> | null;
}>;

export type UsageWorkSessionIdentity = Pick<UsageWorkSessionRow, 'sessionId' | 'machineIds' | 'lastObservedAtMs'>;
type SessionIdentityAccumulator = { machines: Set<string>; lastObservedAtMs: number };

function recordSessionIdentity(target: SessionIdentityAccumulator, contribution: UsageWorkAllocation['contribution']): void {
  if (contribution.machineId) target.machines.add(contribution.machineId);
  target.lastObservedAtMs = Math.max(target.lastObservedAtMs, contribution.observedAtMs);
}

function sessionIdentity(sessionId: string, row: SessionIdentityAccumulator): UsageWorkSessionIdentity {
  return { sessionId, machineIds: sorted(row.machines), lastObservedAtMs: row.lastObservedAtMs };
}

type UsageWorkOutcomesPresentation = Readonly<{ kind: 'ready' }> | Readonly<{
  kind: 'reading' | 'partial' | 'unavailable' | 'empty' | 'noPrs';
  sessions: readonly UsageWorkSessionIdentity[];
  machineIds: readonly string[];
}>;

type UsageWorkEvidence = 'observed' | 'reading' | 'partial' | 'unavailable';
type UsageWorkProjectionKey = 'work' | 'mergedOutcomes';

function readUsageWorkEvidence(
  slice: UsageQueryResultSlice, projection: UsageWorkProjectionKey, source: UsageQuerySourceState | undefined,
): UsageWorkEvidence {
  // The query projection decides whether an empty result was observed.
  if (slice[projection] !== undefined && slice.workSummary?.pullRequestsRead === true) return 'observed';
  if (source?.status === 'pending' || source?.status === 'not_loaded') return 'reading';
  // Partial Work can settle a subset while an unread Session still has a retryable failure.
  return source?.status === 'partial' ? 'partial' : 'unavailable';
}

export function readUsageWorkOutcomesEvidence(slice: UsageQueryResultSlice, projection: UsageWorkProjectionKey): UsageWorkEvidence {
  return readUsageWorkEvidence(slice, projection, slice.sources.find(row => row.source === 'work'));
}

type UsageWorkUnreachableCause = Readonly<{ kind: 'unreachable'; count: number | null }>;
type UsageWorkUnreadCause = UsageWorkUnreachableCause | Readonly<{ kind: 'unread' | 'remote_auth_required'; count: number | null }>;

export function readUsageWorkUnreachableCause(source: UsageQuerySourceState | undefined): UsageWorkUnreachableCause | null {
  const count = source?.unreadSessions?.machine_unavailable;
  return count || source?.errorCode === 'machine_offline' ? { kind: 'unreachable', count: count ?? null } : null;
}

function readUsageWorkUnreadCauses(source: UsageQuerySourceState | undefined): UsageWorkUnreadCause[] {
  const unread = source?.unreadSessions ?? {};
  const remoteAuthRequired = source?.errorCode === SCM_OPERATION_ERROR_CODES.REMOTE_AUTH_REQUIRED;
  const other = (unread.not_entitled ?? 0) + (unread.timed_out ?? 0) + (remoteAuthRequired ? 0 : unread.failed ?? 0);
  const causes: UsageWorkUnreadCause[] = [];
  const unreachable = readUsageWorkUnreachableCause(source);
  if (unreachable) causes.push(unreachable);
  if (remoteAuthRequired) causes.push({ kind: 'remote_auth_required', count: null });
  if (other > 0) causes.push({ kind: 'unread', count: other });
  return causes;
}

export function usageWorkCauseLabel(cause: UsageWorkUnreadCause): string {
  if (cause.kind === 'remote_auth_required') {
    return getScmUserFacingError({ errorCode: SCM_OPERATION_ERROR_CODES.REMOTE_AUTH_REQUIRED,
      fallback: t('usage.board.work.workUnreadOtherSome') });
  }
  if (cause.count === null) {
    return t(cause.kind === 'unreachable' ? 'usage.board.work.workUnreadUnreachableSome' : 'usage.board.work.workUnreadOtherSome');
  }
  return t(cause.kind === 'unreachable' ? 'usage.board.work.workUnreadUnreachable' : 'usage.board.work.workUnreadOther', {
    count: cause.count,
    formattedCount: formatWithCachedNumberFormatter(cause.count, undefined),
  });
}

// The Resource retains unchanged allocation identities through sibling publications.
const reasonsByAllocation = new WeakMap<UsageWorkAllocationGraph['allocations'], readonly UsageWorkUnallocatedReason[]>();

function readUsageWorkAllocationReasons(
  slice: UsageQueryResultSlice, source: UsageQuerySourceState | undefined, state: UsageWorkEvidence,
): readonly UsageWorkUnallocatedReason[] {
  if (!slice.work || slice.work.outcomes.length > 0) return [];
  const { allocations } = slice.work;
  let reasons = reasonsByAllocation.get(allocations);
  if (!reasons) {
    const present = new Set<UsageWorkAllocationRef['reason']>();
    for (const row of allocations) present.add(row.reason);
    reasons = USAGE_WORK_UNALLOCATED_REASONS.filter(reason => present.has(reason));
    reasonsByAllocation.set(allocations, reasons);
  }
  // An empty witness set also comes from reads that could not run.
  return state === 'observed' || source?.status === 'available' ? reasons : reasons.filter(reason => reason !== 'missing_evidence');
}

/** Name known Work gaps while reading, and allocation reasons once the read settles. */
export function usageWorkLinksNotice(slice: UsageQueryResultSlice, pageHasDetail = false): Readonly<{
  state: UsageWorkEvidence;
  title: string;
  cause: string | null;
  progress?: true;
}> {
  const source = slice.sources.find(row => row.source === 'work');
  const state = readUsageWorkEvidence(slice, 'work', source);
  const unread = readUsageWorkUnreadCauses(source);
  const unreadCauses = unread.filter(cause => !pageHasDetail || cause.kind !== 'unreachable').map(usageWorkCauseLabel);
  if (state === 'reading') {
    if (source?.status === 'pending' && (unread.length || slice.work?.outcomes.length || slice.work?.branches.length)) {
      return { state, title: t('usage.board.page.coveragePending', { sources: usageSourceTitle('work') }),
        cause: unreadCauses.join(' · ') || null, progress: true };
    }
    return { state, title: t('usage.board.work.workUnavailableTitle'), cause: null };
  }
  const reasons = readUsageWorkAllocationReasons(slice, source, state);
  // Nothing is linked only where the read answered, or the usage itself says why it cannot be.
  const failed = source?.status === 'error' || source?.status === 'stale' || source?.status === 'unsupported'
    || source?.errorCode !== undefined || source?.unreadSessions !== undefined
    || (source?.status !== 'available' && reasons.length === 0);
  const title = state === 'partial' ? t('usage.board.work.workPartialTitle')
    : failed ? t('usage.board.page.workNotRead') : t('usage.board.work.notLinked');
  const causes = unreadCauses.concat(reasons.map(usageWorkAllocationReasonLabel));
  return { state, title, cause: causes.join(' · ') || null };
}

export function readUsageWorkPlacementAllocationReasons(slice: UsageQueryResultSlice): readonly UsageWorkUnallocatedReason[] {
  const source = slice.sources.find(row => row.source === 'work');
  if (!slice.requestedQuery.includeWorkEvidence || !source) return [];
  const state = readUsageWorkEvidence(slice, 'work', source);
  if (state === 'reading' || (state === 'observed' && source.status === 'available')) return [];
  return readUsageWorkAllocationReasons(slice, source, state);
}

/** Page Details also says Work read failures across the whole admitted cohort. */
export function readUsagePageWorkCauses(slices: readonly UsageQueryResultSlice[]): UsageWorkUnreadCause[] {
  const unreadCauses = new Map<UsageWorkUnreadCause['kind'], UsageWorkUnreadCause>();
  let scopes = 0;
  for (const slice of slices) {
    if (!slice.requestedQuery.includeWorkEvidence) continue;
    const source = slice.sources.find(row => row.source === 'work');
    if (!source) continue;
    scopes++;
    const state = readUsageWorkEvidence(slice, 'work', source);
    if (state === 'reading' || (state === 'observed' && source.status === 'available')) {
      const unreachable = readUsageWorkUnreachableCause(source);
      if (unreachable) unreadCauses.set(unreachable.kind, unreachable);
      continue;
    }
    for (const cause of readUsageWorkUnreadCauses(source)) unreadCauses.set(cause.kind, cause);
  }
  // The batch carries counts scoped to each query, with no Session identities for a page-wide total.
  return Array.from(unreadCauses.values(), cause => scopes === 1 ? cause : { ...cause, count: null });
}

/** Empty Outcomes consumes identities and evidence, never monetary or Project detail. */
export function readUsageWorkOutcomesPresentation(slice: UsageQueryResultSlice): UsageWorkOutcomesPresentation {
  const { work } = slice;
  const contributions = slice.accounting?.contributions;
  const evidence = readUsageWorkOutcomesEvidence(slice, 'work');
  if (!work || !contributions) return { kind: evidence === 'observed' ? 'unavailable' : evidence, sessions: [], machineIds: [] };
  const sessions = new Map<string, SessionIdentityAccumulator>();
  const machineIds = new Set<string>();
  let allocatedOutcome = false;
  let witnessed = false;
  for (const [index, row] of work.allocations.entries()) {
    const contribution = contributions[index]!;
    if (contribution.machineId) machineIds.add(contribution.machineId);
    if (contribution.sessionId) {
      const identity = sessions.get(contribution.sessionId) ?? { machines: new Set<string>(), lastObservedAtMs: 0 };
      recordSessionIdentity(identity, contribution);
      sessions.set(contribution.sessionId, identity);
      witnessed ||= row.evidence.length > 0;
    }
    allocatedOutcome ||= row.reason === 'allocated' && !!row.outcome;
    if (sessions.size > 0 && (allocatedOutcome || (evidence === 'observed' && witnessed))) return { kind: 'ready' };
  }
  return { kind: evidence !== 'observed' ? evidence : sessions.size === 0 ? 'empty' : 'noPrs',
    // Empty presentations have no monetary ordering; retain first-observed Session identity order.
    sessions: [...sessions].map(([id, identity]) => sessionIdentity(id, identity)), machineIds: [...machineIds] };
}

/** `unknown`: linked, but its host names a state the App does not know. */
export type UsageWorkPullRequestState = 'merged' | 'open' | 'draft' | 'closed' | 'unknown';
/** Native state only: a closed PR is "closed", never "abandoned". */
export function readUsageWorkPullRequestState(pullRequest: ScmPullRequestSummary): UsageWorkPullRequestState {
  if (pullRequest.state === 'open') return pullRequest.isDraft ? 'draft' : 'open';
  return pullRequest.state;
}

/** One Agent's usage in one Project with one outcome: null is what the records do not say (no Agent, no Project, no linked PR). */
export type UsageWorkFlowSum = MoneyDisplay & Readonly<{
  agentId: string | null; projectKey: string | null; state: UsageWorkPullRequestState | null;
  amount: number | null;
  /** Records in this sum without an amount: with them the amount is a least. */
  missingCount: number;
}>;

export type UsageWorkSummary = MoneyDisplay & Readonly<{
  total: number | null;
  allocated: number | null;
  missingMoneyCount: number;
  unallocated: number | null;
  allocatedBasis: UsageWorkMoneyBasis | null;
  unallocatedBasis: UsageWorkMoneyBasis | null;
  outcomes: readonly UsageWorkOutcomeRow[];
  branches: readonly UsageWorkBranchRow[];
  projects: readonly UsageWorkProjectRow[];
  sessions: readonly UsageWorkSessionRow[];
  /** The same records split by Agent, Project and outcome at once; together they are the total. */
  flow: readonly UsageWorkFlowSum[];
  /** Current dirty checkouts grouped by exact local repository, branch ref and head. */
  uncommittedBranches: readonly NonNullable<UsageWorkCheckoutFact['pendingBranch']>[];
  /** Agents by their exact amount, largest first (the scatter's identity slots). */
  agents: readonly (MoneyDisplay & Readonly<{ agentId: string; amount: number | null }>)[];
  funnel: Readonly<{
    sessions: number;
    /** Lower bound from admitted checkpoint changes and commits. Absent without positive evidence. */
    changedFiles?: number;
    /** Sessions with a witnessed commit, on a branch or in a PR. */
    committed: number;
    /** Sessions with a witnessed commit in a PR. */
    witnessed: number;
  }>;
}>;

/** What an amount bought, per piece; null when the amount or the pieces are not known, or there are none. */
export function usageWorkAmountPer(amount: number | null, count: number | null): number | null {
  return amount !== null && count !== null && count > 0 ? amount / count : null;
}

/** The PRs merged in the period. A read with its Work rows counts them in its merged outcomes, a summary read in its summary. */
export function readUsageMergedInPeriodCount(slice: Partial<Pick<UsageQueryResultSlice, 'workSummary' | 'mergedOutcomes'>>): number | null {
  return slice.workSummary?.mergedInPeriodCount ?? slice.mergedOutcomes?.mergedInPeriodCount ?? null;
}

/** How many PRs the period's cost is divided over: those merged in it. Null when the owner has no exact count, or a linked merge has no date. */
export function readUsagePeriodMergeDivisor(slice: Pick<UsageQueryResultSlice, 'work' | 'workSummary' | 'mergedOutcomes'>): number | null {
  const undated = slice.work?.outcomes.some(({ pullRequest }) => pullRequest.state === 'merged' && pullRequest.mergedAtMs == null);
  return undated ? null : readUsageMergedInPeriodCount(slice);
}

/** The period's cost per PR merged in it, as Efficiency and Recap say it: a cost that can only be too low leaves a lower bound. */
export function projectUsageCostPerMergedPr(slice: Pick<UsageQueryResultSlice, 'work' | 'workSummary' | 'mergedOutcomes'>, session: UsageQuery['session'],
  pageCost: Pick<UsagePageCostProjection, 'amountUsd' | 'selection' | 'accounting'> | undefined): Readonly<{ amountUsd: number; atLeast: boolean }> | null {
  if (typeof session === 'string' || session?.length === 1) return null;
  const amountUsd = usageWorkAmountPer(pageCost?.amountUsd ?? null, readUsagePeriodMergeDivisor(slice));
  return amountUsd === null ? null
    : { amountUsd, atLeast: readUsageCostTotalBound(pageCost?.accounting, pageCost?.selection ?? null) === 'at_least' };
}

/**
 * What the period's work bought (lab `d2work` "What it bought"): the pieces and the whole period's amount per piece, over
 * the PRs merged in the period as Efficiency divides it. A branch shipped when one of its linked PRs merged. The median
 * needs every shipped branch's amount in the total's own basis.
 */
export function summarizeUsageWorkBought(summary: UsageWorkSummary, slice: Pick<UsageQueryResultSlice, 'work' | 'workSummary' | 'mergedOutcomes'>): Readonly<{
  mergedPrs: number | null; perMergedPr: number | null;
  branches: number; medianBranch: number | null;
  commits: number; perCommit: number | null;
}> {
  const shipped = summary.branches.filter(row => row.linkedPullRequests.some(pullRequest => pullRequest.state === 'merged'));
  const amounts = shipped.flatMap(row => row.amount !== null
    && (row.moneyBasis?.kind ?? null) === (summary.moneyBasis?.kind ?? null)
    && (row.moneyBasis?.currency ?? null) === (summary.moneyBasis?.currency ?? null) ? [row.amount] : []).sort((a, b) => a - b);
  const middle = Math.floor(amounts.length / 2);
  const medianBranch = amounts.length === 0 || amounts.length !== shipped.length ? null
    : amounts.length % 2 ? amounts[middle]! : (amounts[middle - 1]! + amounts[middle]!) / 2;
  const commits = new Set(summary.branches.flatMap(row => row.commits)).size;
  return { mergedPrs: readUsageMergedInPeriodCount(slice), perMergedPr: usageWorkAmountPer(summary.total, readUsagePeriodMergeDivisor(slice)),
    branches: shipped.length, medianBranch, commits, perCommit: usageWorkAmountPer(summary.total, commits) };
}

const sorted = (values: Iterable<string>) => [...new Set(values)].sort();
const byAmount = <T extends { amount: number | null }>(left: T, right: T) =>
  compareUsageMeasurementsDescending(left.amount, right.amount);
type AmountAccumulator = {
  amount: number | null;
  contributions?: UsageWorkAllocation['contribution'][];
  costAccumulator?: ReturnType<typeof createUsageSelectedCostFold>;
  tokens?: UsageAnalyticsTokens;
  hasRows: boolean;
  moneyBasis: UsageWorkMoneyBasis | null;
  tokensFromParts: boolean;
};
const newAmount = (): AmountAccumulator => ({ amount: 0, hasRows: false, moneyBasis: null, tokensFromParts: false });
function accumulate(
  target: AmountAccumulator,
  contribution: UsageWorkContribution,
  basis: UsageWorkAmount,
  hasReportedTotalScope: boolean,
  admittedSelection?: SelectedCostOperand,
): void {
  target.hasRows = true;
  if (basis.metric !== 'cost') {
    target.tokens = target.tokens
      ? addUsageMeasuredTokens(target.tokens, contribution.tokens)
      : addUsageMeasuredTokens(createEmptyUsageTokens(), contribution.tokens);
    return;
  }
  if (hasReportedTotalScope) {
    (target.contributions ??= []).push(contribution);
    return;
  }
  const costAccumulator = target.costAccumulator
    ?? (target.costAccumulator = createUsageSelectedCostFold(basis.costBasis));
  costAccumulator.addSelection(admittedSelection ?? readUsageSelectedCostOperand(contribution.cost, basis.costBasis));
}

function measureTokens(contributions: Iterable<UsageWorkAllocation['contribution']>) {
  let tokens: UsageAnalyticsTokens = createEmptyUsageTokens();
  for (const contribution of contributions) tokens = addUsageMeasuredTokens(tokens, contribution.tokens);
  return resolveUsageMeasuredTokens(tokens);
}

/** Display groups consume complete populations, unlike the Session's witnessed-prefix timeline. */
function finishAmounts(amounts: Iterable<AmountAccumulator>, basis: UsageWorkAmount): void {
  for (const target of amounts) {
    if (!target.hasRows) continue;
    if (basis.metric !== 'cost') {
      const measured = resolveUsageMeasuredTokens(target.tokens ?? createEmptyUsageTokens());
      target.amount = measured.total;
      target.tokensFromParts = measured.fromParts;
      continue;
    }
    const { amountUsd, basis: selected } = target.costAccumulator
      ? projectUsageSelectedCostBucket(target.costAccumulator.value())
      : projectUsageCostBucket(aggregateUsageContributionCosts(target.contributions ?? [], basis.costBasis), basis.costBasis);
    target.amount = amountUsd;
    target.moneyBasis = selected && amountUsd !== null ? { kind: selected.kind, currency: selected.currency } : null;
  }
}

function usageWorkProviderKey(providerId: string, machineId: string | null): string {
  return machineId === null ? `${providerId.length}:${providerId}|n` : `${providerId.length}:${providerId}|s${machineId}`;
}

function usageWorkBranchEvidenceKey(commitSha: string, checkpointCommitSha: string, repositoryKey: string): string {
  return `${commitSha.length}:${commitSha}|${checkpointCommitSha.length}:${checkpointCommitSha}|${repositoryKey}`;
}

function usageWorkMoneyBasisKey(moneyBasis: UsageWorkMoneyBasis | null): string {
  return moneyBasis === null ? 'null' : `${moneyBasis.kind.length}:${moneyBasis.kind}|${moneyBasis.currency}`;
}

function usageWorkMomentKey(moment: Readonly<{ kind: 'checkpoint' | 'commit'; sha: string; atMs: number }>): string {
  return `${moment.kind}|${moment.sha.length}:${moment.sha}|${moment.atMs}`;
}

type Marks = { agents: Set<string>; providers: Map<string, UsageWorkProvider> };
const newMarks = (): Marks => ({ agents: new Set(), providers: new Map() });
function witness(marks: Marks, contribution: UsageWorkAllocation['contribution']): void {
  if (contribution.agentId) marks.agents.add(contribution.agentId);
  if (contribution.providerId) {
    const key = usageWorkProviderKey(contribution.providerId, contribution.machineId);
    if (!marks.providers.has(key)) {
      marks.providers.set(key, { providerId: contribution.providerId, machineId: contribution.machineId });
    }
  }
}
const identities = (marks: Marks): UsageWorkIdentities => ({
  agentIds: sorted(marks.agents),
  providers: [...marks.providers.values()].sort((a, b) => a.providerId.localeCompare(b.providerId)),
});
function addPart(parts: Map<string, AmountAccumulator>, sessionId: string | null,
  contribution: UsageWorkContribution, basis: UsageWorkAmount, hasReportedTotalScope: boolean,
  admittedSelection?: SelectedCostOperand): void {
  if (!sessionId) return;
  const part = parts.get(sessionId) ?? newAmount();
  accumulate(part, contribution, basis, hasReportedTotalScope, admittedSelection);
  parts.set(sessionId, part);
}
const sessionParts = (parts: Map<string, AmountAccumulator>): UsageWorkSessionPart[] =>
  [...parts.entries()].map(([sessionId, amount]) => ({ sessionId, amount: amount.amount,
    moneyBasis: amount.moneyBasis, tokensFromParts: amount.tokensFromParts })).sort(byAmount);

/** Only like monetary kinds/currencies share a comparative chart; tokens remain one domain. */
export function partitionUsageWorkMoneyRows<Row extends MoneyDisplay>(rows: readonly Row[], metric: UsageWorkAmount['metric']) {
  const groups = new Map<string, { key: string; moneyBasis: UsageWorkMoneyBasis | null; rows: Row[] }>();
  for (const row of rows) {
    const moneyBasis = metric === 'cost' ? row.moneyBasis : null;
    const key = usageWorkMoneyBasisKey(moneyBasis);
    let group = groups.get(key);
    if (!group) {
      group = { key, moneyBasis, rows: [] };
      groups.set(key, group);
    }
    group.rows.push(row);
  }
  return [...groups.values()];
}

type ComparedSessionRow = UsageWorkSessionRow & Readonly<{ amount: number; linesKept: NonNullable<UsageWorkSessionRow['linesKept']> }>;
/** How many Sessions each end of the ranking names (lab d2work "Most worth it" / "Least"). */
const SESSION_WORTH_ROWS = 3;

/**
 * What each Session cost beside the lines of it that were kept (lab d2work "by cost per line kept"). Only Sessions with
 * an amount and a compared commit take part; the others stay in the list. Amounts of one money basis share a plot, and
 * the two ends of the ranking come from the basis most of those Sessions have.
 */
export function projectUsageSessionWorth(rows: readonly UsageWorkSessionRow[], metric: UsageWorkAmount['metric']) {
  const compared = rows.filter((row): row is ComparedSessionRow => row.amount !== null && row.linesKept !== null);
  const plots = partitionUsageWorkMoneyRows(compared, metric).map(plot => {
    const ranked = plot.rows.filter(row => row.linesKept.lines > 0)
      .map(row => ({ row, perLine: row.amount / row.linesKept.lines }))
      .sort((left, right) => left.perLine - right.perLine);
    const middle = Math.floor(ranked.length / 2);
    const medianPerLine = ranked.length <= 1 ? null : ranked.length % 2 ? ranked[middle]!.perLine
      : (ranked[middle - 1]!.perLine + ranked[middle]!.perLine) / 2;
    return { ...plot, ranked: ranked.map(({ row }) => row), medianPerLine };
  });
  const ranked = plots.reduce<readonly ComparedSessionRow[]>((best, plot) => plot.ranked.length > best.length ? plot.ranked : best, []);
  // One Session alone has nothing to be compared with.
  const most = ranked.length < 2 ? [] : ranked.slice(0, Math.min(SESSION_WORTH_ROWS, Math.ceil(ranked.length / 2)));
  const least = ranked.length < 2 ? [] : ranked.slice(-Math.min(SESSION_WORTH_ROWS, Math.floor(ranked.length / 2))).reverse();
  return { plots, most, least };
}

type OutcomeGroup = Marks & { outcome: UsageWorkOutcome; amount: AmountAccumulator; parts: Map<string, AmountAccumulator>;
  projects: Set<string | null> };
function finishOutcomeRows(rows: ReadonlyMap<string, OutcomeGroup>, basis: UsageWorkAmount): UsageWorkOutcomeRow[] {
  return [...rows.entries()]
    .map(([key, row]): UsageWorkOutcomeRow => {
      finishAmounts([row.amount, ...row.parts.values()], basis);
      return {
        key,
        outcome: row.outcome,
        amount: row.amount.amount,
        moneyBasis: row.amount.moneyBasis,
        tokensFromParts: row.amount.tokensFromParts,
        sessionIds: sorted(row.parts.keys()),
        sessions: sessionParts(row.parts),
        ...identities(row),
        projectKeys: [...row.projects],
      };
    })
    .sort(byAmount);
}

type BranchGroup = Marks & { branch: UsageWorkBranch; amount: AmountAccumulator; parts: Map<string, AmountAccumulator>;
  projects: Set<string | null>; commits: Set<string>; evidence: RepositoryCheckpointCommitEvidence[];
  linkedPullRequests: Map<string, ScmPullRequestSummary> };
type WorkBranchPart = { branch: UsageWorkBranch; contribution: UsageWorkContribution; evidence: UsageWorkBranchAllocation['evidence'];
  outcomeEvidence: UsageWorkAllocationRef['evidence']; admittedSelection?: SelectedCostOperand };
function groupBranches(allocations: readonly WorkBranchPart[], basis: UsageWorkAmount, hasReportedTotalScope: boolean,
  anchor: (key: string | null) => string | null = key => key): UsageWorkBranchRow[] {
  const rows = new Map<string, BranchGroup>();
  for (const { branch, contribution, evidence, outcomeEvidence, admittedSelection } of allocations) {
    const row: BranchGroup = rows.get(branch.key) ?? { ...newMarks(), branch, amount: newAmount(), parts: new Map(),
      projects: new Set(), commits: new Set(), evidence: [], linkedPullRequests: new Map() };
    accumulate(row.amount, contribution, basis, hasReportedTotalScope, admittedSelection);
    addPart(row.parts, contribution.sessionId, contribution, basis, hasReportedTotalScope, admittedSelection);
    witness(row, contribution);
    row.projects.add(anchor(contribution.projectKey));
    for (const item of evidence) row.commits.add(item.commitSha);
    row.evidence.push(...evidence);
    if (outcomeEvidence.length && evidence.length) {
      let branchEvidenceKeys: Set<string> | undefined;
      for (const witness of outcomeEvidence) {
        // The SCM producer supplied this graph edge. Display it without assigning any PR cost here.
        if (witness.branchRepositoryKey === undefined
          || !witness.branches?.some(branch => branch.ref === row.branch.branch.ref && branch.headSha === row.branch.branch.headSha)) continue;
        if (!branchEvidenceKeys) {
          branchEvidenceKeys = new Set();
          for (const branchWitness of evidence) {
            branchEvidenceKeys.add(usageWorkBranchEvidenceKey(branchWitness.commitSha, branchWitness.checkpointCommitSha, branchWitness.repositoryKey));
          }
        }
        if (branchEvidenceKeys.has(usageWorkBranchEvidenceKey(witness.commitSha, witness.checkpointCommitSha, witness.branchRepositoryKey))) {
          row.linkedPullRequests.set(JSON.stringify(witness.pullRequest), witness.pullRequest);
        }
      }
    }
    rows.set(branch.key, row);
  }
  for (const row of rows.values()) finishAmounts([row.amount, ...row.parts.values()], basis);
  return [...rows.values()].map((row): UsageWorkBranchRow => ({ branch: row.branch, amount: row.amount.amount,
    moneyBasis: row.amount.moneyBasis, tokensFromParts: row.amount.tokensFromParts, ...identities(row),
    sessionIds: sorted(row.parts.keys()), sessions: sessionParts(row.parts), commits: [...row.commits],
    perSession: row.amount.amount === null || row.parts.size === 0 ? null : row.amount.amount / row.parts.size,
    retainedChanges: retainedChanges(row.evidence), linkedPullRequests: [...row.linkedPullRequests.values()],
    projectKeys: [...row.projects].sort((a, b) => (a ?? '').localeCompare(b ?? '')) })).sort(byAmount);
}

/** One displayed group for unnamed Projects, including accounting's absent-Project operand. */
export function usageProjectDisplayKey(key: string | null, namedProjectKeys?: Pick<ReadonlySet<string>, 'has'>,
  anchorOf?: (key: string) => string): string | null {
  const project = key === null || key === 'unknown' ? null : anchorOf ? anchorOf(key) : key;
  return project === null || namedProjectKeys && !namedProjectKeys.has(project) ? null : project;
}

export function summarizeUsageWork(
  graph: UsageWorkAllocationGraph,
  contributions: readonly UsageWorkContribution[],
  basis: UsageWorkAmount,
  namedProjectKeys?: ReadonlySet<string>,
  /**
   * The Project a stamped key belongs to now (`createProjectAnchorOfKeyV1`, owner 11-08): usage a checkout was stamped
   * with before it joined a Project counts under that Project.
   */
  anchorOf?: (key: string) => string,
  checkoutFacts?: readonly UsageWorkCheckoutFact[],
): UsageWorkSummary {
  const hasReportedTotalScope = contributions.some(contribution => contribution.cost.reportedTotalContributionIds !== undefined);
  const anchor = (key: string | null) => key === null || !anchorOf ? key : anchorOf(key);
  const displayProjectKey = (key: string | null) => usageProjectDisplayKey(key, namedProjectKeys, anchorOf);
  const total = newAmount();
  const allocated = newAmount();
  const unallocated = newAmount();
  let missingMoneyCount = 0;
  const outcomeRows = new Map<string, OutcomeGroup>();
  const projectRows = new Map<
    string | null,
    {
      amount: AmountAccumulator;
      allocated: AmountAccumulator;
      unallocated: AmountAccumulator;
      sessions: Set<string>;
      machines: Set<string>;
      agents: Set<string>;
      providers: Map<string, UsageWorkProvider>;
      outcomes: Map<string, OutcomeGroup>;
      parts: Map<string, AmountAccumulator>;
      projectKeys: Set<string | null>;
      reasons: Map<UsageWorkUnallocatedReason, AmountAccumulator>;
    }
  >();
  const sessionRows = new Map<
    string,
    {
      amount: AmountAccumulator;
      machines: Set<string>;
      lastObservedAtMs: number;
      agents: Set<string>;
      providers: Map<string, UsageWorkProvider>;
      outcomes: Map<string, UsageWorkOutcome>;
      witnessed: boolean;
      committed: boolean;
      kept: Map<string, Map<string, SessionRetainedChange>>;
      reasons: Set<UsageWorkUnallocatedReason>;
    }
  >();
  const agentAmounts = new Map<string, AmountAccumulator>();
  const flowRows = new Map<string, Pick<UsageWorkFlowSum, 'agentId' | 'projectKey' | 'state'> & { amount: AmountAccumulator; missingCount: number }>();
  // A report over several records counts once in the total. The flow's parts add up to that total, so the report is
  // admitted over all records, never again within one part.
  const admittedCosts = basis.metric === 'cost' && hasReportedTotalScope ? resolveUsageContributionCosts(contributions, basis.costBasis) : undefined;
  const selectEachCost = basis.metric === 'cost' && !hasReportedTotalScope;
  const branchParts: WorkBranchPart[] = [];
  const branchesByProject = new Map<string | null, WorkBranchPart[]>();
  for (let index = 0; index < graph.allocations.length; index++) {
    // Both admitted graphs conserve the contribution order, including unwitnessed rows.
    const row = graph.allocations[index]!;
    const contribution = contributions[index]!;
    const admittedSelection = selectEachCost ? readUsageSelectedCostOperand(contribution.cost, basis.costBasis) : undefined;
    const scopedCost = admittedCosts?.[index];
    const scopedSelection = scopedCost && readUsageSelectedCostOperand(scopedCost, basis.costBasis);
    const missing = scopedSelection ? scopedSelection.missing !== undefined
      : admittedSelection ? !admittedSelection.available || admittedSelection.basis === null
      : usageWorkContributionAmount({ contribution }, basis) === null;
    accumulate(total, contribution, basis, hasReportedTotalScope, admittedSelection);
    addPart(agentAmounts, contribution.agentId, contribution, basis, hasReportedTotalScope, admittedSelection);
    const missingCount = missing ? readUsageContributionCount(contribution) : 0;
    if (basis.metric === 'cost') missingMoneyCount += missingCount;
    const projectKey = displayProjectKey(contribution.projectKey);
    const branchAllocation = graph.branchAllocations[index];
    const branchPart = branchAllocation?.branch
      ? { branch: branchAllocation.branch, contribution, evidence: branchAllocation.evidence,
          outcomeEvidence: row.evidence, admittedSelection }
      : undefined;
    if (branchPart) {
      branchParts.push(branchPart);
      const parts = branchesByProject.get(projectKey) ?? [];
      parts.push(branchPart);
      branchesByProject.set(projectKey, parts);
    }
    const state = row.reason === 'allocated' && row.outcome ? readUsageWorkPullRequestState(row.outcome.pullRequest) : null;
    const projectPart = projectKey === null ? 'n' : `s${projectKey.length}:${projectKey}`;
    const agentId = contribution.agentId;
    const agentPart = agentId === null ? 'n' : `s${agentId.length}:${agentId}`;
    const flowKey = `${agentPart}|${projectPart}|${state ?? ''}`;
    const flow = flowRows.get(flowKey) ?? { agentId: contribution.agentId, projectKey, state, amount: newAmount(), missingCount: 0 };
    accumulate(flow.amount, contribution, basis, false, scopedSelection ?? admittedSelection);
    flow.missingCount += missingCount;
    flowRows.set(flowKey, flow);
    const project = projectRows.get(projectKey) ?? {
      amount: newAmount(),
      allocated: newAmount(),
      unallocated: newAmount(),
      sessions: new Set(),
      machines: new Set(),
      agents: new Set(),
      providers: new Map(),
      outcomes: new Map(),
      parts: new Map(),
      projectKeys: new Set<string | null>(),
      reasons: new Map(),
    };
    project.projectKeys.add(contribution.projectKey);
    accumulate(project.amount, contribution, basis, hasReportedTotalScope, admittedSelection);
    addPart(project.parts, contribution.sessionId, contribution, basis, hasReportedTotalScope, admittedSelection);
    if (contribution.sessionId) project.sessions.add(contribution.sessionId);
    if (contribution.machineId) project.machines.add(contribution.machineId);
    if (contribution.agentId) project.agents.add(contribution.agentId);
    const providerKey = contribution.providerId ? usageWorkProviderKey(contribution.providerId, contribution.machineId) : null;
    const provider = contribution.providerId ? { providerId: contribution.providerId, machineId: contribution.machineId } : null;
    if (provider && providerKey && !project.providers.has(providerKey)) project.providers.set(providerKey, provider);
    projectRows.set(projectKey, project);
    if (contribution.sessionId) {
      const session = sessionRows.get(contribution.sessionId) ?? {
        amount: newAmount(),
        machines: new Set(),
        lastObservedAtMs: 0,
        agents: new Set(),
        providers: new Map(),
        outcomes: new Map(),
        witnessed: false,
        committed: false,
        kept: new Map(),
        reasons: new Set(),
      };
      accumulate(session.amount, contribution, basis, hasReportedTotalScope, admittedSelection);
      recordSessionIdentity(session, contribution);
      if (contribution.agentId) session.agents.add(contribution.agentId);
      if (provider && providerKey && !session.providers.has(providerKey)) session.providers.set(providerKey, provider);
      session.witnessed ||= row.evidence.length > 0;
      // Missing turns and evidence cannot contribute commits or retained lines.
      const branchEvidence = branchPart?.evidence
        ?? (branchAllocation?.reason === 'missing_turn' || branchAllocation?.reason === 'missing_evidence'
          ? undefined
          : branchAllocation?.evidence);
      session.committed ||= row.evidence.length > 0 || (branchEvidence?.length ?? 0) > 0;
      for (const evidence of [row.evidence, branchEvidence ?? []]) for (const { commitSha, retainedChange } of evidence) {
        if (!retainedChange) continue;
        const atTarget = session.kept.get(retainedChange.targetSha) ?? new Map<string, SessionRetainedChange>();
        atTarget.set(commitSha, retainedChange);
        session.kept.set(retainedChange.targetSha, atTarget);
      }
      if (row.outcome) session.outcomes.set(row.outcome.key, row.outcome);
      if (row.reason !== 'allocated') session.reasons.add(row.reason);
      sessionRows.set(contribution.sessionId, session);
    }
    if (row.reason !== 'allocated' || !row.outcome) {
      accumulate(unallocated, contribution, basis, hasReportedTotalScope, admittedSelection);
      accumulate(project.unallocated, contribution, basis, hasReportedTotalScope, admittedSelection);
      if (row.reason !== 'allocated') {
        const reason = project.reasons.get(row.reason) ?? newAmount();
        accumulate(reason, contribution, basis, hasReportedTotalScope, admittedSelection);
        project.reasons.set(row.reason, reason);
      }
      continue;
    }
    accumulate(allocated, contribution, basis, hasReportedTotalScope, admittedSelection);
    accumulate(project.allocated, contribution, basis, hasReportedTotalScope, admittedSelection);
    const projectAnchor = anchor(contribution.projectKey);
    const outcomeKey = row.outcome.key;
    for (const rows of [outcomeRows, project.outcomes]) {
      const outcome = rows.get(outcomeKey) ?? {
        ...newMarks(), outcome: row.outcome, amount: newAmount(), parts: new Map(), projects: new Set(),
      };
      accumulate(outcome.amount, contribution, basis, hasReportedTotalScope, admittedSelection);
      addPart(outcome.parts, contribution.sessionId, contribution, basis, hasReportedTotalScope, admittedSelection);
      witness(outcome, contribution);
      outcome.projects.add(projectAnchor);
      rows.set(outcomeKey, outcome);
    }
  }
  finishAmounts([total, allocated, unallocated, ...agentAmounts.values()], basis);
  for (const row of flowRows.values()) finishAmounts([row.amount], basis);
  for (const row of projectRows.values()) finishAmounts([row.amount, row.allocated, row.unallocated, ...row.parts.values(), ...row.reasons.values()], basis);
  for (const row of sessionRows.values()) finishAmounts([row.amount], basis);
  const projects = [...projectRows.entries()]
    .map(([projectKey, row]): UsageWorkProjectRow => ({
      projectKey,
      unnamedProjectCount: projectKey === null ? row.projectKeys.size : 0,
      amount: row.amount.amount,
      moneyBasis: row.amount.moneyBasis,
      tokensFromParts: row.amount.tokensFromParts,
      allocated: row.allocated.amount,
      unallocated: row.unallocated.amount,
      allocatedBasis: row.allocated.moneyBasis,
      unallocatedBasis: row.unallocated.moneyBasis,
      unallocatedReasons: [...row.reasons].map(([reason, amount]) => ({ reason, amount: amount.amount,
        moneyBasis: amount.moneyBasis, tokensFromParts: amount.tokensFromParts }))
        .filter(part => part.amount === null || part.amount > 0).sort(byAmount),
      sessionIds: sorted(row.sessions),
      machineIds: sorted(row.machines),
      agentIds: sorted(row.agents),
      providers: [...row.providers.values()].sort((a, b) => a.providerId.localeCompare(b.providerId)),
      outcomes: finishOutcomeRows(row.outcomes, basis),
      sessions: sessionParts(row.parts),
      branches: groupBranches(branchesByProject.get(projectKey) ?? [], basis, hasReportedTotalScope, anchor),
    }))
    .sort(byAmount);
  const sessions = [...sessionRows.entries()]
    .map(([sessionId, row]): UsageWorkSessionRow => ({
      ...sessionIdentity(sessionId, row),
      amount: row.amount.amount,
      moneyBasis: row.amount.moneyBasis,
      tokensFromParts: row.amount.tokensFromParts,
      agentIds: sorted(row.agents),
      providers: [...row.providers.values()].sort((a, b) => a.providerId.localeCompare(b.providerId)),
      outcomes: [...row.outcomes.values()],
      witnessed: row.witnessed,
      unallocatedReasons: [...row.reasons].sort(),
      linesKept: sessionLinesKept(row.kept.values()),
    }))
    .sort(byAmount);
  const changedSessions = new Set<string>();
  for (const [sessionId, row] of sessionRows) {
    if (row.committed) changedSessions.add(sessionId);
  }
  const committed = changedSessions.size;
  const uncommittedBranches = new Map<string, NonNullable<UsageWorkCheckoutFact['pendingBranch']>>();
  for (const { sessionId, changed, pendingBranch } of checkoutFacts ?? []) {
    if (!sessionRows.has(sessionId)) continue;
    if (changed) changedSessions.add(sessionId);
    if (pendingBranch) {
      const { repositoryKey, branch: { ref, headSha } } = pendingBranch;
      uncommittedBranches.set(JSON.stringify([repositoryKey, ref, headSha]), pendingBranch);
    }
  }
  return {
    total: total.amount,
    moneyBasis: total.moneyBasis,
    tokensFromParts: total.tokensFromParts,
    allocated: allocated.amount,
    allocatedBasis: allocated.moneyBasis,
    missingMoneyCount,
    unallocated: unallocated.amount,
    unallocatedBasis: unallocated.moneyBasis,
    outcomes: finishOutcomeRows(outcomeRows, basis),
    branches: groupBranches(branchParts, basis, hasReportedTotalScope, anchor),
    projects,
    sessions,
    uncommittedBranches: [...uncommittedBranches.values()],
    flow: [...flowRows.values()].map(({ amount, ...row }): UsageWorkFlowSum => ({ ...row, amount: amount.amount,
      moneyBasis: amount.moneyBasis, tokensFromParts: amount.tokensFromParts })).sort(byAmount),
    agents: sessionParts(agentAmounts).map((row) => ({ agentId: row.sessionId, amount: row.amount,
      moneyBasis: row.moneyBasis, tokensFromParts: row.tokensFromParts })),
    funnel: {
      sessions: sessions.length,
      ...(changedSessions.size > 0 ? { changedFiles: changedSessions.size } : {}),
      committed,
      witnessed: sessions.filter((row) => row.witnessed).length,
    },
  };
}

export type UsageWorkTurnRow = MoneyDisplay & Readonly<{
  contributionId: string;
  /** Every model call this turn adds up (a turn usually spans several). */
  contributionIds: readonly string[];
  /** Null when the contribution carries no turn: it is still counted, and never guessed. */
  turnId: string | null;
  observedAtMs: number;
  modelId: string | null;
  machineId: string | null;
  amount: number | null;
  outcome: UsageWorkOutcome | null;
  reason: UsageWorkAllocation['reason'];
  checkpoints: readonly string[];
  commits: readonly string[];
  /** Branch refs witnessed for this turn's commits. */
  branches: readonly string[];
  moments: readonly Readonly<{ kind: 'checkpoint' | 'commit'; sha: string; atMs: number }>[];
  retainedChanges: readonly UsageWorkRetainedChange[];
}>;
export type UsageWorkRetainedChange = NonNullable<RepositoryCheckpointCommitEvidence['retainedChange']> & Readonly<{ commitSha: string }>;

function retainedChanges(evidence: readonly RepositoryCheckpointCommitEvidence[]): UsageWorkRetainedChange[] {
  return [...new Map(evidence.flatMap(row => row.retainedChange ? [[JSON.stringify([row.commitSha, row.retainedChange]),
    { commitSha: row.commitSha, ...row.retainedChange }] as const] : [])).values()];
}

type SessionRetainedChange = NonNullable<RepositoryCheckpointCommitEvidence['retainedChange']>;
/** One Session's commits against each target; the fullest comparison is the count (see `UsageWorkSessionRow.linesKept`). */
function sessionLinesKept(targets: Iterable<ReadonlyMap<string, SessionRetainedChange>>): UsageWorkSessionRow['linesKept'] {
  let kept: UsageWorkSessionRow['linesKept'] = null;
  for (const changes of targets) {
    const lines = [...changes.values()].reduce((sum, change) => sum + change.addedLines, 0);
    if (kept === null || lines > kept.lines) kept = { lines, partial: [...changes.values()].some(change => change.status === 'partial') };
  }
  return kept;
}

/** One branch's kept lines by the same rule: against its own head where that was compared, else its fullest target. */
export function usageWorkBranchLinesKept(row: Pick<UsageWorkBranchRow, 'branch' | 'retainedChanges'>): UsageWorkSessionRow['linesKept'] {
  const targets = new Map<string, Map<string, SessionRetainedChange>>();
  for (const { commitSha, ...change } of row.retainedChanges) {
    const commits = targets.get(change.targetSha) ?? new Map<string, SessionRetainedChange>();
    targets.set(change.targetSha, commits.set(commitSha, change));
  }
  const atHead = targets.get(row.branch.branch.headSha);
  return sessionLinesKept(atHead ? [atHead] : targets.values());
}

export type UsageWorkSessionAutopsy = UsageWorkIdentities & Readonly<{
  turns: readonly UsageWorkTurnRow[];
  outcomes: readonly UsageWorkOutcome[];
  /** Cumulative selected cost kind at the accounting observation times; an unpriced part stays unknown. */
  costTimeline: readonly Readonly<{ id: string; observedAtMs: number; amount: number | null }>[];
  /** The known prefix's one monetary basis; unavailable later values are gaps, never another kind. */
  costTimelineBasis: UsageWorkMoneyBasis | null;
}>;

/** One Session's contributions in witnessed order, each with its own exact amount and evidence. */
/** A turn spans several model calls; one row per turn, its parts added up. A no-turn row with no usage says nothing. */
function groupUsageWorkTurns(
  rows: readonly UsageWorkTurnRow[],
  contributionOf: (id: string) => UsageWorkAllocation['contribution'],
  basis: UsageWorkAmount,
  hasReportedTotalScope: boolean,
): UsageWorkTurnRow[] {
  const groups = new Map<string | null, UsageWorkTurnRow[]>();
  for (const row of rows) {
    let group = groups.get(row.turnId);
    if (!group) {
      group = [];
      groups.set(row.turnId, group);
    }
    group.push(row);
  }
  return [...groups.values()].flatMap((parts): UsageWorkTurnRow[] => {
    const first = parts[0]!;
    let selected: ReturnType<typeof projectUsageCostBucket> | null = null;
    if (basis.metric === 'cost') {
      if (hasReportedTotalScope) {
        selected = projectUsageCostBucket(aggregateUsageContributionCosts(parts.map(part => contributionOf(part.contributionId)), basis.costBasis), basis.costBasis);
      } else {
        const accumulator = createUsageCostPartitionAccumulator(createEmptyUsageCost(), basis.costBasis, createEmptyUsageCost);
        for (const part of parts) accumulator.add(contributionOf(part.contributionId).cost);
        selected = projectUsageCostBucket(accumulator.value(), basis.costBasis);
      }
    }
    const measured = basis.metric === 'cost' ? null : measureTokens(parts.map(part => contributionOf(part.contributionId)));
    const amount = measured ? measured.total : selected?.amountUsd ?? null;
    const moneyBasis = amount === null ? null : selected?.basis ?? null;
    if (first.turnId === null && amount === 0) return [];
    const unique = <T,>(values: readonly T[]) => [...new Set(values)];
    const withOutcome = parts.find(part => part.outcome !== null);
    return [{
      ...first,
      contributionIds: parts.map(part => part.contributionId),
      amount,
      moneyBasis: moneyBasis && { kind: moneyBasis.kind, currency: moneyBasis.currency },
      tokensFromParts: measured?.fromParts ?? false,
      outcome: withOutcome?.outcome ?? null,
      reason: withOutcome?.reason ?? first.reason,
      checkpoints: unique(parts.flatMap(part => part.checkpoints)),
      commits: unique(parts.flatMap(part => part.commits)),
      branches: unique(parts.flatMap(part => part.branches)),
      moments: [...new Map(parts.flatMap(part => part.moments).map(moment => [usageWorkMomentKey(moment), moment])).values()],
      retainedChanges: [...new Map(parts.flatMap(part => part.retainedChanges).map(change => [JSON.stringify(change), change])).values()],
    }];
  });
}

export function summarizeUsageWorkSession(
  graph: UsageWorkAllocationGraph,
  contributions: readonly UsageWorkContribution[],
  basis: UsageWorkAmount,
  sessionId: string,
): UsageWorkSessionAutopsy {
  const sessionAllocations: UsageWorkAllocation[] = [];
  const allocations = new Map<string, UsageWorkAllocation>();
  const branchByContribution = new Map<string, UsageWorkBranchAllocation>();
  for (let index = 0; index < graph.allocations.length; index++) {
    const contribution = contributions[index]!;
    if (contribution.sessionId !== sessionId) continue;
    const row: UsageWorkAllocation = { ...graph.allocations[index]!, contribution };
    sessionAllocations.push(row);
    allocations.set(contribution.id, row);
    const branchRow = graph.branchAllocations[index];
    if (branchRow) branchByContribution.set(contribution.id, branchRow);
  }
  const marks = newMarks();
  const outcomes = new Map<string, UsageWorkOutcome>();
  const contributionRows = sessionAllocations
    .map((row): UsageWorkTurnRow => {
      const branch = branchByContribution.get(row.contribution.id);
      const evidence = [...row.evidence, ...(branch?.evidence ?? [])];
      const turnAmount = usageWorkContributionAmount(row, basis);
      const turnBasis = basis.metric === 'cost' ? resolveUsageCostBasis(row.contribution.cost, basis.costBasis) : null;
      witness(marks, row.contribution);
      if (row.outcome) outcomes.set(row.outcome.key, row.outcome);
      return {
        contributionId: row.contribution.id,
        contributionIds: [row.contribution.id],
        turnId: row.contribution.turnId,
        observedAtMs: row.contribution.observedAtMs,
        modelId: row.contribution.modelId,
        machineId: row.contribution.machineId,
        amount: turnAmount,
        moneyBasis: turnBasis ? { kind: turnBasis.kind, currency: turnBasis.currency } : null,
        tokensFromParts: basis.metric !== 'cost' && resolveUsageMeasuredTokens(row.contribution.tokens).fromParts,
        outcome: row.outcome,
        reason: row.reason,
        checkpoints: [...new Set(evidence.map((item) => item.checkpointRef))],
        commits: [...new Set(evidence.map((item) => item.commitSha))],
        branches: [...new Set((branch?.evidence ?? []).map((item) => item.branch.ref))],
        moments: [...new Map(evidence.flatMap(item => [
          ...(item.checkpointCommittedAtMs === undefined ? [] : [{ kind: 'checkpoint' as const,
            sha: item.checkpointCommitSha, atMs: item.checkpointCommittedAtMs }]),
          ...(item.committedAtMs === undefined ? [] : [{ kind: 'commit' as const, sha: item.commitSha, atMs: item.committedAtMs }]),
        ]).map(moment => [usageWorkMomentKey(moment), moment])).values()],
        retainedChanges: retainedChanges(evidence),
      };
    })
    .sort((left, right) => left.observedAtMs - right.observedAtMs || left.contributionId.localeCompare(right.contributionId));
  let hasReportedTotalScope = false;
  let costAccumulator = createUsageCostPartitionAccumulator(createEmptyUsageCost(), basis.costBasis, createEmptyUsageCost);
  const cumulativeRows: UsageWorkAllocation['contribution'][] = [];
  let costTimelineBasis: UsageWorkSessionAutopsy['costTimelineBasis'] = null;
  const costTimeline = contributionRows.map(turn => {
    const contribution = allocations.get(turn.contributionId)!.contribution;
    cumulativeRows.push(contribution);
    let selected: ReturnType<typeof resolveUsageCostBasis>;
    if (contribution.cost.reportedTotalContributionIds) {
      hasReportedTotalScope = true;
      const cumulativeCost = aggregateUsageContributionCosts(cumulativeRows, basis.costBasis);
      costAccumulator = createUsageCostPartitionAccumulator(cumulativeCost, basis.costBasis, createEmptyUsageCost);
      selected = resolveUsageCostBasis(cumulativeCost, basis.costBasis);
    } else {
      costAccumulator.add(contribution.cost);
      selected = resolveUsageCostBasis(costAccumulator.value(), basis.costBasis);
    }
    if (selected) costTimelineBasis = { kind: selected.kind, currency: selected.currency };
    return { id: turn.contributionId, observedAtMs: turn.observedAtMs,
      amount: selected?.amountUsd ?? null };
  });
  const turns = groupUsageWorkTurns(contributionRows, id => allocations.get(id)!.contribution, basis, hasReportedTotalScope);
  return { turns, costTimeline, costTimelineBasis, outcomes: [...outcomes.values()], ...identities(marks) };
}
