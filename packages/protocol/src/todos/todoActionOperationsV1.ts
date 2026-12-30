import { createTodoItemV1, updateTodoItemV1, transitionTodoItemV1, resolveTodoStateV1, createTodoBlockerStateReaderV1, resolveTodoReadinessV1,
  transitionTodoClaimV1, matchesTodoClaimResultReplayV1, TodoItemV1StoredSchema, TodoIndexV1StoredSchema, type TodoClaimAttemptBindingV1,
  type TodoItemV1, type TodoIndexV1 } from './todoSessionLinkV1.js';
import { retainStoredFields } from '../json/retainStoredFields.js';
import { resolveAnchoredListMoveV1 } from '../actions/anchoredListOrderV1.js';
import { ACCOUNT_KV_MUTATION_BATCH_MAX } from '../account/accountJsonKv.js';
import { computeCanonicalDomainSeparatedDigest } from '../crypto/canonicalDigest.js';
import { TodoReorderInputV1Schema, type ListReorderOutputV1 } from '../actions/listReorderAction.js';
import { InternalTaskCreateInputSchema, InternalTaskEditInputSchema, InternalTaskTransitionInputSchema,
  InternalTaskDeleteInputSchema,
  InternalTaskReadInputSchema, InternalTaskListInputSchema, InternalTaskShareInputSchema, InternalTaskUnshareInputSchema, InternalTaskGrantsInputSchema, InternalTaskPrepareInputSchema,
  InternalTaskLabelSetColorInputSchema, InternalTaskLabelClearColorInputSchema,
  type InternalTaskActionId, type InternalTaskActionOutput, type InternalTaskScope } from '../actions/internalTaskActions.js';
import { createTaskResourceClientV1, TaskResourceClientErrorV1, type TaskResourceClientOptionsV1, type OpenedTaskResourceV1 } from './taskResourceClientV1.js';
import { internalTaskLocalRefV1, internalTaskOwnerAccountIdV1, isInternalTaskReferenceV1, type TriageEntryRefV1 } from '../tasks/entryRefV1.js';
import { TODO_LABEL_CATALOG_KEY_V1, TodoLabelCatalogV1StoredSchema, projectTodoLabelColorsV1 } from './todoLabelColoursV1.js';
import { buildTaskAddressKeyV1, readTaskBlockerAddressV1, type TaskResourceAddressV1 } from './taskResourceV1.js';
import { admitItemRecipientsV1, type ItemSharesV1 } from '../teams/itemShareRecordV1.js';
import { settleTodoLinkedWorkV1, writeTodoPullRequestHandoffV1, type TodoLinkedEvidenceReaderV1 } from './todoLinkedTaskV1.js';
export * from './taskResourceClientV1.js';
export type { TodoLinkedEvidenceReaderV1 } from './todoLinkedTaskV1.js';

export type AccountJsonKvRow = Readonly<{ key: string; value: unknown; version: number }>;
export type AccountJsonKvMutation = Readonly<{ key: string; value: unknown; version: number }>;
/** Host-owned Account-mode admission surrounds this opaque JSON transport. */
export type AccountJsonKvCollectionPort = Readonly<{
  read: (key: string) => Promise<Readonly<{ value: unknown; version: number }>>;
  readMany?: (keys: readonly string[]) => Promise<ReadonlyMap<string, Readonly<{ value: unknown; version: number }>>>;
  list: (prefix: string) => Promise<readonly AccountJsonKvRow[]>;
  mutate: (mutations: readonly AccountJsonKvMutation[]) => Promise<
    | Readonly<{ success: true; results: readonly Readonly<{ key: string; version: number }>[] }>
    | Readonly<{ success: false; errors: readonly AccountJsonKvRow[] }>>;
}>;

type TaskGraphRow = Readonly<{ ownerAccountId: string; todo: TodoItemV1 }>;
type TaskGraphInventory = Readonly<{
  rows: readonly TaskGraphRow[];
  unavailable: readonly TaskResourceAddressV1[];
}>;

function parentAddress({ todo, ownerAccountId }: TaskGraphRow) {
  return todo.parentId === undefined ? undefined : { ownerAccountId, taskId: todo.parentId };
}

/** Resolve admitted rows once, with one selection for each missing parent level. */
async function readTodoReadinessGraphV1(
  roots: readonly TaskGraphRow[],
  inventory: TaskGraphInventory,
  ownerAccountId: string,
  load?: Readonly<{
    select: (addresses: readonly TaskResourceAddressV1[]) => Promise<TaskGraphInventory>;
    membership: () => Promise<TaskGraphInventory | undefined>;
  }>,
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
  const membership = load && groupKeys.size > 0 ? await load.membership() : undefined;
  if (membership) {
    rows.clear();
    unavailable.clear();
    add(membership);
  }
  const readBlockerState = createTodoBlockerStateReaderV1([...rows.values()], !load || membership ? ownerAccountId : undefined,
    new Set([...unavailable.values()].map(address => address.ownerAccountId)));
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
  return {
    readiness: (row: TaskGraphRow) => resolveTodoReadinessV1(row.todo, {
      ancestors: readAncestors(row),
      blockerState: blocker => {
        const address = readTaskBlockerAddressV1(blocker, row.ownerAccountId);
        if (!address || (address.ownerAccountId === ownerAccountId && load && !membership && groupKeys.has(buildTaskAddressKeyV1(address)))) return undefined;
        return readBlockerState(address.ownerAccountId, address.taskId);
      },
    }),
    canReadParent: (row: TaskGraphRow) => {
      const parent = parentAddress(row);
      return parent === undefined || rows.has(buildTaskAddressKeyV1(parent));
    },
  };
}

