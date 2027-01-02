import { sameStrictJsonValue } from '../json/strictJsonValue.js';
import type { ScmPullRequestSummary } from '../scm/pullRequests.js';
import { transitionTodoItemV1, resolveTodoStateV1, projectTodoLastReturnV1, readAcceptableTodoReturnV1, type TodoClaimAttemptBindingV1,
  type TodoAcceptanceActorV1, type TodoCompletionActorV1, type TodoClaimMutationV1, type TodoItemV1, type TodoStateV1 } from './todoSessionLinkV1.js';

type LinkedPullRequest = Pick<ScmPullRequestSummary, 'url' | 'state' | 'headBranch' | 'headSha' | 'mergeCommitSha' | 'containsReturnedHead'>;

export type TodoLinkedEvidenceReaderV1 = Readonly<{
  readPullRequest(input: Readonly<{ sessionId: string; prRef: { url: string }; returnedHeadSha?: string }>): Promise<LinkedPullRequest | null>;
  readDeployment(input: Readonly<{ serverId: string; environmentId: string; deploymentId: string }>): Promise<
    Readonly<{ deploymentId: string; environmentId: string; projectSourceId: string; state: 'succeeded' | 'failed'; sha: string }> | null>;
  compareCommit(input: Readonly<{ sessionId: string; baseOid: string; headOid: string }>): Promise<'equal' | 'forward' | 'diverged' | undefined>;
}>;
type LinkedMutation = Extract<TodoClaimMutationV1, { kind: 'merge' | 'deployment' | 'accept' }>;
type TaskHandoff = NonNullable<TodoItemV1['handoff']>;
type ReturnContext = Pick<TodoItemV1, 'id' | 'attemptBinding' | 'handoff'>;
type HandoffState = Pick<TodoItemV1, 'done' | 'state' | 'returnAcceptances'>;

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
  const { sessionId } = claimant;
  const { prRef } = finish;
  const namedHead = prRef.headSha;
  const request = { sessionId, prRef };
  let pr = await (namedHead === undefined
    ? evidence?.readPullRequest(request)
    : evidence?.readPullRequest({ ...request, returnedHeadSha: namedHead }).catch(allowUnverifiedReturn));
  // A forge can read the PR even when its optional ancestry check is unavailable.
  if (pr === undefined && namedHead !== undefined) pr = await evidence?.readPullRequest(request);
  if (!pr) return { ok: false as const, reason: 'task_pr_unavailable' };
  if (pr.url !== prRef.url || (branch !== undefined && branch !== pr.headBranch)) {
    return { ok: false as const, reason: 'task_pr_mismatch' };
  }
  if (pr.state !== 'open' && pr.state !== 'merged') return { ok: false as const, reason: 'task_pr_not_open' };

  const returnedHeadSha = namedHead ?? pr.headSha ?? undefined;
  const merge = pr.state === 'merged'
    ? await readVerifiedMergeCommit(pr, sessionId, returnedHeadSha, evidence).catch(allowUnverifiedReturn)
    : undefined;
  const handoff: TaskHandoff = {
    ...finish, kind: finish.kind ?? 'mark_completed_on_merge', taskId: todo.id, attempt: claimant, returnVersion,
    prRef: { url: pr.url, ...(returnedHeadSha === undefined ? {} : { headSha: returnedHeadSha }) },
    ...(merge?.ok ? { mergeCommitSha: merge.mergeCommitSha } : {}),
  };
  return { ok: true as const, todo: withHandoff({ ...todo, branch: pr.headBranch }, handoff, todo.updatedAt) };
}

function allowUnverifiedReturn(error: unknown): undefined {
  if (!(error instanceof Error && 'code' in error && typeof error.code === 'string')) throw error;
  return undefined;
}

async function readVerifiedMergeCommit(pr: LinkedPullRequest, sessionId: string, returnedHeadSha: string | undefined,
  evidence: TodoLinkedEvidenceReaderV1 | undefined) {
  if (!pr.mergeCommitSha) return { ok: false as const, reason: 'task_pr_comparison_unavailable' };
  if (!returnedHeadSha) return { ok: false as const, reason: 'task_pr_returned_head_missing' };
  if (!pr.headSha) return { ok: false as const, reason: 'task_pr_comparison_unavailable' };
  if (returnedHeadSha !== pr.headSha) {
    const relation = pr.containsReturnedHead === undefined
      ? await evidence?.compareCommit({ sessionId, baseOid: returnedHeadSha, headOid: pr.headSha })
      : pr.containsReturnedHead ? 'forward' : 'diverged';
    if (relation === undefined) return { ok: false as const, reason: 'task_pr_comparison_unavailable' };
    if (relation !== 'forward') return { ok: false as const, reason: 'task_pr_head_rewritten' };
  }
  return { ok: true as const, mergeCommitSha: pr.mergeCommitSha };
}

