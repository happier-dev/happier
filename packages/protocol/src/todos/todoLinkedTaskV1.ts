import { sameStrictJsonValue } from '../json/strictJsonValue.js';
import type { ScmPullRequestSummary } from '../scm/pullRequests.js';
import { transitionTodoItemV1, resolveTodoStateV1, type TodoClaimAttemptBindingV1,
  type TodoClaimMutationV1, type TodoItemV1, type TodoStateV1 } from './todoSessionLinkV1.js';

export type TodoLinkedEvidenceReaderV1 = Readonly<{
  readPullRequest(input: Readonly<{ sessionId: string; prRef: { url: string } }>): Promise<
    Pick<ScmPullRequestSummary, 'url' | 'state' | 'headBranch' | 'headSha' | 'mergeCommitSha'> | null>;
  readDeployment(input: Readonly<{ serverId: string; environmentId: string; deploymentId: string }>): Promise<
    Readonly<{ deploymentId: string; environmentId: string; projectSourceId: string; state: 'succeeded' | 'failed'; sha: string }> | null>;
  compareCommit(input: Readonly<{ sessionId: string; baseOid: string; headOid: string }>): Promise<'equal' | 'forward' | 'diverged' | undefined>;
}>;
type LinkedMutation = Extract<TodoClaimMutationV1, { kind: 'merge' | 'deployment' | 'accept' }>;
type TaskHandoff = NonNullable<TodoItemV1['handoff']>;

export function isTodoLinkedMutationV1(claim: TodoClaimMutationV1 | undefined): claim is LinkedMutation {
  return claim?.kind === 'merge' || claim?.kind === 'deployment' || claim?.kind === 'accept';
}

export async function writeTodoPullRequestHandoffV1(input: Readonly<{
  todo: TodoItemV1; claimant: TodoClaimAttemptBindingV1; returnVersion: number;
  finish: NonNullable<Extract<TodoClaimMutationV1, { kind: 'result' }>['finish']>;
  branch?: string;
  evidence?: TodoLinkedEvidenceReaderV1;
}>) {
  const { todo, claimant, finish, branch, evidence, returnVersion } = input;
  if (todo.state !== 'ready_for_review' || (finish.requireCleanDeployment && !finish.deployTo)) {
    return { ok: false as const, reason: 'invalid_input' };
  }
  const pr = await evidence?.readPullRequest({ sessionId: claimant.sessionId, prRef: finish.prRef });
  if (!pr) return { ok: false as const, reason: 'task_pr_unavailable' };
  if (pr.url !== finish.prRef.url || (branch !== undefined && branch !== pr.headBranch)
    || (finish.prRef.headSha !== undefined && pr.headSha !== finish.prRef.headSha)) {
    return { ok: false as const, reason: 'task_pr_mismatch' };
  }
  const mergeCommitSha = pr.state === 'merged' && finish.prRef.headSha ? pr.mergeCommitSha : undefined;
  if (pr.state !== 'open' && !mergeCommitSha) return { ok: false as const, reason: 'task_pr_not_open' };
  const handoff: TaskHandoff = {
    ...finish, kind: finish.kind ?? 'mark_completed_on_merge', taskId: todo.id, attempt: claimant, returnVersion,
    prRef: { url: pr.url, ...(pr.headSha ? { headSha: pr.headSha } : {}) },
    ...(mergeCommitSha ? { mergeCommitSha } : {}),
  };
  return { ok: true as const, todo: withHandoff({ ...todo, branch: pr.headBranch }, handoff, todo.updatedAt) };
}

function legacyIncident(handoff: TaskHandoff): boolean {
  return handoff.kind === 'leave_in_review' && handoff.sentryIssueRef !== undefined
    && handoff.deployTo !== undefined && !handoff.requireAccept && !handoff.requireCleanDeployment;
}

function withHandoff(todo: TodoItemV1, handoff: TaskHandoff, now: number): TodoItemV1 {
  const complete = (handoff.kind === 'mark_completed_on_merge' || handoff.requireAccept || handoff.requireCleanDeployment)
    && handoff.mergeCommitSha && (!handoff.requireAccept || handoff.acceptance)
    && (!handoff.requireCleanDeployment || handoff.deploymentOutcome === 'clean');
  const current = resolveTodoStateV1(todo);
  const state = legacyIncident(handoff) && handoff.deploymentOutcome
    ? (handoff.deploymentOutcome === 'clean' ? 'completed' : 'unstarted')
    : complete ? 'completed' : current;
  return { ...transitionTodoItemV1(todo, state, now), handoff };
}

