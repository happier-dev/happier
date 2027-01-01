import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { ScmPullRequestWorkEvidenceSchema, ScmPullRequestSummarySchema, type ScmPullRequestSummary, type ScmPullRequestWorkEvidence } from '../scm/pullRequests.js';
import type { UsageAnalyticsContribution } from './usageAnalyticsContracts.js';
import { createCanonicalJsonSigningInput } from '../crypto/canonicalJson.js';
import { projectNativeJsonValueForTransport } from '../json/strictJsonValue.js';
import { ScmBranchWorkEvidenceSchema, ScmBranchWorkIdentitySchema, type ScmBranchWorkEvidence } from '../scm/branches.js';
import { resolveUsageBucketBounds } from './usageCalendar.js';
import { readUsageContributionCount } from './usageJoinedContributions.js';

/** Resolved A inputs; this projection never ingests or reconciles accounting. */
export type UsageWorkContribution = UsageAnalyticsContribution;
/** Only the authorized SCM/hosting reader may supply these witnessed relationships. */
export type UsageWorkEvidence = ScmPullRequestWorkEvidence;
export type UsageWorkOutcome = Readonly<{
  key: string; repositoryKey: string; pullRequest: ScmPullRequestSummary; contributionIds: string[];
}>;
export type UsageWorkAllocation = Readonly<{
  contributionId: string; outcome: Omit<UsageWorkOutcome, 'contributionIds'> | null;
  reason: 'allocated' | 'missing_turn' | 'missing_evidence' | 'ambiguous_outcome' | 'uncertain_writers';
  evidence: UsageWorkEvidence[];
}>;
export type UsageWorkProjection = Readonly<{
  /** One allocation of each kind per delivered accounting row, in accounting order. */
  allocations: UsageWorkAllocation[]; outcomes: UsageWorkOutcome[];
  branchAllocations: UsageWorkBranchAllocation[]; branches: UsageWorkBranch[];
}>;
export type UsageWorkBranch = Readonly<{
  key: string; repositoryKey: string; branch: ScmBranchWorkEvidence['branch']; contributionIds: string[];
}>;
export type UsageWorkBranchAllocation = Readonly<{
  contributionId: string; branch: Omit<UsageWorkBranch, 'contributionIds'> | null; reason: UsageWorkAllocation['reason'];
  evidence: ScmBranchWorkEvidence[];
}>;

const UsageWorkOutcomeSchema = lazyZodSchema(() => z.strictObject({
  key: z.string().check(z.minLength(1)), repositoryKey: z.string().check(z.minLength(1)), pullRequest: ScmPullRequestSummarySchema,
  contributionIds: z.array(z.string().check(z.minLength(1))),
}));
const UsageWorkBranchSchema = lazyZodSchema(() => z.strictObject({
  key: z.string().check(z.minLength(1)), repositoryKey: z.string().check(z.minLength(1)), branch: ScmBranchWorkIdentitySchema,
  contributionIds: z.array(z.string().check(z.minLength(1))),
}));
export const UsageWorkProjectionSchema = lazyZodSchema(() => z.strictObject({
  allocations: z.array(z.strictObject({
    contributionId: z.string().check(z.minLength(1)), outcome: z.nullable(z.omit(UsageWorkOutcomeSchema, { contributionIds: true })),
    reason: z.enum(['allocated', 'missing_turn', 'missing_evidence', 'ambiguous_outcome', 'uncertain_writers']),
    evidence: z.array(ScmPullRequestWorkEvidenceSchema),
  })),
  outcomes: z.array(UsageWorkOutcomeSchema),
  branchAllocations: z.array(z.strictObject({
    contributionId: z.string().check(z.minLength(1)), branch: z.nullable(z.omit(UsageWorkBranchSchema, { contributionIds: true })),
    reason: z.enum(['allocated', 'missing_turn', 'missing_evidence', 'ambiguous_outcome', 'uncertain_writers']),
    evidence: z.array(ScmBranchWorkEvidenceSchema),
  })),
  branches: z.array(UsageWorkBranchSchema),
}));

