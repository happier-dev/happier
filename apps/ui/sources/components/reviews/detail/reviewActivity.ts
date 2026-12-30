import type { ReviewArtifactV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import type { ReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/v1';
import type { ReviewVerdictKindV1 } from '@happier-dev/protocol/reviews/reviewHumanV1';
import {
  readReviewFindingDecisionV1,
  type ReviewFindingDecisionV1,
} from '@happier-dev/protocol/reviews/reviewTriageStatus';
import { projectReviewRoundReviewers, reviewRosterOf, reviewRoundCrew, type ReviewRoundCrew, type ReviewRoundReviewerOutcome, type ReviewRoundReviewerRead } from '../reviewRoundReviewers';

type Round = Pick<
  ReviewArtifactV1['rounds'][number],
  'ordinal' | 'state' | 'startedAt' | 'finishedAt' | 'reviewerIds' | 'reviewerDisplayNames' | 'reviewerAgentIds' | 'reviewerEngineIds' | 'tryItReviewerIds' | 'reviewerOutcomes' | 'runs'
>;

/** Who did it: a person (the viewer reads "You"), an Agent acting in a session, or a reviewer run. */
export type ReviewActivityActor =
  | Readonly<{ kind: 'account'; accountId: string }>
  | Readonly<{ kind: 'agent'; agentId: string }>
  | Readonly<{
      kind: 'reviewer';
      name: string;
      /** The Agent the reviewer is, for its mark (`reviewRoundReviewers`). */
      agentId: string | null;
    }>;

export type ReviewActivityEvent = Readonly<{
  id: string;
  at: number;
  actor: ReviewActivityActor | null;
}> &
  (
    | Readonly<{
        kind: 'decided';
        title: string;
        decision: ReviewFindingDecisionV1;
      }>
    | Readonly<{ kind: 'fixed'; title: string }>
    /** Without an actor, a round's reviewer found it again. */
    | Readonly<{ kind: 'reopened'; title: string }>
    | Readonly<{ kind: 'verdict'; verdict: ReviewVerdictKindV1 }>
    | Readonly<{ kind: 'reviewerFinished'; outcome: Exclude<ReviewRoundReviewerOutcome, 'running'>; reason: string | null }>
    | Readonly<{
        kind: 'roundStarted' | 'roundFinished';
        round: number;
        crew: ReviewRoundCrew;
        state: Round['state'];
      }>
  );

function actorOf(ref: ReviewCommentV1['author']): ReviewActivityActor | null {
  if (ref.kind === 'user') return { kind: 'account', accountId: ref.userId };
  if (ref.kind === 'agent') return { kind: 'agent', agentId: ref.agentId };
  return null;
}

const newestFirst = (left: ReviewActivityEvent, right: ReviewActivityEvent) => right.at - left.at;

function appendFindingActivity(events: ReviewActivityEvent[], comment: ReviewCommentV1) {
  const title = comment.finding?.title;
  if (!title) return;
  for (const transition of comment.transitions) {
    const actor = actorOf(transition.transitionedBy);
    const reopened = transition.fromState === 'resolved' && transition.toState === 'open';
    if (!actor && !reopened) continue;
    const base = { id: `transition:${transition.transitionId}`, at: transition.transitionedAt, actor };
    if (transition.toState === 'resolved') {
      events.push({ ...base, kind: 'fixed', title });
    } else if (reopened) {
      events.push({ ...base, kind: 'reopened', title });
    } else {
      const decision = readReviewFindingDecisionV1(transition.reviewTriageStatus, transition.toState);
      if (decision !== 'undecided') events.push({ ...base, kind: 'decided', title, decision });
    }
  }
}

/** Decisions and fixes retained for this one saved finding. */
export function projectReviewFindingActivity(comment: ReviewCommentV1): readonly ReviewActivityEvent[] {
  const events: ReviewActivityEvent[] = [];
  appendFindingActivity(events, comment);
  return events.sort(newestFirst);
}

/**
 * The Review's Events feed (plan 04 C, lab `detail-activity`): who did what and when, newest first. A person's
 * decision, a fix landing, a verdict, each reviewer run of the opened round ending, and each round starting and
 * ending. A finding's own history across runs stays on its row; a workflow proposing findings is its run's event.
 */
export function projectReviewActivity(
  input: Readonly<{
    rounds: readonly Round[];
    comments: readonly ReviewCommentV1[];
    verdicts: readonly Readonly<{
      accountId: string;
      roundOrdinal: number;
      verdict: ReviewVerdictKindV1;
      submittedAt: number;
    }>[];
    runReads?: ReadonlyMap<string, ReviewRoundReviewerRead>;
  }>,
): readonly ReviewActivityEvent[] {
  const events: ReviewActivityEvent[] = [];
  // One name per reviewer across the Review's rounds, as its round card and notice say it.
  const roster = reviewRosterOf(input.rounds);
  for (const round of input.rounds) {
    events.push({
      id: `round:${round.ordinal}:start`,
      at: round.startedAt,
      actor: null,
      kind: 'roundStarted',
      round: round.ordinal,
      crew: reviewRoundCrew(round),
      state: round.state,
    });
    if (round.finishedAt !== null)
      events.push({
        id: `round:${round.ordinal}:end`,
        at: round.finishedAt,
        actor: null,
        kind: 'roundFinished',
        round: round.ordinal,
        crew: reviewRoundCrew(round),
        state: round.state,
      });
    for (const reviewer of projectReviewRoundReviewers(round, input.runReads, roster)) {
      if (reviewer.outcome === null || reviewer.outcome === 'running' || reviewer.finishedAt === undefined) continue;
      events.push({ id: `reviewer:${round.ordinal}:${reviewer.reviewerId}`, at: reviewer.finishedAt,
        actor: { kind: 'reviewer', name: reviewer.name, agentId: reviewer.agentId }, kind: 'reviewerFinished', outcome: reviewer.outcome, reason: reviewer.reason });
    }
  }
  for (const comment of input.comments) {
    appendFindingActivity(events, comment);
  }
  for (const verdict of input.verdicts) {
    events.push({
      id: `verdict:${verdict.roundOrdinal}:${verdict.accountId}`,
      at: verdict.submittedAt,
      actor: { kind: 'account', accountId: verdict.accountId },
      kind: 'verdict',
      verdict: verdict.verdict,
    });
  }
  return events.sort(newestFirst);
}
