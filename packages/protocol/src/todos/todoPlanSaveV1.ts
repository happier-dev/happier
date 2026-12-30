import type { z } from 'zod/mini';
import { ACCOUNT_KV_MUTATION_BATCH_MAX } from '../account/accountJsonKv.js';
import type { InternalTaskPlanChangedSchema, InternalTaskPlanCreateAppliedSchema, InternalTaskPlanCreateInputSchema, InternalTaskScope } from '../actions/internalTaskActions.js';
import { computeCanonicalDomainSeparatedDigest } from '../crypto/canonicalDigest.js';
import { retainStoredFields } from '../json/retainStoredFields.js';
import type { PlanOutputTaskV1 } from '../messages/structured/planOutputV1.js';
import { TaskResourceClientErrorV1, type TaskResourceClientV1 } from './taskResourceClientV1.js';
import type { AccountJsonKvCollectionPort, AccountJsonKvMutation } from './todoActionOperationsV1.js';
import { createTodoItemV1, TodoIndexV1StoredSchema, TodoItemV1StoredSchema, type TodoItemV1 } from './todoSessionLinkV1.js';

type TodoPlan = z.infer<typeof InternalTaskPlanCreateInputSchema>['plan'];
type TodoPlanSaveOutput = z.infer<typeof InternalTaskPlanCreateAppliedSchema> | z.infer<typeof InternalTaskPlanChangedSchema>
  | { status: 'refused' | 'uncertain'; reason: string };

/** The look-up's ids travel in the request line. Fifty keep it below 8 KB, where common proxies refuse a longer one. */
const LOOK_UP_IDS_PER_REQUEST = 50;

/** Only the authored work counts. The agent's own ids stand in it as positions, because a second offer renames them. */
function digestTodoPlan(tasks: readonly PlanOutputTaskV1[]): string {
  const positions = new Map(tasks.map(({ id }, position) => [id, position]));
  return computeCanonicalDomainSeparatedDigest('happier.task.plan.authored.v1', [JSON.stringify(tasks.map(task => [
    task.title, task.details ?? null,
    [...new Set(task.blockedBy)].map(id => positions.get(id)!).sort((a, b) => a - b),
    task.baseFromTaskId === undefined ? null : positions.get(task.baseFromTaskId)!,
  ]))]);
}

/** The same offer always leads to the same Tasks, on every device and after a lost reply. */
function addressTodoPlan({ sessionId, source, tasks, copy }: TodoPlan) {
  const digest = digestTodoPlan(tasks);
  const rootId = `plan-${computeCanonicalDomainSeparatedDigest('happier.task.plan.root.v1',
    [sessionId, source.kind, source.id, ...(copy ? [digest] : [])])}`;
  const jobTaskId = tasks.length > 1 ? rootId : undefined;
  const taskIds = jobTaskId === undefined ? [rootId] : tasks.map((_task, position) =>
    `plan-${computeCanonicalDomainSeparatedDigest('happier.task.plan.part.v1', [rootId, 'task', String(position)])}`);
  return { digest, rootId, jobTaskId, taskIds, ids: jobTaskId === undefined ? taskIds : [rootId, ...taskIds] };
}
type TodoPlanAddress = ReturnType<typeof addressTodoPlan>;

function buildTodoPlanRows(plan: TodoPlan, address: TodoPlanAddress, createdBy: string, now: number): TodoItemV1[] {
  const { rootId, jobTaskId, taskIds, digest } = address;
  const idOf = new Map(plan.tasks.map(({ id }, position) => [id, taskIds[position]!]));
  const rows = plan.tasks.map((task, position): TodoItemV1 => ({
    ...createTodoItemV1({ id: taskIds[position]!, title: task.title, createdBy,
      ...(jobTaskId === undefined ? {} : { parentId: jobTaskId }),
      ...(task.details === undefined ? {} : { notes: task.details }),
      ...(task.blockedBy === undefined ? {} : { blockedBy: task.blockedBy.map(id => idOf.get(id)!) }) }, now),
    ...(task.baseFromTaskId === undefined ? {} : { planWorker: { baseFromTaskId: idOf.get(task.baseFromTaskId)! } }),
  }));
  if (jobTaskId !== undefined) rows.unshift(createTodoItemV1({ id: rootId, title: plan.title ?? plan.tasks[0]!.title, group: true, createdBy }, now));
  const [root, ...children] = rows;
  return [{ ...root!, title: plan.copy ? `${root!.title} (2)` : root!.title,
    planOrigin: { sessionId: plan.sessionId, source: plan.source, digest } }, ...children];
}

/**
 * Saves a proposed plan, or only looks it up. The committed Tasks are the receipt: whoever saves the same offer
 * again gets them back as they are now, and a Task or job that was deleted is never made a second time.
 */