/** Private witnessed attribution; contribution count is not authorship or elapsed work. */
export const UsageMergedOutcomeSummarySchema = lazyZodSchema(() => z.strictObject({
  period: z.strictObject({
    startMs: z.number().check(z.int(), z.nonnegative()), endMs: z.number().check(z.int(), z.nonnegative()),
  }),
  timeZoneOffsetMinutes: z.number().check(z.int()),
  attributionBasis: z.literal('contribution_count'),
  /** Merged outcomes linked to admitted work, regardless of when the merge occurred. */
  linkedMergedCount: z.number().check(z.int(), z.nonnegative()),
  /** Exact in-period count when the admitted Work population has PR coverage. */
  mergedInPeriodCount: z.optional(z.number().check(z.int(), z.nonnegative())),
  outsidePeriodMergedCount: z.number().check(z.int(), z.nonnegative()),
  undatedMergedCount: z.number().check(z.int(), z.nonnegative()),
  mergeWeeks: z.array(z.strictObject({
    bucketStartMs: z.number().check(z.int(), z.nonnegative()),
    bucketEndMs: z.number().check(z.int(), z.nonnegative()), count: z.number().check(z.int(), z.positive()),
  })),
  outcomes: z.array(z.strictObject({
    key: z.string().check(z.minLength(1)), mergedAtMs: z.nullable(z.number().check(z.int(), z.nonnegative())),
    attribution: z.enum(['single', 'mixed', 'unknown']),
    agentContributions: z.array(z.strictObject({
      agentId: z.nullable(z.string().check(z.minLength(1))), contributionCount: z.number().check(z.int(), z.positive()),
    })),
    leadingAgentIds: z.array(z.nullable(z.string().check(z.minLength(1)))),
  })),
}));
export type UsageMergedOutcomeSummary = z.infer<typeof UsageMergedOutcomeSummarySchema>;
export const UsageWorkSummarySchema = lazyZodSchema(() => z.strictObject({
  mergedPrCount: z.optional(z.number().check(z.int(), z.nonnegative())),
  /** All Sessions admitted for this Work population answered the PR read. */
  pullRequestsRead: z.optional(z.literal(true)),
  /** Exact count using witnessed merge dates within the admitted period. */
  mergedInPeriodCount: z.optional(z.number().check(z.int(), z.nonnegative())),
  /** The funnel counts Sessions with a merged outcome, not distinct pull requests. */
  mergedSessionCount: z.optional(z.number().check(z.int(), z.nonnegative())),
  /** Distinct non-null Session identities in the admitted Work contributions. */
  sessionCount: z.optional(z.number().check(z.int(), z.nonnegative())),
  contributionCount: z.optional(z.number().check(z.int(), z.nonnegative())),
  allocatedContributionCount: z.optional(z.number().check(z.int(), z.nonnegative())),
}));
export type UsageWorkSummary = z.infer<typeof UsageWorkSummarySchema>;

function isUsageMergeInPeriod(mergedAtMs: number, period: Readonly<{ startMs: number; endMs: number }>): boolean {
  return mergedAtMs >= period.startMs && mergedAtMs < period.endMs;
}

/** An unbounded end in the request can only be drawn through the admitted Work observation. */
export function resolveUsageMergedOutcomePeriod(period: Readonly<{ startMs?: number; endMs?: number }> | undefined,
  workAsOfMs: number | undefined): Readonly<{ startMs: number; endMs: number }> | undefined {
  if (!period) return undefined;
  const startMs = period.startMs ?? 0;
  const endMs = period.endMs ?? workAsOfMs;
  return endMs !== undefined && endMs >= startMs ? { startMs, endMs } : undefined;
}

