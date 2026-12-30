import type { InternalTaskGraphPreviewV1 } from '../actions/internalTaskActions.js';
import { computeCanonicalDomainSeparatedDigest } from '../crypto/canonicalDigest.js';
import { buildTaskAddressKeyV1, readTaskBlockerAddressV1, type TaskResourceAddressV1 } from './taskResourceV1.js';
import { readTodoReadinessGraphV1, type TaskGraphRow } from './todoReadinessGraphV1.js';
import { resolveTodoStateV1, type TodoItemV1 } from './todoSessionLinkV1.js';

export type VersionedTodoV1 = Readonly<{ todo: TodoItemV1; version: number }>;
type Blocker = NonNullable<TodoItemV1['blockedBy']>[number];

const byId = (a: VersionedTodoV1, b: VersionedTodoV1) => a.todo.id < b.todo.id ? -1 : a.todo.id > b.todo.id ? 1 : 0;

function indexChildren(rows: Iterable<VersionedTodoV1>) {
  const children = new Map<string, string[]>();
  for (const { todo } of rows) {
    if (todo.parentId === undefined) continue;
    const siblings = children.get(todo.parentId) ?? [];
    siblings.push(todo.id);
    children.set(todo.parentId, siblings);
  }
  return children;
}

function descendantsOf(id: string, children: ReadonlyMap<string, readonly string[]>) {
  const seen = new Set([id]);
  const pending = [...children.get(id) ?? []];
  while (pending.length > 0) {
    const child = pending.pop()!;
    if (seen.has(child)) continue;
    seen.add(child);
    pending.push(...children.get(child) ?? []);
  }
  seen.delete(id);
  return seen;
}

async function previewGraphChange(
  ownerAccountId: string,
  current: VersionedTodoV1,
  before: readonly VersionedTodoV1[],
  after: readonly VersionedTodoV1[],
  affected: readonly VersionedTodoV1[],
  children: number,
  operation: readonly [kind: 'delete'] | readonly [kind: 'move', parentId: string | null],
  unavailable: readonly TaskResourceAddressV1[],
  other: readonly TaskGraphRow[],
  completeOwnerAccountId: string,
  readinessMayChange: boolean,
  previousGraph?: Awaited<ReturnType<typeof readTodoReadinessGraphV1>>,
): Promise<InternalTaskGraphPreviewV1> {
  const parentId = operation[0] === 'delete' ? current.todo.parentId : operation[1];
  const parentRow = parentId == null ? undefined : before.find(row => row.todo.id === parentId);
  const parent = parentRow ? { taskId: parentRow.todo.id, title: parentRow.todo.title } : undefined;
  const incomplete = ownerAccountId !== completeOwnerAccountId || unavailable.some(row => row.ownerAccountId === ownerAccountId);
  const released: { taskId: string; title: string }[] = [];
  if (readinessMayChange) {
    const toGraphRows = (rows: readonly VersionedTodoV1[]) => rows.map(({ todo }) => ({ todo, ownerAccountId }));
    const previousRows = toGraphRows(before);
    const nextRows = toGraphRows(after);
    const [previous, next] = await Promise.all([
      previousGraph ?? readTodoReadinessGraphV1(previousRows, { rows: other, unavailable }, completeOwnerAccountId),
      readTodoReadinessGraphV1(nextRows, { rows: other, unavailable }, completeOwnerAccountId),
    ]);
    const previousById = new Map(previousRows.map(row => [row.todo.id, row]));
    for (const row of nextRows) {
      if (!row.todo.group && next.readiness(row).ready && !previous.readiness(previousById.get(row.todo.id)!).ready) {
        released.push({ taskId: row.todo.id, title: row.todo.title });
      }
    }
  }
  return {
    children, released,
    revision: computeCanonicalDomainSeparatedDigest('todo-graph-preview-v1', [
      ownerAccountId, JSON.stringify(operation), JSON.stringify([current.todo.id, current.version]), String(children),
      JSON.stringify(affected.map(({ todo, version }) => [todo.id, version, todo.parentId, todo.blockedBy, todo.hold])),
      JSON.stringify([released, current.todo.group, parent, incomplete]),
    ]),
    ...(current.todo.group ? { group: true as const } : {}),
    ...(parent ? { parent } : {}),
    ...(incomplete ? { incomplete: true as const } : {}),
  };
}

