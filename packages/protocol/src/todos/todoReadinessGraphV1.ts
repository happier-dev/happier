import { createTodoStateReaderV1, hasCompleteTodoMembershipV1, isTodoBlockerFinishedV1, resolveTodoReadinessV1, resolveTodoStateV1, todoGroupFollowsChildrenV1, type TodoItemV1 } from './todoSessionLinkV1.js';
import { buildTaskAddressKeyV1, readTaskBlockerAddressV1, type TaskResourceAddressV1 } from './taskResourceV1.js';
import type { InternalTaskStartBaseV1, InternalTaskStartChoiceV1 } from './todoStartV1.js';

import { isInternalTaskReferenceV1, sameTriageEntryReference, type TriageEntryRefV1 } from '../tasks/entryRefV1.js';

export type TodoOutsideBlockerReaderV1 = (
  refs: readonly TriageEntryRefV1[],
) => Promise<readonly ('open' | 'closed' | undefined)[]>;

function outsideBlockerKey(ref: TriageEntryRefV1): string {
  return JSON.stringify([ref.source.pluginId, ref.source.localId, ref.kindId, ref.collisionScope, ref.entryId]);
}

export type TaskGraphRow = Readonly<{ ownerAccountId: string; todo: TodoItemV1 }>;
export type TaskGraphInventory = Readonly<{
  rows: readonly TaskGraphRow[];
  unavailable: readonly TaskResourceAddressV1[];
}>;
type Hold = ReturnType<Parameters<typeof resolveTodoReadinessV1>[1]['hold']>;

function parentAddress({ todo, ownerAccountId }: TaskGraphRow) {
  return todo.parentId === undefined ? undefined : { ownerAccountId, taskId: todo.parentId };
}

type GraphSelection = (addresses: readonly TaskResourceAddressV1[]) => Promise<TaskGraphInventory>;

function canReadParent<T>(row: TaskGraphRow, viewerAccountId: string, isReadable: (address: TaskResourceAddressV1) => T): true | T {
  const parent = parentAddress(row);
  return row.ownerAccountId === viewerAccountId || parent === undefined || isReadable(parent);
}

export function readTodoParentVisibilityV1(row: TaskGraphRow, viewerAccountId: string, select: GraphSelection) {
  return canReadParent(row, viewerAccountId, async address => {
    const { rows } = await select([address]);
    return rows.some(({ ownerAccountId, todo }) => ownerAccountId === address.ownerAccountId && todo.id === address.taskId);
  });
}

export function indexTodoChildrenV1(rows: Iterable<{ todo: Pick<TodoItemV1, 'id' | 'parentId'> }>) {
  const children = new Map<string, string[]>();
  for (const { todo } of rows) {
    if (todo.parentId === undefined) continue;
    const siblings = children.get(todo.parentId) ?? [];
    siblings.push(todo.id);
    children.set(todo.parentId, siblings);
  }
  return children;
}

