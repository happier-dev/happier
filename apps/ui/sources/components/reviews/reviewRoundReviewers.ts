import { readReviewTryItStepPlacementV1, reviewTryItSizesBlockIdV1 } from '@happier-dev/protocol/reviews/reviewStart';
import { areSameAgentRoutingIdentity } from '@happier-dev/agents/runtime/identity/routing';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { projectExecutionRunAttentionKinds, type ExecutionRunPublicState } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { collectReviewRoundOutcomes } from '@happier-dev/protocol/actions/executor/review/settlement';
import { projectReviewRoundReviewerOutcomeV1, type ReviewArtifactV1, type ReviewRoundReviewerOutcomeV1, type ReviewSubjectKindV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { isTerminalWorkflowInvocationLifecycleV1, type WorkflowInvocationDetailV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { readReviewReviewerSlotV1 } from '@happier-dev/protocol/reviews/reviewStart';
import { PAIRING_CONTENT_RELINK_REQUIRED } from '@happier-dev/protocol/crypto/pairingProvisioning';
import { SessionRuntimeIssueV1Schema, type SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { isJsonObject } from '@happier-dev/protocol/json/strictJsonValue';
import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { ProviderErrorCodeV1Schema, type ProviderErrorCodeV1 } from '@happier-dev/protocol/providers/errors';

import { normalizeAgentCatalogId, resolveAgentCatalogTitle } from '@/agents/backendCatalog/agentCatalogProjection';
import { resolveAgentIdFromFlavor, type AgentId } from '@/agents/catalog/catalog';
import { isWorkflowQuestionHold } from '@/components/workflows/presentation/workflowLifecyclePresentation';
import { openRequestWaitingLabel } from '@/components/approvals/openRequestWaitingLabel';
import type { SessionOpenRequest } from '@/sync/domains/session/listing/sessionOpenApprovalRows';
import { resolveSessionAgentActivityAttention } from '@/components/sessions/agents/presentation/sessionAgentActivityPresentation';
import { createSessionAgentSignInRoute, presentSessionAgentAuthRequired } from '@/components/sessions/presentation/sessionAgentAuthRequiredPresentation';
import { isUnexplainedProgramStartFailure, isUsageLimitedRuntimeIssue, presentExecutionRunFailureSummary, presentProjectLaunchWorkspaceRefusal, presentProviderRuntimeRefusal, presentSessionStartupFailureCause } from '@/components/sessions/presentation/sessionRuntimeIssuePresentation';
import { isUncausedFailureCode, resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { presentProviderError } from '@/providers/connection/errorPresentation';
import { t } from '@/text';
import { reviewStateLabel } from './list/reviewStateLabel';
import { projectTryItExpectations, testersOf } from './tryIt/tryItReport';
import { tryItFact } from './tryIt/tryItWords';

type ReviewRound = ReviewArtifactV1['rounds'][number];

/** Who works on a round, or on one of its steps: reviewers read the changes, testers try the running app. */
export type ReviewRoundCrew = 'reviewers' | 'testers' | 'everyone';
type CrewRound = Pick<ReviewRound, 'reviewerIds' | 'tryItReviewerIds' | 'reviewerOutcomes'>;

/** The round names its testers when it starts; an older round knows a tester only once it reported what it tried. */
function roundTesterIds(round: CrewRound): string[] {
  return round.tryItReviewerIds ?? (round.reviewerOutcomes ?? []).flatMap(outcome => outcome.tryIt ? [outcome.reviewerId] : []);
}

export function reviewRoundCrew(round: CrewRound, reviewerIds: readonly string[] = round.reviewerIds): ReviewRoundCrew {
  const testerIds = roundTesterIds(round);
  const testers = reviewerIds.filter(id => testerIds.includes(id)).length;
  return testers === 0 ? 'reviewers' : testers === reviewerIds.length ? 'testers' : 'everyone';
}

/** How many of the round's reviewers can score the changes: a tester only counts once it gave a score. */
export function reviewRoundScorerCount(round: CrewRound & Pick<ReviewRound, 'reviewerQuality'>): number {
  const testerIds = roundTesterIds(round);
  return round.reviewerIds.filter(id => !testerIds.includes(id) || round.reviewerQuality?.some(quality => quality.reviewerId === id)).length;
}

/** Every phrase that says who works on a round. A step holds one kind, so only a whole round reads "everyone". */
export const REVIEW_CREW_WORDS = {
  count: { reviewers: 'reviewWalkthrough.detail.reviewersCount', testers: 'reviewWalkthrough.detail.testers.count',
    everyone: 'reviewWalkthrough.detail.everyone.count' },
  step: { reviewers: 'reviewWalkthrough.detail.stepReviewers', testers: 'reviewWalkthrough.detail.testers.step',
    everyone: 'reviewWalkthrough.detail.stepReviewers' },
  running: { reviewers: 'reviewWalkthrough.detail.glanceRunning', testers: 'reviewWalkthrough.detail.testers.running',
    everyone: 'reviewWalkthrough.detail.glanceRunning' },
  runningProgress: { reviewers: 'reviewWalkthrough.detail.glanceRunningProgress', testers: 'reviewWalkthrough.detail.testers.runningProgress',
    everyone: 'reviewWalkthrough.detail.everyone.runningProgress' },
  stop: { reviewers: 'workflows.transcriptCard.stopReviewing', testers: 'reviewWalkthrough.detail.testers.stop',
    everyone: 'workflows.transcriptCard.stopReviewing' },
  title: { reviewers: 'reviewWalkthrough.detail.reviewers', testers: 'reviewWalkthrough.detail.testers.title',
    everyone: 'reviewWalkthrough.detail.everyone.title' },
  retry: { reviewers: 'reviewWalkthrough.detail.retryUnfinished', testers: 'reviewWalkthrough.detail.testers.retry',
    everyone: 'reviewWalkthrough.detail.everyone.retry' },
  retryOneDescription: { reviewers: 'reviewWalkthrough.detail.retryRoundDescription', testers: 'reviewWalkthrough.detail.testers.retryOneDescription',
    everyone: 'reviewWalkthrough.detail.retryRoundDescription' },
  retryManyDescription: { reviewers: 'reviewWalkthrough.detail.retryRoundDescriptionMany', testers: 'reviewWalkthrough.detail.testers.retryManyDescription',
    everyone: 'reviewWalkthrough.detail.everyone.retryManyDescription' },
  retryAllDescription: { reviewers: 'reviewWalkthrough.detail.retryRoundDescriptionAll', testers: 'reviewWalkthrough.detail.testers.retryAllDescription',
    everyone: 'reviewWalkthrough.detail.everyone.retryAllDescription' },
  newRoundDescription: { reviewers: 'reviewWalkthrough.detail.newRoundDescription', testers: 'reviewWalkthrough.detail.testers.newRoundDescription',
    everyone: 'reviewWalkthrough.detail.everyone.newRoundDescription' },
  roundPartial: { reviewers: 'reviewWalkthrough.detail.eventRoundPartial', testers: 'reviewWalkthrough.detail.testers.roundPartial',
    everyone: 'reviewWalkthrough.detail.everyone.roundPartial' },
  finishedOf: { reviewers: 'reviewWalkthrough.detail.reviewersFinishedOf', testers: 'reviewWalkthrough.detail.testers.finishedOf',
    everyone: 'reviewWalkthrough.detail.everyone.finishedOf' },
} as const satisfies Record<string, Record<ReviewRoundCrew, string>>;

const REVIEWERS_READ_KEYS = {
  repository: 'reviewWalkthrough.detail.reviewersReadRepository',
  comparison: 'reviewWalkthrough.detail.reviewersReadComparison',
  pull_request: 'reviewWalkthrough.detail.reviewersReadPullRequest',
  document: 'reviewWalkthrough.detail.reviewersReadDocument',
} as const satisfies Record<ReviewSubjectKindV1, string>;

/** What the round's agents did, in one line ("Each read the same changes."). */
export function reviewCrewWorkLabel(crew: ReviewRoundCrew, subjectKind: ReviewSubjectKindV1 | null | undefined): string | undefined {
  if (crew === 'testers') return t('reviewWalkthrough.detail.testers.tried');
  if (crew === 'everyone') return t('reviewWalkthrough.detail.everyone.did');
  return subjectKind ? t(REVIEWERS_READ_KEYS[subjectKind]) : undefined;
}

/** How one reviewer of a round ended, as the page says it beside its name. */
export type ReviewRoundReviewerOutcome =
  | 'running'
  | 'completed'
  | 'partial'
  | 'failed'
  | 'cancelled';

export type ReviewRoundReviewer = Readonly<{
  reviewerId: string;
  name: string;
  /**
   * Its name inside its own step's group, when `name` names the step ("Claude · step 2" reads "Claude" under
   * "Step 2"); omitted when `name` already reads the same there.
   */
  nameInStep?: string;
  /** The round recorded a name for it; false when `name` is only its place ("Reviewer 2"). */
  named: boolean;
  /** The recorded Agent resolved through its catalog for the mark; null when the Agent is unknown. */
  agentId: AgentId | null;
  /** Settled result, open-round execution progress, or unknown for older rounds without individual results. */
  outcome: ReviewRoundReviewerOutcome | null;
  /** Why it didn't finish, in words ("Usage limit reached"), from its settled reason; null when none was recorded. */
  reason: string | null;
  /** Its Agent or model is what stopped it (a usage limit, a sign-in, a model it can't run): the same one would stop again. */
  engineStopped?: true;
  /** Its Agent isn't signed in on its Machine: the issue the shared sign-in route opens from. */
  signInIssue?: SessionRuntimeIssueV1;
  /** The settled Action refusal, retained for the existing diagnostic disclosure. */
  failure?: ActionExecuteFailure;
  runId?: string;
  startedAt?: number;
  finishedAt?: number;
  /** Findings its run reported, when its Machine answered for it. */
  findingsCount: number | null;
  /** Its run as its Machine last answered (Agent and model), when read. */
  run: ExecutionRunPublicState | null;
  /** What it waits for from a person while it runs, as its own Run says, else its step in the round's Workflow run. */
  waitsFor?: NonNullable<ReturnType<typeof projectExecutionRunAttentionKinds>>;
  /** The request its own Session asks this person to open, while it waits for that. */
  openRequest?: SessionOpenRequest;
  /** How far its own tool says it is, while it runs. */
  progress?: ReviewerProgress;
}>;

export type ReviewerProgress = NonNullable<ExecutionRunPublicState['reviewProgress']>;

/** One reviewer run's last read, keyed by run id (`useReviewQuestionRuns`). */
export type ReviewRoundReviewerRead = Readonly<{
  run: ExecutionRunPublicState | null;
  findingsCount: number | null;
}>;

export function reviewRoundReviewerOutcomeLabel(outcome: ReviewRoundReviewerOutcome): string {
  return reviewStateLabel(outcome);
}

/** What a running reviewer waits for a person to do ("Needs approval"); null while it works. */
export function reviewRoundReviewerWaitingLabel(reviewer: Partial<Pick<ReviewRoundReviewer, 'waitsFor' | 'openRequest'>>): string | null {
  return openRequestWaitingLabel(reviewer.openRequest?.actionId) ?? resolveSessionAgentActivityAttention(reviewer.waitsFor ?? [])?.label ?? null;
}

/** The button that leads to where a waiting reviewer is answered, in the words of the same fact. */
export function reviewRoundReviewerAnswerLabel(reviewer: Pick<ReviewRoundReviewer, 'waitsFor'>): string {
  return t(reviewer.waitsFor?.includes('permission') ? 'inbox.work.detail.openApproval' : 'session.reviewFindings.actions.answerQuestion');
}

/** Where the running reviewers' own tools are ("Part 3 of 12"), each by name once more than one reviews. */
export function reviewerProgressFacts(reviewers: readonly Readonly<{ name: string | null; progress?: ReviewerProgress }>[]): readonly string[] {
  return reviewers.flatMap(({ name, progress }) => progress ? [t('reviewWalkthrough.detail.reviewerProgress',
    { index: progress.index, total: progress.total, ...(reviewers.length > 1 && name ? { name } : {}) })] : []);
}

/** A failed reviewer's typed cause is its status; a waiting one says what it needs; a partial result keeps its coverage label. */
export function reviewRoundReviewerStateLabel(reviewer: Pick<ReviewRoundReviewer, 'outcome' | 'reason'> & Partial<Pick<ReviewRoundReviewer, 'waitsFor' | 'openRequest' | 'progress'>>): string | null {
  return reviewRoundReviewerWaitingLabel(reviewer) ?? (reviewer.outcome === 'failed' && reviewer.reason ? reviewer.reason
    : reviewer.outcome ? joinHappierFacts(reviewRoundReviewerOutcomeLabel(reviewer.outcome), ...reviewerProgressFacts([{ name: null, progress: reviewer.progress }])) : null);
}

/** The same state where only a few words fit: a provider refusal's own title instead of its advice. */
export function reviewRoundReviewerShortStateLabel(reviewer: Pick<ReviewRoundReviewer, 'outcome' | 'reason' | 'failure'>): string | null {
  const code = ProviderErrorCodeV1Schema.safeParse(reviewer.outcome === 'failed' ? reviewer.failure?.errorCode : undefined);
  const refusal = code.success ? presentProviderError(code.data) : null;
  // A cause the Agent named itself ("This model isn't available.") is already short and stays.
  return refusal && reviewer.reason === t(refusal.descriptionKey) ? t(refusal.titleKey) : reviewRoundReviewerStateLabel(reviewer);
}

type NamedRound = Pick<ReviewRound, 'reviewerIds' | 'reviewerDisplayNames' | 'reviewerAgentIds' | 'reviewerEngineIds' | 'tryItReviewerIds'>;
type ReviewerReason = ReviewRoundReviewerOutcomeV1['reason'];

function readReviewerRuntimeIssue(reason: ReviewerReason | undefined, agentId?: AgentId | null): SessionRuntimeIssueV1 | undefined {
  return reason?.runtimeIssue ? SessionRuntimeIssueV1Schema.safeParse({ v: 1, scope: 'primary_session', status: 'failed',
    occurredAt: 0, source: reason.runtimeIssue.source, code: reason.runtimeIssue.code, ...(agentId ? { agentId } : {}),
    ...(reason.runtimeIssue.failureCause ? { failureCause: reason.runtimeIssue.failureCause } : {}) }).data : undefined;
}

/**
 * Why a reviewer didn't finish, in words, from its settled reason (P02 887367bc64d): the runtime issue or run error
 * through the run-failure owner's words ("Usage limit reached"), else how its run or its publishing ended. One map for
 * the notice and the Runs row, so a person can tell whether Retry will help. A tester whose report was read and that
 * could check nothing says how its checks ended (`tried`), never that its result couldn't be read.
 */
export function reviewRoundReviewerReasonWords(reason: ReviewerReason | undefined, agentId?: AgentId | null, tried?: string | null): string | null {
  if (!reason) return null;
  // Stopping a round withdraws its reviewers' own work, so the code saved beside it is how, not a cause.
  if (reason.run === 'cancelled') return t('reviewWalkthrough.detail.reasonStopped');
  const workspaceRefusal = presentProjectLaunchWorkspaceRefusal(reason.errorCode, reason.failureCause);
  if (workspaceRefusal) return workspaceRefusal;
  const issue = readReviewerRuntimeIssue(reason, agentId);
  const signedOut = presentSessionAgentAuthRequired(issue);
  if (signedOut) return signedOut.title;
  if (issue?.code === PAIRING_CONTENT_RELINK_REQUIRED) {
    return presentExecutionRunFailureSummary({ code: issue.code, runtimeIssueV1: issue }).summary;
  }
  if (reason.errorCode === 'provider_endpoint_unauthorized') {
    return t(presentProviderError(reason.errorCode).descriptionKey);
  }
  // A runtime issue the run-failure owner names is the reviewer's own cause ("This model isn't available."). Without
  // one, the action owner's words for the code lead ("Choose another model…"), unless they are only the producer's
  // composed text, which carries the code inline and its CLI recovery (J5 N2): then a code the run-failure owner names
  // takes its words ("Provider is rate limited"). A code nobody has words for keeps the sentence it came with, unless it
  // names no cause: then that text is an exception's, and the general sentence speaks. Code and text stay in Details.
  const named = (code: string | undefined) => code
    && (isUsageLimitedRuntimeIssue(issue) || presentSessionStartupFailureCause(code, issue) !== null)
    ? presentExecutionRunFailureSummary({ code, ...(issue ? { runtimeIssueV1: issue } : {}) }).summary : null;
  const issueWords = named(issue?.code);
  if (issueWords) return issueWords;
  const message = reason.errorCode ? resolveActionExecutionFailureMessage({ ...reason, ok: false,
    errorCode: reason.errorCode, error: reason.error ?? reason.errorCode }, '') : null;
  if (message && message !== reason.error?.trim()) return message;
  const codeWords = named(reason.errorCode) ?? presentProviderRuntimeRefusal(issue);
  if (codeWords) return codeWords;
  const uncaused = isUnexplainedProgramStartFailure(issue) || (reason.errorCode ? isUncausedFailureCode(reason.errorCode) : false);
  if (message && !uncaused) return message;
  if (uncaused && !issue && reason.run === 'launch_failed') return t('reviewWalkthrough.detail.reasonLaunchFailed');
  const failure = issue || reason.errorCode ? presentExecutionRunFailureSummary({ code: uncaused ? 'execution_run_failed' : reason.errorCode ?? issue!.code,
    ...(issue ? { runtimeIssueV1: issue } : {}) }) : null;
  if (failure?.summary) return failure.summary;
  if (reason.run === 'launch_failed') return t('reviewWalkthrough.detail.reasonLaunchFailed');
  if (reason.materialization) return t('reviewWalkthrough.detail.reasonFindingsNotSaved');
  if (reason.reviewOutcome === 'partial') return t('reviewWalkthrough.detail.reasonStoppedEarly');
  if (reason.reviewOutcome === 'failed' || reason.reviewOutcome === 'unavailable') return tried ?? t('reviewWalkthrough.detail.reasonNoResult');
  return null;
}

/**
 * Every reviewer the Review named across its rounds, with the names they recorded: a reviewer keeps one name in every
 * round ("Claude · step 2" in round 1 and in its retry round), so disambiguation reads the whole roster.
 */
export function reviewRosterOf(rounds: readonly (NamedRound & Pick<ReviewRound, 'reviewerOutcomes'>)[]): NamedRound {
  const reviewerIds: string[] = [];
  const seenIds = new Set<string>();
  const reviewerDisplayNames: Record<string, string> = {};
  const reviewerAgentIds: Record<string, string> = {};
  const reviewerEngineIds: Record<string, string> = {};
  for (const round of rounds) {
    for (const id of round.reviewerIds) {
      if (!seenIds.has(id)) {
        seenIds.add(id);
        reviewerIds.push(id);
      }
    }
    const outcomes = round.reviewerOutcomes;
    if (outcomes) {
      for (const outcome of outcomes) {
        if (!seenIds.has(outcome.reviewerId)) {
          seenIds.add(outcome.reviewerId);
          reviewerIds.push(outcome.reviewerId);
        }
      }
    }
    if (round.reviewerDisplayNames) Object.assign(reviewerDisplayNames, round.reviewerDisplayNames);
    if (round.reviewerAgentIds) Object.assign(reviewerAgentIds, round.reviewerAgentIds);
    if (round.reviewerEngineIds) Object.assign(reviewerEngineIds, round.reviewerEngineIds);
    if (outcomes) {
      for (const outcome of outcomes) {
        if (outcome.displayName) reviewerDisplayNames[outcome.reviewerId] = outcome.displayName;
        if (outcome.agentId) reviewerAgentIds[outcome.reviewerId] = outcome.agentId;
        if (outcome.engineId) reviewerEngineIds[outcome.reviewerId] = outcome.engineId;
      }
    }
  }
  return { reviewerIds, reviewerDisplayNames, reviewerAgentIds, reviewerEngineIds };
}

type RecordedReviewer = Readonly<{
  base: string | null;
  /** The recorded name of a reviewer its Agent names (a Session's title), for telling two such reviewers apart. */
  title: string | null;
  agentId: AgentId | null;
}>;

/** A reviewer with a recorded Agent is named by it, also when it is a Session with a title of its own. */
function recordedReviewer(round: NamedRound, reviewerId: string): RecordedReviewer {
  const recorded = round.reviewerDisplayNames?.[reviewerId] ?? null;
  const recordedAgentId = round.reviewerAgentIds?.[reviewerId];
  const identity = recordedAgentId ?? recorded;
  const agentId = identity ? resolveAgentIdFromFlavor(normalizeAgentCatalogId(identity)) : null;
  const engineId = round.reviewerEngineIds?.[reviewerId];
  if (engineId) {
    const engine = recorded ?? resolveAgentCatalogTitle(engineId);
    const runner = recordedAgentId && normalizeAgentCatalogId(recordedAgentId);
    const base = runner && !areSameAgentRoutingIdentity(normalizeAgentCatalogId(engineId), runner)
      ? t('reviewWalkthrough.detail.reviewerEngineOnRunner', { engine, runner: resolveAgentCatalogTitle(runner) })
      : engine;
    return { base, title: null, agentId };
  }
  const base = agentId ? resolveAgentCatalogTitle(agentId) : recorded;
  const titled = recordedAgentId && recorded !== recordedAgentId && recorded !== base;
  return { base, title: titled ? recorded : null, agentId };
}

type RosterNamesakeGroup = Readonly<{
  positions: ReadonlyMap<string, number>;
  steps: readonly (number | undefined)[];
  byStep: boolean;
  byTitle: boolean;
}>;
type RosterIndex = Readonly<{
  reviewerIds: NamedRound['reviewerIds'];
  reviewerIdsLength: number;
  reviewerDisplayNames: NamedRound['reviewerDisplayNames'];
  reviewerAgentIds: NamedRound['reviewerAgentIds'];
  reviewerEngineIds: NamedRound['reviewerEngineIds'];
  recordedById: ReadonlyMap<string, RecordedReviewer>;
  namesakeGroupsByBase: ReadonlyMap<string, RosterNamesakeGroup>;
}>;
const rosterIndexCache = new WeakMap<NamedRound, RosterIndex>();

function getRosterIndex(roster: NamedRound): RosterIndex {
  const cached = rosterIndexCache.get(roster);
  if (
    cached
    && cached.reviewerIds === roster.reviewerIds
    && cached.reviewerIdsLength === roster.reviewerIds.length
    && cached.reviewerDisplayNames === roster.reviewerDisplayNames
    && cached.reviewerAgentIds === roster.reviewerAgentIds
    && cached.reviewerEngineIds === roster.reviewerEngineIds
  ) {
    return cached;
  }
  const recordedById = new Map<string, RecordedReviewer>();
  const namesakesByBase = new Map<string, string[]>();
  for (let i = 0; i < roster.reviewerIds.length; i += 1) {
    const id = roster.reviewerIds[i]!;
    const entry = recordedReviewer(roster, id);
    recordedById.set(id, entry);
    if (entry.base) {
      let bucket = namesakesByBase.get(entry.base);
      if (!bucket) {
        bucket = [];
        namesakesByBase.set(entry.base, bucket);
      }
      bucket.push(id);
    }
  }
  const namesakeGroupsByBase = new Map<string, RosterNamesakeGroup>();
  for (const [base, ids] of namesakesByBase) {
    if (ids.length < 2) continue;
    const positions = new Map<string, number>();
    const steps: Array<number | undefined> = new Array(ids.length);
    const distinctSteps = new Set<number>();
    const distinctTitles = new Set<string | null>();
    let allStepsDefined = true;
    for (let i = 0; i < ids.length; i += 1) {
      const id = ids[i]!;
      if (!positions.has(id)) positions.set(id, i);
      distinctTitles.add(recordedById.get(id)!.title);
      const step = readReviewReviewerSlotV1(id)?.stepIndex;
      steps[i] = step;
      if (step === undefined) allStepsDefined = false;
      else distinctSteps.add(step);
    }
    namesakeGroupsByBase.set(base, {
      positions,
      steps,
      byStep: allStepsDefined && distinctSteps.size === ids.length,
      byTitle: distinctTitles.size === ids.length,
    });
  }
  const built: RosterIndex = {
    reviewerIds: roster.reviewerIds,
    reviewerIdsLength: roster.reviewerIds.length,
    reviewerDisplayNames: roster.reviewerDisplayNames,
    reviewerAgentIds: roster.reviewerAgentIds,
    reviewerEngineIds: roster.reviewerEngineIds,
    recordedById,
    namesakeGroupsByBase,
  };
  rosterIndexCache.set(roster, built);
  return built;
}

/**
 * A round's reviewer by name and Agent: the Agent's catalog title (or the name the round recorded), else "Reviewer N"
 * by its place in the round. Reviewers that read the same ("Claude" twice) are told apart by their Sessions' titles
 * ("Claude · Security pass"), else by their step when the round ran them in different steps ("Claude · step 2"), else by
 * their order ("Claude 2"). The positional id
 * ("step-1-reviewer-1") is an internal key and is never shown.
 */
export function reviewRoundReviewerIdentity(round: NamedRound, reviewerId: string,
  roster: NamedRound = round): Readonly<{ name: string; nameInStep?: string; named: boolean; agentId: AgentId | null }> {
  const rosterIndex = getRosterIndex(roster);
  const own = round === roster
    ? (rosterIndex.recordedById.get(reviewerId) ?? recordedReviewer(round, reviewerId))
    : recordedReviewer(round, reviewerId);
  const { base, title, agentId } = own.base
    ? own
    : (rosterIndex.recordedById.get(reviewerId) ?? recordedReviewer(roster, reviewerId));
  if (!base) {
    const index = round.reviewerIds.indexOf(reviewerId);
    return { name: t(reviewRoundCrew(round, [reviewerId]) === 'testers' ? 'reviewWalkthrough.detail.testers.place'
      : 'reviewWalkthrough.detail.reviewerRun', { count: index >= 0 ? index + 1 : 1 }), named: false, agentId };
  }
  // Namesakes across the whole Review, so a reviewer retried alone in a later round keeps its step.
  const group = rosterIndex.namesakeGroupsByBase.get(base);
  const position = group?.positions.get(reviewerId);
  if (!group || position === undefined) return { name: base, named: true, agentId };
  if (group.byTitle) return { name: joinHappierFacts(base, title), named: true, agentId };
  return group.byStep
    ? { agentId, named: true, name: t('reviewWalkthrough.detail.reviewerInStep', { name: base, step: group.steps[position]! + 1 }), nameInStep: base }
    : { agentId, named: true, name: t('reviewWalkthrough.detail.reviewerOrdinal', { name: base, count: position + 1 }) };
}

export function reviewRoundReviewerName(round: NamedRound, reviewerId: string, roster?: NamedRound): string {
  return reviewRoundReviewerIdentity(round, reviewerId, roster).name;
}

/**
 * The reviewer a round's run belongs to: its settled result's, else its place among the round's reviewer runs (the
 * same pairing the Runs rows use while the round runs). Null when the run is no reviewer's.
 */
export function reviewRoundRunReviewerId(
  round: Pick<ReviewRound, 'reviewerIds' | 'reviewerOutcomes' | 'runs'>, runId: string,
): string | null {
  const settled = round.reviewerOutcomes?.find(outcome => outcome.runId === runId)?.reviewerId;
  if (settled) return settled;
  const index = round.runs.filter(run => run.kind === 'execution').findIndex(run => run.runId === runId);
  return index >= 0 ? round.reviewerIds[index] ?? null : null;
}

/** How many reviewer rows the round's Runs draws: its settled results, or its reviewers while it runs. */
export function reviewRoundReviewerRowCount(
  round: Pick<ReviewRound, 'state' | 'reviewerIds' | 'reviewerOutcomes' | 'runs'>,
): number {
  // A running round lists every reviewer it started, whether or not its own run is referenced yet (U8 R6 RN1).
  if (round.state === 'running') return round.reviewerIds.length;
  return round.reviewerOutcomes?.length ?? round.reviewerIds.length;
}

/** A Changes filter chip's reviewer, by the Agent its comments name ("codex" is Codex), else by its place. */
export function reviewCommentEngineName(engineId: string, index: number): string {
  const agentId = resolveAgentIdFromFlavor(engineId);
  return agentId ? resolveAgentCatalogTitle(agentId) : t('reviewWalkthrough.detail.reviewerRun', { count: index + 1 });
}

/** How a running round's reviewer stands in its Workflow run: its result once it ended, or what it waits for from a person. */
export type ReviewRoundReviewerStep = ReviewRoundReviewerOutcomeV1 | 'permission' | 'user_action';

/**
 * The reviewers of a running round that already ended or wait for a person. A running round stores only its Workflow run, so this reads that
 * run's own steps: the composed Review names each reviewer's step by its reviewer id (`buildReviewStepsWorkflowV1`), and
 * the step's receipts say how it ended through the owners the round settles with. A reviewer that works is absent.
 */
export function projectRoundReviewerSteps(
  reviewId: string, round: ReviewRound, invocations: readonly WorkflowInvocationDetailV1[],
) {
  const steps = new Map<string, ReviewRoundReviewerStep>();
  const tryItOutcomes: ReviewRoundReviewerOutcomeV1[] = [];
  for (const reviewerId of round.reviewerIds) {
    // A retried step leaves its earlier attempts superseded; the remaining one speaks for the reviewer.
    const own = invocations.filter(({ index, progress }) => {
      const id = progress.invocationPath.blockId;
      return (readReviewTryItStepPlacementV1(id)?.reviewerId ?? id) === reviewerId && index.lifecycle !== 'superseded';
    });
    const held = own.find(step => step.index.lifecycle === 'waiting_for_approval');
    if (held) steps.set(reviewerId,
      isWorkflowQuestionHold(held.index.lifecycle, held.progress) ? 'user_action' : 'permission');
    const terminal = own.filter(step => step.index.lifecycle !== 'skipped'
      && isTerminalWorkflowInvocationLifecycleV1(step.index.lifecycle));
    if (!terminal.length) continue;
    const reviewerOutcomes = collectReviewRoundOutcomes({ reviewRound: { reviewId, roundOrdinal: round.ordinal },
      reviewerResults: terminal.map(({ progress: { result, execution } }) =>
        result ?? (execution?.kind === 'action' ? execution.output : undefined)),
      reviewerRows: terminal.map(({ index, progress }) => {
        const values = isJsonObject(progress.input) ? progress.input.input : undefined;
        return { blockId: progress.invocationPath.blockId, lifecycle: index.lifecycle,
          values: Array.isArray(values) ? values : [], result: progress.result, reason: progress.reason };
      }),
    });
    const projected = projectReviewRoundReviewerOutcomeV1(reviewerId, round, {
      outcome: terminal.every(step => step.index.lifecycle === 'cancelled') ? 'cancelled' : 'completed',
      reviewerOutcomes,
    });
    if (reviewerOutcomes.some(outcome => outcome.targetId !== undefined) && projected.tryIt) tryItOutcomes.push(projected);
    if (own.some(step => !isTerminalWorkflowInvocationLifecycleV1(step.index.lifecycle))) continue;
    const plannerOnly = terminal.every(({ progress }) =>
      readReviewTryItStepPlacementV1(progress.invocationPath.blockId)?.planner);
    if (plannerOnly && !reviewerOutcomes.length) continue;
    if (!plannerOnly && terminal.some(({ progress }) => readReviewTryItStepPlacementV1(progress.invocationPath.blockId))
      && !invocations.some(({ index, progress }) => progress.invocationPath.blockId === reviewTryItSizesBlockIdV1(reviewerId)
        && index.lifecycle !== 'superseded' && isTerminalWorkflowInvocationLifecycleV1(index.lifecycle))) continue;
    steps.set(reviewerId, projected);
  }
  return { steps, tryItOutcomes };
}

/** The Machine, not the reviewer's Agent or model, is why these stopped it. */
const MACHINE_PROVIDER_ERRORS: ReadonlySet<string> = new Set<ProviderErrorCodeV1>([
  'machine_offline',
  'provider_machine_unavailable',
  'provider_gateway_machine_offline',
]);

/** A usage limit, a sign-in or model problem stops the same Agent and model again, so the way on is another one. */
function reviewerEngineStopped(reason: ReviewerReason | undefined): boolean {
  if (!reason || reason.run === 'cancelled') return false;
  const { source, code } = reason.runtimeIssue ?? {};
  return isUsageLimitedRuntimeIssue(reason.runtimeIssue) || source === 'auth_error' || source === 'team_credential'
    || code === 'agent_startup_model_reconciliation_failed'
    || [reason.errorCode, code].some(value => ProviderErrorCodeV1Schema.safeParse(value).success && !MACHINE_PROVIDER_ERRORS.has(value!));
}

/** One reviewer's recorded result as the page reads it. */
function endedReviewer(reviewer: ReviewRoundReviewerOutcomeV1, identity: ReturnType<typeof reviewRoundReviewerIdentity>): ReviewRoundReviewer {
  const issue = reviewer.outcome === 'cancelled' ? undefined : readReviewerRuntimeIssue(reviewer.reason, identity.agentId);
  return {
    reviewerId: reviewer.reviewerId, ...identity,
    // A stopped reviewer's outcome already says so; it has no further cause and no failure.
    outcome: reviewer.outcome, reason: reviewer.outcome === 'cancelled' ? null : reviewRoundReviewerReasonWords(reviewer.reason, identity.agentId,
      tryItFact(projectTryItExpectations(testersOf([reviewer])))),
    ...(issue && presentSessionAgentAuthRequired(issue) ? { signInIssue: issue } : {}),
    ...(reviewer.outcome !== 'completed' && reviewerEngineStopped(reviewer.reason) ? { engineStopped: true as const } : {}),
    // The outer refusal keeps the Agent's own typed cause beside it, for the row's Details, unless it names the same code.
    ...(reviewer.reason?.errorCode && reviewer.reason.run !== 'cancelled' ? { failure: readActionFailureEnvelope({ ...reviewer.reason, ok: false,
      ...(reviewer.reason.runtimeIssue && reviewer.reason.runtimeIssue.code !== reviewer.reason.errorCode ? { details: {
        ...(typeof reviewer.reason.details === 'object' && reviewer.reason.details !== null ? reviewer.reason.details : {}),
        errorCode: reviewer.reason.runtimeIssue.code } } : {}) }) ?? undefined } : {}),
    runId: reviewer.runId, startedAt: reviewer.startedAt, finishedAt: reviewer.finishedAt,
    findingsCount: null, run: null,
  };
}

/** A failed round's one cause, when its reviewers ended for one recorded reason ("Usage limit reached"); else none. */
export function reviewRoundFailureReason(reviewers: readonly ReviewRoundReviewer[] | undefined): string | null {
  const reasons = new Set((reviewers ?? []).flatMap(reviewer => reviewer.outcome === 'failed' && reviewer.reason ? [reviewer.reason] : []));
  return reasons.size === 1 ? [...reasons][0]! : null;
}

/** Where a reviewer's Agent signs in on the computer that ran it; null when that isn't what stopped it. */
export function reviewerSignInRoute(reviewer: ReviewRoundReviewer, runs: ReviewRound['runs'], serverId: string | null | undefined): string | null {
  const run = reviewer.signInIssue && runs.find(item => item.kind === 'execution' && item.runId === reviewer.runId);
  return run?.kind === 'execution' ? createSessionAgentSignInRoute(reviewer.signInIssue, run.machineId, serverId) : null;
}

/**
 * Settlement owns individual results and timing. Continued executions can outlive a round, so their current state
 * supplies progress only while the round is open. Older settled rounds keep names without inventing individual facts.
 */
export function projectReviewRoundReviewers(
  round: NamedRound & Pick<ReviewRound, 'state' | 'reviewerOutcomes' | 'runs'>,
  reads: ReadonlyMap<string, ReviewRoundReviewerRead> | undefined,
  /** The whole Review's roster (`reviewRosterOf`), so names stay the same across rounds; this round alone otherwise. */
  roster?: NamedRound,
  /** The running round's reviewers that ended or wait, from its Workflow run (`projectRoundReviewerSteps`). */
  steps?: ReadonlyMap<string, ReviewRoundReviewerStep>,
  /** The running reviewers' own runs, when they are named by the Workflow run alone. */
  live?: ReadonlyMap<string, ExecutionRunPublicState>,
  /** What the running testers' own Sessions wait for this person to open, by reviewer. */
  openRequests?: ReadonlyMap<string, SessionOpenRequest>,
): readonly ReviewRoundReviewer[] {
  if (round.state !== 'running') {
    if (round.reviewerOutcomes === undefined) return round.reviewerIds.map(reviewerId => ({
      reviewerId, ...reviewRoundReviewerIdentity(round, reviewerId, roster), outcome: null, reason: null, findingsCount: null, run: null,
    }));
    // A settled result keeps its own recorded name and facts; a continued execution's later state never overrides them.
    const named = { ...reviewRosterOf([{ reviewerIds: round.reviewerOutcomes.map(reviewer => reviewer.reviewerId),
      reviewerDisplayNames: round.reviewerDisplayNames, reviewerAgentIds: round.reviewerAgentIds,
      reviewerEngineIds: round.reviewerEngineIds, reviewerOutcomes: round.reviewerOutcomes }]), tryItReviewerIds: roundTesterIds(round) };
    return round.reviewerOutcomes.map(reviewer =>
      endedReviewer(reviewer, reviewRoundReviewerIdentity(named, reviewer.reviewerId, roster ?? named)));
  }
  // Reviewer runs only: a running round may also carry its Workflow run, which is no reviewer's.
  const executions = round.runs.filter(run => run.kind === 'execution');
  return round.reviewerIds.map((reviewerId, index) => {
    const own = steps?.get(reviewerId);
    if (typeof own === 'object') return endedReviewer(own, reviewRoundReviewerIdentity(round, reviewerId, roster));
    const reference = executions[index];
    const read = reference?.kind === 'execution' ? reads?.get(reference.runId) ?? null : null;
    const status = read?.run?.status ?? null;
    const settled: ReviewRoundReviewerOutcome | null = status === null || status === 'running' ? null
      : status === 'succeeded' ? 'completed' : status === 'cancelled' ? 'cancelled' : 'failed';
    const working = settled === null ? read?.run ?? live?.get(reviewerId) : undefined;
    const position = working?.reviewProgress;
    // A step that waits for its reviewer's run knows only that it waits; the run says for what.
    const openRequest = settled === null ? openRequests?.get(reviewerId) : undefined;
    const waitsFor = projectExecutionRunAttentionKinds(working?.attention) ?? (openRequest ? ['permission' as const] : settled === null && own ? [own] : undefined);
    return { reviewerId, ...reviewRoundReviewerIdentity(round, reviewerId, roster), outcome: settled ?? 'running', reason: null,
      runId: reference?.runId, startedAt: read?.run?.startedAtMs, finishedAt: read?.run?.finishedAtMs,
      findingsCount: read?.findingsCount ?? null, run: read?.run ?? null,
      ...(position ? { progress: position } : {}), ...(waitsFor ? { waitsFor } : {}), ...(openRequest ? { openRequest } : {}) };
  });
}

/**
 * The reviewers a settled round says didn't finish: those whose result says so, or, in an older one-reviewer round
 * that ended partial or failed with no individual result, its only reviewer (it is the one that didn't finish).
 */
export function reviewRoundUnfinishedReviewers<Reviewer extends Pick<ReviewRoundReviewer, 'outcome'>>(
  round: Pick<ReviewRound, 'state'>, reviewers: readonly Reviewer[],
): readonly Reviewer[] {
  const known = reviewers.filter(isReviewRoundReviewerUnfinished);
  if (known.length > 0) return known;
  return (round.state === 'partial' || round.state === 'failed') && reviewers.length === 1 && reviewers[0]!.outcome === null
    ? reviewers : [];
}

/** A reviewer the round names as not having finished (partial, failed or stopped): it can be retried. Unknown is not unfinished. */
export function isReviewRoundReviewerUnfinished(reviewer: Pick<ReviewRoundReviewer, 'outcome'>): boolean {
  return reviewer.outcome !== null && reviewer.outcome !== 'running' && reviewer.outcome !== 'completed';
}