function legacyIncident(handoff: TaskHandoff): boolean {
  return handoff.kind === 'leave_in_review' && handoff.sentryIssueRef !== undefined
    && handoff.deployTo !== undefined && !handoff.requireAccept && !handoff.requireCleanDeployment;
}

function resolveHandoffState(todo: HandoffState, handoff: TaskHandoff): TodoStateV1 {
  const complete = (handoff.kind === 'mark_completed_on_merge' || handoff.requireAccept || handoff.requireCleanDeployment)
    && handoff.mergeCommitSha && (!handoff.requireAccept || readAcceptance(todo, handoff.returnVersion))
    && (!handoff.requireCleanDeployment || handoff.deploymentOutcome === 'clean');
  const current = resolveTodoStateV1(todo);
  return legacyIncident(handoff) && handoff.deploymentOutcome
    ? (handoff.deploymentOutcome === 'clean' ? 'completed' : 'unstarted')
    : complete ? 'completed' : current;
}

function withHandoff(todo: TodoItemV1, handoff: TaskHandoff, now: number): TodoItemV1 {
  return { ...transitionTodoItemV1(todo, resolveHandoffState(todo, handoff), now), handoff };
}

type Accept = Extract<LinkedMutation, { kind: 'accept' }>;

export { projectTodoLastReturnV1 } from './todoSessionLinkV1.js';

/** The exact read can date a return from its receipt, even after the Task changes again. */
export function projectTodoReturnTimeV1(settled: TodoItemV1['settledClaim']) {
  const returnedAtMs = settled?.returnReceipt?.todo.updatedAt;
  return returnedAtMs === undefined ? {} : { returnedAtMs };
}

/** Completion of a return is admitted as Accept. An ordinary PR is still completed by merge. */
export function readTodoCompletionAcceptanceV1(todo: Readonly<{
  lastReturned?: ReturnType<typeof projectTodoLastReturnV1>;
  handoff?: TaskHandoff;
  attemptBinding?: TodoClaimAttemptBindingV1;
}>): Accept | undefined {
  const returned = todo.lastReturned;
  if (!returned || todo.attemptBinding || (todo.handoff && !todo.handoff.requireAccept)) return undefined;
  return { kind: 'accept', returnVersion: returned.version };
}

/** Project the current edition's acceptance for a Task reader. The write still checks the edition and Task version. */
export function readTodoReturnAcceptanceV1(todo: Readonly<ReturnContext & HandoffState & {
  lastReturned?: ReturnType<typeof projectTodoLastReturnV1>;
}>) {
  const { lastReturned, handoff } = todo;
  if (!lastReturned) return undefined;
  const returnVersion = lastReturned.version;
  const by = readAcceptance(todo, returnVersion);
  const current = resolveTodoStateV1(todo);
  const mergeOnly = handoff !== undefined && !handoff.requireAccept;
  const deployment = handoff?.deploymentOutcome ?? (handoff?.requireCleanDeployment === true ? 'waiting' as const : undefined);
  const asked = current === 'ready_for_review' && !mergeOnly && readAcceptableTodoReturnV1(todo, lastReturned, returnVersion) !== undefined
    && (by === undefined || resolveAcceptedState(todo, undefined) !== current);
  return {
    returnVersion,
    ...(asked ? { asked: true as const } : {}),
    ...(by === undefined ? {} : { by }),
    ...(deployment === undefined ? {} : { deployment }),
    ...(by === undefined && todo.returnAcceptances?.length ? { earlier: true as const } : {}),
    ...(handoff === undefined ? {} : {
      pullRequest: handoff.mergeCommitSha === undefined ? 'open' as const : 'merged' as const,
      ...(mergeOnly ? { mergeOnly: true as const } : {}),
    }),
  };
}

function readAcceptance(todo: Pick<TodoItemV1, 'returnAcceptances'>, returnVersion: number | undefined): TodoAcceptanceActorV1 | undefined {
  return todo.returnAcceptances?.find(acceptance => acceptance.returnVersion === returnVersion)?.acceptedBy;
}

