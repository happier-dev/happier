import { changeTodoAskV1, hasTodoEarlierWorkV1, matchTodoFormerWorkerSessionsV1, createTodoItemV1, handoverTodoSavedLeadV1, readTodoLeadSessionIdV1, updateTodoItemV1, transitionTodoItemV1, canPickUpTodoV1, resolveTodoStateV1, sameTodoAttempt,
  isTodoBlockerFinishedV1, transitionTodoClaimV1, readTodoBeforeTakeV1, readTodoClaimedSessionIdV1, isTodoGiveBackTakeKeyV1, makeTodoGiveBackTakeKeyV1, selectTodoOutsideTakeV1, readTodoOutsideTakeWorkBlockV1, isSupersededTodoClaimV1, readTodoResponsibleAccountIdV1, isTodoResponsibleOrAskedV1, readTodoClaimResultReplayV1, matchesTodoActiveTakeV1, matchesTodoTakeIdentityV1, matchesTodoTakeReplayV1, TodoItemV1StoredSchema, TodoIndexV1StoredSchema, type TodoAcceptanceActorV1, type TodoClaimAttemptBindingV1, type TodoClaimMutationV1,
  buildTodoSessionLinkKeyV1, buildTodoSessionLinkValueV1, TodoSessionLinkErrorV1, type TodoItemV1, type TodoIndexV1 } from './todoSessionLinkV1.js';
import { computeCanonicalDomainSeparatedDigest } from '../crypto/canonicalDigest.js';
import { SessionEffectiveAccessV1Schema } from '../sessions/access/sessionEffectiveAccessV1.js';
import { retainStoredFields } from '../json/retainStoredFields.js';
import { resolveAnchoredListMoveV1 } from '../actions/anchoredListOrderV1.js';
import { TodoReorderInputV1Schema, type ListReorderOutputV1 } from '../actions/listReorderAction.js';
import { InternalTaskCreateInputSchema, InternalTaskEditInputSchema, InternalTaskTransitionInputSchema,
  InternalTaskDeleteInputSchema,
  InternalTaskReadActionInputSchema, InternalTaskListInputSchema, InternalTaskShareInputSchema, InternalTaskUnshareInputSchema, InternalTaskGrantsInputSchema, InternalTaskPrepareInputSchema,
  InternalTaskLabelSetColorInputSchema, InternalTaskLabelClearColorInputSchema, INTERNAL_TASK_UNAPPLIED_FIELDS_V1,
  internalTaskBaseUnavailableV1, type InternalTaskStartAdmissionV1,
  type InternalTaskActionId, type InternalTaskActionOutput, type InternalTaskReadOutput, type InternalTaskScope } from '../actions/internalTaskActions.js';
import { createTaskResourceClientV1, projectTaskResourceAskEventV1, TaskResourceClientErrorV1, type TaskResourceClientOptionsV1, type OpenedTaskResourceV1, type TaskResourceClientV1 } from './taskResourceClientV1.js';
import { internalTaskAddressFromRefV1, internalTaskLocalRefV1, internalTaskOwnerAccountIdV1, isInternalTaskReferenceV1, sameTriageEntryReference, type TriageEntryRefV1 } from '../tasks/entryRefV1.js';
import { TODO_LABEL_CATALOG_KEY_V1, TodoLabelCatalogV1StoredSchema, projectTodoLabelColorsV1 } from './todoLabelColoursV1.js';
import { buildTaskAddressKeyV1, readTaskBlockerAddressV1, TaskResourceAddressV1Schema, type TaskResourceAddressV1 } from './taskResourceV1.js';
import { findTodoJobIssueMatchesV1, indexTodoChildrenV1, readTodoDescendantIdsV1, readTodoParentVisibilityV1, readTodoReadinessGraphV1, type TaskGraphRow, type TaskGraphInventory, type TodoOutsideBlockerReaderV1 } from './todoReadinessGraphV1.js';
import { addsTodoGraphEdgesV1, blockerKey, validateTodoGraphV1 } from './todoGraphValidationV1.js';
import { planTodoRemovalV1, previewTodoMoveV1, type VersionedTodoV1 } from './todoRemovalV1.js';
import { sameStrictJsonValue } from '../json/sameStrictJsonValue.js';
import type { PrincipalRefV1 } from '../teams/principal.js';
import type { AutomationRunCause } from '../automations/automationRunCause.js';
import { hasResourceAccessLevelV1, type ResourceCallerAccessV1 } from '../teams/resourceGrantAccessV1.js';
import { admitItemRecipientsV1, type ItemSharesV1 } from '../teams/itemShareRecordV1.js';
import { readTodoPlanOriginSessionIdV1, type TodoReadinessV1, type TodoWorkflowPlanOriginV1 } from './todoSessionLinkV1.js';
import { executeTodoPlanSaveV1, readTodoSavedPlanPartIds } from './todoPlanSaveV1.js';
import { isTodoLinkedMutationV1, matchesTodoLinkedFactReplayV1, projectTodoLastReturnV1, projectTodoReturnTimeV1, readTodoCompletionAcceptanceV1, settleTodoLinkedWorkV1, writeTodoPullRequestHandoffV1, type TodoLinkedEvidenceReaderV1 } from './todoLinkedTaskV1.js';
import { SessionIdSchema } from '../sessions/idsV1.js';
import { applyTodoWorkSpendingLimitV1, isTodoWorkSpendingTakerV1, readTodoWorkSpendingLimitToCheckV1, type TodoWorkSpendingPortV1 } from './todoWorkSpendingV1.js';
import { digestTodoWorkerSessionIdV1 } from './todoWorkerSessionDigestV1.js';
export type { TodoWorkSpendingPortV1 } from './todoWorkSpendingV1.js';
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

const indexSchema = TodoIndexV1StoredSchema;

function describeReadinessRefusal(readiness: Extract<TodoReadinessV1, { ready: false }>) {
  return {
    reason: readiness.reason,
    ...(readiness.reason === 'blocker_not_terminal' && readiness.blockerTitles !== undefined
      ? { blockerTitles: readiness.blockerTitles } : {}),
  };
}
function readSavedLead(todo: TodoItemV1, ownerAccountId: string): string | undefined {
  if (todo.createdBy !== ownerAccountId || !todo.planOrigin) return undefined;
  // A Task saved alone keeps its origin when it becomes a part; from then on its job says who leads.
  if (todo.parentId !== undefined && !todo.group) return undefined;
  // Saved Task records predate the Session ID constraints used by the handover Action.
  const sessionId = SessionIdSchema.safeParse(readTodoLeadSessionIdV1(todo));
  return sessionId.success ? sessionId.data : undefined;
}
function readAcceptedSavedLead({ todo, resource }: Pick<OpenedTaskResourceV1, 'todo' | 'resource'>, accountId: string): string | undefined {
  if (resource.ownerAccountId === accountId || !hasResourceAccessLevelV1(resource.access, 'edit')
    || todo.ask?.by !== resource.ownerAccountId || todo.ask.to !== accountId || todo.ask.answer !== 'taken' || readTodoResponsibleAccountIdV1(todo) !== accountId) return undefined;
  return readSavedLead(todo, resource.ownerAccountId);
}
const project = (item: TodoItemV1, version: number, requesterAccountId: string | null, ownerAccountId: string,
  ownerDisplayName?: string | null) => {
  const savedLeadSessionId = requesterAccountId === ownerAccountId ? readSavedLead(item, ownerAccountId) : undefined;
  const { settledClaim, takeReceipt: _takeReceipt, planOrigin: _planOrigin, formerWorkers, workSpendingAllowedAmount: _allowedAmount,
    workSaveEndedAttempt: _workSaveEndedAttempt, changesRequested, creationIntent, trackerCopyAttempt,
    ask: itemAsk, startWorkspaceRefId, startedByWorkflowRunId: _startedByWorkflowRunId,
    runLink, owner, assignee, completedBy, linkedSessions, ...todo } = item;
  const ask = itemAsk?.by === requesterAccountId ? itemAsk : itemAsk === undefined ? undefined : (() => {
    const { accessBefore: _accessBefore, ...visibleAsk } = itemAsk;
    return visibleAsk;
  })();
  const state = resolveTodoStateV1(item);
  const canSeeCompletedBy = completedBy !== undefined && state === 'completed' && todo.completedAt !== undefined
    && requesterAccountId !== null && (ownerAccountId === requesterAccountId || (completedBy.kind === 'person'
      && (completedBy.accountId === requesterAccountId || (completedBy.accountId === ownerAccountId && Boolean(ownerDisplayName)))));
  const lastReturned = projectTodoLastReturnV1(settledClaim);
  const returnedBy = lastReturned?.by;
  const returnReceipt = settledClaim?.returnReceipt?.todo;
  const returnedAt = lastReturned?.addedAtSave === true ? item.createdAt : projectTodoReturnTimeV1(settledClaim).returnedAtMs;
  const currentAbout = item.about === undefined ? {} : { about: item.about };
  const returnAbout = returnReceipt?.about === undefined ? {} : { about: returnReceipt.about };
  const lifecycle = {
    ...(item.claimedAt === undefined || item.attemptBinding === undefined
      ? {} : { started: { version: 0, occurredAt: item.claimedAt, ...currentAbout } }),
    ...(lastReturned === undefined || returnedAt === undefined
      ? {} : { returned: { version: lastReturned.version, occurredAt: returnedAt, ...returnAbout } }),
    ...(changesRequested === undefined ? {} : { changesRequested }),
    ...(state !== 'completed' || item.completedAt === undefined
      ? {} : { completed: { version: 0, occurredAt: item.completedAt, ...currentAbout } }),
  };

  // Older Takes wrote the new worker's Run here even when the report came from the prior worker.
  const returnedRun = returnedBy === undefined ? runLink : returnedBy.runId === undefined
    ? undefined : { sessionId: returnedBy.sessionId, runId: returnedBy.runId };
  const responsible = readTodoResponsibleAccountIdV1({ owner, assignee });
  const hiddenLead = requesterAccountId !== ownerAccountId && assignee?.kind === 'session'
    && (readTodoPlanOriginSessionIdV1(item.planOrigin) === assignee.sessionId || formerWorkers?.includes(digestTodoWorkerSessionIdV1(assignee.sessionId)));
  const hiddenBot = requesterAccountId !== ownerAccountId && assignee?.kind === 'bot';
  // A replaced claim's bare, untitled link is a historical lookup hint, not a Session grant.
  const visibleLinks = linkedSessions === undefined ? undefined : Object.fromEntries(
    Object.entries(linkedSessions).filter(([, link]) => link.session !== undefined
      || (ownerAccountId === requesterAccountId && link.title !== '')));

  return { ...todo, state, version,
    ...(ownerAccountId === requesterAccountId && startWorkspaceRefId !== undefined ? { startWorkspaceRefId } : {}),
    ...(ask === undefined ? {} : { ask }),
    ...(ownerAccountId === requesterAccountId && Object.keys(lifecycle).length > 0 ? { lifecycle } : {}),
    ...(ownerAccountId === requesterAccountId && creationIntent !== undefined ? { creationIntent } : {}),
    ...(ownerAccountId === requesterAccountId && trackerCopyAttempt !== undefined ? { trackerCopyAttempt } : {}),
    ...(canSeeCompletedBy ? { completedBy } : {}),
    ...(responsible === undefined ? {} : { owner: responsible }),
    ...(assignee === undefined || assignee.kind === 'person' || hiddenLead || hiddenBot ? {} : { assignee }),
    ...(visibleLinks === undefined ? {} : { linkedSessions: visibleLinks }),
    ...(savedLeadSessionId === undefined ? {} : { savedLeadSessionId }),
    ...(returnedRun === undefined ? {} : { runLink: returnedRun }),
    ...(!hasTodoEarlierWorkV1({ group: todo.group, formerWorkers, settledClaim, lastReturned }) ? {} : { hadEarlierWorker: true as const }),
    ...(lastReturned === undefined ? {} : { lastReturned }) };
};
const includeVisibleParent = <T extends TodoItemV1>(todo: T, visible: boolean) => {
  if (visible || todo.parentId === undefined) return todo;
  const { parentId: _parent, ...visibleTodo } = todo;
  return visibleTodo;
};
function withReadState<T extends TodoItemV1>(todo: T, projected: ReturnType<Awaited<ReturnType<typeof readTodoReadinessGraphV1>>['state']>): T {
  if (projected === undefined || todo.state === projected.state) return todo;
  return { ...todo, state: projected.state, done: isTodoBlockerFinishedV1(projected.state),
    ...(projected.completedAt === undefined ? {} : { completedAt: projected.completedAt }) };
}
async function removePersonFromTaskPieces(
  resources: TaskResourceClientV1, address: TaskResourceAddressV1,
  principal: Extract<PrincipalRefV1, { kind: 'account' }>, preserveResponsibleOrAskedPieces: boolean, requireCurrent: () => void,
) {
  const inventory = await resources.list({ ownerAccountId: address.ownerAccountId }).catch(() => {
    requireCurrent();
    return null;
  });
  if (!inventory) return { changed: false, pieceRemoval: { remaining: 0, unchecked: 0, inventoryUnavailable: true as const } };
  const root = inventory.tasks.find(({ todo }) => todo.id === address.taskId);
  if (root && !root.todo.group) return { changed: false };
  const pieceIds = readTodoDescendantIdsV1(address.taskId, indexTodoChildrenV1(inventory.tasks));
  const keptPieceIds: string[] = [];
  let changed = false;
  let remaining = 0;
  // A Task whose content cannot be opened could be a piece or an intermediate group.
  let unchecked = inventory.unavailableTasks.filter(task => task.taskId !== address.taskId).length;
  for (const { todo } of inventory.tasks) {
    if (!pieceIds.has(todo.id)) continue;
    if (preserveResponsibleOrAskedPieces && isTodoResponsibleOrAskedV1(todo, principal.accountId)) {
      keptPieceIds.push(todo.id);
      continue;
    }
    const piece = { ownerAccountId: address.ownerAccountId, taskId: todo.id };
    try {
      const removed = await resources.unshare(piece, principal);
      changed ||= removed.changed;
    } catch (error) {
      requireCurrent();
      if (error instanceof TaskResourceClientErrorV1 && error.code === 'task_not_found') {
        unchecked++;
        continue;
      }
      const roster = await resources.grants(piece).catch(() => {
        requireCurrent();
        return null;
      });
      if (!roster) unchecked++;
      else if (roster.grants.some(({ principal: grantee }) =>
        grantee.kind === 'account' && grantee.accountId === principal.accountId)) remaining++;
    }
  }
  return {
    changed,
    ...(remaining || unchecked ? { pieceRemoval: { remaining, unchecked } } : {}),
    ...(keptPieceIds.length > 0 ? { keptPieceIds } : {}),
  };
}