export async function executeTodoPlanSaveV1({ plan, lookUpOnly, scope, port, resources, requireCurrent, validate, mutate }: Readonly<{
  plan: TodoPlan; lookUpOnly: boolean; scope: InternalTaskScope; port: AccountJsonKvCollectionPort;
  resources: Pick<TaskResourceClientV1, 'list'> | null; requireCurrent: () => void;
  /** The Task owner's graph check: the reason these new rows are refused, if any. */
  validate: (rows: readonly TodoItemV1[]) => string | undefined; mutate: AccountJsonKvCollectionPort['mutate'];
}>): Promise<TodoPlanSaveOutput> {
  if (plan.tasks.length === 0) return { status: 'refused', reason: 'invalid_input' };
  const address = addressTodoPlan(plan);
  // The job, its Tasks and their private order share the existing atomic KV request.
  if (!lookUpOnly && address.ids.length + 1 > ACCOUNT_KV_MUTATION_BATCH_MAX) return { status: 'refused', reason: 'task_plan_batch_too_large' };

  const applied = (exists: (taskId: string) => boolean): TodoPlanSaveOutput => ({ status: 'plan_applied', scope,
    ...(address.jobTaskId === undefined ? {} : { jobTaskId: address.jobTaskId }),
    tasks: plan.tasks.flatMap(({ id }, position) => {
      const taskId = address.taskIds[position]!;
      return exists(taskId) ? [{ planTaskId: id, taskId }] : [];
    }) });

  /** The Tasks that exist, null where the content wasn't opened. One shared with others has its own key, which only the Task resource opens. */
  const readTasks = async (): Promise<ReadonlyMap<string, TodoItemV1 | null>> => {
    if (resources) {
      try {
        const requests = [];
        for (let start = 0; start < address.ids.length; start += LOOK_UP_IDS_PER_REQUEST) {
          requests.push(resources.list({ selection: { kind: 'ids', tasks: address.ids.slice(start, start + LOOK_UP_IDS_PER_REQUEST)
            .map(taskId => ({ ownerAccountId: scope.accountId, taskId })) } }));
        }
        return new Map((await Promise.all(requests)).flatMap(({ tasks, unavailableTasks }) => [
          ...tasks.map(({ todo }) => [todo.id, todo] as const), ...unavailableTasks.map(({ taskId }) => [taskId, null] as const),
        ]));
      } catch (error) {
        if (!(error instanceof TaskResourceClientErrorV1)
          || (error.code !== 'task_resource_unsupported' && error.code !== 'task_selection_unsupported')) throw error;
      }
    }
    const keys = address.ids.map(id => `todo.${id}`);
    const rows = await port.readMany?.(keys) ?? new Map(await Promise.all(keys.map(async key => [key, await port.read(key)] as const)));
    return new Map(address.ids.flatMap(id => {
      const value = rows.get(`todo.${id}`)?.value ?? null;
      return value === null ? [] : [[id, id === address.rootId ? TodoItemV1StoredSchema.parse(value) : null] as const];
    }));
  };
  /** What an earlier save left behind, or null when nothing shows that there was one. */
  const readCommitted = async (): Promise<TodoPlanSaveOutput | null> => {
    const tasks = await readTasks();
    requireCurrent();
    const root = tasks.get(address.rootId);
    // Home doesn't show deleted rows. A Task without its job proves that the job was there.
    if (root === undefined) return tasks.size > 0 ? { status: 'refused', reason: 'task_plan_deleted' } : null;
    if (root === null) return { status: 'refused', reason: 'task_content_unavailable' };
    if (root.planOrigin?.digest !== address.digest) return { status: 'refused', reason: 'task_plan_changed', jobTaskId: address.rootId };
    return applied(taskId => tasks.has(taskId));
  };

  if (lookUpOnly) return await readCommitted() ?? { status: 'refused', reason: 'task_plan_not_saved' };
  for (let attempt = 0; attempt < 2; attempt++) {
    const [committed, indexRow] = await Promise.all([readCommitted(), port.read('todo.index')]);
    requireCurrent();
    if (committed) return committed;
    const index = indexRow.value === null ? { undoneOrder: [], completedOrder: [] } : TodoIndexV1StoredSchema.parse(indexRow.value);
    const rows = buildTodoPlanRows(plan, address, scope.accountId, Date.now());
    const reason = validate(rows);
    if (reason) return { status: 'refused', reason };
    const mutations: AccountJsonKvMutation[] = rows.map(todo => ({ key: `todo.${todo.id}`, value: todo, version: -1 }));
    mutations.push({ key: 'todo.index', version: indexRow.version,
      value: retainStoredFields(indexRow.value, index, { ...index, undoneOrder: [...index.undoneOrder, ...address.ids] }) });
    const written = await mutate(mutations);
    if (written.success) {
      const keys = new Set(written.results.map(row => row.key));
      return mutations.every(row => keys.has(row.key)) ? applied(() => true) : { status: 'uncertain', reason: 'task_receipt_incomplete' };
    }
    // One of these Tasks exists or did: another save won, or the job was deleted since.
    if (written.errors.some(row => row.key !== 'todo.index')) return await readCommitted() ?? { status: 'refused', reason: 'task_plan_deleted' };
  }
  return { status: 'refused', reason: 'task_conflict' };
}