function isCurrentHandoff(todo: TodoItemV1, claim: LinkedMutation, expectedVersion: number): boolean {
  const { handoff, attemptBinding } = todo;
  return Boolean(handoff && handoff.taskId === todo.id && !attemptBinding
    && (handoff.returnVersion === undefined || expectedVersion >= handoff.returnVersion)
    && (claim.kind !== 'accept' || handoff.returnVersion === claim.returnVersion));
}

export function matchesTodoLinkedFactReplayV1(todo: TodoItemV1, claim: LinkedMutation, expectedVersion: number): boolean {
  if (!isCurrentHandoff(todo, claim, expectedVersion)) return false;
  const handoff = todo.handoff!;
  switch (claim.kind) {
    case 'merge': return handoff.mergeCommitSha !== undefined && !legacyIncident(handoff);
    case 'deployment': return claim.deploymentId === handoff.deploymentId;
    case 'accept': {
      const { reviewId, roundId, acceptedBy } = claim;
      return sameStrictJsonValue(handoff.acceptance ?? null, { reviewId, roundId, acceptedBy });
    }
  }
}

export async function settleTodoLinkedWorkV1(input: Readonly<{
  todo: TodoItemV1; claim: LinkedMutation; expectedVersion: number; serverId: string;
  now: number; evidence?: TodoLinkedEvidenceReaderV1;
}>) {
  const { todo, claim, expectedVersion, serverId, evidence, now } = input;
  const handoff = todo.handoff;
  const current = resolveTodoStateV1(todo);
  if (!handoff || !isCurrentHandoff(todo, claim, expectedVersion)
    || (current !== 'ready_for_review' && !(claim.kind === 'deployment' && current === 'completed' && handoff.mergeCommitSha))
    || (claim.kind === 'merge' && legacyIncident(handoff))) {
    return { ok: false as const, reason: 'task_handoff_mismatch' };
  }
  if (claim.kind === 'accept') {
    if (handoff.acceptance || !handoff.requireAccept) return { ok: false as const, reason: 'task_handoff_mismatch' };
    const { reviewId, roundId, acceptedBy } = claim;
    return { ok: true as const, todo: withHandoff(todo, { ...handoff, acceptance: { reviewId, roundId, acceptedBy } }, now) };
  }
  let mergeCommitSha = handoff.mergeCommitSha;
  if (!mergeCommitSha) {
    const sessionId = handoff.attempt.sessionId;
    const pr = await evidence?.readPullRequest({ sessionId, prRef: handoff.prRef });
    if (!pr) return { ok: false as const, reason: 'task_pr_unavailable' };
    if (pr.url !== handoff.prRef.url) return { ok: false as const, reason: 'task_pr_mismatch' };
    if (pr.state !== 'merged' || !pr.mergeCommitSha) return { ok: false as const, reason: 'task_pr_not_merged' };
    const pinnedHead = handoff.prRef.headSha;
    if (pinnedHead) {
      const relation = pr.headSha ? await evidence?.compareCommit({ sessionId, baseOid: pinnedHead, headOid: pr.headSha }) : undefined;
      if (relation !== 'equal' && relation !== 'forward') return { ok: false as const, reason: 'task_pr_mismatch' };
    }
    mergeCommitSha = pr.mergeCommitSha;
  }
  if (claim.kind === 'merge') return { ok: true as const, todo: withHandoff(todo, { ...handoff, mergeCommitSha }, now) };

  if (!handoff.deployTo || handoff.deploymentOutcome === 'clean' || (legacyIncident(handoff) && handoff.deploymentId)) {
    return { ok: false as const, reason: 'task_handoff_mismatch' };
  }
  const deployment = await evidence?.readDeployment({ serverId, environmentId: handoff.deployTo.environmentId, deploymentId: claim.deploymentId });
  if (!deployment) return { ok: false as const, reason: 'task_deployment_unavailable' };
  if (deployment.deploymentId !== claim.deploymentId || deployment.environmentId !== handoff.deployTo.environmentId
    || deployment.projectSourceId !== handoff.deployTo.projectSourceId) {
    return { ok: false as const, reason: 'task_deployment_mismatch' };
  }
  const relation = await evidence?.compareCommit({
    sessionId: handoff.attempt.sessionId, baseOid: mergeCommitSha, headOid: deployment.sha,
  });
  if (relation !== 'equal' && relation !== 'forward') {
    return { ok: false as const, reason: 'task_deployment_mismatch' };
  }
  const deploymentOutcome = deployment.state === 'succeeded' && claim.comparison !== 'regression' ? 'clean' : 'regression';
  return { ok: true as const, todo: withHandoff(todo, {
    ...handoff, mergeCommitSha, deploymentId: deployment.deploymentId, deploymentOutcome,
  }, now) };
}
