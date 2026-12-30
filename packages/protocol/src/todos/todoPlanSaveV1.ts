import type { z } from 'zod/mini';
import type { InternalTaskPlanChangedSchema, InternalTaskPlanCreateAppliedSchema, InternalTaskPlanCreateInputSchema, InternalTaskScope } from '../actions/internalTaskActions.js';
import { computeCanonicalDomainSeparatedDigest } from '../crypto/canonicalDigest.js';
import { retainStoredFields } from '../json/retainStoredFields.js';
import type { PlanOutputTaskV1 } from '../messages/structured/planOutputV1.js';
import { TaskResourceClientErrorV1, type TaskResourceClientV1 } from './taskResourceClientV1.js';
import type { AccountJsonKvCollectionPort, AccountJsonKvMutation } from './todoActionOperationsV1.js';
import { bindTodoClaimV1, createTodoItemV1, TodoIndexV1StoredSchema, TodoItemV1StoredSchema, type TodoItemV1 } from './todoSessionLinkV1.js';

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
function addressTodoPlan({ sessionId, source, tasks, copy, joins }: TodoPlan) {
  const digest = digestTodoPlan(tasks);
  const rootId = joins === undefined
    ? `plan-${computeCanonicalDomainSeparatedDigest('happier.task.plan.root.v1', [sessionId, source.kind, source.id, ...(copy ? [digest] : [])])}`
    : `plan-${computeCanonicalDomainSeparatedDigest('happier.task.plan.joined-job.v1', [joins, 'job'])}`;
  const jobTaskId = joins !== undefined || tasks.length > 1 ? rootId : undefined;
  const firstNewPosition = joins === undefined ? 0 : 1;
  const taskIds = jobTaskId === undefined ? [rootId] : tasks.map((_task, position) =>
    `plan-${computeCanonicalDomainSeparatedDigest('happier.task.plan.part.v1', [rootId, 'task', String(firstNewPosition + position)])}`);
  const ids = jobTaskId === undefined ? taskIds : [rootId, ...taskIds, ...(joins === undefined ? [] : [joins])];
  return { digest, rootId, jobTaskId, taskIds, ids };
}
type TodoPlanAddress = ReturnType<typeof addressTodoPlan>;

function buildTodoPlanRows(plan: TodoPlan, address: TodoPlanAddress, createdBy: string, now: number,
  origin?: TodoItemV1['planOrigin']): TodoItemV1[] {
  const { rootId, jobTaskId, taskIds, digest } = address;
  const idOf = new Map(plan.tasks.map(({ id }, position) => [id, taskIds[position]!]));
  const rows = plan.tasks.map((task, position): TodoItemV1 => {
    const work = task.work;
    const todo: TodoItemV1 = {
      ...createTodoItemV1({ id: taskIds[position]!, title: task.title, createdBy,
        ...(jobTaskId === undefined ? {} : { parentId: jobTaskId }),
        ...(task.details === undefined ? {} : { notes: task.details }),
        ...(task.blockedBy === undefined ? {} : { blockedBy: task.blockedBy.map(id => idOf.get(id)!) }),
        ...(work?.state === 'returned' ? { state: 'ready_for_review' } : {}),
      }, now),
      ...(task.baseFromTaskId === undefined ? {} : { planWorker: { baseFromTaskId: idOf.get(task.baseFromTaskId)! } }),
    };
    if (work === undefined) return todo;
    if (work.state === 'working') return bindTodoClaimV1(todo, work.attempt, now);
    const { state: _state, attempt, ...result } = work;
    const { sessionId, runId } = attempt;
    return { ...todo, ...result, assignee: { kind: 'session', sessionId }, settledClaim: { attempt },
      ...(runId === undefined ? {} : { runLink: { sessionId, runId } }) };
  });
  if (jobTaskId !== undefined) rows.unshift(createTodoItemV1({ id: rootId, title: plan.title ?? plan.tasks[0]!.title, group: true, createdBy }, now));
  const [root, ...children] = rows;
  return [{ ...root!, title: plan.copy ? `${root!.title} (2)` : root!.title,
    planOrigin: { sessionId: origin?.sessionId ?? plan.sessionId, source: origin?.source ?? plan.source, digest } }, ...children];
}