/** Project exact merged counts only when the admitted PR reads answered. */
export function projectUsageWorkSummary(outcomes: readonly Pick<UsageWorkOutcome, 'pullRequest'>[],
  pullRequestsRead: boolean, detail?: Readonly<{ work: Pick<UsageWorkProjection, 'allocations'>; contributions: readonly UsageWorkContribution[] }>,
  period?: Readonly<{ startMs: number; endMs: number }>): UsageWorkSummary | undefined {
  const summary: UsageWorkSummary = {};
  if (pullRequestsRead) {
    let mergedPrCount = 0;
    let mergedInPeriodCount = 0;
    for (const { pullRequest } of outcomes) {
      if (pullRequest.state !== 'merged') continue;
      mergedPrCount++;
      if (period && pullRequest.mergedAtMs != null && isUsageMergeInPeriod(pullRequest.mergedAtMs, period)) mergedInPeriodCount++;
    }
    summary.pullRequestsRead = true;
    summary.mergedPrCount = mergedPrCount;
    if (period) summary.mergedInPeriodCount = mergedInPeriodCount;
  }
  if (!detail) return pullRequestsRead ? summary : undefined;
  const { work, contributions } = detail;
  const sessions = new Set<string>();
  const mergedSessions = new Set<string>();
  let contributionCount = 0;
  let allocatedContributionCount = 0;
  for (const [index, row] of work.allocations.entries()) {
    const contribution = contributions[index]!;
    const { sessionId } = contribution;
    const count = readUsageContributionCount(contribution);
    contributionCount += count;
    if (sessionId !== null) sessions.add(sessionId);
    if (row.outcome === null) continue;
    allocatedContributionCount += count;
    if (pullRequestsRead && sessionId !== null && row.outcome.pullRequest.state === 'merged') mergedSessions.add(sessionId);
  }
  return { ...summary, ...(pullRequestsRead ? { mergedSessionCount: mergedSessions.size } : {}),
    sessionCount: sessions.size, contributionCount, allocatedContributionCount };
}

/** Consumes the canonical allocation; usage timestamps never stand in for merge dates. */
export function summarizeUsageMergedOutcomes(input: Readonly<{
  work: UsageWorkProjection; contributions: readonly UsageWorkContribution[]; period: Readonly<{ startMs: number; endMs: number }>; timeZoneOffsetMinutes: number;
  pullRequestsRead: boolean;
}>): UsageMergedOutcomeSummary {
  const countsByOutcome = new Map<string, Map<string | null, number>>();
  for (const [index, allocation] of input.work.allocations.entries()) {
    if (!allocation.outcome || allocation.outcome.pullRequest.state !== 'merged') continue;
    const counts = countsByOutcome.get(allocation.outcome.key) ?? new Map<string | null, number>();
    const contribution = input.contributions[index]!;
    const { agentId } = contribution;
    counts.set(agentId, (counts.get(agentId) ?? 0) + readUsageContributionCount(contribution));
    countsByOutcome.set(allocation.outcome.key, counts);
  }
  const summary: UsageMergedOutcomeSummary = {
    period: { ...input.period }, timeZoneOffsetMinutes: input.timeZoneOffsetMinutes, attributionBasis: 'contribution_count',
    linkedMergedCount: 0,
    outsidePeriodMergedCount: 0, undatedMergedCount: 0,
    mergeWeeks: [], outcomes: [],
  };
  let mergedInPeriodCount = 0;
  const weeks = new Map<number, UsageMergedOutcomeSummary['mergeWeeks'][number]>();
  for (const outcome of input.work.outcomes) {
    if (outcome.pullRequest.state !== 'merged') continue;
    summary.linkedMergedCount += 1;
    const mergedAtMs = outcome.pullRequest.mergedAtMs ?? null;
    if (mergedAtMs === null) summary.undatedMergedCount += 1;
    else if (isUsageMergeInPeriod(mergedAtMs, input.period)) {
      mergedInPeriodCount += 1;
      const bounds = resolveUsageBucketBounds('week', mergedAtMs, input.timeZoneOffsetMinutes);
      const bucketStartMs = Math.max(bounds.bucketStartMs, input.period.startMs);
      const week = weeks.get(bucketStartMs) ?? { bucketStartMs,
        bucketEndMs: Math.min(bounds.bucketEndMs, input.period.endMs), count: 0 };
      week.count += 1;
      weeks.set(bucketStartMs, week);
    } else summary.outsidePeriodMergedCount += 1;
    const agentContributions = [...(countsByOutcome.get(outcome.key) ?? [])]
      .map(([agentId, contributionCount]) => ({ agentId, contributionCount }))
      .sort((left, right) => left.agentId === right.agentId ? 0 : left.agentId === null ? 1 : right.agentId === null ? -1
        : left.agentId < right.agentId ? -1 : 1);
    const leadingCount = agentContributions.reduce((maximum, row) => Math.max(maximum, row.contributionCount), 0);
    summary.outcomes.push({ key: outcome.key, mergedAtMs,
      attribution: agentContributions.length > 1 ? 'mixed' : agentContributions[0]?.agentId == null ? 'unknown' : 'single',
      agentContributions, leadingAgentIds: agentContributions.filter(row => row.contributionCount === leadingCount).map(row => row.agentId) });
  }
  if (input.pullRequestsRead) summary.mergedInPeriodCount = mergedInPeriodCount;
  summary.mergeWeeks = [...weeks.values()].sort((left, right) => left.bucketStartMs - right.bucketStartMs);
  return summary;
}