const indexSchema = TodoIndexV1StoredSchema;
const project = ({ settledClaim: _settledClaim, ...todo }: TodoItemV1, version: number) => ({ ...todo, state: resolveTodoStateV1(todo), version });
const includeVisibleParent = <T extends TodoItemV1>(todo: T, visible: boolean) => {
  if (visible || todo.parentId === undefined) return todo;
  const { parentId: _parent, ...visibleTodo } = todo;
  return visibleTodo;
};
const toGraphRow = ({ resource, todo }: OpenedTaskResourceV1): TaskGraphRow => ({ ownerAccountId: resource.ownerAccountId, todo });
const projectResource = (task: OpenedTaskResourceV1) => ({ ...project(task.todo, task.resource.version), ownerAccountId: task.resource.ownerAccountId, access: task.resource.access,
  ...(task.resource.ownerDisplayName === undefined ? {} : { ownerDisplayName: task.resource.ownerDisplayName }),
  ...(task.resource.sharedByName === undefined ? {} : { sharedByName: task.resource.sharedByName }) });
/** Retain the latest membership change in the same Task envelope and CAS. */
function retainTaskLabelChange(todo: TodoItemV1, previous: TodoItemV1 | null, nextVersion: number): TodoItemV1 {
  const before = new Set(previous?.labels);
  const after = new Set(todo.labels);
  if (before.size === after.size && [...after].every(label => before.has(label))) return todo;
  return { ...todo, labelChange: { version: nextVersion, occurredAt: todo.updatedAt } };
}
function blockerKey(blocker: NonNullable<TodoItemV1['blockedBy']>[number], ownerAccountId: string): string {
  const address = readTaskBlockerAddressV1(blocker, ownerAccountId);
  return address ? buildTaskAddressKeyV1(address) : JSON.stringify(blocker);
}

function addedTodoBlockers(previous: TodoItemV1 | null, next: TodoItemV1, ownerAccountId: string) {
  const before = new Set(previous?.blockedBy?.map(blocker => blockerKey(blocker, ownerAccountId)));
  return (next.blockedBy ?? []).filter(blocker => !before.has(blockerKey(blocker, ownerAccountId)));
}

function addsGraphEdges(previous: TodoItemV1 | null, todo: TodoItemV1, ownerAccountId: string) {
  return (todo.parentId !== undefined && todo.parentId !== previous?.parentId)
    || (todo.group === true && !previous?.group) || addedTodoBlockers(previous, todo, ownerAccountId).length > 0;
}