const toVersionedJob = ({ todo, resource }: OpenedTaskResourceV1): VersionedTodoV1 => ({ todo, version: resource.version });
const toGraphRow = ({ resource, todo }: OpenedTaskResourceV1): TaskGraphRow => ({ ownerAccountId: resource.ownerAccountId, todo });
/** Retain the latest membership change in the same Task envelope and CAS. */
function retainTaskLabelChange(todo: TodoItemV1, previous: TodoItemV1 | null, nextVersion: number): TodoItemV1 {
  const before = new Set(previous?.labels);
  const after = new Set(todo.labels);
  if (before.size === after.size && [...after].every(label => before.has(label))) return todo;
  return { ...todo, labelChange: { version: nextVersion, occurredAt: todo.updatedAt } };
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
/** Shares the authorized opening across a person’s selected Task transitions on one Home. */
export function createTaskAcceptanceSelectionV1(scope: InternalTaskScope, selection: readonly TaskResourceAddressV1[]) {
  const addresses = new Map<string, TaskResourceAddressV1>();
  for (const { ownerAccountId, taskId } of selection) {
    const address = TaskResourceAddressV1Schema.safeParse({ ownerAccountId, taskId });
    if (address.success) addresses.set(buildTaskAddressKeyV1(address.data), address.data);
  }
  let opened: Promise<ReadonlyMap<string, OpenedTaskResourceV1>> | undefined;
  return async (currentScope: InternalTaskScope, client: TaskResourceClientV1, address: TaskResourceAddressV1) => {
    const key = buildTaskAddressKeyV1(address);
    if (scope.serverId !== currentScope.serverId || scope.accountId !== currentScope.accountId || !addresses.has(key)) {
      return client.read(address);
    }
    opened ??= client.list({ selection: { kind: 'ids', tasks: [...addresses.values()] } })
      .then(({ tasks }) => new Map(tasks.map(task => [buildTaskAddressKeyV1(task.resource), task])))
      // The Home refuses a whole selection for one unreadable Task. That Task must not decide for the others.
      .catch(() => new Map<string, OpenedTaskResourceV1>());
    // The exact read gives a Task the shared read left out its ordinary typed result.
    return (await opened).get(key) ?? client.read(address);
  };
}

type InternalTaskActionArgs = Readonly<{
  actionId: InternalTaskActionId; input: unknown; scope: InternalTaskScope; port: AccountJsonKvCollectionPort;
  requireCurrent: () => void; createId: () => string; resources?: TaskResourceClientOptionsV1;
  claimant?: TodoClaimAttemptBindingV1; linkedEvidence?: TodoLinkedEvidenceReaderV1;
  acceptanceAuthor?: TodoAcceptanceActorV1;
  readAcceptanceBasis?: ReturnType<typeof createTaskAcceptanceSelectionV1>;
  readOutsideBlockers?: TodoOutsideBlockerReaderV1;
  spending?: TodoWorkSpendingPortV1;
  admittedTaskStart?: InternalTaskStartAdmissionV1;
  workflowPlanOrigin?: TodoWorkflowPlanOriginV1;
  workflowAutomationCause?: AutomationRunCause;
  workflowTakeRunId?: string;
  /** Whom this person chose for their Tasks, as the press step hands it over. Without it a share delivers no key. */
  shares?: ItemSharesV1;
}>;

export async function executeInternalTaskAction(args: InternalTaskActionArgs): Promise<InternalTaskActionOutput> {
  return executeTaskAction(args, true);
}

async function executeTaskAction(args: InternalTaskActionArgs, canRescan: boolean, stepCopy = 1): Promise<InternalTaskActionOutput> {
  let writing = false;
  try {
    args.requireCurrent();
    const resources = args.resources ? createTaskResourceClientV1(args.resources) : null;
    const permitsPickup = (todo: TodoItemV1) => args.workflowAutomationCause?.kind !== 'trigger'
      || canPickUpTodoV1(resolveTodoStateV1(todo), true);
    const projectOwned = (todo: TodoItemV1, version: number) => project(todo, version, args.scope.accountId, args.scope.accountId);
    const projectResource = ({ todo, resource }: OpenedTaskResourceV1, sharePreview = false) => ({
      ...project(todo, resource.version, sharePreview ? null : args.scope.accountId, resource.ownerAccountId, resource.ownerDisplayName),
      ownerAccountId: resource.ownerAccountId,
      access: resource.access,
      ...(!sharePreview && readAcceptedSavedLead({ todo, resource }, args.scope.accountId) !== undefined ? { canChooseSavedLead: true as const } : {}),
      ...(resource.ownerDisplayName === undefined ? {} : { ownerDisplayName: resource.ownerDisplayName }),
      ...(resource.sharedByName === undefined ? {} : { sharedByName: resource.sharedByName }),
    });
    const projectExactResource = async (task: OpenedTaskResourceV1) => {
      const view = projectResource(task);
      const transport = args.resources;
      if (!transport || !hasTodoEarlierWorkV1(task.todo)) return view;
      const hints = Object.entries(task.todo.linkedSessions ?? {}).filter(([, link]) => link.session === undefined && link.title === '');
      if (hints.length === 0) return view;
      const ownIds = (await Promise.all(hints.map(async ([id]) => {
        const response = await transport.request({ method: 'GET', path: `/v2/sessions/${encodeURIComponent(id)}?accessProjectionVersion=1` })
          .catch(() => null);
        const body = response?.body;
        if (response?.status !== 200 || !body || typeof body !== 'object' || !('session' in body)) return [];
        const session = body.session;
        if (!session || typeof session !== 'object' || !('id' in session) || session.id !== id || !('effectiveAccess' in session)) return [];
        const access = SessionEffectiveAccessV1Schema.safeParse(session.effectiveAccess);
        return access.success && access.data.level === 'owner' ? [id] : [];
      }))).flat();
      args.requireCurrent();
      const matches = matchTodoFormerWorkerSessionsV1(task.todo, ownIds);
      if (matches.length === 0) return view;
      return { ...view, linkedSessions: { ...view.linkedSessions, ...Object.fromEntries(matches.map(sessionId => {
        const session = { ...args.scope, sessionId };
        return [buildTodoSessionLinkKeyV1(session), { ...task.todo.linkedSessions![sessionId], session }];
      })) } };
    };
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
    const spendingJobs = (row: TaskGraphRow, graph: Awaited<ReturnType<typeof readTodoReadinessGraphV1>>) => {
      if (!args.spending || row.ownerAccountId !== args.scope.accountId) return [];
      return graph.ancestors(row)?.filter(todo => todo.group && readTodoWorkSpendingLimitToCheckV1(todo)) ?? [];
    };
    const admitSpending = async (job: TodoItemV1, useResources: boolean, intent: 'observe' | 'take',
      membership: () => Promise<TaskGraphInventory | undefined>) => {
      const address = { ownerAccountId: args.scope.accountId, taskId: job.id };
      const port = args.spending!;
      if (useResources && resources) {
        const opened = await resources.read(address);
        args.requireCurrent();
        const current = toVersionedJob(opened);
        return applyTodoWorkSpendingLimitV1({ scope: args.scope, job: current, port, intent, membership, requireCurrent: args.requireCurrent,
          save: async next => {
            try {
              return { saved: true, job: toVersionedJob(await resources.save(opened, next, current.version)) };
            } catch (error) {
              if (!(error instanceof TaskResourceClientErrorV1) || error.code !== 'task_version_conflict') throw error;
              return { saved: false, job: toVersionedJob(await resources.read(address)) };
            }
          } });
      }
      const key = `todo.${job.id}`;
      const row = await args.port.read(key);
      args.requireCurrent();
      if (row.value === null) return { status: 'conflict' as const };
      const current = { todo: parseTodo(job.id, row.value), version: row.version };
      return applyTodoWorkSpendingLimitV1({ scope: args.scope, job: current, port, intent, membership, requireCurrent: args.requireCurrent,
        save: async next => {
          const result = await args.port.mutate([{ key, value: retainStoredFields(row.value, current.todo, next), version: row.version }]);
          if (result.success) {
            const committed = result.results.find(entry => entry.key === key);
            return { saved: true, ...(committed && { job: { todo: next, version: committed.version } }) };
          }
          const conflict = result.errors.find(entry => entry.key === key && entry.value !== null);
          return { saved: false, ...(conflict && { job: { todo: parseTodo(job.id, conflict.value), version: conflict.version } }) };
        } });
    };
    const graphRefusal = async (previous: TodoItemV1 | null, todo: TodoItemV1, ownerAccountId: string) => {
      if (!addsTodoGraphEdgesV1(previous, todo, ownerAccountId)) return undefined;
      // Nothing waits for a new Task yet: only its group can, and only when it waits for another Task itself.
      if (previous === null && (todo.parentId === undefined
        || !todo.blockedBy?.some(blocker => readTaskBlockerAddressV1(blocker, ownerAccountId)))) return undefined;
      const inventory = await graphLoader(resources !== null).membership();
      if (!inventory) return 'task_content_unavailable';
      const existing = inventory.rows.filter(row => row.ownerAccountId !== ownerAccountId || row.todo.id !== todo.id);
      if (previous) existing.push({ ownerAccountId, todo: previous });
      return validateTodoGraphV1(existing, [{ ownerAccountId, todo }])?.reason;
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
    const taskStart = (decision: ReturnType<Awaited<ReturnType<typeof readTodoReadinessGraphV1>>['start']>,
      row: TaskGraphRow, version: number, replaceAttempt?: TodoClaimAttemptBindingV1,
      unknownSpendingLimits?: TaskResourceAddressV1[]) => {
      const refused = (reason: string) => ({ status: 'refused' as const, reason });
      const replacementMatches = replaceAttempt !== undefined
        && sameTodoAttempt(replaceAttempt, row.todo.attemptBinding ?? row.todo.settledClaim?.attempt);
      if (!decision.readiness.ready && !(replacementMatches && (decision.readiness.reason === 'task_claimed'
        || decision.readiness.reason === 'task_review_pending'))) {
        return { status: 'refused' as const, ...describeReadinessRefusal(decision.readiness) };
      }
      if (replaceAttempt && !replacementMatches) return refused('task_claim_lost');
      if (!permitsPickup(row.todo)) return refused('task_in_backlog');
      if (decision.missingBase) {
        return internalTaskBaseUnavailableV1(decision.missingBase.predecessor, decision.missingBase.title);
      }
      return { status: 'admitted' as const, admission: {
        task: { ownerAccountId: row.ownerAccountId, taskId: row.todo.id }, scope: args.scope,
        version,
        ...(decision.base ? { base: decision.base } : {}),
        ...(replaceAttempt ? { replaceAttempt } : {}),
        ...(unknownSpendingLimits?.length ? { unknownSpendingLimits } : {}),
      } satisfies InternalTaskStartAdmissionV1 };
    };
    if (args.actionId === 'tasks.internal.list') {
      const { selection: listed, parent, descendantsOf, state, owner, label, ready, includeAutomationReadiness, admitStarts, includeStartAdmissions } = InternalTaskListInputSchema.parse(args.input);
      if (descendantsOf !== undefined && (listed !== undefined || parent !== undefined)) {
        return { status: 'refused', reason: 'invalid_input' };
      }
      if (admitStarts && (listed || parent || descendantsOf || ready !== undefined)) {
        return { status: 'refused', reason: 'invalid_input' };
      }
      const selectedTasks = admitStarts?.map(target => 'taskId' in target
        ? { ownerAccountId: target.ownerAccountId ?? args.scope.accountId, taskId: target.taskId }
        : internalTaskAddressFromRefV1(target, args.scope.accountId));
      if (selectedTasks?.some(task => task === null)) return { status: 'refused', reason: 'invalid_input' };
      const selection = selectedTasks ? { kind: 'ids' as const, tasks: selectedTasks.filter(task => task !== null) } : listed;
      const isInParentScope = (todo: TodoItemV1) => parent === undefined || todo.parentId === parent.taskId;
      const needsIndexRow = resources !== null && selection === undefined && parent === undefined && descendantsOf === undefined;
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
      const finishList = async <T extends ReturnType<typeof project> & { ownerAccountId?: string; access?: ResourceCallerAccessV1 }>(
        todos: readonly T[], index: TodoIndexV1, inventory: TaskGraphInventory, partial: boolean, useResources: boolean, rawIndex?: unknown,
      ) => {
        const matching = todos.filter(todo =>
          (owner === undefined || owner === readTodoResponsibleAccountIdV1(todo))
          && (label === undefined || todo.labels?.includes(label)));
        const reportAutomationReadiness = ready !== undefined || includeAutomationReadiness;
        const graphRows = matching.map(todo => ({ todo, ownerAccountId: todo.ownerAccountId ?? args.scope.accountId }));
        const graph = await readTodoReadinessGraphV1(graphRows, inventory, args.scope.accountId,
          partial ? graphLoader(useResources) : undefined, true, partial && selection !== undefined);
        const descendants = descendantsOf && graph.descendantsOf(descendantsOf);
        if (descendantsOf && !descendants) return { status: 'unavailable' as const };
        const root = descendantsOf && inventory.rows.find(row => row.ownerAccountId === descendantsOf.ownerAccountId && row.todo.id === descendantsOf.taskId)?.todo;
        const savedPlanParts = descendantsOf?.savedPlanParts && descendantsOf.ownerAccountId === args.scope.accountId && root?.planOrigin
          ? readTodoSavedPlanPartIds((await args.port.read('todo.index')).value, root) : undefined;
        if (descendantsOf?.savedPlanParts && root?.planOrigin && savedPlanParts === undefined) return { status: 'unavailable' as const };
        const planJobs = new Map<string, string>();
        if (rawIndex) for (const { ownerAccountId, todo } of inventory.rows) {
          if (ownerAccountId !== args.scope.accountId || !todo.group || !todo.planOrigin) continue;
          const partIds = readTodoSavedPlanPartIds(rawIndex, todo);
          if (!partIds) continue;
          planJobs.set(todo.id, todo.id);
          for (const partId of partIds) planJobs.set(partId, todo.id);
        }
        const visibleRows = graphRows.filter(row => (!descendants || descendants.includes(row))
          && (!savedPlanParts || (row.ownerAccountId === args.scope.accountId && savedPlanParts.has(row.todo.id)))
          && (parent === undefined || graph.canReadParent(row)));
        if (reportAutomationReadiness || admitStarts !== undefined || includeStartAdmissions) {
          await graph.observeOutsideBlockers(
            state === undefined ? visibleRows : visibleRows.filter(row => state === (graph.state(row)?.state ?? row.todo.state)),
            args.readOutsideBlockers,
          );
        }
        args.requireCurrent();
        const unknownSpendingLimits: TaskResourceAddressV1[] = [];
        const changedJobs = new Map<string, VersionedTodoV1>();
        if (args.spending && (ready === true || admitStarts !== undefined || includeStartAdmissions)) {
          const jobs = new Map<string, TodoItemV1>();
          for (const row of visibleRows) {
            if (!permitsPickup(row.todo)) continue;
            if (state !== undefined && state !== (graph.state(row)?.state ?? row.todo.state)) continue;
            const ancestors = spendingJobs(row, graph);
            if (ancestors.length === 0) continue;
            const { readiness, missingBase } = graph.start(row);
            const resolvedState = graph.state(row)?.state ?? resolveTodoStateV1(row.todo);
            const eligible = admitStarts !== undefined
              ? readiness.ready || readTodoOutsideTakeWorkBlockV1(readiness)
              : includeStartAdmissions ? readiness.ready
                : canPickUpTodoV1(resolvedState, readiness.ready) && !missingBase;
            if (eligible) {
              for (const job of ancestors) jobs.set(job.id, job);
            }
          }
          let loaded: Promise<TaskGraphInventory | undefined> | undefined;
          const membership = () => partial ? loaded ??= graphLoader(useResources).membership() : Promise.resolve(inventory);
          const intent = admitStarts === undefined ? 'observe' : 'take';
          for (const job of jobs.values()) {
            const result = await admitSpending(job, useResources, intent, membership);
            if (result.status === 'conflict') return { status: 'refused' as const, reason: 'task_version_conflict' };
            if (result.status === 'limit_not_known_here') unknownSpendingLimits.push(result.job);
            if (result.status === 'changed') {
              changedJobs.set(job.id, result.job);
              graph.replace({ ownerAccountId: args.scope.accountId, todo: result.job.todo });
            }
          }
        }
        const activeTakesByRequester = admitStarts === undefined ? undefined : new Set(inventory.rows.flatMap(row =>
          row.todo.takeReceipt?.requester === args.scope.accountId && readTodoClaimedSessionIdV1(row.todo) !== undefined
            ? [JSON.stringify([row.ownerAccountId, row.todo.id])] : []));
        const projected = visibleRows.flatMap(row => {
          const changed = row.ownerAccountId === args.scope.accountId ? changedJobs.get(row.todo.id) : undefined;
          const todo = changed ? { ...row.todo, ...projectOwned(changed.todo, changed.version) } : row.todo;
          const presented = withReadState(includeVisibleParent(todo, graph.canReadParent(row)), graph.state(row));
          if (state !== undefined && state !== presented.state) return [];
          const effectiveRow = changed ? { ...row, todo: changed.todo } : row;
          const decision = graph.start(effectiveRow);
          const { readiness } = decision;
          const canPickUp = canPickUpTodoV1(presented.state, readiness.ready) && !decision.missingBase;
          const admission = includeStartAdmissions && readiness.ready && todo.version !== undefined
            && (todo.access === undefined || hasResourceAccessLevelV1(todo.access, 'edit'))
            ? taskStart(decision, effectiveRow, todo.version, undefined, unknownSpendingLimits)
            : undefined;
          const savedPlanJobTaskId = row.ownerAccountId === args.scope.accountId ? planJobs.get(todo.id) : undefined;
          const startedByRequester = !readiness.ready && readiness.reason === 'task_claimed'
            && activeTakesByRequester?.has(JSON.stringify([row.ownerAccountId, todo.id]));
          return [{ canPickUp, todo: withColors({ ...presented, readiness, ...(savedPlanJobTaskId === undefined ? {} : { savedPlanJobTaskId }),
            ...(startedByRequester ? { startedByRequester: true as const } : {}),
            ...(admission?.status === 'admitted' ? { start: admission.admission } : {}) }) }];
        });
        const manualStartOnlyTasks = !includeAutomationReadiness ? [] : projected.flatMap(({ todo, canPickUp }) =>
          todo.readiness.ready && !canPickUp ? [{ ownerAccountId: todo.ownerAccountId ?? args.scope.accountId, taskId: todo.id }] : []);
        const displayed = projected.flatMap(({ todo, canPickUp }) => ready === undefined || ready === canPickUp ? [todo] : []);
        const notReadyTasks = ready !== true ? [] : projected.flatMap(({ todo }) => todo.readiness.ready ? [] : [{
          ownerAccountId: todo.ownerAccountId ?? args.scope.accountId, taskId: todo.id, reason: todo.readiness.reason,
        }]);
        const { undoneOrder, completedOrder } = resolveTodoIndexForItemsV1(
          displayed.filter(todo => (todo.ownerAccountId ?? args.scope.accountId) === args.scope.accountId), index,
        );
        // Whoever takes the first ready Task takes the one this person put first.
        const place = new Map(undoneOrder.map((id, index) => [id, index]));
        const placeOf = (todo: { id: string; ownerAccountId?: string }) =>
          ((todo.ownerAccountId ?? args.scope.accountId) === args.scope.accountId ? place.get(todo.id) : undefined) ?? undoneOrder.length;
        const ordered = [...displayed].sort((left, right) => placeOf(left) - placeOf(right));
        let descendantSummary;
        if (descendantsOf && descendants) {
          const { ownerAccountId, taskId } = descendantsOf;
          const ask = root?.ask;
          const claimedByOfferRecipient = ask?.by === args.scope.accountId && ask.answer === 'taken'
            && inventory.rows.some(row => row.todo.takeReceipt?.requester === ask.to
              && readTodoClaimedSessionIdV1(row.todo) !== undefined && descendants.includes(row));
          descendantSummary = { ownerAccountId, taskId, complete: descendants.complete,
            ...(savedPlanParts ? { savedPlan: true as const } : {}),
            ...(claimedByOfferRecipient ? { claimedByOfferRecipient: true as const } : {}) };
        }
        return { status: 'ok' as const, scope: args.scope, todos: ordered, undoneOrder, completedOrder, labelCatalog,
          ...(descendantSummary ? { descendantsOf: descendantSummary } : {}),
          ...(unknownSpendingLimits.length ? { unknownSpendingLimits } : {}),
          ...(notReadyTasks.length ? { notReadyTasks } : {}),
          ...(manualStartOnlyTasks.length ? { manualStartOnlyTasks } : {}) };
      };
      if (resources) {
        try {
          const result = await resources.list({ ...(selection === undefined ? {} : { selection }),
            ...(parent === undefined ? {} : { ownerAccountId: parent.ownerAccountId }) });
          const tasks = parent === undefined ? result.tasks : result.tasks.filter(task => isInParentScope(task.todo));
          const indexRow = needsIndexRow
            ? (prefetchedIndexRow ?? await args.port.read('todo.index'))
            : { value: null };
          const index = indexRow.value === null ? { undoneOrder: [], completedOrder: [] } : indexSchema.parse(indexRow.value);
          const projected = await finishList(tasks.map(task => projectResource(task)), index,
            { rows: result.tasks.map(toGraphRow), unavailable: result.unavailableTasks }, selection !== undefined || parent !== undefined, true, indexRow.value);
          args.requireCurrent();
          return { ...projected,
            ...(descendantsOf === undefined && result.unavailableTasks.length ? { unavailableTasks: result.unavailableTasks } : {}) };
        } catch (error) { if (!(error instanceof TaskResourceClientErrorV1) || error.code !== 'task_resource_unsupported') throw error; }
      }
      const scopeOwner = (parent ?? descendantsOf)?.ownerAccountId;
      if (listed !== undefined || selectedTasks?.some(task => task?.ownerAccountId !== args.scope.accountId)
        || (scopeOwner !== undefined && scopeOwner !== args.scope.accountId)) {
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
          todos.push({ todo: parseTodo(taskId, row.value), version: row.version });
        } catch {
          unavailable.push({ ownerAccountId: args.scope.accountId, taskId });
        }
      }
      const indexRow = parent === undefined && descendantsOf === undefined ? rows.find(row => row.key === 'todo.index') : undefined;
      const index = indexRow ? indexSchema.parse(indexRow.value) : { undoneOrder: [], completedOrder: [] };
      const legacySelectedIds = selectedTasks && new Set(selectedTasks.map(task => task?.taskId));
      const visible = todos.filter(({ todo }) => isInParentScope(todo) && (!legacySelectedIds || legacySelectedIds.has(todo.id)));
      return { ...await finishList(visible.map(({ todo, version }) => projectOwned(todo, version)), index, {
        rows: todos.map(({ todo }) => ({ ownerAccountId: args.scope.accountId, todo })), unavailable,
      }, false, false, indexRow?.value), ...(descendantsOf === undefined && unavailable.length ? { unavailableTasks: unavailable.map(address => ({ ...address, error: 'task_content_unavailable' as const, reason: 'task_content_invalid' as const })) } : {}) };
    }
    const completedBy = args.claimant?.runId === undefined && args.acceptanceAuthor?.kind !== 'workflowRun'
      ? args.acceptanceAuthor : undefined;
    const acceptedBy: TodoAcceptanceActorV1 = args.acceptanceAuthor ?? (args.claimant
      ? { kind: 'session', sessionId: args.claimant.sessionId } : { kind: 'person', accountId: args.scope.accountId });
    const readOutsideCandidates = async (ownedOnly: boolean) => {
      const opened = await resources?.list(ownedOnly ? { ownerAccountId: args.scope.accountId } : undefined).catch((error: unknown) => {
        if (error instanceof TaskResourceClientErrorV1 && error.code === 'task_resource_unsupported') return undefined;
        throw error;
      });
      const candidates: (TaskGraphRow & { storedTodo: unknown; version: number; access?: OpenedTaskResourceV1['resource']['access']; opened?: OpenedTaskResourceV1 })[] = opened?.tasks.map(task => ({
        todo: task.todo, storedTodo: task.storedTodo, version: task.resource.version,
        ownerAccountId: task.resource.ownerAccountId, access: task.resource.access, opened: task,
      })) ?? (await args.port.list('todo.')).filter(row => row.key !== 'todo.index').map(row => ({
        todo: parseTodo(row.key.slice(5), row.value), storedTodo: row.value, version: row.version, ownerAccountId: args.scope.accountId,
      }));
      args.requireCurrent();
      return { candidates, unavailable: opened?.unavailableTasks ?? [] };
    };
    const executePlan = (plan: Parameters<typeof executeTodoPlanSaveV1>[0]['plan'], lookUpOnly: boolean) => executeTodoPlanSaveV1({
      plan, lookUpOnly, scope: args.scope, port: args.port, resources, requireCurrent: args.requireCurrent,
      readOutsideCandidates: async () => (await readOutsideCandidates(true)).candidates,
      pressingPerson: acceptedBy.kind === 'person' ? acceptedBy.accountId : undefined,
      validate: async (rows, context) => {
        const owned = (todo: TodoItemV1) => ({ ownerAccountId: args.scope.accountId, todo });
        const changes = rows.map(owned);
        if (!context || 'joined' in context) return validateTodoGraphV1(context ? [owned(context.joined)] : [], changes);
        const inventory = await graphLoader(true).membership();
        return inventory ? validateTodoGraphV1(inventory.rows, changes, { ownerAccountId: args.scope.accountId, ...context })
          : { reason: 'task_content_unavailable' };
      },
      mutate: async mutations => {
        args.requireCurrent();
        writing = true;
        const written = await args.port.mutate(mutations);
        writing = false;
        return written;
      },
    });
    const createInput = args.actionId === 'tasks.internal.create' ? InternalTaskCreateInputSchema.safeParse(args.input) : null;
    if (createInput && !createInput.success) return { status: 'refused', reason: 'invalid_input' };
    const create = createInput?.data ?? null;
    if (create && 'plan' in create) {
      if ('sessionId' in create.plan) return await executePlan(create.plan, false);
      if (!args.workflowPlanOrigin) return { status: 'refused', reason: 'invalid_input' };
      const { title, tasks } = create.plan;
      return await executePlan({ title, tasks, workflow: args.workflowPlanOrigin }, false);
    }
    const readInput = args.actionId === 'tasks.internal.read' ? InternalTaskReadActionInputSchema.parse(args.input) : null;
    if (readInput && 'plan' in readInput) return await executePlan(readInput.plan, true);
    let edit = args.actionId === 'tasks.internal.edit' ? InternalTaskEditInputSchema.parse(args.input) : null;
    const handover = edit && 'expectedLeadSessionId' in edit ? edit : null;
    const outsideClaim = create?.claim;
    let unappliedNotes: string | undefined;
    const unappliedFields: (typeof INTERNAL_TASK_UNAPPLIED_FIELDS_V1)[number][] = [];
    const reuseOutcome = () => ({
      ...(unappliedNotes === undefined ? {} : { unappliedNotes }),
      ...(unappliedFields.length === 0 ? {} : { unappliedFields }),
    });
    let outsideIndex: Awaited<ReturnType<typeof args.port.read>> | undefined;
    let selected: { todo: TodoItemV1; version: number; ownerAccountId: string } | undefined;
    const outsideAbout = create?.fields.about;
    if (create && outsideAbout !== undefined) {
      const about = outsideAbout;
      if (isInternalTaskReferenceV1(about)) return { status: 'refused', reason: 'invalid_input' };
      const parent = create.fields.parentId;
      const parentId = taskParentId(parent, args.scope.accountId, args.scope.accountId);
      if (!outsideClaim && typeof parentId !== 'string') return { status: 'refused', reason: 'invalid_input' };
      // The absent match is valid for creation only under the revision that preceded the inventory.
      outsideIndex = await args.port.read('todo.index');
      const { candidates, unavailable } = await readOutsideCandidates(!outsideClaim);
      const useTask = create.useTask;
      const matchesChoice = ({ todo, ownerAccountId }: TaskGraphRow) =>
        useTask !== undefined && useTask.ownerAccountId === ownerAccountId && useTask.taskId === todo.id;
      const taskChoices = (rows: readonly TaskGraphRow[]) => ({ status: 'task_choices' as const,
        choices: rows.map(({ todo, ownerAccountId }) => ({ task: { ownerAccountId, taskId: todo.id }, title: todo.title })),
      });
      const reuse = (candidate: { todo: TodoItemV1; version: number }, parentId?: string) => {
        const { todo } = candidate;
        const submitted = {
          notes: create.fields.notes, howTested: create.fields.howTested?.trim(),
          owner: readTodoResponsibleAccountIdV1(create.fields), dueAt: create.fields.dueAt, labels: create.fields.labels,
        };
        const existing = {
          notes: todo.notes, howTested: todo.howTested?.trim(),
          owner: readTodoResponsibleAccountIdV1(todo), dueAt: todo.dueAt, labels: todo.labels,
        };
        const fields: Partial<typeof submitted> = {};
        const fill = <Key extends keyof typeof submitted>(key: Key) => {
          const value = submitted[key];
          const current = existing[key];
          if (value === undefined || sameStrictJsonValue(value, current)) return;
          const empty = current === undefined || current === '' || (Array.isArray(current) && current.length === 0);
          if (empty) {
            if (key === 'notes' || (value !== '' && (!Array.isArray(value) || value.length > 0))) fields[key] = value;
          } else if (key === 'notes') unappliedNotes = submitted.notes;
          else unappliedFields.push(key);
        };
        fill('notes');
        for (const field of INTERNAL_TASK_UNAPPLIED_FIELDS_V1) fill(field);
        const blockers = [...(todo.blockedBy ?? [])];
        const requested = taskBlockers(create.fields.blockedBy, args.scope.accountId, args.scope.accountId) ?? [];
        for (const blocker of requested) {
          const key = blockerKey(blocker, args.scope.accountId);
          if (!blockers.some(current => blockerKey(current, args.scope.accountId) === key)) blockers.push(blocker);
        }
        const blockedBy = blockers.length > (todo.blockedBy?.length ?? 0) ? blockers : undefined;
        if (parentId === undefined && Object.keys(fields).length === 0 && blockedBy === undefined) return null;
        return { taskId: todo.id, expectedVersion: candidate.version, fields: {
          ...fields, ...(parentId === undefined ? {} : { parentId }),
          ...(blockedBy === undefined ? {} : { blockedBy }),
        } };
      };
      if (typeof parentId === 'string') {
        const matches = findTodoJobIssueMatchesV1(candidates, args.scope.accountId, parentId, about);
        if (!matches) return { status: 'refused', reason: 'task_parent_unreadable' };
        if (matches.length > 0) {
          if (useTask === undefined && matches.length > 1) return taskChoices(matches);
          const match = useTask === undefined ? matches[0] : matches.find(matchesChoice);
          if (!match) return { status: 'refused', reason: 'task_conflict' };
          edit = reuse(match);
          if (!edit) return { status: 'applied', scope: args.scope, todo: projectOwned(match.todo, match.version), ...reuseOutcome() };
        }
      }
      if (!edit) {
        const replay = outsideClaim?.replay;
        if (replay) {
          selected = candidates.find(({ todo, ownerAccountId }) => ownerAccountId === replay.ownerAccountId
            && todo.id === replay.taskId && todo.about !== undefined && sameTriageEntryReference(todo.about, about));
          if (!selected?.todo.attemptBinding) return { status: 'refused', reason: 'task_claim_lost' };
        } else {
          const takeKey = outsideClaim?.takeKey;
          if (outsideClaim && takeKey !== undefined) {
            selected = candidates.find(({ todo }) => todo.about !== undefined
              && sameTriageEntryReference(todo.about, about)
              && matchesTodoTakeIdentityV1({ todo, key: takeKey, requester: args.scope.accountId, attempt: outsideClaim.attemptBinding }));
          }
          if (selected === undefined) {
            const graph = candidates.some(({ todo }) => todo.parentId !== undefined)
              ? await readTodoReadinessGraphV1([], { rows: candidates, unavailable }, args.scope.accountId)
              : undefined;
            const selection = selectTodoOutsideTakeV1(candidates, args.scope.accountId, about, row => graph?.readiness(row),
              outsideClaim ? undefined : { looseOnly: true });
            const eligible = selection.kind === 'choices' ? selection.candidates
              : selection.kind === 'selected' ? [selection.candidate] : [];
            if (useTask === undefined && eligible.length > 1) return taskChoices(eligible);
            const candidate = useTask === undefined ? eligible[0] : eligible.find(matchesChoice);
            if (useTask !== undefined && candidate === undefined) return { status: 'refused', reason: 'task_conflict' };
            if (candidate && typeof parentId === 'string') {
              edit = reuse(candidate, parentId);
            } else {
              selected = candidate;
            }
          }
        }
      }
    }
    const transition: ReturnType<typeof InternalTaskTransitionInputSchema.parse> | null = outsideClaim && selected
      ? { taskId: selected.todo.id, ownerAccountId: selected.ownerAccountId, expectedVersion: selected.version,
        state: 'started' as const, claim: { kind: 'take' as const, attemptBinding: outsideClaim.attemptBinding, takeKey: outsideClaim.takeKey } }
      : args.actionId === 'tasks.internal.transition' ? InternalTaskTransitionInputSchema.parse(args.input) : null;
    const initialTake: Extract<TodoClaimMutationV1, { kind: 'take' }> | undefined =
      outsideClaim && selected === undefined ? outsideClaim : undefined;
    const remove = args.actionId === 'tasks.internal.delete' ? InternalTaskDeleteInputSchema.parse(args.input) : null;
    const read = readInput;
    const share = args.actionId === 'tasks.internal.share' ? InternalTaskShareInputSchema.parse(args.input) : null;
    const unshare = args.actionId === 'tasks.internal.unshare' ? InternalTaskUnshareInputSchema.parse(args.input) : null;
    const grants = args.actionId === 'tasks.internal.grants' ? InternalTaskGrantsInputSchema.parse(args.input) : null;
    const prepare = args.actionId === 'tasks.internal.prepare' ? InternalTaskPrepareInputSchema.parse(args.input) : null;
    const addressed = edit ?? transition ?? remove ?? read ?? share ?? unshare ?? grants ?? prepare;
    const scoped = edit ?? transition ?? remove ?? share ?? unshare ?? prepare;
    if (scoped?.scope && (scoped.scope.serverId !== args.scope.serverId || scoped.scope.accountId !== args.scope.accountId)) return { status: 'refused', reason: 'task_scope_mismatch' };
    const sessionStep = create?.sessionStep;
    const taskId = addressed?.taskId ?? (sessionStep && create
      ? `step-${sessionStep.stepId === undefined
        ? computeCanonicalDomainSeparatedDigest('happier.task.session-step.v1', [
          sessionStep.sessionId, create.fields.title, String(stepCopy),
          // The first occurrence retains the address already used for this title.
          ...(sessionStep.sameTitleBefore === undefined ? [] : [String(sessionStep.sameTitleBefore)]),
        ])
        : computeCanonicalDomainSeparatedDigest('happier.task.session-step-id.v1', [
          // A replacement checklist can reuse the provider's step IDs.
          sessionStep.sessionId, sessionStep.stepId, create.fields.title, String(stepCopy),
        ])}`
      : args.createId());
    if (taskId === 'index') return { status: 'refused', reason: 'invalid_task_id' };
    const key = `todo.${taskId}`;
    const ownerAccountId = addressed?.ownerAccountId ?? args.scope.accountId;
    const expectedVersion = edit?.expectedVersion ?? transition?.expectedVersion;
    if (transition?.claim && expectedVersion === undefined) return { status: 'refused', reason: 'invalid_input' };
    const replay = transition?.claim?.kind === 'result' && transition.state && args.claimant && expectedVersion !== undefined
      ? { state: transition.state, claim: transition.claim, claimant: args.claimant, expectedVersion } : null;
    const takeClaim = transition?.claim?.kind === 'take' ? transition.claim : undefined;
    const takeAttempt = takeClaim?.attemptBinding ?? args.claimant;
    const admittedTaskStart = takeClaim ? args.admittedTaskStart : undefined;
    if (admittedTaskStart && (admittedTaskStart.task.ownerAccountId !== ownerAccountId
      || admittedTaskStart.task.taskId !== taskId || admittedTaskStart.scope.serverId !== args.scope.serverId
      || admittedTaskStart.scope.accountId !== args.scope.accountId || admittedTaskStart.version !== expectedVersion
      || !sameStrictJsonValue(admittedTaskStart.replaceAttempt ?? null, takeClaim?.replaceAttempt ?? null))) {
      return { status: 'refused', reason: 'task_scope_mismatch' };
    }
    const callTakeKey = (initialTake ?? takeClaim)?.takeKey;
    const callTakeAttempt = initialTake?.attemptBinding ?? takeAttempt;
    const claimOwnership = (todo: TodoItemV1) => (
      callTakeKey !== undefined && callTakeAttempt
        && matchesTodoTakeIdentityV1({ todo, key: callTakeKey, requester: args.scope.accountId, attempt: callTakeAttempt })
        ? { claimOwnedByCall: true as const, ...(todo.takeReceipt?.base ? { taskStartBase: todo.takeReceipt.base } : {}) } : {}
    );
    const takeReplay = takeClaim?.takeKey !== undefined && takeAttempt && expectedVersion !== undefined
      ? { key: takeClaim.takeKey, requester: args.scope.accountId, attempt: takeAttempt, expectedVersion } : null;
    const refuseTransition = (reason: string, todo?: TodoItemV1) => {
      if (outsideClaim && reason === 'task_claimed' && todo?.attemptBinding) {
        return { status: 'task_claimed' as const, task: { ownerAccountId, taskId }, holder: todo.attemptBinding };
      }
      return { status: 'refused' as const, reason, ...(outsideClaim === undefined ? {} : { task: { ownerAccountId, taskId } }) };
    };
    const linkedFact = isTodoLinkedMutationV1(transition?.claim) ? transition.claim : null;
    const giveBackSupported = acceptedBy.kind === 'person' && isTodoGiveBackTakeKeyV1(callTakeKey);
    const completesTask = transition?.state === 'completed' && transition.claim === undefined;
    const completionAcceptance = (todo: TodoItemV1) => completesTask
      ? readTodoCompletionAcceptanceV1({ ...todo, lastReturned: projectTodoLastReturnV1(todo.settledClaim) })
      : undefined;
    const committedResult = (todo: TodoItemV1, version: number) => {
      if (replay) {
        const result = readTodoClaimResultReplayV1({ ...replay, todo, version });
        if (result) return result;
      }
      const fact = linkedFact ?? completionAcceptance(todo);
      const submittedVersion = expectedVersion ?? version;
      if (fact && submittedVersion <= version
        && matchesTodoLinkedFactReplayV1(todo, fact, submittedVersion, acceptedBy, transition?.state)) return { todo, version };
      if (takeReplay && transition?.state === 'started') {
        if (matchesTodoTakeReplayV1({ ...takeReplay, todo, version })) return { todo, version };
        // A current plan can rejoin a Take saved by an older App without acquiring its receipt.
        const storedKey = todo.takeReceipt?.key;
        if (storedKey?.startsWith('["session_plan_offer",')
          && makeTodoGiveBackTakeKeyV1(storedKey) === takeReplay.key
          && matchesTodoTakeReplayV1({ ...takeReplay, key: storedKey, todo, version })) return { todo, version };
        // Follow-up Session sends (including retries) use the active claim without changing its receipt.
        if (takeReplay.attempt.runId === undefined && matchesTodoActiveTakeV1({ ...takeReplay, todo })
          && (outsideClaim !== undefined || (takeClaim?.returnVersion !== undefined
            && matchesTodoTakeIdentityV1({ ...takeReplay, todo })))) return { todo, version };
      }
      return null;
    };
    const refuseStale = (todo?: TodoItemV1) => {
      if (replay && todo && isSupersededTodoClaimV1(todo, replay.claimant)) {
        return { status: 'refused' as const, reason: 'task_claim_lost' };
      }
      if (takeReplay && todo?.attemptBinding && (takeClaim?.replaceAttempt === undefined
        ? !matchesTodoTakeIdentityV1({ ...takeReplay, todo })
        : !sameTodoAttempt(takeClaim.replaceAttempt, todo.attemptBinding)
          && !sameTodoAttempt(takeReplay.attempt, todo.attemptBinding))) {
        return refuseTransition('task_claimed', todo);
      }
      return refuseTransition('task_version_conflict', todo);
    };
    const todoFromRow = (row: Pick<AccountJsonKvRow, 'value'>) => {
      const parsed = TodoItemV1StoredSchema.safeParse(row.value);
      return parsed.success && parsed.data.id === taskId ? parsed.data : undefined;
    };
    const readSavedStepTask = async () => {
      if (resources) {
        try {
          const saved = await resources.read({ ownerAccountId, taskId });
          return { status: 'applied' as const, scope: args.scope, todo: projectResource(saved) };
        } catch (error) {
          if (!(error instanceof TaskResourceClientErrorV1)) throw error;
          if (error.code === 'task_not_found') return null;
          if (error.code !== 'task_resource_unsupported') throw error;
        }
      }
      const row = await args.port.read(key);
      args.requireCurrent();
      const saved = todoFromRow(row);
      if (saved) return { status: 'applied' as const, scope: args.scope, todo: projectOwned(saved, row.version) };
      return row.value === null ? null : { status: 'refused' as const, reason: 'task_content_invalid' };
    };
    const replayFromRow = (row: Pick<AccountJsonKvRow, 'value' | 'version'>) => {
      if (!replay && !linkedFact && !completesTask && !takeReplay) return null;
      const todo = todoFromRow(row);
      if (!todo) return null;
      const previous = committedResult(todo, row.version);
      return previous ? { status: 'applied' as const, scope: args.scope,
        todo: projectOwned(previous.todo, previous.version), ...claimOwnership(previous.todo) } : null;
    };
    const replayFromResource = (resource: OpenedTaskResourceV1) => {
      const previous = committedResult(resource.todo, resource.resource.version);
      return previous ? { ...resource, todo: previous.todo, resource: { ...resource.resource, version: previous.version } } : null;
    };
    const recipientHandover = handover !== null && ownerAccountId !== args.scope.accountId;
    const trackerCopy = edit && 'trackerCopy' in edit ? edit.trackerCopy : undefined;
    const ordinaryEdit = edit && !('expectedLeadSessionId' in edit) && !('trackerCopy' in edit) ? edit : null;
    const limitEdit = ordinaryEdit?.fields?.workSpendingLimit;
    if (ownerAccountId !== args.scope.accountId
      && (remove || read?.preview?.kind === 'delete' || (handover && !resources) || limitEdit !== undefined || trackerCopy !== undefined)) {
      return { status: 'refused', reason: 'task_not_found' };
    }
    if ((create?.fields.workSpendingLimit ?? limitEdit)?.period.kind === 'month') {
      return { status: 'refused', reason: 'invalid_input' };
    }
    const graphSnapshot = (result: Awaited<ReturnType<NonNullable<typeof resources>['list']>>) => {
      const owned = new Map<string, OpenedTaskResourceV1>();
      const other: TaskGraphRow[] = [];
      for (const task of result.tasks) {
        if (task.resource.ownerAccountId === ownerAccountId) owned.set(task.todo.id, task);
        else other.push(toGraphRow(task));
      }
      return { owned, other, unavailable: result.unavailableTasks,
        inventory: [...owned.values()].map(({ todo, resource }) => ({ todo, version: resource.version })) };
    };
    if (remove) {
      if (!resources) return { status: 'refused', reason: 'task_resource_unsupported' };
      const { owned, other, unavailable, inventory } = graphSnapshot(await resources.list());
      const current = owned.get(taskId);
      if (!current) return { status: 'refused', reason: unavailable.some(row => row.ownerAccountId === ownerAccountId && row.taskId === taskId)
        ? 'task_content_unavailable' : remove.expected === undefined && remove.expectedVersion === undefined ? 'task_not_found' : 'task_graph_changed' };
      if (remove.expectedVersion !== undefined && remove.expectedVersion !== current.resource.version) {
        return { status: 'refused', reason: 'task_graph_changed' };
      }
      const { preview, changes, hasWaiters } = await planTodoRemovalV1(ownerAccountId, inventory, {
        todo: current.todo, version: current.resource.version,
      }, unavailable, other);
      if (remove.expected !== undefined && !sameStrictJsonValue(remove.expected, preview)) {
        return { status: 'refused', reason: 'task_graph_changed' };
      }
      if (preview.incomplete && (preview.group || preview.children > 0 || hasWaiters)) {
        return { status: 'refused', reason: 'task_content_unavailable' };
      }
      // A child can be shared. Attribute the copied pause to its owner without private Session details.
      const inheritedHold = { at: Date.now(), by: { kind: 'person' as const, accountId: ownerAccountId } };
      const rewrites = changes.map(({ todo }) => {
        const child = owned.get(todo.id)!;
        return { current: child, todo: todo.hold && !child.todo.hold ? { ...todo, hold: inheritedHold } : todo };
      });
      writing = true;
      try {
        await resources.remove(current, rewrites);
      } catch (error) {
        if (error instanceof TaskResourceClientErrorV1
          && (error.code === 'task_version_conflict' || error.code === 'task_not_found')) {
          return { status: 'refused', reason: 'task_graph_changed' };
        }
        throw error;
      }
      return { status: 'deleted', scope: args.scope, taskId };
    }
    const previewRequest = read?.preview;
    const computePreview = async (target: VersionedTodoV1, inventory: VersionedTodoV1[],
      unavailable: readonly TaskResourceAddressV1[], other: readonly TaskGraphRow[]) => {
      if (!previewRequest) return undefined;
      if (previewRequest.kind === 'delete') return (await planTodoRemovalV1(ownerAccountId, inventory, target, unavailable, other)).preview;
      return previewTodoMoveV1(ownerAccountId, inventory, target, previewRequest.parentId, unavailable, other, args.scope.accountId);
    };
    const createFields = create && !selected && !edit ? { ...create.fields, createdBy: create.fields.createdBy ?? args.scope.accountId,
      parentId: taskParentId(create.fields.parentId, args.scope.accountId, args.scope.accountId),
      blockedBy: taskBlockers(create.fields.blockedBy, args.scope.accountId, args.scope.accountId) } : null;
    const { hold: holdEdit, ...fields } = ordinaryEdit?.fields ?? {};
    const editFields = ordinaryEdit ? { ...fields, parentId: taskParentId(fields.parentId, ownerAccountId, args.scope.accountId),
      blockedBy: taskBlockers(fields.blockedBy, ownerAccountId, args.scope.accountId) } : null;
    const graphFor = async (todo: TodoItemV1, useResources: boolean, includeHold = true) => {
      const roots = [{ todo, ownerAccountId }];
      const graph = await readTodoReadinessGraphV1(
        roots, { rows: [], unavailable: [] }, args.scope.accountId, graphLoader(useResources), includeHold,
      );
      await graph.observeOutsideBlockers(roots, args.readOutsideBlockers);
      args.requireCurrent();
      return graph;
    };
    const projectExactRead = async (todo: Extract<InternalTaskReadOutput, { status: 'applied' }>['todo'], useResources: boolean,
      startedByWorkflowRunId: string | undefined) => {
      const labelColors = projectTodoLabelColorsV1(todo.labels ?? [], (await readLabelCatalog()).value);
      if (read?.sharePreview) {
        // The common preview has no recipient inventory. Keep the state of this Task by itself.
        const sharePreviewGroup = !todo.group ? undefined : todo.parentId === undefined ? 'job' as const : 'phase' as const;
        return {
          todo: { ...includeVisibleParent(todo, false), labelColors },
          ...(sharePreviewGroup === undefined ? {} : { sharePreviewGroup }),
        };
      }
      const row = { todo, ownerAccountId };
      const graph = await graphFor(todo, useResources);
      return { todo: {
        ...withReadState(includeVisibleParent(todo, graph.canReadParent(row)), graph.state(row)), readiness: graph.readiness(row), labelColors,
      }, ...(startedByWorkflowRunId === undefined ? {} : { startedByWorkflowRunId }) };
    };
    const admitExactStart = async (todo: TodoItemV1, version: number, useResources: boolean,
      request: NonNullable<NonNullable<typeof read>['start']>, destination?: 'existing') => {
      const row = { todo, ownerAccountId };
      const graph = await graphFor(todo, useResources);
      const decideStart = () => taskStart(graph.start(row, request.base, destination), row, version, request.replaceAttempt);
      const admitted = decideStart();
      if (admitted.status !== 'admitted') return admitted;
      if (request.expectedVersion !== undefined && request.expectedVersion !== version) {
        return { status: 'refused' as const, reason: 'task_version_conflict' };
      }
      let unknownSpendingLimits: TaskResourceAddressV1[] | undefined;
      let changed = false;
      if (args.spending) {
        let loaded: Promise<TaskGraphInventory | undefined> | undefined;
        const membership = () => loaded ??= graphLoader(useResources).membership();
        for (const job of spendingJobs(row, graph)) {
          const settled = await admitSpending(job, useResources, 'take', membership);
          if (settled.status === 'conflict') return { status: 'refused' as const, reason: 'task_version_conflict' };
          if (settled.status === 'limit_not_known_here') (unknownSpendingLimits ??= []).push(settled.job);
          if (settled.status === 'changed') {
            graph.replace({ ownerAccountId, todo: settled.job.todo });
            changed = true;
          }
        }
      }
      const decision = changed ? decideStart() : admitted;
      if (decision.status !== 'admitted') return decision;
      return { status: 'admitted' as const, parentVisible: graph.canReadParent(row),
        admission: unknownSpendingLimits ? { ...decision.admission, unknownSpendingLimits } : decision.admission };
    };
    const admitExactReadStart = async (todo: TodoItemV1, version: number, useResources: boolean,
      request: NonNullable<NonNullable<typeof read>['start']>) => {
      const result = await admitExactStart(todo, version, useResources, request);
      return result.status === 'refused' && request.expectedVersion !== undefined && request.expectedVersion !== version
        ? { ...result, currentTask: { version, title: todo.title } }
        : result;
    };
    const projectMutationRefusal = (failure: Readonly<{
      reason: string;
      startRefusal?: Exclude<Awaited<ReturnType<typeof admitExactStart>>, { status: 'admitted' }>;
      blockerTitles?: string[];
    }>, todo?: TodoItemV1): InternalTaskActionOutput => {
      if (failure.startRefusal) return failure.startRefusal;
      const refusal = refuseTransition(failure.reason, todo);
      return refusal.status === 'refused' && failure.blockerTitles !== undefined
        ? { ...refusal, blockerTitles: failure.blockerTitles } : refusal;
    };
    const applyMutation = async (existing: TodoItemV1, version: number, useResources: boolean) => {
      const now = Date.now();
      if (handover) {
        // The recipient cannot see the previous lead. Their exact Task version is the CAS.
        if ((!recipientHandover || handover.expectedLeadSessionId !== null)
          && readSavedLead(existing, ownerAccountId) !== handover.expectedLeadSessionId) {
          return { ok: false as const, reason: 'task_lead_changed' };
        }
        return { ok: true as const, todo: handoverTodoSavedLeadV1(existing, handover.fields.assignee, !recipientHandover, now) };
      }
      if (trackerCopy) {
        const { trackerCopyAttempt: attempt, ...todo } = existing;
        if (existing.about !== undefined) return { ok: false as const, reason: 'task_already_linked' };
        if (trackerCopy.kind === 'begin') {
          if (trackerCopy.replacesAttemptId !== undefined) {
            if (attempt?.id !== trackerCopy.replacesAttemptId || attempt.refused === true) {
              return { ok: false as const, reason: 'task_tracker_copy_attempt_changed' };
            }
          } else if (attempt !== undefined && attempt.refused !== true) {
            return { ok: false as const, reason: 'task_tracker_copy_pending' };
          }
          return { ok: true as const, todo: { ...todo, trackerCopyAttempt: trackerCopy.attempt } };
        }
        if (attempt?.id !== trackerCopy.id || attempt.refused === true) {
          return { ok: false as const, reason: 'task_tracker_copy_attempt_changed' };
        }
        if (trackerCopy.kind === 'refused') {
          return { ok: true as const, todo: { ...todo, trackerCopyAttempt: { ...attempt, refused: true as const,
            ...(trackerCopy.addressUnavailable === true ? { addressUnavailable: true as const } : {}) } } };
        }
        const { entryRef } = trackerCopy;
        if (entryRef.source.pluginId !== attempt.source.pluginId || entryRef.source.localId !== attempt.source.localId
          || entryRef.kindId !== attempt.kindId || isInternalTaskReferenceV1(entryRef)
          || (attempt.recoveryScope !== undefined && (entryRef.collisionScope !== attempt.recoveryScope || entryRef.entryId !== attempt.id))) {
          return { ok: false as const, reason: 'task_tracker_copy_reference_mismatch' };
        }
        return { ok: true as const, todo: { ...existing, about: entryRef, updatedAt: now } };
      }
      if (editFields) {
        if ((editFields.assignee?.kind === 'bot' || editFields.planAgent !== undefined) && args.scope.accountId !== ownerAccountId) {
          return { ok: false as const, reason: 'task_not_found' };
        }
        if (holdEdit === null && args.scope.accountId !== ownerAccountId
          && existing.workSpendingLimitReachedAt !== undefined && existing.hold?.at === existing.workSpendingLimitReachedAt) {
          return { ok: false as const, reason: 'task_not_found' };
        }
        let todo = existing;
        if (typeof ordinaryEdit?.ask === 'string') {
          const answer = changeTodoAskV1(existing, ordinaryEdit.ask, args.scope.accountId, now);
          if (!answer.ok) return answer;
          todo = answer.todo;
        }
        todo = updateTodoItemV1(todo, editFields, now, args.scope.accountId);
        if (typeof ordinaryEdit?.ask === 'object') {
          const opened = changeTodoAskV1(todo, ordinaryEdit.ask, args.scope.accountId, now);
          if (!opened.ok) return opened;
          todo = opened.todo;
        }
        const reason = await graphRefusal(existing, todo, ownerAccountId);
        if (reason) return { ok: false as const, reason };
        const clearedHold = holdEdit === null ? existing.hold : undefined;
        if (holdEdit === null) delete todo.hold;
        else if (holdEdit !== undefined) {
          const by = args.claimant ? { kind: 'session' as const, sessionId: args.claimant.sessionId }
            : { kind: 'person' as const, accountId: args.scope.accountId };
          // The first pause stands; whoever made it may still say why.
          if (todo.hold === undefined) todo.hold = { at: now, by, ...holdEdit };
          else if (holdEdit.reason !== undefined && (by.kind === 'session'
            ? todo.hold.by.kind === 'session' && todo.hold.by.sessionId === by.sessionId
            : todo.hold.by.kind === 'person' && todo.hold.by.accountId === by.accountId)) {
            todo.hold = { ...todo.hold, reason: holdEdit.reason };
          }
        }
        return { ok: true as const, todo: retainTaskLabelChange(todo, existing, version + 1),
          ...(clearedHold === undefined ? {} : { clearedHold }) };
      }
      const claim = transition?.claim ?? initialTake ?? completionAcceptance(existing);
      if (claim?.kind === 'take' && !permitsPickup(existing)) {
        return { ok: false as const, reason: 'task_in_backlog' };
      }
      const state = initialTake ? 'started' : transition?.state;
      if (claim?.kind === 'release' && claim.beforeTake !== undefined
        && (acceptedBy.kind !== 'person' || !claim.attemptBinding || !isTodoGiveBackTakeKeyV1(claim.beforeTake.takeKey)
          || !matchesTodoTakeIdentityV1({ todo: existing, key: claim.beforeTake.takeKey,
            requester: args.scope.accountId, attempt: claim.attemptBinding }))) {
        return { ok: false as const, reason: 'task_claim_lost' as const };
      }
      let readiness;
      let unknownSpendingLimits: TaskResourceAddressV1[] | undefined;
      let parentVisible: boolean | undefined;
      let startBase = admittedTaskStart?.base;
      if (claim?.kind === 'take' && (admittedTaskStart || transition?.start)) {
        const admitted = admittedTaskStart ? { status: 'admitted' as const, admission: admittedTaskStart }
          : await admitExactStart(existing, version, useResources,
            { ...transition?.start, replaceAttempt: claim.replaceAttempt }, 'existing');
        if (admitted.status !== 'admitted') return { ok: false as const, reason: admitted.reason, startRefusal: admitted };
        readiness = { ready: true as const };
        unknownSpendingLimits = admitted.admission.unknownSpendingLimits;
        startBase = admitted.admission.base;
      } else if (claim?.kind === 'take') {
        const currentClaim = existing.attemptBinding;
        const callerSessionId = args.claimant?.sessionId;
        const replacesOwnClaim = callerSessionId !== undefined && callerSessionId === currentClaim?.sessionId
          && (claim.attemptBinding === undefined || claim.attemptBinding.sessionId === callerSessionId)
          && sameTodoAttempt(claim.replaceAttempt, currentClaim);
        const checksSpending = !replacesOwnClaim && state === 'started' && args.spending !== undefined && isTodoWorkSpendingTakerV1(args.acceptanceAuthor);
        const graph = await graphFor(existing, useResources, !replacesOwnClaim);
        const row = { todo: existing, ownerAccountId };
        readiness = graph.takeReadiness(row);
        if (checksSpending && (readiness.ready || (claim.replaceAttempt && readTodoOutsideTakeWorkBlockV1(readiness)))) {
          let loaded: Promise<TaskGraphInventory | undefined> | undefined;
          const membership = () => loaded ??= graphLoader(useResources).membership();
          for (const job of spendingJobs(row, graph)) {
            const settled = await admitSpending(job, useResources, 'take', membership);
            if (settled.status === 'conflict') return { ok: false as const, reason: 'task_version_conflict' };
            if (settled.status === 'limit_not_known_here') (unknownSpendingLimits ??= []).push(settled.job);
            if (settled.status === 'changed') graph.replace({ ownerAccountId, todo: settled.job.todo });
          }
          readiness = graph.takeReadiness(row);
        }
        parentVisible = graph.canReadParent(row);
      }
      const result = claim && isTodoLinkedMutationV1(claim)
        ? await settleTodoLinkedWorkV1({ todo: existing, expectedVersion: version, claim, state, acceptedBy, completedBy,
          serverId: args.scope.serverId, now, evidence: args.linkedEvidence })
        : !state ? { ok: false as const, reason: 'invalid_input' as const }
          : claim ? transitionTodoClaimV1(existing, state, claim, args.claimant, readiness, now, args.scope.serverId, completedBy)
            : { ok: true as const, todo: transitionTodoItemV1(existing, state, now, completedBy) };
      if (!result.ok) {
        if (result.reason === 'task_not_ready' && readiness?.ready === false && args.workflowAutomationCause?.kind === 'trigger') {
          return { ...result, ...describeReadinessRefusal(readiness) };
        }
        return result;
      }
      const { todo } = result;
      const nextState = resolveTodoStateV1(todo);
      const accepted = todo.ask?.to === args.scope.accountId && todo.ask.answer === undefined
        && (nextState === 'started' || nextState === 'ready_for_review' || nextState === 'completed')
        ? changeTodoAskV1(todo, 'take', args.scope.accountId, now) : result;
      if (!accepted.ok) return accepted;
      const previousState = resolveTodoStateV1(existing);
      const asksForChanges = transition?.requestChanges === true
        || (claim?.kind === 'take' && claim.requestChanges === true && claim.replaceAttempt !== undefined);
      const acceptedTodo = asksForChanges && (previousState === 'ready_for_review' || previousState === 'completed')
        ? { ...accepted.todo, changesRequested: { version: version + 1, occurredAt: now,
            ...(todo.about === undefined ? {} : { about: todo.about }) } }
        : accepted.todo;
      if (claim?.kind === 'take') {
        const startedTodo = args.workflowTakeRunId === undefined ? acceptedTodo
          : { ...acceptedTodo, startedByWorkflowRunId: args.workflowTakeRunId };
        const beforeTake = giveBackSupported && claim.takeKey !== undefined ? readTodoBeforeTakeV1(existing, claim.takeKey) : undefined;
        return { ok: true as const, parentVisible, ...(beforeTake === undefined ? {} : { beforeTake }),
          ...(startBase ? { taskStartBase: startBase } : {}),
          ...(unknownSpendingLimits === undefined ? {} : { unknownSpendingLimits }), todo: claim.takeKey !== undefined
          ? { ...startedTodo, takeReceipt: { key: claim.takeKey, requester: args.scope.accountId,
            ...(startBase ? { base: startBase } : {}) } } : startedTodo };
      }
      if (claim?.kind !== 'result' || !args.claimant || !state) return { ok: true as const, todo: acceptedTodo };
      const settled = claim.finish ? await writeTodoPullRequestHandoffV1({ todo: acceptedTodo, claimant: args.claimant,
        finish: claim.finish, returnVersion: version + 1, branch: claim.branch, evidence: args.linkedEvidence }) : { ok: true as const, todo: acceptedTodo };
      if (!settled.ok) return settled;

      const { results: _addresses, ...request } = claim;
      const { trackerCopyAttempt: _copyAttempt, ...returnedTodo } = settled.todo;
      return { ok: true as const, todo: { ...settled.todo, settledClaim: {
        attempt: args.claimant, expectedVersion: version, returnReceipt: { state, claim: request, todo: returnedTodo },
      } } };
    };
    let writesAsk = false;
    let preparedMutation: { version: number; next: Awaited<ReturnType<typeof applyMutation>> } | undefined;
    if (addressed && resources) {
      const address = { ownerAccountId, taskId };
      const readParentVisibility = (todo: TodoItemV1) =>
        readTodoParentVisibilityV1({ ownerAccountId, todo }, args.scope.accountId, readGraphSelection(true));
      const projectVisibleResource = async (task: OpenedTaskResourceV1) =>
        includeVisibleParent(projectResource(task), await readParentVisibility(task.todo));
      try {
        if (grants) return { status: 'access', ...await resources.grants(address) };
        if (unshare) {
          writing = true;
          const removed = await resources.unshare(address, unshare.principal);
          const pieces = unshare.principal.kind === 'account'
            ? await removePersonFromTaskPieces(resources, address, unshare.principal,
              unshare.preserveResponsibleOrAskedPieces === true, args.requireCurrent) : { changed: false };
          const roster = await resources.grants(address).catch(error => {
            if (error instanceof TaskResourceClientErrorV1 && error.code === 'task_not_found') return { ...address, access: null, grants: [] };
            throw new TaskResourceClientErrorV1(failureReason(error), 'uncertain');
          });
          writing = false;
          return { status: 'access', ...roster, ...pieces, changed: removed.changed || pieces.changed };
        }
        if (prepare) { writing = true; const result = await resources.prepare(address, admissions); writing = false; return { status: 'prepared', ...result }; }
        if (share) {
          writing = true;
          const result = await resources.share(address, share.principal, share.accessLevel, admissions);
          writing = false;
          return { status: 'applied', scope: args.scope, todo: await projectVisibleResource(result), changed: result.changed };
        }
        if (read) {
          const result = await resources.readExact(address);
          if (result.kind === 'present_content_withheld') return { status: result.kind, address: result.address, reason: result.reason };
          const current = result.task;
          if (read.start) {
            if (!hasResourceAccessLevelV1(current.resource.access, 'edit')) return { status: 'refused', reason: 'task_access_forbidden' };
            const admitted = await admitExactReadStart(current.todo, current.resource.version, true, read.start);
            if (admitted.status !== 'admitted') return admitted;
            return { status: 'applied', scope: args.scope, todo: {
              ...includeVisibleParent(projectResource(current), admitted.parentVisible), readiness: { ready: true },
            }, start: admitted.admission };
          }
          let preview;
          if (previewRequest) {
            const { other, unavailable, inventory } = graphSnapshot(await resources.list());
            const target = { todo: current.todo, version: current.resource.version };
            const listed = inventory.find(row => row.todo.id === taskId);
            if (listed && listed.version !== target.version) return { status: 'refused', reason: 'task_graph_changed' };
            if (!listed) inventory.push(target);
            preview = await computePreview(target, inventory, unavailable, other);
          }
          const view = read.sharePreview ? projectResource(current, true) : await projectExactResource(current);
          return { status: 'applied', scope: args.scope, ...await projectExactRead(view, true, current.todo.startedByWorkflowRunId),
            ...projectTodoReturnTimeV1(current.todo.settledClaim),
            ...(preview === undefined ? {} : { preview }) };
        }
        const readAcceptanceBasis = transition?.claim?.kind === 'accept' ? args.readAcceptanceBasis : undefined;
        const current = await (readAcceptanceBasis
          ? readAcceptanceBasis(args.scope, resources, address)
          : resources.read(address).catch(error => {
              if (recipientHandover && error instanceof TaskResourceClientErrorV1
                && (error.code === 'task_not_found' || error.code === 'task_resource_unsupported')) return null;
              throw error;
            }));
        if (current === null || (recipientHandover && readAcceptedSavedLead(current, args.scope.accountId) === undefined)) {
          return { status: 'refused', reason: 'task_not_found' };
        }
        if (readAcceptanceBasis) args.requireCurrent();
        const previous = replayFromResource(current);
        if (previous) return { status: 'applied', scope: args.scope, todo: await projectVisibleResource(previous),
          ...claimOwnership(previous.todo) };
        if (expectedVersion !== undefined && expectedVersion !== current.resource.version) {
          return refuseStale(current.todo);
        }
        // Linked facts derive the next state at the owner. The index writer consumes that result.
        if ((admittedTaskStart || transition?.start) && !hasResourceAccessLevelV1(current.resource.access, 'edit')) {
          return { status: 'refused', reason: 'task_access_forbidden' };
        }
        const next = await applyMutation(current.todo, current.resource.version, true);
        if (!next.ok) return projectMutationRefusal(next, current.todo);
        const changesBucket = current.todo.done !== next.todo.done;
        const askEvent = projectTaskResourceAskEventV1(current.todo.ask, next.todo.ask, ordinaryEdit?.ask === 'take_back');
        writesAsk = askEvent !== undefined;
        if (current.resource.ownerAccountId !== args.scope.accountId || current.dataKey
          || writesAsk || (expectedVersion !== undefined && !changesBucket)) {
          const parentVisible = ('parentVisible' in next ? next.parentVisible : undefined) ?? await readParentVisibility(next.todo);
          writing = true;
          let result: OpenedTaskResourceV1;
          try {
            result = await resources.save(current, next.todo, expectedVersion, askEvent ?? null);
          } catch (error) {
            if (ordinaryEdit?.ask !== undefined || askEvent?.kind !== 'asked' || !(error instanceof TaskResourceClientErrorV1)
              || error.outcome !== 'refused' || error.code !== 'task_share_required') throw error;
            const { ask: _rejectedAsk, ...reassignment } = next.todo;
            result = await resources.save(current, reassignment, expectedVersion);
          }
          writing = false;
          return { status: 'applied', scope: args.scope, todo: includeVisibleParent(projectResource(result), parentVisible),
            ...reuseOutcome(), ...claimOwnership(result.todo),
            ...('beforeTake' in next ? { beforeTake: next.beforeTake } : {}),
            ...('taskStartBase' in next && next.taskStartBase ? { taskStartBase: next.taskStartBase } : {}),
            ...('clearedHold' in next ? { clearedHold: next.clearedHold } : {}),
            ...('unknownSpendingLimits' in next ? { unknownSpendingLimits: next.unknownSpendingLimits } : {}) };
        }
        preparedMutation = { version: current.resource.version, next };
      } catch (error) {
        if (writing && ((error instanceof TaskResourceClientErrorV1 && error.code === 'task_version_conflict' && (replay || linkedFact || completesTask || takeReplay))
          || (takeReplay && (!(error instanceof TaskResourceClientErrorV1) || error.outcome === 'uncertain')))) {
          const committed = await resources.read(address).catch(() => null);
          const previous = committed && replayFromResource(committed);
          if (previous) return { status: 'applied', scope: args.scope, todo: await projectVisibleResource(previous),
            ...claimOwnership(previous.todo) };
          if (committed && error instanceof TaskResourceClientErrorV1 && error.code === 'task_version_conflict') return refuseStale(committed.todo);
        }
        if (!(error instanceof TaskResourceClientErrorV1) || error.code !== 'task_resource_unsupported') throw error;
        writing = false;
        if (address.ownerAccountId !== args.scope.accountId || share || unshare || grants || prepare || ordinaryEdit?.ask !== undefined || writesAsk) return { status: 'refused', reason: 'task_resource_unsupported' };
      }
    } else if (addressed && addressed.ownerAccountId && addressed.ownerAccountId !== args.scope.accountId) return { status: 'refused', reason: 'task_resource_unsupported' };
    if (share || unshare || grants || prepare || (ordinaryEdit?.ask !== undefined && !resources)) return { status: 'refused', reason: 'task_resource_unsupported' };
    if (read) {
      const row = await args.port.read(key); args.requireCurrent();
      if (row.value === null) return { status: 'refused', reason: 'task_deleted' };
      const stored = parseTodo(taskId, row.value);
      const todo = read.sharePreview
        ? project(stored, row.version, null, ownerAccountId)
        : projectOwned(stored, row.version);
      if (read.start) {
        const admitted = await admitExactReadStart(stored, row.version, false, read.start);
        if (admitted.status !== 'admitted') return admitted;
        return { status: 'applied', scope: args.scope, todo: {
          ...includeVisibleParent(todo, admitted.parentVisible), readiness: { ready: true },
        }, start: admitted.admission };
      }
      let preview;
      if (previewRequest) {
        const target = { todo: stored, version: row.version };
        const inventory = [target];
        const unavailable: TaskResourceAddressV1[] = [];
        for (const entry of await args.port.list('todo.')) {
          if (entry.key === 'todo.index') continue;
          if (entry.key === key) {
            if (entry.version !== row.version) return { status: 'refused', reason: 'task_graph_changed' };
            continue;
          }
          const id = entry.key.slice(5);
          try { inventory.push({ todo: parseTodo(id, entry.value), version: entry.version }); }
          catch { unavailable.push({ ownerAccountId, taskId: id }); }
        }
        args.requireCurrent();
        preview = await computePreview(target, inventory, unavailable, []);
      }
      return { status: 'applied', scope: args.scope, ...await projectExactRead(todo, false, stored.startedByWorkflowRunId),
        ...projectTodoReturnTimeV1(stored.settledClaim),
        ...(preview === undefined ? {} : { preview }) };
    }
    // The address is derived from the step, so reopening preserves the person's edits and links.
    if (sessionStep) {
      const saved = await readSavedStepTask();
      if (saved) return saved;
    }
    const now = Date.now();
    const created = createFields ? createTodoItemV1({ ...createFields, id: taskId }, now, completedBy) : null;
    if (created && sessionStep) {
      const session = { ...args.scope, sessionId: sessionStep.sessionId };
      created.linkedSessions = {
        [buildTodoSessionLinkKeyV1(session)]: buildTodoSessionLinkValueV1(session, created.title, now),
      };
    }
    args.requireCurrent();
    // A new identifier uses the same absent-row CAS as plan adoption.
    // Create only reads its own fresh row to confirm a write without a receipt.
    const row = created ? { value: null, version: -1 } : await args.port.read(key);
    args.requireCurrent();
    if (!created && row.value === null) return { status: 'refused', reason: 'task_deleted' };
    const previous = replayFromRow(row);
    if (previous) return previous;
    if (expectedVersion !== undefined && expectedVersion !== row.version) {
      return refuseStale(todoFromRow(row));
    }
    const existing = row.value === null ? null : parseTodo(taskId, row.value);
    const next = created
      ? initialTake ? await applyMutation(created, row.version, resources !== null) : { ok: true as const, todo: created }
      : preparedMutation?.version === row.version ? preparedMutation.next : await applyMutation(existing!, row.version, false);
    if (!next.ok) return projectMutationRefusal(next, existing ?? undefined);
    const todo = created ? retainTaskLabelChange(next.todo, null, row.version + 1) : next.todo;
    if (created) {
      const reason = await graphRefusal(null, todo, ownerAccountId);
      if (reason) return { status: 'refused', reason };
    }
    const mutations: AccountJsonKvMutation[] = [{ key, value: retainStoredFields(row.value, existing, todo), version: expectedVersion ?? row.version }];
    const changesOrder = created !== null || existing!.done !== todo.done;
    if (changesOrder) {
      const indexRow = outsideIndex ?? await args.port.read('todo.index');
      const index = indexRow.value === null ? { undoneOrder: [], completedOrder: [] } : indexSchema.parse(indexRow.value);
      let undoneOrder = index.undoneOrder;
      let completedOrder = index.completedOrder;
      if (created) {
        if (todo.done) completedOrder = [taskId, ...completedOrder];
        else undoneOrder = [...undoneOrder, taskId];
      }
      else {
        undoneOrder = undoneOrder.filter(id => id !== taskId);
        completedOrder = completedOrder.filter(id => id !== taskId);
        if (todo.done) completedOrder = [taskId, ...completedOrder];
        else undoneOrder = [...undoneOrder, taskId];
      }
      mutations.push({ key: 'todo.index', version: indexRow.version,
        value: retainStoredFields(indexRow.value, index, { undoneOrder, completedOrder }) });
    }
    const readCommittedAfterWrite = async () => {
      if (!created && !takeReplay) return null;
      args.requireCurrent();
      if (sessionStep) {
        const saved = await readSavedStepTask().catch(() => null);
        args.requireCurrent();
        return saved;
      }
      const committed = await args.port.read(key).catch(() => null);
      args.requireCurrent();
      if (!committed) return null;
      if (!created) return replayFromRow(committed);
      // Ordinary creates mint their own id, so a row under it comes from this write.
      const saved = todoFromRow(committed);
      if (!saved) return null;
      const ownership = claimOwnership(saved);
      // A Take is only confirmed while its own claim still stands.
      if (initialTake && !('claimOwnedByCall' in ownership)) return null;
      return { status: 'applied' as const, scope: args.scope, todo: projectOwned(saved, committed.version), ...ownership,
        ...('unknownSpendingLimits' in next ? { unknownSpendingLimits: next.unknownSpendingLimits } : {}) };
    };
    args.requireCurrent();
    writing = true;
    const result = await args.port.mutate(mutations).catch(async (error: unknown) => {
      const committed = await readCommittedAfterWrite();
      if (committed !== null) return committed;
      throw error;
    });
    writing = false;
    if ('status' in result) return result;
    if (!result.success) {
      if (canRescan && outsideAbout !== undefined && created && result.errors.some(row => row.key === 'todo.index')) return executeTaskAction(args, false);
      const createdConflict = created && result.errors.find(row => row.key === key);
      if (createdConflict) {
        if (sessionStep) {
          // Only the write sees a deleted Task. This press is a new one: a late lost write ends at the same conflict and can't restore it.
          if (createdConflict.value === null) return executeTaskAction(args, canRescan, stepCopy + 1);
          const saved = await readSavedStepTask();
          if (saved) return saved;
        }
        return { status: 'refused', reason: 'task_already_exists' };
      }
      const conflict = expectedVersion === undefined ? undefined : result.errors.find(row => row.key === key);
      return conflict ? (replayFromRow(conflict) ?? refuseStale(todoFromRow(conflict)))
        : { status: 'refused', reason: 'task_conflict' };
    }
    const written = result.results.find(row => row.key === key);
    if (!written || (changesOrder && !result.results.some(row => row.key === 'todo.index'))) {
      const committed = await readCommittedAfterWrite();
      return committed ?? { status: 'uncertain', reason: 'task_receipt_incomplete' };
    }
    return { status: 'applied', scope: args.scope, todo: projectOwned(todo, written.version),
      ...(created ? { createdByRequest: true as const } : {}),
      ...reuseOutcome(), ...claimOwnership(todo),
      ...('beforeTake' in next ? { beforeTake: next.beforeTake } : {}),
      ...('taskStartBase' in next && next.taskStartBase ? { taskStartBase: next.taskStartBase } : {}),
      ...('clearedHold' in next ? { clearedHold: next.clearedHold } : {}),
      ...('unknownSpendingLimits' in next ? { unknownSpendingLimits: next.unknownSpendingLimits } : {}) };
  } catch (error) {
    if (error instanceof TaskResourceClientErrorV1) return { status: error.outcome === 'uncertain' && (args.actionId === 'tasks.internal.list' || args.actionId === 'tasks.internal.read') ? 'failed' : error.outcome, reason: error.code };
    if (error instanceof TodoSessionLinkErrorV1 && error.code === 'invalid_input') return { status: 'refused', reason: error.code };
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