export function readTodoDescendantIdsV1(id: string, children: ReadonlyMap<string, readonly string[]>) {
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

/** Find active work for the issue anywhere in the destination job. */
export function findTodoJobIssueMatchesV1<T extends TaskGraphRow>(inventory: readonly T[], ownerAccountId: string,
  parentId: string, about: TriageEntryRefV1): readonly T[] | undefined {
  const owned = inventory.filter(row => row.ownerAccountId === ownerAccountId);
  const byId = new Map(owned.map(row => [row.todo.id, row.todo]));
  let job = byId.get(parentId);
  if (!job) return undefined;
  const ancestors = new Set([job.id]);
  while (job.parentId !== undefined) {
    const ancestor = byId.get(job.parentId);
    if (!ancestor || ancestors.has(ancestor.id)) return undefined;
    ancestors.add(ancestor.id);
    job = ancestor;
  }
  const descendants = readTodoDescendantIdsV1(job.id, indexTodoChildrenV1(owned));
  return owned.filter(({ todo }) => descendants.has(todo.id) && !todo.done && !todo.group
    && todo.about !== undefined && sameTriageEntryReference(todo.about, about));
}

/** Resolve admitted rows once, with one selection for each missing parent level. */
export async function readTodoReadinessGraphV1(
  roots: readonly TaskGraphRow[],
  inventory: TaskGraphInventory,
  ownerAccountId: string,
  load?: Readonly<{
    select: GraphSelection;
    membership: () => Promise<TaskGraphInventory | undefined>;
  }>,
  includeHold = true,
  membershipIsPartial = load !== undefined,
) {
  const rows = new Map<string, TaskGraphRow>();
  const unavailable = new Map<string, TaskResourceAddressV1>();
  const visited = new Set<string>();
  const blockerKeys = new Set<string>();
  const add = (loaded: TaskGraphInventory) => {
    for (const row of loaded.rows) {
      const key = buildTaskAddressKeyV1({ ownerAccountId: row.ownerAccountId, taskId: row.todo.id });
      rows.set(key, row);
      unavailable.delete(key);
    }
    for (const address of loaded.unavailable) {
      const key = buildTaskAddressKeyV1(address);
      rows.delete(key);
      unavailable.set(key, address);
    }
  };
  add(inventory);
  add({ rows: roots, unavailable: [] });
  if (load) {
    let level = new Map<string, TaskResourceAddressV1>();
    let parents = new Map<string, TaskResourceAddressV1>();
    const queueParent = (row: TaskGraphRow) => {
      const address = parentAddress(row);
      if (address) parents.set(buildTaskAddressKeyV1(address), address);
    };
    const queueBlockers = (row: TaskGraphRow) => {
      for (const blocker of row.todo.blockedBy ?? []) {
        const address = readTaskBlockerAddressV1(blocker, row.ownerAccountId);
        if (!address) continue;
        const key = buildTaskAddressKeyV1(address);
        blockerKeys.add(key);
        level.set(key, address);
      }
    };
    for (const row of roots) {
      queueParent(row);
      queueBlockers(row);
    }
    const requested = new Set<string>();
    for (const [key, address] of parents) level.set(key, address);
    while (level.size > 0) {
      const missing = [];
      for (const [key, address] of level) {
        if (rows.has(key) || unavailable.has(key) || requested.has(key)) continue;
        requested.add(key);
        missing.push(address);
      }
      if (missing.length > 0) add(await load.select(missing));
      const current = parents;
      parents = new Map();
      level = new Map();
      for (const key of current.keys()) {
        if (visited.has(key)) continue;
        visited.add(key);
        const row = rows.get(key);
        if (row) {
          queueParent(row);
          queueBlockers(row);
        }
      }
      for (const [key, address] of parents) level.set(key, address);
    }
  }

  const groupKeys = new Set([...blockerKeys].filter(key => rows.get(key)?.todo.group));
  const membership = load && (groupKeys.size > 0
    || (membershipIsPartial && roots.some(({ todo }) => todoGroupFollowsChildrenV1(todo))))
    ? await load.membership() : undefined;
  if (membership) {
    rows.clear();
    unavailable.clear();
    add(membership);
  }
  const viewerWithInventory = !membershipIsPartial || membership ? ownerAccountId : undefined;
  const viewerWithBlockerInventory = !load || membership ? ownerAccountId : undefined;
  const incompleteOwners = () => new Set([...unavailable.values()].map(address => address.ownerAccountId));
  let readState: ReturnType<typeof createTodoStateReaderV1> | undefined;
  const stateReader = () => readState ??= createTodoStateReaderV1([...rows.values()], viewerWithInventory,
    incompleteOwners(), viewerWithBlockerInventory);
  const readAncestors = (row: TaskGraphRow) => {
    const ancestors: TodoItemV1[] = [];
    const seen = new Set([row.todo.id]);
    let address = parentAddress(row);
    while (address) {
      const key = buildTaskAddressKeyV1(address);
      if (seen.has(address.taskId) || unavailable.has(key)) return null;
      const parent = rows.get(key);
      if (!parent) break;
      seen.add(address.taskId);
      ancestors.push(parent.todo);
      address = parentAddress(parent);
    }
    return ancestors;
  };
  const holds = new Map<string, Hold>();
  const readHold = (row: TaskGraphRow): Hold => {
    if (!includeHold) return undefined;
    const visited = new Set<string>();
    let current: TaskGraphRow | undefined = row;
    let hold: Hold;
    while (current) {
      const { todo, ownerAccountId } = current;
      const key = buildTaskAddressKeyV1({ ownerAccountId, taskId: todo.id });
      if (holds.has(key)) {
        hold = holds.get(key);
        break;
      }
      if (visited.has(key)) break;
      visited.add(key);
      if (todo.hold !== undefined) {
        hold = { taskId: todo.id, hold: todo.hold };
        break;
      }
      const parent = parentAddress(current);
      if (parent === undefined) break;
      const parentKey = buildTaskAddressKeyV1(parent);
      current = rows.get(parentKey);
      if (current === undefined && unavailable.has(parentKey)) hold = 'unreadable';
    }
    for (const key of visited) holds.set(key, hold);
    return hold;
  };

  const outsideStates = new Map<string, 'open' | 'closed' | undefined>();
  const observeOutsideBlockers = async (rows: readonly TaskGraphRow[], read?: TodoOutsideBlockerReaderV1) => {
    if (!read) return;
    const refs = new Map<string, TriageEntryRefV1>();
    for (const row of rows) {
      if (row.todo.done || row.todo.group || readHold(row) !== undefined) continue;
      const ancestors = readAncestors(row);
      if (ancestors === null) continue;
      for (const todo of [row.todo, ...ancestors]) {
        for (const blocker of todo.blockedBy ?? []) {
          if (typeof blocker === 'string' || isInternalTaskReferenceV1(blocker)) continue;
          const key = outsideBlockerKey(blocker);
          if (!outsideStates.has(key)) refs.set(key, blocker);
        }
      }
    }
    if (refs.size === 0) return;
    const states = await read([...refs.values()]);
    let position = 0;
    for (const key of refs.keys()) outsideStates.set(key, states[position++]);
  };

  const blockerState = (blocker: NonNullable<TodoItemV1['blockedBy']>[number], rowOwnerAccountId: string) => {
    const address = readTaskBlockerAddressV1(blocker, rowOwnerAccountId);
    if (!address) {
      if (typeof blocker === 'string') return undefined;
      const state = outsideStates.get(outsideBlockerKey(blocker));
      return state === 'closed' ? 'completed' : state === 'open' ? 'unstarted' : undefined;
    }
    if (address.ownerAccountId === ownerAccountId && load && !membership
      && groupKeys.has(buildTaskAddressKeyV1(address))) return undefined;
    return stateReader().blocker(address.ownerAccountId, address.taskId);
  };

  const readReadiness = (row: TaskGraphRow, admittedPredecessorKey?: string) =>
    resolveTodoReadinessV1(row.todo, {
      ancestors: readAncestors(row),
      blockerState: (blocker, source) => {
        const address = admittedPredecessorKey && source === row.todo && readTaskBlockerAddressV1(blocker, row.ownerAccountId);
        return address && buildTaskAddressKeyV1(address) === admittedPredecessorKey
          ? 'completed' : blockerState(blocker, row.ownerAccountId);
      },
      blockerDisplay: blocker => {
        const address = readTaskBlockerAddressV1(blocker, row.ownerAccountId);
        if (!address) return undefined;
        const key = buildTaskAddressKeyV1(address);
        const title = rows.get(key)?.todo.title;
        return title === undefined ? undefined : { key, title };
      },
      hold: () => readHold(row),
    });

  const readBasePredecessor = (row: TaskGraphRow) => {
    const taskId = row.todo.planWorker?.baseFromTaskId;
    if (taskId === undefined) return undefined;
    const address = { ownerAccountId: row.ownerAccountId, taskId };
    const key = buildTaskAddressKeyV1(address);
    const matchesBlocker = row.todo.blockedBy?.some(blocker => {
      const blockerAddress = readTaskBlockerAddressV1(blocker, row.ownerAccountId);
      return blockerAddress !== null && buildTaskAddressKeyV1(blockerAddress) === key;
    });
    const todo = matchesBlocker ? rows.get(key)?.todo : undefined;
    if (!todo) return undefined;
    return { address, key, todo, merged: todo.handoff?.mergeCommitSha !== undefined };
  };

  const start = (row: TaskGraphRow, choice?: InternalTaskStartChoiceV1, destination: 'new' | 'existing' = 'new') => {
    const earlier = readBasePredecessor(row);
    const state = earlier && resolveTodoStateV1(earlier.todo);
    const predecessor = earlier && !earlier.merged && state !== 'canceled' ? earlier.address : undefined;
    const branch = state === 'ready_for_review' || state === 'completed' ? earlier?.todo.branch : undefined;
    const base: InternalTaskStartBaseV1 | undefined = choice?.kind === 'branch'
      ? { source: 'composer', ref: choice.ref, ...(predecessor ? { predecessor } : {}) }
      : choice?.kind === 'default' ? { source: 'project', ...(predecessor ? { predecessor } : {}) }
        : predecessor && branch ? { source: 'predecessor', ref: branch, predecessor } : undefined;
    const missingBase = destination === 'new' && predecessor && earlier && base === undefined
      ? { predecessor, title: earlier.todo.title, predecessorFinished: isTodoBlockerFinishedV1(state) } : undefined;
    const usesPredecessor = earlier?.merged || (predecessor && (base || missingBase));
    const readiness = readReadiness(row, usesPredecessor ? earlier?.key : undefined);
    return { readiness, base, missingBase };
  };

  const projectReadiness = (result: ReturnType<typeof start>): ReturnType<typeof resolveTodoReadinessV1> =>
    result.readiness.ready && result.missingBase?.predecessorFinished === false
      ? { ready: false, reason: 'blocker_not_terminal' } : result.readiness;

  return {
    start,
    projectReadiness,
    ancestors: readAncestors,
    observeOutsideBlockers,
    replace: (row: TaskGraphRow) => {
      add({ rows: [row], unavailable: [] });
      holds.clear();
      readState = undefined;
    },
    state: (row: TaskGraphRow) => stateReader().display(row.ownerAccountId, row.todo.id),
    descendantsOf: (root: TaskResourceAddressV1 & Readonly<{ includeGroups?: true }>) => {
      if (!rows.get(buildTaskAddressKeyV1(root))?.todo.group) return undefined;
      const ownerRows = [...rows.values()].filter(row => row.ownerAccountId === root.ownerAccountId);
      const descendants = readTodoDescendantIdsV1(root.taskId, indexTodoChildrenV1(ownerRows));
      return {
        complete: hasCompleteTodoMembershipV1(root.ownerAccountId, viewerWithInventory, incompleteOwners()),
        includes: (row: TaskGraphRow) => row.ownerAccountId === root.ownerAccountId
          && (root.includeGroups || !row.todo.group) && descendants.has(row.todo.id),
      };
    },
    unfinishedBlockers: (row: TaskGraphRow) => (row.todo.blockedBy ?? [])
      .filter(blocker => !isTodoBlockerFinishedV1(blockerState(blocker, row.ownerAccountId))),
    readiness: (row: TaskGraphRow) => projectReadiness(start(row)),
    takeReadiness: (row: TaskGraphRow) => {
      const earlier = readBasePredecessor(row);
      return readReadiness(row, earlier?.merged ? earlier.key : undefined);
    },
    canReadParent: (row: TaskGraphRow) => {
      const parent = parentAddress(row);
      if (parent === undefined) return true;
      const key = buildTaskAddressKeyV1(parent);
      return rows.has(key) || (row.ownerAccountId === ownerAccountId && unavailable.has(key));
    },
  };
}

export { validateTodoGraphV1 } from './todoGraphValidationV1.js';