type PlanReadRow = Readonly<{ todo: TodoItemV1; storedTodo: unknown; version: number; hasTaskKey: boolean }>;

/**
 * Saves a proposed plan, or only looks it up. The committed Tasks are the receipt: whoever saves the same offer
 * again gets them back as they are now, and a Task or job that was deleted is never made a second time.
 */
export async function executeTodoPlanSaveV1({ plan, lookUpOnly, scope, port, resources, requireCurrent, validate, mutate }: Readonly<{
  plan: TodoPlan; lookUpOnly: boolean; scope: InternalTaskScope; port: AccountJsonKvCollectionPort;
  resources: Pick<TaskResourceClientV1, 'list'> | null; requireCurrent: () => void;
  /** The Task owner's graph check: the reason these new rows are refused, if any. */
  validate: (rows: readonly TodoItemV1[], joined?: TodoItemV1) => string | undefined; mutate: AccountJsonKvCollectionPort['mutate'];
}>): Promise<TodoPlanSaveOutput> {
  if (plan.tasks.length === 0 || (plan.joins !== undefined && plan.copy)) return { status: 'refused', reason: 'invalid_input' };
  const address = addressTodoPlan(plan);

  const applied = (exists: (taskId: string) => boolean): TodoPlanSaveOutput => ({ status: 'plan_applied', scope,
    ...(address.jobTaskId === undefined ? {} : { jobTaskId: address.jobTaskId }),
    tasks: plan.tasks.flatMap(({ id }, position) => {
      const taskId = address.taskIds[position]!;
      return exists(taskId) ? [{ planTaskId: id, taskId }] : [];
    }) });

  /** Only the Task resource can open rows sealed with a Task key. */
  const readTasks = async (): Promise<ReadonlyMap<string, PlanReadRow | 'unavailable' | 'deleted'>> => {
    if (resources) {
      try {
        const requests = [];
        for (let start = 0; start < address.ids.length; start += LOOK_UP_IDS_PER_REQUEST) {
          requests.push(resources.list({ ownerAccountId: scope.accountId, selection: { kind: 'ids',
            tasks: address.ids.slice(start, start + LOOK_UP_IDS_PER_REQUEST).map(taskId => ({ ownerAccountId: scope.accountId, taskId })) } }));
        }
        return new Map<string, PlanReadRow | 'unavailable'>((await Promise.all(requests)).flatMap(({ tasks, unavailableTasks }) => [
          ...tasks.map(({ todo, storedTodo, resource, dataKey }) =>
            [todo.id, { todo, storedTodo, version: resource.version, hasTaskKey: dataKey !== null }] as const),
          ...unavailableTasks.map(({ taskId }) => [taskId, 'unavailable'] as const),
        ]));
      } catch (error) {
        if (!(error instanceof TaskResourceClientErrorV1)
          || (error.code !== 'task_resource_unsupported' && error.code !== 'task_selection_unsupported')) throw error;
      }
    }
    const keys = address.ids.map(id => `todo.${id}`);
    const rows = await port.readMany?.(keys) ?? new Map(await Promise.all(keys.map(async key => [key, await port.read(key)] as const)));
    const found = new Map<string, PlanReadRow | 'unavailable' | 'deleted'>();
    for (const id of address.ids) {
      const row = rows.get(`todo.${id}`);
      if (row === undefined) continue;
      if (row.value === null) {
        if (row.version >= 0) found.set(id, 'deleted');
        continue;
      }
      const parsed = TodoItemV1StoredSchema.safeParse(row.value);
      found.set(id, parsed.success && parsed.data.id === id
        ? { todo: parsed.data, storedTodo: row.value, version: row.version, hasTaskKey: false } : 'unavailable');
    }
    return found;
  };
  /** A committed job is the receipt, even if somebody has since removed one of its parts. */
  const inspectSave = async (): Promise<{ outcome: TodoPlanSaveOutput } | { joined?: PlanReadRow }> => {
    const tasks = await readTasks();
    requireCurrent();
    const root = tasks.get(address.rootId);
    if (root === 'unavailable') return { outcome: { status: 'refused', reason: 'task_content_unavailable' } };
    if (root !== undefined && root !== 'deleted') {
      if (root.todo.planOrigin?.digest !== address.digest) {
        return { outcome: { status: 'refused', reason: 'task_plan_changed', jobTaskId: address.rootId } };
      }
      return { outcome: applied(taskId => tasks.has(taskId) && tasks.get(taskId) !== 'deleted') };
    }
    const joined = plan.joins === undefined ? undefined : tasks.get(plan.joins);
    // Home can hide tombstones. A saved part keeps its ID even if deleting the job moves it up.
    if (root === 'deleted' || address.taskIds.some(id => tasks.has(id))
      || (typeof joined === 'object' && joined.todo.parentId === address.rootId)) {
      return { outcome: { status: 'refused', reason: 'task_plan_deleted' } };
    }
    if (plan.joins === undefined) return {};
    if (joined === undefined || joined === 'deleted') return { outcome: { status: 'refused', reason: 'task_join_deleted' } };
    if (joined === 'unavailable') return { outcome: { status: 'refused', reason: 'task_content_unavailable' } };
    if (joined.todo.parentId !== undefined) return { outcome: { status: 'refused', reason: 'task_join_already_parented' } };
    if (joined.todo.group) return { outcome: { status: 'refused', reason: 'task_join_group' } };
    if (joined.hasTaskKey) return { outcome: { status: 'refused', reason: 'task_join_shared_encrypted' } };
    return { joined };
  };

  if (lookUpOnly) {
    const inspected = await inspectSave();
    return 'outcome' in inspected ? inspected.outcome : { status: 'refused', reason: 'task_plan_not_saved' };
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    const [inspected, indexRow] = await Promise.all([inspectSave(), port.read('todo.index')]);
    requireCurrent();
    if ('outcome' in inspected) return inspected.outcome;
    const { joined } = inspected;
    const index = indexRow.value === null ? { undoneOrder: [], completedOrder: [] } : TodoIndexV1StoredSchema.parse(indexRow.value);
    const rows = buildTodoPlanRows(plan, address, scope.accountId, Date.now(), joined?.todo.planOrigin);
    const joinedPart = joined && { ...joined.todo, parentId: address.rootId };
    const reason = validate(joinedPart ? [...rows, joinedPart] : rows, joined?.todo);
    if (reason) return { status: 'refused', reason };
    const mutations: AccountJsonKvMutation[] = rows.map(todo => ({ key: `todo.${todo.id}`, value: todo, version: -1 }));
    let undoneOrder = [...index.undoneOrder, ...address.ids];
    if (joined && joinedPart) {
      mutations.push({ key: `todo.${joinedPart.id}`, version: joined.version,
        value: retainStoredFields(joined.storedTodo, joined.todo, joinedPart) });
      undoneOrder = [...index.undoneOrder.filter(id => id !== joinedPart.id), address.rootId,
        ...(joinedPart.done ? [] : [joinedPart.id]), ...address.taskIds];
    }
    mutations.push({ key: 'todo.index', version: indexRow.version,
      value: retainStoredFields(indexRow.value, index, { ...index, undoneOrder }) });
    const written = await mutate(mutations);
    if (written.success) {
      const keys = new Set(written.results.map(row => row.key));
      return mutations.every(row => keys.has(row.key)) ? applied(() => true) : { status: 'uncertain', reason: 'task_receipt_incomplete' };
    }
    const conflictingTasks = written.errors.filter(row => row.key !== 'todo.index');
    if (conflictingTasks.length > 0) {
      const latest = await inspectSave();
      if ('outcome' in latest) return latest.outcome;
      // A new key conflicted and now reads absent: Home has its tombstone.
      const editedOriginal = latest.joined && conflictingTasks.every(row => row.key === `todo.${latest.joined?.todo.id}`);
      return { status: 'refused', reason: editedOriginal ? 'task_conflict' : 'task_plan_deleted' };
    }
  }
  return { status: 'refused', reason: 'task_conflict' };
}