/** Where an accepted return leaves its Task: a PR that still waits for its merge stays where it is. */
function resolveAcceptedState(todo: HandoffState & Pick<TodoItemV1, 'handoff'>, state: TodoStateV1 | undefined): TodoStateV1 {
  return todo.handoff && state !== 'completed' ? resolveHandoffState(todo, todo.handoff) : 'completed';
}

function isCurrentHandoff(todo: TodoItemV1, expectedVersion: number): boolean {
  const { handoff, attemptBinding } = todo;
  return Boolean(handoff && handoff.taskId === todo.id && !attemptBinding
    && (handoff.returnVersion === undefined || expectedVersion >= handoff.returnVersion));
}

export function matchesTodoLinkedFactReplayV1(todo: TodoItemV1, claim: LinkedMutation, expectedVersion: number,
  acceptedBy: TodoAcceptanceActorV1, state?: TodoStateV1): boolean {
  if (claim.kind === 'accept') {
    return Boolean(expectedVersion >= claim.returnVersion && readAcceptableTodoReturnV1(todo, projectTodoLastReturnV1(todo.settledClaim), claim.returnVersion)
      && resolveTodoStateV1(todo) === resolveAcceptedState(todo, state)
      && sameStrictJsonValue(readAcceptance(todo, claim.returnVersion) ?? null, acceptedBy));
  }
  if (!isCurrentHandoff(todo, expectedVersion)) return false;
  const handoff = todo.handoff!;
  return claim.kind === 'merge' ? handoff.mergeCommitSha !== undefined && !legacyIncident(handoff)
    : claim.deploymentId === handoff.deploymentId;
}

export async function settleTodoLinkedWorkV1(input: Readonly<{
  todo: TodoItemV1; claim: LinkedMutation; expectedVersion: number; serverId: string;
  acceptedBy: TodoAcceptanceActorV1; completedBy?: TodoCompletionActorV1; state?: TodoStateV1; now: number; evidence?: TodoLinkedEvidenceReaderV1;
}>) {
  const { todo, claim, expectedVersion, serverId, acceptedBy, state, evidence, now } = input;
  const handoff = todo.handoff;
  const current = resolveTodoStateV1(todo);
  if (claim.kind === 'accept') {
    const returned = readAcceptableTodoReturnV1(todo, projectTodoLastReturnV1(todo.settledClaim), claim.returnVersion);
    if (!returned) return { ok: false as const, reason: 'task_version_conflict' };
    if (handoff && !handoff.requireAccept) return { ok: false as const, reason: 'task_handoff_mismatch' };
    const accepted = readAcceptance(todo, returned.version);
    const acceptedTodo: TodoItemV1 = accepted ? todo : { ...todo, returnAcceptances: [...(todo.returnAcceptances ?? []), {
      returnVersion: returned.version, attempt: returned.by, acceptedBy,
    }] };
    const next = resolveAcceptedState(acceptedTodo, state);
    if (accepted && state !== 'completed' && next === current) return { ok: false as const, reason: 'task_handoff_mismatch' };
    return { ok: true as const, todo: transitionTodoItemV1(acceptedTodo, next, now, input.completedBy) };
  }
  if (!handoff || !isCurrentHandoff(todo, expectedVersion)
    || (current !== 'ready_for_review' && !(claim.kind === 'deployment' && current === 'completed' && handoff.mergeCommitSha))
    || (claim.kind === 'merge' && legacyIncident(handoff))) {
    return { ok: false as const, reason: 'task_handoff_mismatch' };
  }
  let mergeCommitSha = handoff.mergeCommitSha;
  if (!mergeCommitSha) {
    const sessionId = handoff.attempt.sessionId;
    const returnedHeadSha = handoff.prRef.headSha;
    const pr = await evidence?.readPullRequest({
      sessionId, prRef: handoff.prRef, ...(returnedHeadSha === undefined ? {} : { returnedHeadSha }),
    });
    if (!pr) return { ok: false as const, reason: 'task_pr_unavailable' };
    if (pr.url !== handoff.prRef.url) return { ok: false as const, reason: 'task_pr_mismatch' };
    if (pr.state !== 'merged') return { ok: false as const, reason: 'task_pr_not_merged' };
    const merge = await readVerifiedMergeCommit(pr, sessionId, returnedHeadSha, evidence);
    if (!merge.ok) return merge;
    mergeCommitSha = merge.mergeCommitSha;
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