/** Compare only new edges, so a pre-existing cycle never prevents a repair. */
function validateTodoGraph(existing: readonly TaskGraphRow[], changes: readonly TaskGraphRow[]) {
  const keyOf = ({ ownerAccountId, todo }: TaskGraphRow) => buildTaskAddressKeyV1({ ownerAccountId, taskId: todo.id });
  const before = new Map(existing.map(row => [keyOf(row), row]));
  const after = new Map(before);
  for (const row of changes) after.set(keyOf(row), row);
  const walkAncestors = (row: TaskGraphRow, rows: ReadonlyMap<string, TaskGraphRow>, visit: (ancestor: TaskGraphRow) => void) => {
    const seen = new Set([keyOf(row)]);
    let address = parentAddress(row);
    while (address) {
      const key = buildTaskAddressKeyV1(address);
      if (seen.has(key)) return true;
      seen.add(key);
      const parent = rows.get(key);
      if (!parent) break;
      visit(parent);
      address = parentAddress(parent);
    }
    return false;
  };
  for (const row of changes) {
    if (row.todo.parentId !== before.get(keyOf(row))?.todo.parentId && walkAncestors(row, after, () => undefined)) {
      return 'task_dependency_cycle';
    }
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
    if ([...proposed.effective.get(key)!].some(blocker => !prior.has(blocker))) return 'task_blocker_added_after_start';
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
      if (!existingEdges?.has(blocker) && reaches(blocker, id)) return 'task_dependency_cycle';
    }
  }
  return undefined;
}
function assignmentId(todo: TodoItemV1) {
  switch (todo.assignee?.kind) {
    case 'person': return todo.assignee.accountId;
    case 'session': return todo.assignee.sessionId;
    case 'bot': return todo.assignee.botId;
    default: return todo.owner;
  }
}
/** Resource state may advance independently of the owner's private presentation order. */
export function resolveTodoIndexForItemsV1(todos: readonly TodoItemV1[], index: TodoIndexV1): TodoIndexV1 {
  const items = new Map(todos.map(todo => [todo.id, todo]));
  const undoneOrder = index.undoneOrder.filter(id => items.get(id)?.done === false);
  const completedOrder = index.completedOrder.filter(id => items.get(id)?.done === true);
  const ordered = new Set([...undoneOrder, ...completedOrder]);
  const completed: TodoItemV1[] = [];
  for (const todo of todos) if (!ordered.has(todo.id)) {
    if (todo.done) completed.push(todo); else undoneOrder.push(todo.id);
  }
  return { undoneOrder, completedOrder: [...completed.sort((a, b) => (b.completedAt ?? b.updatedAt) - (a.completedAt ?? a.updatedAt)).map(todo => todo.id), ...completedOrder] };
}
const parseTodo = (id: string, value: unknown) => {
  const todo = TodoItemV1StoredSchema.parse(value);
  if (todo.id !== id) throw new Error('task_content_invalid');
  return todo;
};
function failureReason(error: unknown): string {
  return error !== null && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? error.code : 'task_storage_unavailable';
}
function taskParentId(parent: string | TriageEntryRefV1 | undefined, ownerAccountId: string, viewerAccountId: string): string | undefined;
function taskParentId(parent: string | TriageEntryRefV1 | null | undefined, ownerAccountId: string, viewerAccountId: string): string | null | undefined;
function taskParentId(parent: string | TriageEntryRefV1 | null | undefined, ownerAccountId: string, viewerAccountId: string): string | null | undefined {
  if (typeof parent !== 'object' || parent === null) return parent;
  if (!isInternalTaskReferenceV1(parent) || internalTaskOwnerAccountIdV1(parent, viewerAccountId) !== ownerAccountId) {
    throw new TaskResourceClientErrorV1('unsupportedField');
  }
  return parent.entryId;
}
function taskBlockers(blockers: TodoItemV1['blockedBy'], ownerAccountId: string, viewerAccountId: string): TodoItemV1['blockedBy'];
function taskBlockers(blockers: TodoItemV1['blockedBy'] | null, ownerAccountId: string, viewerAccountId: string): TodoItemV1['blockedBy'] | null;
function taskBlockers(blockers: TodoItemV1['blockedBy'] | null, ownerAccountId: string, viewerAccountId: string): TodoItemV1['blockedBy'] | null {
  return blockers?.map(ref => {
    if (typeof ref === 'string' || !isInternalTaskReferenceV1(ref)) return ref;
    const blockerOwner = internalTaskOwnerAccountIdV1(ref, viewerAccountId)!;
    return blockerOwner === ownerAccountId ? ref.entryId : { ...ref, ...internalTaskLocalRefV1(ref.entryId, blockerOwner) };
  }) ?? blockers;
}
export async function executeInternalTaskAction(args: Readonly<{
  actionId: InternalTaskActionId; input: unknown; scope: InternalTaskScope; port: AccountJsonKvCollectionPort;
  requireCurrent: () => void; createId: () => string; resources?: TaskResourceClientOptionsV1;
  claimant?: TodoClaimAttemptBindingV1; linkedEvidence?: TodoLinkedEvidenceReaderV1;
  /** Whom this person chose for their Tasks, as the press step hands it over. Without it a share delivers no key. */
  shares?: ItemSharesV1;
}>): Promise<InternalTaskActionOutput> {
  let writing = false;
  try {
    args.requireCurrent();
    const resources = args.resources ? createTaskResourceClientV1(args.resources) : null;
    const readGraphSelection = (useResources: boolean) => async (addresses: readonly TaskResourceAddressV1[]): Promise<TaskGraphInventory> => {
      try {
        if (useResources && resources) {
          const selected = await resources.list({ selection: { kind: 'ids', tasks: [...addresses] } });
          args.requireCurrent();
          return { rows: selected.tasks.map(toGraphRow), unavailable: selected.unavailableTasks };
        }
        const own = addresses.filter(address => address.ownerAccountId === args.scope.accountId);
        if (own.length === 0) return { rows: [], unavailable: [] };
        const key = ({ taskId }: TaskResourceAddressV1) => `todo.${taskId}`;
        const rows = await args.port.readMany?.(own.map(key));
        const values = await Promise.all(own.map(async address => {
          try {
            const row = rows ? rows.get(key(address)) : await args.port.read(key(address));
            return { address, todo: row?.value == null ? null : parseTodo(address.taskId, row.value) };
          } catch {
            return { address };
          }
        }));
        args.requireCurrent();
        return {
          rows: values.flatMap(({ address, todo }) => todo ? [{ ownerAccountId: address.ownerAccountId, todo }] : []),
          unavailable: values.flatMap(({ address, todo }) => todo === undefined ? [address] : []),
        };
      } catch {
        args.requireCurrent();
        return { rows: [], unavailable: addresses };
      }
    };
    const graphLoader = (useResources: boolean) => ({
      select: readGraphSelection(useResources),
      membership: async (): Promise<TaskGraphInventory | undefined> => {
        try {
          if (useResources && resources) {
            try {
              const result = await resources.list();
              args.requireCurrent();
              return { rows: result.tasks.map(toGraphRow), unavailable: result.unavailableTasks };
            } catch (error) {
              if (!(error instanceof TaskResourceClientErrorV1) || error.code !== 'task_resource_unsupported') throw error;
            }
          }
          const ownerAccountId = args.scope.accountId;
          const rows: TaskGraphRow[] = [];
          const unavailable: TaskResourceAddressV1[] = [];
          for (const row of await args.port.list('todo.')) {
            if (row.key === 'todo.index') continue;
            const taskId = row.key.slice(5);
            try { rows.push({ ownerAccountId, todo: parseTodo(taskId, row.value) }); }
            catch { unavailable.push({ ownerAccountId, taskId }); }
          }
          args.requireCurrent();
          return { rows, unavailable };
        } catch { args.requireCurrent(); return undefined; }
      },
    });
    const graphRefusal = async (previous: TodoItemV1 | null, todo: TodoItemV1, ownerAccountId: string) => {
      if (!addsGraphEdges(previous, todo, ownerAccountId)) return undefined;
      // Nothing waits for a new Task yet: only its group can, and only when it waits for another Task itself.
      if (previous === null && (todo.parentId === undefined
        || !todo.blockedBy?.some(blocker => readTaskBlockerAddressV1(blocker, ownerAccountId)))) return undefined;
      const inventory = await graphLoader(resources !== null).membership();
      if (!inventory) return 'task_content_unavailable';
      const existing = inventory.rows.filter(row => row.ownerAccountId !== ownerAccountId || row.todo.id !== todo.id);
      if (previous) existing.push({ ownerAccountId, todo: previous });
      return validateTodoGraph(existing, [{ ownerAccountId, todo }]);
    };
    const admissions = (id: string) => admitItemRecipientsV1(args.shares ?? null, id);
    const readLabelCatalog = async () => {
      const row = await args.port.read(TODO_LABEL_CATALOG_KEY_V1);
      args.requireCurrent();
      return { ...row, value: row.value === null ? { v: 1 as const, colors: {} } : TodoLabelCatalogV1StoredSchema.parse(row.value) };
    };
    if (args.actionId === 'tasks.internal.labels.setColor' || args.actionId === 'tasks.internal.labels.clearColor') {
      const set = args.actionId === 'tasks.internal.labels.setColor' ? InternalTaskLabelSetColorInputSchema.parse(args.input) : null;
      const input = set ?? InternalTaskLabelClearColorInputSchema.parse(args.input);
      if (input.scope.serverId !== args.scope.serverId || input.scope.accountId !== args.scope.accountId) return { status: 'refused', reason: 'task_scope_mismatch' };
      const current = await readLabelCatalog();
      const colors = set ? { ...current.value.colors, [set.name]: set.colorToken } : { ...current.value.colors };
      if (!set) delete colors[input.name];
      writing = true;
      const result = await args.port.mutate([{ key: TODO_LABEL_CATALOG_KEY_V1, value: { v: 1, colors }, version: current.version }]);
      writing = false;
      if (!result.success) return { status: 'refused', reason: 'task_conflict' };
      if (!result.results.some(row => row.key === TODO_LABEL_CATALOG_KEY_V1)) return { status: 'uncertain', reason: 'task_receipt_incomplete' };
      return { status: 'applied', scope: args.scope, labelCatalog: projectTodoLabelColorsV1(Object.keys(colors), { v: 1, colors }) };
    }
    if (args.actionId === 'tasks.internal.list') {
      const { selection, parent, state, owner, label, ready } = InternalTaskListInputSchema.parse(args.input);
      const isInParentScope = (todo: TodoItemV1) => parent === undefined || todo.parentId === parent.taskId;
      const needsIndexRow = resources !== null && selection === undefined && parent === undefined;
      let prefetchedIndexRow: Readonly<{ value: unknown; version: number }> | undefined;
      let catalog: ReturnType<typeof TodoLabelCatalogV1StoredSchema.parse>;
      if (needsIndexRow && args.port.readMany) {
        const rows = await args.port.readMany([TODO_LABEL_CATALOG_KEY_V1, 'todo.index']);
        args.requireCurrent();
        const catalogRow = rows.get(TODO_LABEL_CATALOG_KEY_V1) ?? { value: null, version: -1 };
        catalog = catalogRow.value === null ? { v: 1 as const, colors: {} } : TodoLabelCatalogV1StoredSchema.parse(catalogRow.value);
        prefetchedIndexRow = rows.get('todo.index') ?? { value: null, version: -1 };
      } else {
        catalog = (await readLabelCatalog()).value;
      }
      const labelCatalog = projectTodoLabelColorsV1(Object.keys(catalog.colors), catalog);
      const withColors = <T extends TodoItemV1>(todo: T) => ({ ...todo, labelColors: projectTodoLabelColorsV1(todo.labels ?? [], catalog) });
      const finishList = async <T extends ReturnType<typeof project> & { ownerAccountId?: string }>(
        todos: readonly T[], index: TodoIndexV1, inventory: TaskGraphInventory, partial: boolean,
      ) => {
        const matching = todos.filter(todo =>
          (state === undefined || state === todo.state) && (owner === undefined || owner === assignmentId(todo))
          && (label === undefined || todo.labels?.includes(label)));
        const graphRows = matching.map(todo => ({ todo, ownerAccountId: todo.ownerAccountId ?? args.scope.accountId }));
        const graph = await readTodoReadinessGraphV1(graphRows, inventory, args.scope.accountId, partial ? graphLoader(true) : undefined);
        const projected = graphRows.flatMap(row => {
          const visible = row.ownerAccountId === args.scope.accountId || graph.canReadParent(row);
          if (parent !== undefined && !visible) return [];
          return [withColors({ ...includeVisibleParent(row.todo, visible), readiness: graph.readiness(row) })];
        });
        const displayed = ready === undefined ? projected : projected.filter(todo => todo.readiness.ready === ready);
        const notReadyTasks = ready !== true ? [] : projected.flatMap(todo => todo.readiness.ready ? [] : [{
          ownerAccountId: todo.ownerAccountId ?? args.scope.accountId, taskId: todo.id, reason: todo.readiness.reason,
        }]);
        const { undoneOrder, completedOrder } = resolveTodoIndexForItemsV1(
          displayed.filter(todo => (todo.ownerAccountId ?? args.scope.accountId) === args.scope.accountId), index,
        );
        return { status: 'ok' as const, scope: args.scope, todos: displayed, undoneOrder, completedOrder, labelCatalog,
          ...(notReadyTasks.length ? { notReadyTasks } : {}) };
      };
      if (resources) {
        try {
          const result = await resources.list({ ...(selection === undefined ? {} : { selection }),
            ...(parent === undefined ? {} : { ownerAccountId: parent.ownerAccountId }) });
          const tasks = parent === undefined ? result.tasks : result.tasks.filter(task => isInParentScope(task.todo));
          const indexRow = selection === undefined && parent === undefined
            ? (prefetchedIndexRow ?? await args.port.read('todo.index'))
            : { value: null };
          const index = indexRow.value === null ? { undoneOrder: [], completedOrder: [] } : indexSchema.parse(indexRow.value);
          const projected = await finishList(tasks.map(projectResource), index,
            { rows: result.tasks.map(toGraphRow), unavailable: result.unavailableTasks }, selection !== undefined || parent !== undefined);
          args.requireCurrent();
          return { ...projected,
            ...(result.unavailableTasks.length ? { unavailableTasks: result.unavailableTasks } : {}) };
        } catch (error) { if (!(error instanceof TaskResourceClientErrorV1) || error.code !== 'task_resource_unsupported') throw error; }
      }
      if (selection !== undefined || (parent !== undefined && parent.ownerAccountId !== args.scope.accountId)) {
        throw new TaskResourceClientErrorV1('task_selection_unsupported', 'failed');
      }
      const rows = await args.port.list('todo.');
      args.requireCurrent();
      const todos = [];
      const unavailable: TaskResourceAddressV1[] = [];
      for (const row of rows) {
        if (row.key === 'todo.index') continue;
        const taskId = row.key.slice(5);
        try {
          todos.push(project(parseTodo(taskId, row.value), row.version));
        } catch {
          unavailable.push({ ownerAccountId: args.scope.accountId, taskId });
        }
      }
      const indexRow = parent === undefined ? rows.find(row => row.key === 'todo.index') : undefined;
      const index = indexRow ? indexSchema.parse(indexRow.value) : { undoneOrder: [], completedOrder: [] };
      return { ...await finishList(todos.filter(isInParentScope), index, {
        rows: todos.map(todo => ({ ownerAccountId: args.scope.accountId, todo })), unavailable,
      }, false), ...(unavailable.length ? { unavailableTasks: unavailable.map(address => ({ ...address, error: 'task_content_unavailable' as const, reason: 'task_content_invalid' as const })) } : {}) };
    }
    const createInput = args.actionId === 'tasks.internal.create' ? InternalTaskCreateInputSchema.safeParse(args.input) : null;
    if (createInput && !createInput.success) return { status: 'refused', reason: 'invalid_input' };
    const create = createInput?.data ?? null;
    if (create && 'plan' in create) {
      const { source, sessionId, tasks, approvalProfileId } = create.plan;
      if (tasks.length === 0) return { status: 'refused', reason: 'invalid_input' };
      // The graph and its private order share the existing atomic KV request.
      if (tasks.length + 1 > ACCOUNT_KV_MUTATION_BATCH_MAX) return { status: 'refused', reason: 'task_plan_batch_too_large' };
      const taskIds = new Map(tasks.map(({ id }) => [id, `plan-${computeCanonicalDomainSeparatedDigest(
        'happier.task.plan.v1', [sessionId, source.kind, source.id, id],
      )}`]));
      const now = Date.now();
      const planned = tasks.map(task => {
        const id = taskIds.get(task.id)!;
        const baseFromTaskId = task.baseFromTaskId === undefined ? undefined : taskIds.get(task.baseFromTaskId)!;
        const todo = createTodoItemV1({ id, title: task.title, createdBy: args.scope.accountId,
          ...(task.details === undefined ? {} : { notes: task.details }),
          ...(task.blockedBy === undefined ? {} : { blockedBy: task.blockedBy.map(blocker => taskIds.get(blocker)!) }),
        }, now);
        if (approvalProfileId !== undefined || baseFromTaskId !== undefined) {
          todo.planWorker = {
            ...(approvalProfileId === undefined ? {} : { approvalProfileId }),
            ...(baseFromTaskId === undefined ? {} : { baseFromTaskId }),
          };
        }
        return todo;
      });
      const reason = validateTodoGraph([], planned.map(todo => ({ ownerAccountId: args.scope.accountId, todo })));
      if (reason) return { status: 'refused', reason };
      const mutations: AccountJsonKvMutation[] = planned.map(todo => ({ key: `todo.${todo.id}`, value: todo, version: -1 }));
      const indexRow = await args.port.read('todo.index');
      const index = indexRow.value === null ? { undoneOrder: [], completedOrder: [] } : indexSchema.parse(indexRow.value);
      mutations.push({ key: 'todo.index', version: indexRow.version,
        value: retainStoredFields(indexRow.value, index, { ...index, undoneOrder: [...index.undoneOrder, ...taskIds.values()] }) });
      args.requireCurrent();
      writing = true;
      const written = await args.port.mutate(mutations);
      writing = false;
      if (!written.success) return { status: 'refused', reason: written.errors.some(row => row.key !== 'todo.index')
        ? 'task_already_exists' : 'task_conflict' };
      const writtenKeys = new Set(written.results.map(row => row.key));
      if (mutations.some(row => !writtenKeys.has(row.key))) return { status: 'uncertain', reason: 'task_receipt_incomplete' };
      return { status: 'plan_applied', scope: args.scope,
        tasks: Array.from(taskIds, ([planTaskId, taskId]) => ({ planTaskId, taskId })) };
    }
    const edit = args.actionId === 'tasks.internal.edit' ? InternalTaskEditInputSchema.parse(args.input) : null;
    const transition = args.actionId === 'tasks.internal.transition' ? InternalTaskTransitionInputSchema.parse(args.input) : null;
    const remove = args.actionId === 'tasks.internal.delete' ? InternalTaskDeleteInputSchema.parse(args.input) : null;
    const read = args.actionId === 'tasks.internal.read' ? InternalTaskReadInputSchema.parse(args.input) : null;
    const share = args.actionId === 'tasks.internal.share' ? InternalTaskShareInputSchema.parse(args.input) : null;
    const unshare = args.actionId === 'tasks.internal.unshare' ? InternalTaskUnshareInputSchema.parse(args.input) : null;
    const grants = args.actionId === 'tasks.internal.grants' ? InternalTaskGrantsInputSchema.parse(args.input) : null;
    const prepare = args.actionId === 'tasks.internal.prepare' ? InternalTaskPrepareInputSchema.parse(args.input) : null;
    const addressed = edit ?? transition ?? remove ?? read ?? share ?? unshare ?? grants ?? prepare;
    const scoped = edit ?? transition ?? remove ?? share ?? unshare ?? prepare;
    if (scoped?.scope && (scoped.scope.serverId !== args.scope.serverId || scoped.scope.accountId !== args.scope.accountId)) return { status: 'refused', reason: 'task_scope_mismatch' };
    const taskId = addressed?.taskId ?? args.createId();
    if (taskId === 'index') return { status: 'refused', reason: 'invalid_task_id' };
    const key = `todo.${taskId}`;
    const ownerAccountId = addressed?.ownerAccountId ?? args.scope.accountId;
    const expectedVersion = edit?.expectedVersion ?? transition?.expectedVersion;
    if (transition?.claim && expectedVersion === undefined) return { status: 'refused', reason: 'invalid_input' };
    const replay = transition?.claim?.kind === 'result' && args.claimant && expectedVersion !== undefined
      ? { state: transition.state, claim: transition.claim, claimant: args.claimant, expectedVersion } : null;
    const alreadySettled = (todo: TodoItemV1, version: number) => replay !== null && matchesTodoClaimResultReplayV1({ ...replay, todo, version });
    const replayFromRow = (row: Pick<AccountJsonKvRow, 'value' | 'version'>) => {
      if (!replay) return null;
      const committed = TodoItemV1StoredSchema.safeParse(row.value);
      return committed.success && committed.data.id === taskId && alreadySettled(committed.data, row.version)
        ? { status: 'applied' as const, scope: args.scope, todo: project(committed.data, row.version) } : null;
    };
    if (remove) {
      if (!resources) return { status: 'refused', reason: 'task_resource_unsupported' };
      await resources.remove({ ownerAccountId, taskId });
      return { status: 'deleted', scope: args.scope, taskId };
    }
    const createFields = create ? { ...create.fields, createdBy: create.fields.createdBy ?? args.scope.accountId,
      parentId: taskParentId(create.fields.parentId, args.scope.accountId, args.scope.accountId),
      blockedBy: taskBlockers(create.fields.blockedBy, args.scope.accountId, args.scope.accountId) } : null;
    const editFields = edit ? { ...edit.fields, parentId: taskParentId(edit.fields.parentId, ownerAccountId, args.scope.accountId),
      blockedBy: taskBlockers(edit.fields.blockedBy, ownerAccountId, args.scope.accountId) } : null;
    const graphFor = (todo: TodoItemV1, useResources: boolean) => readTodoReadinessGraphV1(
      [{ todo, ownerAccountId }], { rows: [], unavailable: [] }, args.scope.accountId, graphLoader(useResources),
    );
    const observeReadiness = async <T extends TodoItemV1>(todo: T, useResources: boolean) => {
      const row = { todo, ownerAccountId };
      const graph = await graphFor(todo, useResources);
      return { ...includeVisibleParent(todo, ownerAccountId === args.scope.accountId || graph.canReadParent(row)), readiness: graph.readiness(row) };
    };
    const applyMutation = async (existing: TodoItemV1, version: number, useResources: boolean) => {
      const now = Date.now();
      if (editFields) {
        const todo = updateTodoItemV1(existing, editFields, now);
        const reason = await graphRefusal(existing, todo, ownerAccountId);
        if (reason) return { ok: false as const, reason };
        return { ok: true as const, todo: retainTaskLabelChange(todo, existing, version + 1) };
      }
      if (!transition?.claim) return { ok: true as const, todo: transitionTodoItemV1(existing, transition!.state, now) };
      const { claim, state } = transition;
      if (claim.kind === 'merge' || claim.kind === 'deployment') return settleTodoLinkedWorkV1({
        todo: existing, state, claim, serverId: args.scope.serverId, now, evidence: args.linkedEvidence,
      });
      let readiness;
      if (claim.kind === 'take') {
        readiness = (await graphFor(existing, useResources)).readiness({ todo: existing, ownerAccountId });
      }
      const result = transitionTodoClaimV1(existing, state, claim, args.claimant, readiness, now);
      if (!result.ok || claim.kind !== 'result' || !args.claimant) return result;
      const settled = claim.finish ? await writeTodoPullRequestHandoffV1({ todo: result.todo, claimant: args.claimant,
        finish: claim.finish, branch: claim.branch, evidence: args.linkedEvidence }) : result;
      if (!settled.ok) return settled;
      return { ok: true as const, todo: { ...settled.todo, settledClaim: { attempt: args.claimant, expectedVersion: version } } };
    };
    if (addressed && resources) {
      const address = { ownerAccountId: addressed.ownerAccountId ?? args.scope.accountId, taskId };
      try {
        if (grants) return { status: 'access', ...await resources.grants(address) };
        if (unshare) { writing = true; const result = await resources.unshare(address, unshare.principal); writing = false; return { status: 'access', ...result }; }
        if (prepare) { writing = true; const result = await resources.prepare(address, admissions); writing = false; return { status: 'prepared', ...result }; }
        if (share) { writing = true; const result = await resources.share(address, share.principal, share.accessLevel, admissions); writing = false; return { status: 'applied', scope: args.scope, todo: projectResource(result) }; }
        if (read) {
          const result = await resources.readExact(address);
          if (result.kind === 'present_content_withheld') return { status: result.kind, address: result.address, reason: result.reason };
          const current = result.task;
          return { status: 'applied', scope: args.scope, todo: { ...await observeReadiness(projectResource(current), true),
            labelColors: projectTodoLabelColorsV1(current.todo.labels ?? [], (await readLabelCatalog()).value) } };
        }
        const current = await resources.read(address);
        if (expectedVersion !== undefined && expectedVersion !== current.resource.version) {
          if (alreadySettled(current.todo, current.resource.version)) return { status: 'applied', scope: args.scope, todo: projectResource(current) };
          return { status: 'refused', reason: 'task_version_conflict' };
        }
        // Owner transitions that change the terminal bucket retain the atomic task+private-index writer.
        const changesBucket = transition !== null
          && current.todo.done !== (transition.state === 'completed' || transition.state === 'canceled');
        if (current.resource.ownerAccountId !== args.scope.accountId || current.dataKey || (expectedVersion !== undefined && !changesBucket)) {
          const next = await applyMutation(current.todo, current.resource.version, true);
          if (!next.ok) return { status: 'refused', reason: next.reason };
          writing = true; const result = await resources.save(current, next.todo, expectedVersion); writing = false;
          return { status: 'applied', scope: args.scope, todo: projectResource(result) };
        }
      } catch (error) {
        if (writing && replay && error instanceof TaskResourceClientErrorV1 && error.code === 'task_version_conflict') {
          const committed = await resources.read(address).catch(() => null);
          if (committed && alreadySettled(committed.todo, committed.resource.version)) {
            return { status: 'applied', scope: args.scope, todo: projectResource(committed) };
          }
        }
        if (!(error instanceof TaskResourceClientErrorV1) || error.code !== 'task_resource_unsupported') throw error;
        writing = false;
        if (address.ownerAccountId !== args.scope.accountId || share || unshare || grants || prepare) return { status: 'refused', reason: 'task_resource_unsupported' };
      }
    } else if (addressed && addressed.ownerAccountId && addressed.ownerAccountId !== args.scope.accountId) return { status: 'refused', reason: 'task_resource_unsupported' };
    if (share || unshare || grants || prepare) return { status: 'refused', reason: 'task_resource_unsupported' };
    if (read) {
      const row = await args.port.read(key); args.requireCurrent();
      if (row.value === null) return { status: 'refused', reason: 'task_deleted' };
      const stored = parseTodo(taskId, row.value);
      const todo = project(stored, row.version);
      return { status: 'applied', scope: args.scope, todo: { ...await observeReadiness(todo, false),
        labelColors: projectTodoLabelColorsV1(todo.labels ?? [], (await readLabelCatalog()).value) } };
    }
    // Only an exact committed replay is acknowledged after a CAS conflict.
    const created = createFields ? createTodoItemV1({ ...createFields, id: taskId }, Date.now()) : null;
    args.requireCurrent();
    const [row, indexRow] = await Promise.all([
      // A new identifier uses the same absent-row CAS as plan adoption.
      // Create authority does not include reading an existing Task.
      created ? Promise.resolve({ value: null, version: -1 }) : args.port.read(key),
      created || transition ? args.port.read('todo.index') : Promise.resolve(null),
    ]);
    args.requireCurrent();
    if (!created && row.value === null) return { status: 'refused', reason: 'task_deleted' };
    if (expectedVersion !== undefined && expectedVersion !== row.version) {
      return replayFromRow(row) ?? { status: 'refused', reason: 'task_version_conflict' };
    }
    const existing = row.value === null ? null : parseTodo(taskId, row.value);
    const next = created
      ? { ok: true as const, todo: retainTaskLabelChange(created, null, row.version + 1) }
      : await applyMutation(existing!, row.version, false);
    if (!next.ok) return { status: 'refused', reason: next.reason };
    const todo = next.todo;
    if (created) {
      const reason = await graphRefusal(null, todo, ownerAccountId);
      if (reason) return { status: 'refused', reason };
    }
    const mutations: AccountJsonKvMutation[] = [{ key, value: retainStoredFields(row.value, existing, todo), version: expectedVersion ?? row.version }];
    if (indexRow !== null) {
      const index = indexRow.value === null ? { undoneOrder: [], completedOrder: [] } : indexSchema.parse(indexRow.value);
      let undoneOrder = index.undoneOrder;
      let completedOrder = index.completedOrder;
      if (created) {
        if (todo.done) completedOrder = [taskId, ...completedOrder];
        else undoneOrder = [...undoneOrder, taskId];
      }
      else if (existing!.done !== todo.done) {
        undoneOrder = undoneOrder.filter(id => id !== taskId);
        completedOrder = completedOrder.filter(id => id !== taskId);
        if (todo.done) completedOrder = [taskId, ...completedOrder];
        else undoneOrder = [...undoneOrder, taskId];
      }
      mutations.push({ key: 'todo.index', version: indexRow.version,
        value: retainStoredFields(indexRow.value, index, { undoneOrder, completedOrder }) });
    }
    args.requireCurrent();
    writing = true;
    const result = await args.port.mutate(mutations);
    writing = false;
    if (!result.success) {
      if (created && result.errors.some(row => row.key === key)) return { status: 'refused', reason: 'task_already_exists' };
      const conflict = expectedVersion === undefined ? undefined : result.errors.find(row => row.key === key);
      return conflict ? replayFromRow(conflict) ?? { status: 'refused', reason: 'task_version_conflict' }
        : { status: 'refused', reason: 'task_conflict' };
    }
    const written = result.results.find(row => row.key === key);
    if (!written || (indexRow !== null && !result.results.some(row => row.key === 'todo.index'))) return { status: 'uncertain', reason: 'task_receipt_incomplete' };
    return { status: 'applied', scope: args.scope, todo: project(todo, written.version) };
  } catch (error) {
    if (error instanceof TaskResourceClientErrorV1) return { status: error.outcome === 'uncertain' && (args.actionId === 'tasks.internal.list' || args.actionId === 'tasks.internal.read') ? 'failed' : error.outcome, reason: error.code };
    return { status: writing ? 'uncertain' : 'failed', reason: failureReason(error) };
  }
}