export type UsageSessionStartFact = Readonly<{ sessionId: string; startedAtMs: number }>;
export type UsageSessionToMerge = Readonly<{
  rows: readonly Readonly<{ key: string; number: number | null; title: string; days: number }>[];
  medianDays: number;
  counted: number;
  total: number;
}>;

/** Timing uses only the allocated links shared with the Work ledger and PR costs. */
export function summarizeUsageSessionToMerge(work: UsageWorkProjection, starts: readonly UsageSessionStartFact[],
  period: Readonly<{ startMs: number; endMs: number }>): UsageSessionToMerge | undefined {
  const startsBySession = new Map(starts.map(row => [row.sessionId, row.startedAtMs]));
  const timing = new Map<string, { mergedAtMs: number; startedAtMs: number; firstOwnCommitAtMs: number }>();
  const visited = new Set<readonly UsageWorkEvidence[]>();
  for (const { outcome, evidence } of work.allocations) {
    const mergedAtMs = outcome?.pullRequest.mergedAtMs;
    if (!outcome || outcome.pullRequest.state !== 'merged' || mergedAtMs === undefined || !isUsageMergeInPeriod(mergedAtMs, period)) continue;
    // Accounting rows for the same turn share its admitted witnesses.
    if (visited.has(evidence)) continue;
    visited.add(evidence);
    const time = timing.get(outcome.key) ?? { mergedAtMs, startedAtMs: Infinity, firstOwnCommitAtMs: Infinity };
    for (const witness of evidence) {
      time.startedAtMs = Math.min(time.startedAtMs, startsBySession.get(witness.sessionId) ?? Infinity);
      time.firstOwnCommitAtMs = Math.min(time.firstOwnCommitAtMs, witness.firstOwnCommitAtMs ?? Infinity);
    }
    timing.set(outcome.key, time);
  }
  const rows = work.outcomes.flatMap(({ key, pullRequest }) => {
    const time = timing.get(key);
    if (!time || !Number.isFinite(time.startedAtMs) || !Number.isFinite(time.firstOwnCommitAtMs)
      || time.startedAtMs > time.firstOwnCommitAtMs || time.startedAtMs > time.mergedAtMs) return [];
    return [{ key, number: pullRequest.number ?? null, title: pullRequest.title, days: (time.mergedAtMs - time.startedAtMs) / 86_400_000 }];
  });
  const counted = rows.length;
  if (!counted) return undefined;
  const days = rows.map(row => row.days).sort((a, b) => a - b);
  const medianDays = (days[Math.floor((counted - 1) / 2)]! + days[Math.floor(counted / 2)]!) / 2;
  return { rows, medianDays, counted, total: timing.size };
}

export type UsageWorkTurnIdentity = Readonly<{ sessionId: string; turnId: string }>;
type QualifiedUsageWorkOutcome = Pick<UsageWorkOutcome, 'key' | 'repositoryKey' | 'pullRequest'>;
type UsageWorkTurnAdmission = Readonly<{ turn: UsageWorkTurnIdentity; outcome: QualifiedUsageWorkOutcome | null;
  reason: UsageWorkAllocation['reason']; evidence: UsageWorkEvidence[] }>;