/** Plan the owner-side rewrite from materialized Tasks. The Home only sees CAS operands. */
export async function planTodoRemovalV1(
  ownerAccountId: string,
  inventory: readonly VersionedTodoV1[],
  deleted: VersionedTodoV1,
  unavailable: readonly TaskResourceAddressV1[],
  other: readonly TaskGraphRow[] = [],
) {
  const before = [...inventory].sort(byId);
  const after = new Map(before.filter(row => row.todo.id !== deleted.todo.id).map(row => [row.todo.id, row]));
  const children = before.filter(row => row.todo.parentId === deleted.todo.id && row.todo.id !== deleted.todo.id);
  const childIds = children.map(row => row.todo.id);
  const changed = new Set<string>();
  const ownBlockerId = (blocker: Blocker) => {
    const address = readTaskBlockerAddressV1(blocker, ownerAccountId);
    return address?.ownerAccountId === ownerAccountId ? address.taskId : undefined;
  };
  const keyOf = (blocker: Blocker) => {
    const address = readTaskBlockerAddressV1(blocker, ownerAccountId);
    return address ? buildTaskAddressKeyV1(address) : JSON.stringify(blocker);
  };
  const replace = (row: VersionedTodoV1, todo: TodoItemV1) => {
    after.set(todo.id, { ...row, todo });
    changed.add(todo.id);
  };
  for (const child of children) {
    const { parentId: _parent, ...rest } = child.todo;
    const todo: TodoItemV1 = rest;
    if (deleted.todo.parentId !== undefined) todo.parentId = deleted.todo.parentId;
    if (todo.hold === undefined && deleted.todo.hold !== undefined) todo.hold = deleted.todo.hold;
    replace(child, todo);
  }
  const waiters = [...after.values()].filter(row => row.todo.blockedBy?.some(blocker => ownBlockerId(blocker) === deleted.todo.id));
  for (const row of waiters) {
    const retained = new Map(row.todo.blockedBy!.filter(blocker => ownBlockerId(blocker) !== deleted.todo.id)
      .map(blocker => [keyOf(blocker), blocker]));
    replace(row, { ...row.todo, blockedBy: [...retained.values()] });
  }
  const previousGraph = childIds.length > 0 && deleted.todo.blockedBy?.length
    ? await readTodoReadinessGraphV1(before.map(({ todo }) => ({ todo, ownerAccountId })), { rows: other, unavailable }, ownerAccountId)
    : undefined;
  const inheritedWaits = previousGraph?.unfinishedBlockers({ todo: deleted.todo, ownerAccountId }) ?? [];
  if (childIds.length > 0 && (inheritedWaits.length > 0 || waiters.length > 0)) {
    const childrenByParent = indexChildren(after.values());
    if (inheritedWaits.length > 0) {
      const pending = [...childIds];
      const seen = new Set<string>();
      while (pending.length > 0) {
        const id = pending.pop()!;
        if (seen.has(id)) continue;
        seen.add(id);
        const row = after.get(id)!;
        const { todo } = row;
        const state = resolveTodoStateV1(todo);
        const active = todo.attemptBinding !== undefined || state === 'started';
        if (!todo.group && !active && state !== 'unstarted' && state !== 'backlog') {
          pending.push(...childrenByParent.get(id) ?? []);
          continue;
        }
        // Descendants inherit from this row. Active work keeps its claim and still waits on a later Take.
        const blockers = new Map((todo.blockedBy ?? []).map(blocker => [keyOf(blocker), blocker]));
        const previousCount = blockers.size;
        for (const blocker of inheritedWaits) {
          const blockerId = ownBlockerId(blocker);
          const key = keyOf(blocker);
          if (blockerId !== id && blockerId !== deleted.todo.id && !blockers.has(key)) blockers.set(key, blocker);
        }
        if (previousCount !== blockers.size) replace(row, { ...todo, blockedBy: [...blockers.values()] });
      }
    }
    for (const original of waiters) {
      const waiter = after.get(original.todo.id)!;
      const blockedBy = waiter.todo.blockedBy!;
      const existing = new Set(blockedBy.map(keyOf));
      const affected = descendantsOf(waiter.todo.id, childrenByParent);
      affected.add(waiter.todo.id);
      // A replacement is inherited by descendants too. Install candidates in a stable order and
      // retain each edge only when the replacement graph has no route back to a newly waiting Task.
      const reachesAffected = (id: string) => {
        const pending = [id];
        const seen = new Set<string>();
        while (pending.length > 0) {
          const next = pending.pop()!;
          if (affected.has(next)) return true;
          if (seen.has(next)) continue;
          seen.add(next);
          const todo = after.get(next)?.todo;
          if (!todo) continue;
          if (todo.group) pending.push(...descendantsOf(todo.id, childrenByParent));
          const ancestors = new Set<string>();
          let source: TodoItemV1 | undefined = todo;
          while (source && !ancestors.has(source.id)) {
            ancestors.add(source.id);
            for (const blocker of source.blockedBy ?? []) {
              const target = ownBlockerId(blocker);
              if (target !== undefined) pending.push(target);
            }
            source = source.parentId === undefined ? undefined : after.get(source.parentId)?.todo;
          }
        }
        return false;
      };
      for (const id of childIds) {
        if (!existing.has(keyOf(id)) && !reachesAffected(id)) blockedBy.push(id);
      }
    }
  }
  const changes = [...changed].map(id => after.get(id)!).sort(byId);
  const preview = await previewGraphChange(ownerAccountId, deleted, before, [...after.values()], changes, children.length,
    ['delete'], unavailable, other, ownerAccountId, changes.length > 0 || deleted.todo.parentId !== undefined, previousGraph);
  return { changes, preview, hasWaiters: waiters.length > 0 };
}

/** Show the descendants that travel with a move and the work that becomes ready. */
export async function previewTodoMoveV1(
  ownerAccountId: string,
  inventory: readonly VersionedTodoV1[],
  current: VersionedTodoV1,
  parentId: string | null,
  unavailable: readonly TaskResourceAddressV1[],
  other: readonly TaskGraphRow[],
  completeOwnerAccountId: string,
) {
  const before = [...inventory].sort(byId);
  const children = descendantsOf(current.todo.id, indexChildren(before));
  const { parentId: _parent, ...rest } = current.todo;
  const todo: TodoItemV1 = rest;
  if (parentId !== null) todo.parentId = parentId;
  const after = before.map(row => row.todo.id === todo.id ? { ...row, todo } : row);
  const affected = after.filter(row => row.todo.id === todo.id || children.has(row.todo.id));
  return previewGraphChange(ownerAccountId, current, before, after, affected, children.size,
    ['move', parentId], unavailable, other, completeOwnerAccountId, parentId !== (current.todo.parentId ?? null));
}
