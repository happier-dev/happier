import type { TodoItemV1 } from './todoSessionLinkV1.js';
import { buildTaskAddressKeyV1, readTaskBlockerAddressV1 } from './taskResourceV1.js';

type GraphTodo = Pick<TodoItemV1, 'id' | 'parentId' | 'blockedBy' | 'group' | 'attemptBinding' | 'done' | 'state'>;
type TaskGraphRow = Readonly<{ ownerAccountId: string; todo: GraphTodo }>;

export function blockerKey(blocker: NonNullable<TodoItemV1['blockedBy']>[number], ownerAccountId: string): string {
  const address = readTaskBlockerAddressV1(blocker, ownerAccountId);
  return address ? buildTaskAddressKeyV1(address) : JSON.stringify(blocker);
}

function addedTodoBlockers(previous: GraphTodo | null, next: GraphTodo, ownerAccountId: string) {
  const before = new Set(previous?.blockedBy?.map(blocker => blockerKey(blocker, ownerAccountId)));
  return (next.blockedBy ?? []).filter(blocker => !before.has(blockerKey(blocker, ownerAccountId)));
}

export function addsTodoGraphEdgesV1(previous: GraphTodo | null, todo: GraphTodo, ownerAccountId: string) {
  return (todo.parentId !== undefined && todo.parentId !== previous?.parentId)
    || (todo.group === true && !previous?.group) || addedTodoBlockers(previous, todo, ownerAccountId).length > 0;
}

/** Compare only new edges, so a pre-existing cycle never prevents a repair. */
export function validateTodoGraphV1(existing: readonly TaskGraphRow[], changes: readonly TaskGraphRow[], revision?: Readonly<{
  ownerAccountId: string; removed: ReadonlySet<string>; missing: readonly string[];
}>) {
  const parentAddress = ({ ownerAccountId, todo }: TaskGraphRow) => todo.parentId === undefined
    ? undefined : { ownerAccountId, taskId: todo.parentId };
  const keyOf = ({ ownerAccountId, todo }: TaskGraphRow) => buildTaskAddressKeyV1({ ownerAccountId, taskId: todo.id });
  const before = new Map(existing.map(row => [keyOf(row), row]));
  const after = new Map(before);
  for (const row of changes) after.set(keyOf(row), row);
  if (revision) {
    const key = (taskId: string) => buildTaskAddressKeyV1({ ownerAccountId: revision.ownerAccountId, taskId });
    const missing = new Set(revision.missing.map(key));
    for (const taskId of revision.removed) {
      const removed = key(taskId);
      after.delete(removed);
      missing.add(removed);
    }
    if (missing.size > 0) {
      for (const row of after.values()) {
        const references = [parentAddress(row), ...(row.todo.blockedBy ?? [])
          .map(blocker => readTaskBlockerAddressV1(blocker, row.ownerAccountId))];
        const absent = references.find(address => address && missing.has(buildTaskAddressKeyV1(address)));
        if (absent) return { reason: 'task_plan_reference_missing' as const, taskId: row.todo.id, referencedTaskId: absent.taskId };
      }
    }
  }
  const walkAncestors = (row: TaskGraphRow, rows: ReadonlyMap<string, TaskGraphRow>, visit: (ancestor: TaskGraphRow) => void) => {
    const seen = new Set([keyOf(row)]);
    let address = parentAddress(row);
    while (address) {
      const key = buildTaskAddressKeyV1(address);
      if (seen.has(key)) return key;
      seen.add(key);
      const parent = rows.get(key);
      if (!parent) break;
      visit(parent);
      address = parentAddress(parent);
    }
    return undefined;
  };
  for (const row of changes) {
    const key = keyOf(row);
    const previous = before.get(key);
    if (row.todo.parentId === previous?.todo.parentId) continue;
    const repeated = walkAncestors(row, after, () => undefined);
    if (repeated !== undefined) return { reason: repeated === key && previous ? 'task_parent_cycle' : 'task_dependency_cycle' };
  }
  const edges = (rows: ReadonlyMap<string, TaskGraphRow>) => {
    const waits = new Map<string, Set<string>>();
    const effective = new Map<string, Set<string>>();
    for (const key of rows.keys()) waits.set(key, new Set());
    for (const [key, row] of rows) {
      const blockers = new Set<string>();
      const addBlockers = ({ todo, ownerAccountId }: TaskGraphRow) => {
        for (const blocker of todo.blockedBy ?? []) {
          blockers.add(blockerKey(blocker, ownerAccountId));
          const address = readTaskBlockerAddressV1(blocker, ownerAccountId);
          if (address) waits.get(key)!.add(buildTaskAddressKeyV1(address));
        }
      };
      addBlockers(row);
      walkAncestors(row, rows, ancestor => {
        addBlockers(ancestor);
        if (ancestor.todo.group) waits.get(keyOf(ancestor))!.add(key);
      });
      effective.set(key, blockers);
    }
    return { waits, effective };
  };
  const previous = edges(before);
  const proposed = edges(after);
  for (const [key, { todo }] of before) {
    if (todo.group || (!todo.attemptBinding && !todo.done && todo.state !== 'started' && todo.state !== 'ready_for_review')) continue;
    const prior = previous.effective.get(key)!;
    const effective = proposed.effective.get(key);
    if (effective && [...effective].some(blocker => !prior.has(blocker))) return { reason: 'task_blocker_added_after_start' };
  }
  const reaches = (from: string, to: string) => {
    const pending = [from];
    const seen = new Set<string>();
    while (pending.length > 0) {
      const id = pending.pop()!;
      if (id === to) return true;
      if (seen.has(id)) continue;
      seen.add(id);
      for (const next of proposed.waits.get(id) ?? []) pending.push(next);
    }
    return false;
  };
  for (const [id, proposedEdges] of proposed.waits) {
    const existingEdges = previous.waits.get(id);
    for (const blocker of proposedEdges) {
      if (!existingEdges?.has(blocker) && reaches(blocker, id)) return { reason: 'task_dependency_cycle' };
    }
  }
  return undefined;
}