const usageWorkTurnKey = (sessionId: string, turnId: string) => JSON.stringify([sessionId, turnId]);
const canonicalWorkJson = (value: unknown) => createCanonicalJsonSigningInput(projectNativeJsonValueForTransport(value));
const compareWorkKeys = (left: string, right: string) => left < right ? -1 : left > right ? 1 : 0;

function orderAdmittedWorkWitnesses<T extends UsageWorkTurnIdentity>(witnesses: readonly T[],
  admittedTurns: ReadonlyMap<string, UsageWorkTurnIdentity>) {
  const distinct = new Map<string, { turnKey: string; witness: T }>();
  for (const witness of witnesses) {
    const turnKey = usageWorkTurnKey(witness.sessionId, witness.turnId);
    if (admittedTurns.has(turnKey)) distinct.set(canonicalWorkJson(witness), { turnKey, witness });
  }
  return [...distinct.entries()].sort(([left], [right]) => compareWorkKeys(left, right)).map(([, row]) => row);
}

/** Rich Work and compact public facts share the exact witnessed outcome decision. */
export function resolveUsageWorkOutcomeAdmissions(input: Readonly<{
  turns: readonly UsageWorkTurnIdentity[]; evidence: readonly UsageWorkEvidence[];
}>): Readonly<{
  turns: readonly UsageWorkTurnAdmission[];
  outcomes: readonly QualifiedUsageWorkOutcome[];
}> {
  const turns = new Map(input.turns.map(turn => [usageWorkTurnKey(turn.sessionId, turn.turnId), turn]));
  const admitted = resolveKeyedWorkOutcomeAdmissions(turns, input.evidence);
  return { turns: [...turns].map(([key, turn]) => admitted.turns.get(key) ?? { turn, outcome: null, reason: 'missing_evidence', evidence: [] }),
    outcomes: [...admitted.outcomes.values()].sort((left, right) => compareWorkKeys(left.key, right.key)) };
}

function resolveKeyedWorkOutcomeAdmissions(admittedTurns: ReadonlyMap<string, UsageWorkTurnIdentity>,
  evidence: readonly UsageWorkEvidence[]) {
  const byTurn = new Map<string, UsageWorkEvidence[]>();
  const outcomeKey = (witness: UsageWorkEvidence) => JSON.stringify([witness.repositoryKey,
    witness.pullRequest.number ?? witness.pullRequest.providerNativeId ?? witness.pullRequest.url]);
  const summaries = new Map<string, string>();
  const conflictingSummaries = new Set<string>();
  for (const { turnKey, witness } of orderAdmittedWorkWitnesses(evidence, admittedTurns)) {
    const outcome = outcomeKey(witness);
    const summary = canonicalWorkJson(witness.pullRequest);
    const previous = summaries.get(outcome);
    if (previous !== undefined && previous !== summary) conflictingSummaries.add(outcome);
    summaries.set(outcome, summary);
    const witnesses = byTurn.get(turnKey) ?? [];
    witnesses.push(witness);
    byTurn.set(turnKey, witnesses);
  }
  const outcomes = new Map<string, QualifiedUsageWorkOutcome>();
  const turns = new Map<string, UsageWorkTurnAdmission>();
  for (const [turnKey, turn] of admittedTurns) {
    const evidence = byTurn.get(turnKey);
    if (!evidence) continue;
    const keys = new Set(evidence.map(outcomeKey));
    const reason: UsageWorkAllocation['reason'] = keys.size !== 1 || [...keys].some(key => conflictingSummaries.has(key)) ? 'ambiguous_outcome'
          : evidence.some(witness => witness.attributionScope !== 'no_happier_checkpoint_overlap_observed') ? 'uncertain_writers'
            : 'allocated';
    if (reason !== 'allocated') {
      turns.set(turnKey, { turn, outcome: null, reason, evidence });
      continue;
    }
    const witness = evidence[0]!;
    const key = outcomeKey(witness);
    const outcome = outcomes.get(key) ?? { key, repositoryKey: witness.repositoryKey, pullRequest: witness.pullRequest };
    outcomes.set(key, outcome);
    turns.set(turnKey, { turn, outcome, reason, evidence });
  }
  return { turns, outcomes };
}

