import { readTodoPlanOriginSessionIdV1 } from './todoSessionLinkV1.js';
import type { InternalTaskScope } from '../actions/internalTaskActions.js';
import type { WorkSpendingLimitCheckV1 } from '../usage/workSpendingLimitV1.js';
import { indexTodoChildrenV1, readTodoDescendantIdsV1, type TaskGraphInventory } from './todoReadinessGraphV1.js';
import type { TaskResourceAddressV1 } from './taskResourceV1.js';
import { readTodoLeadSessionIdV1, type TodoAcceptanceActorV1, type TodoItemV1 } from './todoSessionLinkV1.js';
import { digestTodoWorkerSessionIdV1 } from './todoWorkerSessionDigestV1.js';
import type { VersionedTodoV1 } from './todoRemovalV1.js';

export type TodoWorkSpendingPortV1 = Readonly<{
  check: WorkSpendingLimitCheckV1;
  notice: (notice: Readonly<{
    scope: InternalTaskScope; job: VersionedTodoV1; response: 'ask' | 'tell';
  }>) => Promise<void>;
}>;

export function isTodoWorkSpendingTakerV1(author: TodoAcceptanceActorV1 | undefined): boolean {
  return author?.kind === 'session' || author?.kind === 'workflowRun';
}

export function readTodoWorkSpendingLimitToCheckV1(todo: TodoItemV1) {
  const limit = todo.workSpendingLimit;
  return todo.hold !== undefined || (limit?.response === 'tell' && todo.workSpendingLimitReachedAt !== undefined)
    ? undefined : limit;
}

function jobMembers(job: TodoItemV1, scope: InternalTaskScope, inventory: TaskGraphInventory) {
  const owned = inventory.rows.filter(row => row.ownerAccountId === scope.accountId);
  const descendants = readTodoDescendantIdsV1(job.id, indexTodoChildrenV1(owned));
  const leadSessionId = readTodoLeadSessionIdV1(job);
  const originSessionId = readTodoPlanOriginSessionIdV1(job.planOrigin);
  const workerSessionDigests = new Set(job.formerWorkers);
  const leadSessionIds = new Set<string>();
  if (originSessionId !== undefined) leadSessionIds.add(originSessionId);
  // An owner handover records its destination in the job history. A recipient's handover does not.
  const omitsCurrentLead = leadSessionId !== null && leadSessionId !== originSessionId
    && !workerSessionDigests.has(digestTodoWorkerSessionIdV1(leadSessionId));
  if (leadSessionId !== null && !omitsCurrentLead) leadSessionIds.add(leadSessionId);
  const members = new Set(leadSessionIds);
  let omitsOtherAccounts = omitsCurrentLead || inventory.unavailable.some(address => address.ownerAccountId === scope.accountId);
  for (const { todo } of owned) {
    if (todo.group) continue;
    if (!descendants.has(todo.id) && (job.group || todo.id !== job.id)) continue;
    for (const [id, link] of Object.entries(todo.linkedSessions ?? {})) {
      if (link.session && (link.session.serverId !== scope.serverId || link.session.accountId !== scope.accountId)) {
        omitsOtherAccounts = true;
        continue;
      }
      members.add(link.session?.sessionId ?? id);
    }
    for (const digest of todo.formerWorkers ?? []) workerSessionDigests.add(digest);
    if (todo.attemptBinding) workerSessionDigests.add(digestTodoWorkerSessionIdV1(todo.attemptBinding.sessionId));
    if (todo.settledClaim) workerSessionDigests.add(digestTodoWorkerSessionIdV1(todo.settledClaim.attempt.sessionId));
  }
  return { members: [...members].map(sessionId => ({ kind: 'session' as const, sessionId })), leadSessionIds: [...leadSessionIds], workerSessionDigests: [...workerSessionDigests], omitsOtherAccounts };
}

export async function applyTodoWorkSpendingLimitV1(input: Readonly<{
  scope: InternalTaskScope; job: VersionedTodoV1; port: TodoWorkSpendingPortV1;
  intent: 'observe' | 'take';
  membership: () => Promise<TaskGraphInventory | undefined>;
  save: (next: TodoItemV1) => Promise<Readonly<{ saved: boolean; job?: VersionedTodoV1 }>>;
  requireCurrent: () => void;
}>): Promise<
  | { status: 'proceed' }
  | { status: 'limit_not_known_here'; job: TaskResourceAddressV1 }
  | { status: 'conflict' }
  | { status: 'changed'; job: VersionedTodoV1 }
> {
  const { scope, job, port } = input;
  if (job.todo.hold !== undefined) return { status: 'changed', job };
  const limit = readTodoWorkSpendingLimitToCheckV1(job.todo);
  if (!limit) return { status: 'proceed' };
  const inventory = await input.membership();
  if (!inventory) return { status: 'proceed' };
  const membership = jobMembers(job.todo, scope, inventory);
  let result;
  try {
    result = await port.check({ limit, requester: scope, ...membership });
  } catch {
    return { status: 'proceed' };
  } finally {
    input.requireCurrent();
  }
  if (result.status === 'limit_not_known_here') {
    return { status: result.status, job: { ownerAccountId: scope.accountId, taskId: job.todo.id } };
  }
  if (result.status !== 'reached') return { status: 'proceed' };
  if (limit.response !== 'tell' && job.todo.workSpendingLimitReachedAt !== undefined) {
    const { amount, bound } = result;
    const allowed = job.todo.workSpendingAllowedAmount;
    if (allowed !== undefined && (allowed === amount || (bound === 'at_least' && amount < allowed))) {
      return { status: 'proceed' };
    }
    if (allowed === undefined) {
      if (input.intent === 'observe') return { status: 'proceed' };
      const committed = await input.save({ ...job.todo, updatedAt: Date.now(), workSpendingAllowedAmount: amount });
      // A concurrent Take can save the same allowance, or a hold can take precedence.
      if (!committed.job || (!committed.saved && !committed.job.todo.hold
        && committed.job.todo.workSpendingAllowedAmount !== amount)) return { status: 'conflict' };
      return { status: 'changed', job: committed.job };
    }
  }
  const at = Date.now();
  const next = { ...job.todo, updatedAt: at, workSpendingLimitReachedAt: at,
    ...(limit.response === 'tell' ? {} : { hold: { at, by: { kind: 'person' as const, accountId: scope.accountId } } }) };
  delete next.workSpendingAllowedAmount;
  const committed = await input.save(next);
  if (!committed.job || (limit.response !== 'tell' && !committed.saved && !committed.job.todo.hold)) {
    return { status: 'conflict' };
  }
  if (committed.saved && limit.response !== 'pause') {
    await port.notice({ scope, job: committed.job, response: limit.response }).catch(() => undefined);
  }
  return { status: 'changed', job: committed.job };
}

/** Both hosts submit through the Account's existing notice delivery. */
export function todoWorkSpendingNoticeV1({ job, response }: Parameters<TodoWorkSpendingPortV1['notice']>[0]) {
  const title = 'Work spending limit reached';
  const message = response === 'ask'
    ? `${job.todo.title} reached its spending limit. Allow new work to continue.`
    : `${job.todo.title} reached its spending limit. Work can continue.`;
  return { title, message, ...(response === 'ask' ? { allowTaskWork: { taskId: job.todo.id, expectedVersion: job.version } } : {}) };
}
