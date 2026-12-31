import type { InternalTaskDetailDataV1 } from '../../internalTasks/detailData.js';
import { readDiscussionTaskBody } from './formatDiscussionTaskBody.js';

type TaskStepPerson = { kind: 'you' } | { kind: 'name'; name: string };
export type TaskStep = {
  kind: 'added' | 'saved' | 'asked' | 'taken' | 'returned' | 'done';
  at: number;
  who?: TaskStepPerson;
  to?: TaskStepPerson;
  /** How many messages of a Discussion it was made from. */
  messages?: number;
  /** The saved job a Task came with. */
  job?: string;
};

function named(name: string | null | undefined): TaskStepPerson | undefined {
  return name ? { kind: 'name', name } : undefined;
}

export function readTaskSteps(
  detail: InternalTaskDetailDataV1,
  presentation: Readonly<{
    createdAtMs?: number | undefined;
    completedAtMs?: number | undefined;
    /** Named while the Task still stands in a saved job. */
    savedJobTitle?: string | undefined;
    viewerIsAuthor: boolean;
    viewerAccountId?: string | undefined;
    personName(accountId: string): string | null | undefined;
    agentName(sessionId: string): string | null | undefined;
  }>,
): TaskStep[] {
  const { ask, claim, earlierResult, returnedAtMs, completedBy } = detail;
  const { createdAtMs, completedAtMs, savedJobTitle, viewerIsAuthor, viewerAccountId, personName, agentName } = presentation;
  const person = (id: string): TaskStepPerson | undefined => id === viewerAccountId ? { kind: 'you' } : named(personName(id));
  const steps: TaskStep[] = [];
  const saved = viewerIsAuthor && (earlierResult?.addedAtSave === true || detail.savedJobLeadSessionId !== undefined);
  if (createdAtMs !== undefined && saved) {
    steps.push({ kind: 'saved', at: createdAtMs, who: { kind: 'you' }, ...(savedJobTitle === undefined ? {} : { job: savedJobTitle }) });
  } else if (createdAtMs !== undefined) {
    const messages = readDiscussionTaskBody(detail.notes ?? '').quotes.length;
    steps.push({ kind: 'added', at: createdAtMs, ...(viewerIsAuthor ? { who: { kind: 'you' } } : {}), ...(messages === 0 ? {} : { messages }) });
  }
  if (ask !== undefined) {
    const to = person(ask.to);
    if (ask.by !== ask.to) {
      const who = person(ask.by);
      steps.push({ kind: 'asked', at: ask.at, ...(who === undefined ? {} : { who }), ...(to === undefined ? {} : { to }) });
    }
    if (ask.answer === 'taken' && ask.answeredAt !== undefined && to !== undefined) {
      steps.push({ kind: 'taken', at: ask.answeredAt, who: to });
    }
  }
  if (claim?.claimedAt !== undefined) {
    const who = named(agentName(claim.attemptBinding.sessionId));
    steps.push({ kind: 'taken', at: claim.claimedAt, ...(who === undefined ? {} : { who }) });
  }
  if (earlierResult !== undefined && returnedAtMs !== undefined) {
    const who = named(agentName(earlierResult.by.sessionId));
    steps.push({ kind: 'returned', at: returnedAtMs, ...(who === undefined ? {} : { who }) });
  }
  if (detail.state === 'completed' && completedAtMs !== undefined) {
    const who = completedBy?.kind === 'person' ? person(completedBy.accountId)
      : completedBy?.kind === 'session' ? named(agentName(completedBy.sessionId)) : undefined;
    steps.push({ kind: 'done', at: completedAtMs, ...(who === undefined ? {} : { who }) });
  }
  // The stable sort preserves the fact order above for equal times.
  return steps.sort((left, right) => left.at - right.at);
}