export function allocateUsageOutcomes(input: Readonly<{
  contributions: readonly UsageWorkContribution[]; evidence: readonly UsageWorkEvidence[];
  branchEvidence?: readonly ScmBranchWorkEvidence[];
}>): UsageWorkProjection {
  const ids = new Set<string>();
  const admittedTurns = new Map<string, UsageWorkTurnIdentity>();
  const branchEvidence = input.branchEvidence ?? [];
  const contributionTurnKeys = input.evidence.length || branchEvidence.length ? input.contributions.map(({ sessionId, turnId }) => {
    if (!sessionId || !turnId) return null;
    const key = usageWorkTurnKey(sessionId, turnId);
    if (!admittedTurns.has(key)) admittedTurns.set(key, { sessionId, turnId });
    return key;
  }) : undefined;
  const admitted = resolveKeyedWorkOutcomeAdmissions(admittedTurns, input.evidence);
  const outcomes = new Map<string, UsageWorkOutcome>();
  const branchKey = (witness: ScmBranchWorkEvidence) => JSON.stringify([witness.repositoryKey, witness.branch.ref, witness.branch.headSha]);
  const branchByTurn = new Map<string, ScmBranchWorkEvidence[]>();
  for (const { turnKey, witness } of orderAdmittedWorkWitnesses(branchEvidence, admittedTurns)) {
    const rows = branchByTurn.get(turnKey) ?? [];
    rows.push(witness);
    branchByTurn.set(turnKey, rows);
  }
  const admittedBranches = new Map<string, Omit<UsageWorkBranchAllocation, 'contributionId'>>();
  for (const [turnKey, evidence] of branchByTurn) {
    const keys = new Set(evidence.map(branchKey));
    const reason: UsageWorkAllocation['reason'] = keys.size !== 1 ? 'ambiguous_outcome'
        : evidence.some(row => row.attributionScope !== 'no_happier_checkpoint_overlap_observed') ? 'uncertain_writers' : 'allocated';
    const witness = evidence[0]!;
    const branch = reason === 'allocated' ? { key: branchKey(witness), repositoryKey: witness.repositoryKey, branch: witness.branch } : null;
    admittedBranches.set(turnKey, { branch, reason, evidence });
  }
  const branches = new Map<string, UsageWorkBranch & { contributionIds: string[] }>();
  const allocations: UsageWorkAllocation[] = [];
  const branchAllocations: UsageWorkBranchAllocation[] = [];
  for (let index = 0; index < input.contributions.length; index++) {
    const { id, sessionId, turnId } = input.contributions[index]!;
    if (ids.has(id)) throw new Error('Resolved contribution identities must be unique');
    ids.add(id);
    const key = contributionTurnKeys?.[index];
    const unwitnessedReason = sessionId && turnId ? 'missing_evidence' : 'missing_turn';
    const admission = key == null ? undefined : admitted.turns.get(key);
    if (admission?.outcome) {
      const outcome = outcomes.get(admission.outcome.key) ?? { ...admission.outcome, contributionIds: [] };
      outcome.contributionIds.push(id);
      outcomes.set(outcome.key, outcome);
    }
    // Both graphs link each delivered row once, in accounting order.
    allocations.push({ contributionId: id, outcome: admission?.outcome ?? null,
      reason: admission?.reason ?? unwitnessedReason, evidence: admission?.evidence ?? [] });
    const branchAdmission = key == null ? undefined : admittedBranches.get(key);
    let branch = branchAdmission?.branch ?? null;
    if (branch) {
      const grouped = branches.get(branch.key) ?? { ...branch, contributionIds: [] };
      grouped.contributionIds.push(id);
      branches.set(grouped.key, grouped);
      branch = { key: grouped.key, repositoryKey: grouped.repositoryKey, branch: grouped.branch };
    }
    branchAllocations.push({ contributionId: id, branch,
      reason: branchAdmission?.reason ?? unwitnessedReason, evidence: branchAdmission?.evidence ?? [] });
  }
  return { allocations, outcomes: [...outcomes.values()].sort((a, b) => compareWorkKeys(a.key, b.key)),
    branchAllocations, branches: [...branches.values()].sort((a, b) => compareWorkKeys(a.key, b.key)) };
}