export class InternalTaskReorderError extends Error {
  constructor(readonly code: 'todo_reorder_stale' | 'todo_reorder_conflict' | 'todo_reorder_scope_changed') { super(code); }
}
type InternalTaskReorderArgs = Readonly<{
  input: unknown; scope: InternalTaskScope; port: AccountJsonKvCollectionPort; requireCurrent: () => void;
  resources?: TaskResourceClientOptionsV1;
  onApplied?: (undoneOrder: string[], version: number) => void;
}>;
async function readOwnTodos(args: InternalTaskReorderArgs, resources: ReturnType<typeof createTaskResourceClientV1> | null): Promise<TodoItemV1[]> {
  if (resources) {
    try { return (await resources.list({ ownerAccountId: args.scope.accountId })).tasks.map(task => task.todo); }
    catch (error) { if (!(error instanceof TaskResourceClientErrorV1) || error.code !== 'task_resource_unsupported') throw error; }
  }
  return (await args.port.list('todo.')).filter(row => row.key !== 'todo.index').map(row => parseTodo(row.key.slice(5), row.value));
}
export async function applyInternalTaskReorder(args: InternalTaskReorderArgs): Promise<void> {
    const input = TodoReorderInputV1Schema.parse(args.input);
    if (input.scope.serverId !== args.scope.serverId || input.scope.accountId !== args.scope.accountId) throw new InternalTaskReorderError('todo_reorder_scope_changed');
    args.requireCurrent();
    const row = await args.port.read('todo.index');
    args.requireCurrent();
    if (row.value === null) throw new InternalTaskReorderError('todo_reorder_stale');
    const index = indexSchema.parse(row.value);
    const resources = args.resources ? createTaskResourceClientV1(args.resources) : null;
    const named = [...new Set([input.sourceId, ...(input.position.anchorId === null ? [] : [input.position.anchorId])])];
    let current = index;
    // A collaborator reopens a Task without this private index. The list shows such Tasks behind the
    // stored order, so a move of or beside one, or to the end, starts from there. All other Tasks keep their places.
    const toEnd = input.position.anchorId === null && input.position.placement === 'after';
    const listed = !toEnd && named.every(id => index.undoneOrder.includes(id)) ? null
      : resolveTodoIndexForItemsV1(await readOwnTodos(args, resources), index).undoneOrder;
    args.requireCurrent();
    if (listed) {
      if (!named.every(id => listed.includes(id))) throw new InternalTaskReorderError('todo_reorder_stale');
      const reopened = listed.filter(id => !index.undoneOrder.includes(id));
      current = { ...index, undoneOrder: [...index.undoneOrder, ...reopened], completedOrder: index.completedOrder.filter(id => !reopened.includes(id)) };
    }
    const undoneOrder = resolveAnchoredListMoveV1(current.undoneOrder, input.sourceId, input.position);
    if (!undoneOrder) throw new InternalTaskReorderError('todo_reorder_stale');
    if (!listed) for (const id of named) {
      const taskRow = await (async () => {
        if (resources) {
          try { const task = await resources.read({ ownerAccountId: args.scope.accountId, taskId: id }); return { value: task.todo, version: task.resource.version }; }
          catch (error) { if (!(error instanceof TaskResourceClientErrorV1) || error.code !== 'task_resource_unsupported') throw error; }
        }
        return args.port.read(`todo.${id}`);
      })();
      args.requireCurrent();
      if (taskRow.value === null || parseTodo(id, taskRow.value).done) throw new InternalTaskReorderError('todo_reorder_stale');
    }
    if (undoneOrder.every((id, offset) => id === current.undoneOrder[offset])) return;
    args.requireCurrent();
    const result = await args.port.mutate([{ key: 'todo.index', version: row.version,
      value: retainStoredFields(row.value, index, { ...current, undoneOrder }) }]);
    if (!result.success) throw new InternalTaskReorderError('todo_reorder_conflict');
    const receipt = result.results.find(row => row.key === 'todo.index');
    if (!receipt) throw new Error('task_receipt_incomplete');
    args.onApplied?.(undoneOrder, receipt.version);
}
export async function executeInternalTaskReorder(args: InternalTaskReorderArgs): Promise<ListReorderOutputV1> {
  let writing = false;
  try {
    await applyInternalTaskReorder({ ...args, port: { ...args.port, mutate: mutations => { writing = true; return args.port.mutate(mutations); } } });
    return { status: 'applied' };
  } catch (error) {
    if (error instanceof InternalTaskReorderError) return { status: 'refused', reason: error.code };
    return { status: writing ? 'unknown' : 'refused', reason: failureReason(error) };
  }
}
